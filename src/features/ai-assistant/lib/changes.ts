import { applyProposals } from "@/features/assets-debt/lib/trackingWrites";
import type { QueryClient } from "@tanstack/react-query";
import { describeRiskyChange, shouldTakeRecoveryPoint, takeRecoveryPoint } from "@/features/backups/lib/safetyPoint";
import { listPlans } from "@/features/cashflow-planning/api";
import { hasUnsavedPlans, useCashflowStore } from "@/features/cashflow-planning/store";
import { creditCardStore } from "@/features/credit-cards/lib/store/store";
import { getTransport } from "@/lib/actual";
import { applyItems, NotBegun } from "@/lib/ai/changes/apply";
import { chosen, type Choice } from "@/lib/ai/changes/entries";
import { createBench } from "@/lib/ai/changes/bench";
import { planChange, planResult, NOT_DONE } from "@/lib/ai/changes/plan";
import { createState } from "@/lib/ai/changes/state";
import { prepareText, PREPARE, PREPARE_TOOL, subjectOfTool } from "@/lib/ai/changes/tools";
import { CHANGE_SUBJECTS, type ChangeItem, type ChangeOutcome, type ChangeProgress, type ChangeRecord } from "@/lib/ai/changes/types";
import type { ToolResult } from "@/lib/ai/tools/definitions";
import type { ToolSource } from "@/lib/ai/tools/source";
import { useBudgetEditsStore } from "@/store/budgetEdits";
import type { ConnectionInstance } from "@/store/connection";
import { selectHasChanges, useStagedStore } from "@/store/staged";
import { aiApi, ASSISTANT_KEYS, changeKey, changesKey, waitingKey } from "../api";

/** Preparing changes for the open budget and carrying them out, in the browser and with the page's own connection. */

export const hasUnsavedChanges = () => { const { edits, holds } = useBudgetEditsStore.getState(); return hasUnsavedPlans() || selectHasChanges(useStagedStore.getState()) || Object.keys(edits).length + Object.keys(holds).length > 0; };

type Answer = { ok: true; result: ToolResult } | { ok: false; error: string };

/** What the model's call to a change tool does: it says how, or prepares the change and keeps it. It writes nothing to the budget. */
export async function prepareChange(connection: ConnectionInstance, queryClient: QueryClient, { tool, input, source, today, earlier = [] }: { tool: string; input: unknown; source: ToolSource; today: string; /** The changes this conversation has already. */ earlier?: readonly string[] }): Promise<Answer> {
  if (tool === PREPARE_TOOL) {
    const asked = PREPARE.input.safeParse(input);
    return asked.success ? { ok: true, result: { title: `How to prepare a change: ${asked.data.subject}`, text: prepareText(asked.data.subject) } } : { ok: false, error: `Give subject: ${CHANGE_SUBJECTS.join(", ")}.` };
  }
  const subject = subjectOfTool(tool);
  if (!subject) return { ok: false, error: `There is no tool called ${tool}` };
  const answer = await planChange({ today, source, state: createState(getTransport(connection), connection), bench: createBench(connection.budgetSyncId) }, subject, input);
  if (!answer.ok) return answer;
  try {
    const { change } = await aiApi.saveChange(connection.budgetSyncId, answer.plan, earlier);
    // One of them may have been replaced by this one.
    for (const id of earlier) void queryClient.invalidateQueries({ queryKey: changeKey(connection.budgetSyncId, id) });
    queryClient.setQueryData(changeKey(connection.budgetSyncId, change.id), { change });
    void queryClient.invalidateQueries({ queryKey: changesKey(connection.budgetSyncId) });
    void queryClient.invalidateQueries({ queryKey: waitingKey(connection.budgetSyncId) });
    return { ok: true, result: { ...planResult(change.plan, "prepared, not applied: the user decides"), hints: [NOT_DONE], change: change.id } };
  } catch (error) {
    return { ok: false, error: `The change could not be kept, so it cannot be applied. ${(error as Error).message}` };
  }
}

/** What the page knows about changes, for the model: it never sees the button being pressed. */
export const knownStates = (queryClient: QueryClient, budget: string, ids: string[]) => ids.flatMap((id) => { const known = queryClient.getQueryData<{ change: ChangeRecord }>(changeKey(budget, id))?.change; return known ? [{ title: known.plan.title, state: known.state }] : []; });

/** A recovery point could not be taken. The user decides whether to go on without one. */
export class NoRecoveryPoint extends Error {}

/** The budget was written, but Bench's server could not be told what came of it. `again` tells it once more and writes nothing. */
export class NotRecorded extends Error { constructor(readonly again: () => Promise<ChangeRecord>) { super("The change was carried out, but Bench could not record what came of it, so it cannot be undone from here yet. Keep this page open and record it again."); } }

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** How long the server may take to keep a line, asked twice. */
const KEEP_MS = 10_000;
/** Tells the server how far a change is, and now and then that it still goes on. The next line waits until this one is kept, and is not begun without. */
function reporter(budget: string, id: string, run: string) {
  // When the server last said that this run is still the one that counts.
  let heard = Date.now();
  const ask = (progress?: ChangeProgress) => Promise.race([aiApi.reportChange(budget, id, run, progress).catch(() => null), wait(KEEP_MS).then(() => null)]);
  const keep = async (progress: ChangeProgress) => { const answer = await ask(progress); if (answer?.kept) heard = Date.now(); return answer?.kept; };
  const report = async (progress: ChangeProgress) => { if (!((await keep(progress)) ?? (await keep(progress)))) throw new Error("This line could not be kept."); };
  // A tab that was asleep may have been given up on meanwhile, and what it did taken back from another one. So it asks before it goes on.
  const mayWrite = async () => {
    if (Date.now() - heard < 2 * 60_000) return false;
    if (!(await ask())?.kept) throw new Error("Bench had given up on this tab, or could not be reached.");
    heard = Date.now();
    return true;
  };
  const alive = setInterval(() => void aiApi.reportChange(budget, id, run).then(({ kept }) => { if (kept) heard = Date.now(); }, () => undefined), 60_000);
  return { report, mayWrite, end: () => clearInterval(alive) };
}

/** Nothing was begun, so the change waits again. When Bench cannot be reached either, that is told to it later, as long as the tab is open. */
async function release(budget: string, id: string, run: string, queryClient: QueryClient) {
  const once = async () => { try { queryClient.setQueryData(changeKey(budget, id), await aiApi.releaseChange(budget, id, run)); void queryClient.invalidateQueries({ queryKey: changesKey(budget) }); return true; } catch { return false; } };
  if (await once()) return;
  void (async () => { for (let left = 360; left > 0; left--) { await wait(5_000); if (await once()) return; } })();
}

const riskOf = (items: readonly ChangeItem[]) => {
  const steps = items.flatMap((i) => i.steps);
  return { itemCount: steps.length, deleteCount: steps.filter((s) => s.do === "delete" || s.do === "deleteEntry").length, mergeCount: steps.filter((s) => s.do === "merge" || s.do === "mergeEntries").length };
};

/** Credit Cards and Cashflow Planning keep what they read in stores of their own, which have to hear of a change made here. */
async function refreshPages(budget: string): Promise<void> {
  if (creditCardStore.getState().status[budget]) await creditCardStore.getState().load(budget, true).catch(() => undefined);
  if (useCashflowStore.getState().budgetSyncId !== budget) return;
  const now = await listPlans(budget).catch(() => null), plans = useCashflowStore.getState();
  // Another budget can have been opened while they were read.
  if (!now || plans.budgetSyncId !== budget) return;
  /** What the user did on the page meanwhile is not thrown away: they choose which of the two to keep, as after a change in another tab. */
  const edited = (id: string) => { const s = plans.sessions[id]; if (!s || s.doc === s.saved) return false; plans.failed(id, "conflict", "The AI Assistant changed this plan while you were editing it."); return true; };
  for (const record of now.plans) if (plans.sessions[record.id]?.revision !== record.revision && !edited(record.id)) plans.adopt(record, false);
  for (const id of plans.order) if (!now.plans.some((p) => p.id === id) && !edited(id)) plans.remove(id);
}

/**
 * Applies a change or takes it back. The server lets only one tab take it up, and what came of it is recorded there. Unsaved edits
 * have to be saved or discarded first: everything is read again afterwards, and they could be about the same things.
 */
export async function carryOut(connection: ConnectionInstance, queryClient: QueryClient, record: ChangeRecord, action: "apply" | "undo", { withoutRecoveryPoint = false, choice, onProgress }: { withoutRecoveryPoint?: boolean; /** What the user takes of it, when that is not all as it was prepared. */ choice?: Choice; onProgress?: (done: number, of: number) => void } = {}): Promise<{ change: ChangeRecord; recoveryPoint: string | null }> {
  const budget = connection.budgetSyncId;
  if (hasUnsavedChanges()) throw new Error("You have unsaved changes in Bench. Save or discard them first.");
  const risk = riskOf(choice ? chosen(record.plan, choice).items : record.plan.items);
  let recoveryPoint: string | null = null;
  if (action === "apply" && !withoutRecoveryPoint && shouldTakeRecoveryPoint(risk)) {
    const outcome = await takeRecoveryPoint(describeRiskyChange(risk), connection);
    if (outcome.status === "failed") throw new NoRecoveryPoint(outcome.message);
    if (outcome.status === "taken" || outcome.status === "reused" || outcome.status === "unavailable") recoveryPoint = outcome.message;
  }
  const { change: taken } = await aiApi.decideChange(budget, record.id, action, choice);
  const items = action === "apply" ? taken.plan.items : taken.outcome?.undo ?? [];
  const run = taken.decidedAt!, { report, mayWrite, end } = reporter(budget, record.id, run);
  const recorded = async (outcome: ChangeOutcome) => {
    const { change } = await aiApi.finishChange(budget, record.id, run, outcome);
    queryClient.setQueryData(changeKey(budget, record.id), { change });
    void queryClient.invalidateQueries({ queryKey: changesKey(budget) });
    return change;
  };
  const leaving = (event: BeforeUnloadEvent) => event.preventDefault();
  window.addEventListener("beforeunload", leaving);
  try {
    const outcome = await applyItems(getTransport(connection), items, { bench: createBench(budget), loanWriter: applyProposals, mayWrite, onProgress: (progress) => { onProgress?.(progress.items.length, items.length); return report(progress); } }).catch(async (error: unknown): Promise<ChangeOutcome> => {
      if (error instanceof NotBegun) { await release(budget, record.id, run, queryClient); throw error; }
      return { items: items.map(() => ({ ok: false, reason: error instanceof Error ? error.message.slice(0, 300) : "The budget could not be reached." })), undo: [], wrote: false, notes: [] };
    });
    end();
    for (const pause of [1_000, 3_000, 0]) {
      try { return { change: await recorded(outcome), recoveryPoint }; } catch { if (pause) await wait(pause); }
    }
    throw new NotRecorded(() => recorded(outcome));
  } finally {
    end();
    window.removeEventListener("beforeunload", leaving);
    if (items.some((i) => i.steps.some((s) => s.do === "bench"))) await refreshPages(budget);
    void queryClient.invalidateQueries({ queryKey: changesKey(budget) });
    void queryClient.invalidateQueries({ queryKey: waitingKey(budget) });
    // Every page reads the budget again. Its own conversations and settings are not part of the budget.
    void queryClient.invalidateQueries({ predicate: ({ queryKey }) => !ASSISTANT_KEYS.includes(queryKey[0]) });
  }
}
