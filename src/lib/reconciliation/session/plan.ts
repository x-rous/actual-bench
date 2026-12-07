/**
 * Staged decisions → the operation list Apply executes (feature spec §38/§39).
 *
 * Pure. Planning never touches Actual, and the plan is a deterministic function
 * of the session, so the review screen and the executor are guaranteed to be
 * looking at the same work.
 */

import { fnv1aHex } from "@/lib/sync/hash";
import type {
  ApplyOperation,
  ApplyPlan,
  CreateOperation,
  DeleteOperation,
  UpdateOperation,
} from "../apply/operations";
import type {
  ActualTransactionSnapshot,
  ReconciliationItem,
  StatementRow,
} from "../types";
import type { StatementFormat } from "../statement/normalize";
import { prospectiveTransaction } from "./prospective";
import { transactionOwners } from "./build";
import {
  canDecideOneTransaction,
  canStageDelete,
  canStageField,
  hasStagedChanges,
  stagedFields,
} from "./staging";

/**
 * How a staged decision becomes a write, as distinct from how rows are matched.
 *
 * The bank's merchant text is **not** configurable: it always becomes Actual's
 * `imported_payee` on a created transaction (RD-072 §2.2). That is provenance —
 * what the bank called this transaction — and it is not in competition with the
 * payee you curate or the note you write. What *is* configurable is which of
 * those two the statement's text should also seed.
 */
export type ApplyConfig = {
  /**
   * Where a created transaction's Payee comes from.
   *
   * `imported-payee` resolves the bank's merchant text into an Actual payee,
   * which is what a merchant name is for. `leave-unset` suits a curated payee
   * list the bank's raw text should not be added to — Actual's rules run on
   * create and can set the payee themselves, and the raw text is still recorded
   * as the imported payee either way.
   */
  payeeStrategy: "imported-payee" | "leave-unset";
  /**
   * What a created transaction's notes are built from.
   *
   * Two independent switches rather than one three-way choice, because they
   * answer different questions and the combinations are all meaningful: memo
   * alone, payee alone, both, or neither. The predecessor could express only
   * the first and the last — and its middle option was labelled as additive
   * while behaving as a fallback (`memo ?? payee`), so on a row carrying both
   * it silently did nothing (F-127).
   *
   * Additive is not a capability loss: on a row with no memo, both-on already
   * yields the payee alone, which is what the old fallback produced.
   */
  notesFromMemo: boolean;
  notesIncludePayee: boolean;
  /**
   * Which transactions to mark cleared.
   *
   * Confirming that a transaction appeared on the statement is what a
   * reconciliation is for, so this is a real option rather than a detail. But
   * `reconciled` turns matched rows that needed no write into writes, which the
   * change count has to reflect honestly — hence a deliberate choice rather than
   * a default.
   */
  clearedTarget: "none" | "created" | "reconciled";
  /**
   * Attach the bank's merchant text to matched *existing* transactions.
   *
   * Mirrors what Actual's own import does on a match: keep the user's payee,
   * notes and category, and refresh `imported_payee` from the bank. It makes a
   * transaction more informative without undoing anything — but it is still a
   * write, so it is counted and shown separately from the changes the user
   * staged (RD-072 §2.4).
   */
  enrichImportedPayee: boolean;
};

export const DEFAULT_APPLY_CONFIG: ApplyConfig = {
  payeeStrategy: "imported-payee",
  notesFromMemo: true,
  notesIncludePayee: false,
  // Reconciling a statement confirms its transactions, so they are marked cleared unless the user picks otherwise
  // (GitHub #507). A session that saved its own choice keeps it.
  clearedTarget: "reconciled",
  enrichImportedPayee: true,
};

export type PlanInput = {
  sessionId: string;
  budgetSyncId: string;
  accountId: string;
  items: ReconciliationItem[];
  statementRows: Map<string, StatementRow>;
  transactions: Map<string, ActualTransactionSnapshot>;
  applyConfig?: ApplyConfig;
  /** Null on a session recorded before the format was stored. */
  statementFormat?: StatementFormat | null;
  /**
   * Operation ids an earlier run already wrote, from the session's own record.
   *
   * A reconciliation does not become un-applied because its decisions are still
   * on screen: without this the same staged changes are replanned every time,
   * and an applied session goes on offering to apply itself.
   */
  appliedOperationIds?: ReadonlySet<string>;
};

/**
 * The durable marker written to a created transaction (RD-071 D14).
 *
 * Derived from stable route identity plus the statement row's own fingerprint,
 * so the same row in the same session always produces the same marker no matter
 * how many times Apply is retried. Deliberately *not* derived from anything
 * random, local, or display-shaped — the same rule Cross Budget Sync follows.
 */
/**
 * Read a stored `applyConfig` into the current shape.
 *
 * The notes source used to be one three-way `notesStrategy`; it is now two
 * independent switches (F-127). Sessions and profiles saved before that carry
 * the old field, so the translation lives here rather than in a data migration:
 * both storage sites read through this, and a config that predates either shape
 * simply gets the defaults.
 *
 * `imported-payee` becomes both switches on, which **changes what it produces**
 * on a row carrying a memo and a payee: previously the memo alone, now both.
 * That is the bug the new model fixes rather than an accident of migration, and
 * it was an accepted breaking change.
 */
export function normalizeApplyConfig(stored: unknown): ApplyConfig {
  if (typeof stored !== "object" || stored === null) return DEFAULT_APPLY_CONFIG;
  const raw = stored as Record<string, unknown>;

  const legacy = raw.notesStrategy;
  const notes =
    legacy === "bank-notes"
      ? { notesFromMemo: true, notesIncludePayee: false }
      : legacy === "imported-payee"
        ? { notesFromMemo: true, notesIncludePayee: true }
        : legacy === "leave-unset"
          ? { notesFromMemo: false, notesIncludePayee: false }
          : {
              notesFromMemo:
                typeof raw.notesFromMemo === "boolean"
                  ? raw.notesFromMemo
                  : DEFAULT_APPLY_CONFIG.notesFromMemo,
              notesIncludePayee:
                typeof raw.notesIncludePayee === "boolean"
                  ? raw.notesIncludePayee
                  : DEFAULT_APPLY_CONFIG.notesIncludePayee,
            };

  return {
    payeeStrategy:
      raw.payeeStrategy === "leave-unset" || raw.payeeStrategy === "imported-payee"
        ? raw.payeeStrategy
        : DEFAULT_APPLY_CONFIG.payeeStrategy,
    ...notes,
    clearedTarget:
      raw.clearedTarget === "none" ||
      raw.clearedTarget === "created" ||
      raw.clearedTarget === "reconciled"
        ? raw.clearedTarget
        : DEFAULT_APPLY_CONFIG.clearedTarget,
    enrichImportedPayee:
      typeof raw.enrichImportedPayee === "boolean"
        ? raw.enrichImportedPayee
        : DEFAULT_APPLY_CONFIG.enrichImportedPayee,
  };
}

/**
 * The settings a session applies with. One that never saved its own and had already started applying before the
 * default became "reconciled" (#507) keeps the default it started with, "none": otherwise its recovery and retry
 * would plan differently from the writes already made. A session that has not applied anything takes today's
 * default. (An Apply now saves the settings it uses when it starts, so only older sessions reach the fallback.)
 */
export function sessionApplyConfig(session: { applyConfig: unknown; status: string; applyResults?: unknown }): ApplyConfig {
  const startedApplying =
    session.status === "applying" ||
    session.status === "partial" ||
    (Array.isArray(session.applyResults) &&
      // A write recovery confirmed is recorded as skipped, so it counts as one too.
      session.applyResults.some((entry) => {
        const status = (entry as { status?: unknown } | null)?.status;
        return status === "applied" || status === "skipped";
      }));
  if (session.applyConfig == null && startedApplying) return { ...DEFAULT_APPLY_CONFIG, clearedTarget: "none" };
  return normalizeApplyConfig(session.applyConfig);
}

export function createMarker(input: {
  budgetSyncId: string;
  accountId: string;
  sessionId: string;
  fingerprint: string;
}): string {
  // Two 32-bit FNV-1a digests over the identity and its reverse: 64 bits, so a
  // marker colliding with another create's across an account's whole history
  // is no longer a realistic way to skip a statement row as "already created".
  const identity = markerIdentity(input);
  return `recon2:${fnv1aHex(identity)}${fnv1aHex(`${[...identity].reverse().join("")}|2`)}`;
}

/** The marker sessions wrote before `createMarker` widened it. Looked for, never written. */
export function createLegacyMarker(input: {
  budgetSyncId: string;
  accountId: string;
  sessionId: string;
  fingerprint: string;
}): string {
  return `recon:${fnv1aHex(markerIdentity(input))}`;
}

function markerIdentity(input: {
  budgetSyncId: string;
  accountId: string;
  sessionId: string;
  fingerprint: string;
}): string {
  return `${input.budgetSyncId}|${input.accountId}|${input.sessionId}|${input.fingerprint}`;
}

/**
 * A decision whose subject the session can no longer resolve.
 *
 * Planning used to `break` out of these branches, producing no operation *and*
 * no report: the item was not counted as unresolved and not blocked, so Review
 * stated a change count that silently excluded it and Apply wrote nothing. A
 * decision that cannot be carried out is a thing the user has to be told, not a
 * thing to leave out of the arithmetic (F-151e).
 */
const MISSING_TRANSACTION =
  "This transaction is no longer in the session. It may have been deleted in Actual - re-run the match to see the account as it stands now.";
const DELETE_ON_STATEMENT =
  "This transaction is on the statement, so it is not deleted. If the pairing is wrong, mark it \"Not the same transaction\" first, then delete the transaction on its own row.";
const MISSING_STATEMENT_ROW =
  "This statement row is no longer in the session, so there is nothing to create from.";

export function buildApplyPlan(input: PlanInput): ApplyPlan {
  const applyConfig = input.applyConfig ?? DEFAULT_APPLY_CONFIG;
  const operations: ApplyOperation[] = [];
  const blocked: { itemId: string; reason: string }[] = [];
  let noWriteMatches = 0;
  let alreadyApplied = 0;
  let unresolved = 0;
  const unreconciledDifferences: { itemId: string; difference: number }[] = [];
  const owners = transactionOwners(input.items);

  for (const item of input.items) {
    if (["create", "update", "delete"].some((kind) => input.appliedOperationIds?.has(operationId(kind, item.id)))) {
      alreadyApplied += 1;
      continue;
    }
    if (["matched", "correct-amount", "delete"].includes(item.disposition) &&
        item.actualTransactionIds.some((id) => (owners.get(id)?.size ?? 0) > 1)) {
      blocked.push({ itemId: item.id, reason: "Another decided row uses this Actual transaction. Review the pairing before applying." });
      continue;
    }
    switch (item.disposition) {
      case "create": {
        const row = input.statementRows.get(item.statementRowIds[0] ?? "");
        if (!row) {
          blocked.push({ itemId: item.id, reason: MISSING_STATEMENT_ROW });
          break;
        }
        operations.push(createOperationFor(item, row, input));
        break;
      }

      // An amount correction resolves a review item: the transaction is the
      // right one, its amount is simply wrong. It stays an update in place, so
      // the id, notes, payee, category and any schedule or transfer link
      // survive — nothing the user wrote is destroyed to fix a number.
      case "correct-amount":
      case "matched": {
        // Which transaction, before anything about it. `actualTransactionIds[0]`
        // on a contested row is the matcher's ranking, not the user's choice,
        // and writing to it is the one thing no other guard here would catch.
        const contested = canDecideOneTransaction(item);
        if (!contested.allowed) {
          blocked.push({ itemId: item.id, reason: contested.reason });
          break;
        }

        const transaction = input.transactions.get(item.actualTransactionIds[0] ?? "");
        if (!transaction) {
          blocked.push({ itemId: item.id, reason: MISSING_TRANSACTION });
          break;
        }

        const enrichment = enrichmentFor(item, transaction, input, applyConfig);

        /*
         * A pairing accepted while the figures still disagree.
         *
         * Only reachable where the correction was refused - accepting a match
         * otherwise carries the statement's amount across - so this is the
         * residue Apply cannot fix: reconciled rows, split parents, transfer
         * legs. Reported rather than absorbed into "No change needed", because
         * after Apply the account still disagrees with the bank by this much
         * and the last screen before writing should say so.
         */
        if (item.disposition === "matched") {
          const row = input.statementRows.get(item.statementRowIds[0] ?? "");
          const staged = item.stagedChanges?.amount?.staged;
          const effective = staged ?? transaction.amount;
          if (row && row.amount !== effective) {
            unreconciledDifferences.push({
              itemId: item.id,
              difference: row.amount - effective,
            });
          }
        }

        if (!hasStagedChanges(item.stagedChanges)) {
          if (item.disposition === "correct-amount") break;

          // Marking a matched transaction cleared is a change worth making even
          // when no field differs — but only where it would actually change
          // something. A row already cleared, or already reconciled in Actual,
          // needs no write, and pretending otherwise would inflate the count the
          // user is about to approve.
          const markCleared =
            applyConfig.clearedTarget === "reconciled" &&
            !transaction.cleared &&
            !item.guards.protectedReconciled;

          if (markCleared || enrichment !== null) {
            operations.push({
              ...updateOperationFor(item, transaction),
              ...(markCleared ? { cleared: true } : {}),
              ...(enrichment !== null ? { importedPayee: enrichment } : {}),
            });
            break;
          }

          // Reconciled, but nothing to write. Counting this as a change is how
          // an Apply button ends up offering to make 248 changes when 12 were
          // meant (feature spec §39).
          noWriteMatches += 1;
          break;
        }

        // Defence in depth: staging already refuses these, but the plan is the
        // last point before a write and must not rely on the UI having behaved.
        const refused = stagedFields(item.stagedChanges).find(
          (field) => !canStageField(item, field).allowed
        );
        if (refused) {
          const verdict = canStageField(item, refused);
          blocked.push({
            itemId: item.id,
            reason: verdict.allowed ? "Blocked" : verdict.reason,
          });
          break;
        }

        operations.push({
          ...updateOperationFor(item, transaction),
          ...(applyConfig.clearedTarget === "reconciled" && !transaction.cleared
            ? { cleared: true }
            : {}),
          ...(enrichment !== null ? { importedPayee: enrichment } : {}),
        });
        break;
      }

      case "delete": {
        // A decision saved before delete was limited to Actual-only rows can
        // still name a statement row. Deleting its transaction would remove one
        // the bank lists, so it is held back rather than carried out.
        const undecided = canDecideOneTransaction(item);
        if (!undecided.allowed) {
          blocked.push({ itemId: item.id, reason: undecided.reason });
          break;
        }
        if (item.statementRowIds.length > 0) {
          blocked.push({ itemId: item.id, reason: DELETE_ON_STATEMENT });
          break;
        }
        const transaction = input.transactions.get(item.actualTransactionIds[0] ?? "");
        if (!transaction) {
          blocked.push({ itemId: item.id, reason: MISSING_TRANSACTION });
          break;
        }

        const verdict = canStageDelete(item);
        if (!verdict.allowed) {
          blocked.push({ itemId: item.id, reason: verdict.reason });
          break;
        }

        operations.push(deleteOperationFor(item, transaction));
        break;
      }

      case "keep":
      case "ignored":
        // Explicitly resolved with no write. Not a gap, not a change.
        noWriteMatches += 1;
        break;

      default:
        unresolved += 1;
    }
  }

  return {
    operations,
    alreadyApplied,
    noWriteMatches,
    unreconciledDifferences,
    unresolved,
    blocked,
  };
}

function operationId(kind: string, itemId: string): string {
  // Stable across replans so a retry addresses the same operation.
  return `${kind}:${itemId}`;
}

function createOperationFor(
  item: ReconciliationItem,
  row: StatementRow,
  input: PlanInput
): CreateOperation {
  const patch = item.stagedChanges;
  const config = input.applyConfig ?? DEFAULT_APPLY_CONFIG;
  const statementFormat = input.statementFormat ?? null;
  const importedPayee = row.importedPayee.trim() || null;
  const markerInput = {
    budgetSyncId: input.budgetSyncId,
    accountId: input.accountId,
    sessionId: input.sessionId,
    fingerprint: row.fingerprint,
  };
  return {
    id: operationId("create", item.id),
    kind: "create",
    itemId: item.id,
    statementRowId: row.id,
    accountId: input.accountId,
    // The statement is authoritative for the posted date and amount, but a
    // staged date wins because the user set it deliberately.
    date: patch?.date?.staged ?? row.postedDate,
    amount: row.amount,
    payeeId: patch?.payeeId?.staged ?? null,
    // Bank provenance. Derived from the statement alone, never from the payee
    // or notes strategy: whatever the user does with the text, this is what the
    // bank called the transaction (RD-072 §2.2).
    importedPayee,
    // The payee candidate. A staged payee id always wins; leaving this null
    // hands the decision to Actual's rules, which run on create.
    payeeName:
      patch?.payeeId || config.payeeStrategy !== "imported-payee"
        ? null
        : importedPayee,
    // Left unset so Actual's rules decide it on the way in, which is where
    // categorising belongs.
    categoryId: null,
    // Shared with the transformation engine, so a rule that adds a tag to a new
    // transaction and the write that creates it agree on what its note is.
    notes: prospectiveTransaction({
      item,
      statementRow: row,
      transaction: undefined,
      applyConfig: config,
      statementFormat,
    }).notes,
    cleared: config.clearedTarget !== "none",
    marker: createMarker(markerInput),
    legacyMarker: createLegacyMarker(markerInput),
  };
}

/**
 * The bank text to attach to a matched existing transaction, or null for none.
 *
 * Null in every case where the write would achieve nothing or would not be
 * ours to make: the setting is off, the statement has no merchant text, Actual
 * already holds exactly that text, or the row is reconciled in Actual — which
 * Actual's own importer skips too, and which this feature has protected from
 * the start.
 */
function enrichmentFor(
  item: ReconciliationItem,
  transaction: ActualTransactionSnapshot,
  input: PlanInput,
  config: ApplyConfig
): string | null {
  if (!config.enrichImportedPayee) return null;
  if (item.guards.protectedReconciled) return null;

  const row = input.statementRows.get(item.statementRowIds[0] ?? "");
  const importedPayee = row?.importedPayee.trim();
  if (!importedPayee) return null;
  if ((transaction.importedPayee ?? "").trim() === importedPayee) return null;

  return importedPayee;
}

function updateOperationFor(
  item: ReconciliationItem,
  transaction: ActualTransactionSnapshot
): UpdateOperation {
  return {
    id: operationId("update", item.id),
    kind: "update",
    itemId: item.id,
    transactionId: transaction.id,
    accountId: transaction.accountId,
    date: transaction.date,
    amount: transaction.amount,
    patch: item.stagedChanges ?? {},
  };
}

function deleteOperationFor(
  item: ReconciliationItem,
  transaction: ActualTransactionSnapshot
): DeleteOperation {
  return {
    id: operationId("delete", item.id),
    kind: "delete",
    itemId: item.id,
    transactionId: transaction.id,
    accountId: transaction.accountId,
    date: transaction.date,
    amount: transaction.amount,
  };
}
