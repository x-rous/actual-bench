import { randomUUID } from "node:crypto";
import type { Decision } from "@/lib/transactions/findings";
import { decisionRequest, historyRequest, MAX_HISTORY, MAX_VIEWS, undoStepRequest, viewDefinition, viewRequest, type HistoryRecord, type SavedView, type ViewDefinition } from "@/lib/transactions/views";
import { AppDbConflictError, AppDbValidationError } from "./errors";
import type { SqliteDatabase } from "./types";

/** What the Transactions page keeps about a budget. The entries themselves are only ever in Actual. */

const requireBudget = (id: string) => { const budget = id.trim(); if (!budget) throw new AppDbValidationError("budgetSyncId is required"); return budget; };
function read<T>(schema: { safeParse: (value: unknown) => { success: true; data: T } | { success: false } }, value: unknown, what: string): T {
  const parsed = schema.safeParse(value);
  if (!parsed.success) throw new AppDbValidationError(`${what} is not valid`);
  return parsed.data;
}

type ViewRow = { id: string; name: string; pinned: number; definition: string };
/** One this version cannot read is left out, and stays kept for the version that can. */
function toView(row: ViewRow): SavedView[] {
  try { const parsed = viewDefinition.safeParse(JSON.parse(row.definition)); return parsed.success ? [{ id: row.id, name: row.name, pinned: row.pinned === 1, definition: parsed.data as ViewDefinition }] : []; } catch { return []; }
}
export const listTransactionViews = (db: SqliteDatabase, budgetSyncId: string): SavedView[] => db.prepare("SELECT id, name, pinned, definition FROM transaction_views WHERE budget_sync_id = ? ORDER BY name COLLATE NOCASE, id").all<ViewRow>(budgetSyncId).flatMap(toView);

/** Saves a view, a new one without an id. Two of one name are refused, so none is overwritten unseen. */
export function saveTransactionView(db: SqliteDatabase, budgetSyncId: string, id: string | null, request: unknown): { id: string; views: SavedView[] } {
  const budget = requireBudget(budgetSyncId), { name, pinned, definition } = read(viewRequest, request, "The view"), at = new Date().toISOString();
  return db.transaction(() => {
    const others = db.prepare("SELECT id, name FROM transaction_views WHERE budget_sync_id = ?").all<{ id: string; name: string }>(budget);
    if (others.some((v) => v.id !== id && v.name.toLowerCase() === name.toLowerCase())) throw new AppDbValidationError(`There is a view called "${name}" already.`);
    if (id && !others.some((v) => v.id === id)) throw new AppDbConflictError("This view was deleted.");
    if (!id && others.length >= MAX_VIEWS) throw new AppDbValidationError(`A budget can have ${MAX_VIEWS} views. Delete one first.`);
    const key = id ?? randomUUID(), text = JSON.stringify(definition);
    if (id) db.prepare("UPDATE transaction_views SET name = ?, pinned = ?, definition = ?, updated_at = ? WHERE budget_sync_id = ? AND id = ?").run(name, pinned ? 1 : 0, text, at, budget, id);
    else db.prepare("INSERT INTO transaction_views (id, budget_sync_id, name, pinned, definition, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)").run(key, budget, name, pinned ? 1 : 0, text, at, at);
    return { id: key, views: listTransactionViews(db, budget) };
  })();
}
export function deleteTransactionView(db: SqliteDatabase, budgetSyncId: string, id: string): SavedView[] {
  const budget = requireBudget(budgetSyncId);
  db.prepare("DELETE FROM transaction_views WHERE budget_sync_id = ? AND id = ?").run(budget, id);
  return listTransactionViews(db, budget);
}

export const listTransactionDecisions = (db: SqliteDatabase, budgetSyncId: string): Decision[] =>
  db.prepare("SELECT finding_key AS key, state, fingerprint, until FROM transaction_decisions WHERE budget_sync_id = ?").all<Decision>(budgetSyncId);
export function decideTransactionFinding(db: SqliteDatabase, budgetSyncId: string, request: unknown): Decision[] {
  const budget = requireBudget(budgetSyncId), d = read(decisionRequest, request, "The decision");
  db.prepare("INSERT INTO transaction_decisions (budget_sync_id, finding_key, state, fingerprint, until, decided_at) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT (budget_sync_id, finding_key) DO UPDATE SET state = excluded.state, fingerprint = excluded.fingerprint, until = excluded.until, decided_at = excluded.decided_at")
    .run(budget, d.key, d.state, d.fingerprint, d.until, new Date().toISOString());
  return listTransactionDecisions(db, budget);
}
/** Opens a finding again, or all of them. */
export function reopenTransactionFindings(db: SqliteDatabase, budgetSyncId: string, key: string | null): Decision[] {
  const budget = requireBudget(budgetSyncId);
  if (key) db.prepare("DELETE FROM transaction_decisions WHERE budget_sync_id = ? AND finding_key = ?").run(budget, key); else db.prepare("DELETE FROM transaction_decisions WHERE budget_sync_id = ?").run(budget);
  return listTransactionDecisions(db, budget);
}

type HistoryRow = { id: string; created_at: string; title: string; body: string; undone_at: string | null };
const toRecord = (row: HistoryRow): HistoryRecord[] => { try { const { lines, undo } = JSON.parse(row.body) as Pick<HistoryRecord, "lines" | "undo">; return [{ id: row.id, at: row.created_at, title: row.title, lines, undo, undoneAt: row.undone_at }]; } catch { return []; } };
/** The latest changes made from the page, or those that touched one entry. */
export function listTransactionHistory(db: SqliteDatabase, budgetSyncId: string, entryId: string | null, limit = 50): HistoryRecord[] {
  const rows = entryId
    ? db.prepare("SELECT id, created_at, title, body, undone_at FROM transaction_history WHERE budget_sync_id = ? AND EXISTS (SELECT 1 FROM json_each(entry_ids) WHERE value = ?) ORDER BY created_at DESC, id LIMIT ?").all<HistoryRow>(budgetSyncId, entryId, limit)
    : db.prepare("SELECT id, created_at, title, body, undone_at FROM transaction_history WHERE budget_sync_id = ? ORDER BY created_at DESC, id LIMIT ?").all<HistoryRow>(budgetSyncId, limit);
  return rows.flatMap(toRecord);
}
/** How many there are to undo or look at. */
export const countTransactionHistory = (db: SqliteDatabase, budgetSyncId: string): number => db.prepare("SELECT COUNT(*) AS n FROM transaction_history WHERE budget_sync_id = ?").get<{ n: number }>(budgetSyncId)!.n;
export function addTransactionHistory(db: SqliteDatabase, budgetSyncId: string, request: unknown): HistoryRecord {
  const budget = requireBudget(budgetSyncId), { title, lines, undo, entryIds } = read(historyRequest, request, "The change"), id = randomUUID(), at = new Date().toISOString();
  return db.transaction(() => {
    db.prepare("INSERT INTO transaction_history (id, budget_sync_id, created_at, title, entry_ids, body) VALUES (?, ?, ?, ?, ?, ?)").run(id, budget, at, title, JSON.stringify(entryIds), JSON.stringify({ lines, undo }));
    db.prepare("DELETE FROM transaction_history WHERE budget_sync_id = ? AND id NOT IN (SELECT id FROM transaction_history WHERE budget_sync_id = ? ORDER BY created_at DESC, id LIMIT ?)").run(budget, budget, MAX_HISTORY);
    return { id, at, title, lines: lines as HistoryRecord["lines"], undo: undo as unknown as HistoryRecord["undo"], undoneAt: null };
  })();
}
export function readTransactionHistory(db: SqliteDatabase, budgetSyncId: string, id: string): HistoryRecord {
  const row = db.prepare("SELECT id, created_at, title, body, undone_at FROM transaction_history WHERE budget_sync_id = ? AND id = ?").get<HistoryRow>(requireBudget(budgetSyncId), id), [record] = row ? toRecord(row) : [];
  if (!record) throw new AppDbConflictError("This change is not in the list any more.");
  return record;
}
/**
 * Claims one step of the way back just before it is written, lets go of it when nothing was written, or says that it is done. Only the
 * window that claimed a step can go on with it, so two of them never add a deleted entry twice. The change counts as undone when every step is done.
 */
export function markTransactionUndoStep(db: SqliteDatabase, budgetSyncId: string, id: string, request: unknown): HistoryRecord {
  const { at, what, token } = read(undoStepRequest, request, "The step");
  return db.transaction(() => {
    const record = readTransactionHistory(db, budgetSyncId, id), step = record.undo[at];
    if (!step) throw new AppDbValidationError("The step is not valid");
    if (step.done) { if (what === "claim") throw new AppDbConflictError("this was taken back already."); return record; }
    if (step.claim ? step.claim !== token : what === "done") throw new AppDbConflictError("this was begun in another window.");
    if (what === "claim") step.claim = token; else delete step.claim;
    if (what === "done") step.done = true;
    const undoneAt = record.undo.every((u) => u.done) ? new Date().toISOString() : null;
    db.prepare("UPDATE transaction_history SET body = ?, undone_at = ? WHERE budget_sync_id = ? AND id = ?").run(JSON.stringify({ lines: record.lines, undo: record.undo }), undoneAt, budgetSyncId.trim(), id);
    return { ...record, undoneAt };
  })();
}
export function clearTransactionHistory(db: SqliteDatabase, budgetSyncId: string): void { db.prepare("DELETE FROM transaction_history WHERE budget_sync_id = ?").run(requireBudget(budgetSyncId)); }
