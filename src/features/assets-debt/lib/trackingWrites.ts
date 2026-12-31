import type { ActualBenchTransport } from "@/lib/actual/transport";
import { executeOutput, type ExecutorOutcome } from "@/lib/assets-debt/services/applyService";
import type { Proposal } from "@/lib/assets-debt/tracking/proposals";
import { generateId } from "@/lib/uuid";
import { startTiming } from "./debugTiming";
import { withLoanOperation } from "./operationGate";
import type { DebtLedgerEntry, DebtWrite, LedgerChange } from "@/lib/app-db/debtTrackingRepository";
import { finishWrite, getTrackingBundle, saveLedgerChanges, startWrite } from "./trackingApi";

/**
 * Applying a loan's writes to Actual, one at a time (design spec 06 §8). Every write is the user's explicit Apply:
 * - one sync before the run;
 * - each write is first recorded in the journal (`debt_writes`), which refuses a second write in flight;
 * - the shared executor writes, refusing before any change when the rows differ from what was planned, and verifies;
 * - the journal records how it ended; the run stops at the first write that did not apply;
 * - loan-side rows Actual made for the splits are marked cleared again in one call at the end (Direct only).
 */

export type WriteOutcome = { proposal: Proposal; status: "applied" | "failed" | "uncertain" | "not-started"; message: string | null };

export type WriteContext = {
  connectionId: string;
  debtId: string;
  transport: ActualBenchTransport;
  liabilityAccountId: string;
  transferPayeeByAccount: Record<string, string>;
  offBudgetAccountIds: ReadonlySet<string>;
  /** The loan's saved decisions; only an interest-only payment changes one. */ entries?: readonly DebtLedgerEntry[];
};

const kindOf: Record<Proposal["kind"], DebtWrite["kind"]> = { split: "split", convert: "convert", create: "create", "adjust-split": "adjust-split", "undo-split": "undo-split", interest: "interest", "undo-interest": "undo-interest" };

type PriorEntry = Pick<DebtLedgerEntry, "entryType" | "installmentDueDate"> | null;

/** The saved decision an interest write replaced, kept with the write so it can come back when Actual turns out not to hold it. */
export const priorEntryOf = (write: Pick<DebtWrite, "after">): PriorEntry => (write.after as { priorEntry?: PriorEntry } | null)?.priorEntry ?? null;

/**
 * Bench's own record that a payment is interest only. Nothing in the loan account leads to such a payment, so the record is
 * saved before the write and taken back only when nothing was written; an undo removes it once the write is verified.
 */
function interestRecord(ctx: WriteContext, proposal: Proposal) {
  const target = proposal.interestEntry;
  if (!target) return null;
  const was = ctx.entries?.find((e) => e.actualTransactionId === target.transactionId);
  const base = { actualTransactionId: target.transactionId, actualAccountId: target.accountId };
  let revision = was?.revision ?? 0;
  const save = async (change: Pick<LedgerChange, "entryType" | "installmentDueDate">) => {
    const saved = await saveLedgerChanges(ctx.debtId, [{ ...base, ...change, revision }]);
    revision = saved.find((e) => e.actualTransactionId === target.transactionId)?.revision ?? 0;
  };
  const prior: PriorEntry = was ? { entryType: was.entryType, installmentDueDate: was.installmentDueDate } : null;
  const putBack = () => save({ entryType: prior?.entryType ?? null, installmentDueDate: prior?.installmentDueDate });
  return {
    prior,
    /** After a save that failed: whether this write surely left nothing in Bench's record. The answer may be all that got lost. */
    undoBefore: async (): Promise<boolean> => {
      try {
        const now = (await getTrackingBundle(ctx.debtId)).entries.find((e) => e.actualTransactionId === target.transactionId);
        // Only this write's own save is taken back. Anything else is a newer decision, made in another tab, and stays.
        if (now?.entryType === "interest-payment" && now.installmentDueDate === proposal.dueDate && now.revision === (was?.revision ?? 0) + 1) { revision = now.revision; await putBack(); }
        return true;
      } catch { return false; }
    },
    before: async () => { if (target.action === "set") await save({ entryType: "interest-payment", installmentDueDate: proposal.dueDate }); },
    after: async (outcome: ExecutorOutcome) => {
      if (target.action === "remove" && outcome.status === "applied" && was) await save({ entryType: null });
      if (target.action === "set" && outcome.status === "failed" && outcome.error.written === false) await putBack();
    },
  };
}

function messageOf(outcome: ExecutorOutcome): string | null {
  if (outcome.status === "applied") return null;
  const error = outcome.error as { message?: unknown; issues?: Array<{ detail?: string }> };
  if (typeof error.message === "string") return error.message;
  if (Array.isArray(error.issues) && error.issues.length) return error.issues.map((i) => i.detail ?? "").filter(Boolean).join("; ") || "Verification found a difference.";
  return "The write did not complete.";
}

export async function applyProposals(ctx: WriteContext, proposals: readonly Proposal[], onProgress?: (done: number, total: number) => void, shouldStop?: () => boolean): Promise<{ outcomes: WriteOutcome[]; clearingProblem: string | null }> {
  return withLoanOperation(ctx.connectionId, async () => {
    const timing = startTiming(`apply ${proposals.length} loan write(s)`);
    const outcomes: WriteOutcome[] = proposals.map((proposal) => ({ proposal, status: "not-started", message: null }));
    await ctx.transport.sync();
    timing.step("sync");
    const batchId = proposals.length > 1 ? generateId() : null;
    const clearLater: string[] | undefined = ctx.transport.batchWriteTransactionsForSync && proposals.length > 1 ? [] : undefined;
    for (let i = 0; i < proposals.length; i++) {
      if (shouldStop?.()) break;
      const proposal = proposals[i];
      const marker = proposal.output.kind === "create" ? proposal.output.operations[0]?.importedId ?? null : null;
      const record = interestRecord(ctx, proposal);
      let writeId: string;
      try {
        const write = await startWrite(ctx.debtId, { batchId, kind: kindOf[proposal.kind], installmentDueDate: proposal.dueDate, targetIds: proposal.targetIds, before: proposal.output, after: record ? { kind: proposal.output.kind, priorEntry: record.prior } : proposal.output.kind, marker });
        writeId = write.id;
      } catch (error) {
        outcomes[i] = { proposal, status: "failed", message: error instanceof Error ? error.message : String(error) };
        break;
      }
      let outcome: ExecutorOutcome;
      try {
        await record?.before();
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error);
        // Not sure what Bench holds now: the write stays open, and answering "It isn't in Actual" puts the record right.
        const settled = await record!.undoBefore();
        outcomes[i] = settled ? { proposal, status: "failed", message: reason } : { proposal, status: "uncertain", message: `Bench could not save its own record of the payment (${reason}).` };
        await finishWrite(ctx.debtId, writeId, { status: settled ? "failed" : "uncertain", error: { stage: "record", message: reason, written: false } }).catch(() => undefined);
        break;
      }
      try {
        outcome = await executeOutput(proposal.output, { transport: ctx.transport, transferPayeeByAccount: ctx.transferPayeeByAccount, offBudgetAccountIds: ctx.offBudgetAccountIds, liabilityAccountId: ctx.liabilityAccountId, clearLater });
      } catch (error) {
        outcome = { status: "indeterminate", error: { stage: "executor", message: error instanceof Error ? error.message : String(error) } };
      }
      const status = outcome.status === "applied" ? "applied" : outcome.status === "failed" ? "failed" : "uncertain";
      outcomes[i] = { proposal, status, message: messageOf(outcome) };
      try {
        await record?.after(outcome);
      } catch (error) {
        // The journal row stays "applying": resolving it saves Bench's record again.
        outcomes[i] = { proposal, status: "uncertain", message: `${outcomes[i].message ?? "Applied in Actual"}. Bench's own record of the payment could not be updated (${error instanceof Error ? error.message : String(error)}).` };
        onProgress?.(i + 1, proposals.length);
        break;
      }
      let journaled = true;
      await finishWrite(ctx.debtId, writeId, { status, actualIds: outcome.status === "applied" ? outcome.actualIds : null, ...(outcome.status !== "applied" ? { error: outcome.error } : {}) }).catch(() => { journaled = false; });
      if (!journaled) {
        // The journal row stays "applying", which pauses every later write to this loan until someone resolves it.
        outcomes[i] = { proposal, status, message: `${outcomes[i].message ?? "Applied in Actual"}. The write journal could not be updated, so further writes to this loan stay paused until it is resolved.` };
        onProgress?.(i + 1, proposals.length);
        break;
      }
      timing.step(`write ${i + 1}`);
      onProgress?.(i + 1, proposals.length);
      if (status !== "applied") break;
    }
    let clearingProblem: string | null = null;
    if (clearLater?.length) {
      try {
        await ctx.transport.batchWriteTransactionsForSync!({ updated: clearLater.map((id) => ({ id, cleared: true })), deleted: [] });
        const rows = await ctx.transport.listTransactionsForSync({ accountId: ctx.liabilityAccountId, resolveNames: false });
        const notCleared = clearLater.filter((id) => !rows.some((r) => r.id === id && r.cleared));
        if (notCleared.length) clearingProblem = `${notCleared.length} loan-side row${notCleared.length === 1 ? " was" : "s were"} not marked cleared. Mark ${notCleared.length === 1 ? "it" : "them"} cleared in Actual.`;
      } catch (error) {
        clearingProblem = `The splits were applied, but marking the loan-side rows cleared again did not complete (${error instanceof Error ? error.message : String(error)}). Mark them cleared in Actual.`;
      }
      timing.step("clear");
    }
    timing.end();
    return { outcomes, clearingProblem };
  });
}
