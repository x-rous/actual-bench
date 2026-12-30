import { createHash } from "node:crypto";
import { z } from "zod";
import { CHANGE_STATES, isReversible, MAX_ITEMS, UNDO_FROM, type ChangeOutcome, type ChangePlan, type ChangeProgress, type ChangeRecord, type ChangeState } from "@/lib/ai/changes/types";
import { chosen, NotPossible, replaces, sharedNote, whole, type Choice } from "@/lib/ai/changes/entries";
import { generateId } from "@/lib/uuid";
import { AppDbValidationError } from "./errors";
import type { SqliteDatabase } from "./types";

/**
 * Changes an AI prepared for a budget: what waits for a yes, and afterwards the record of what was done and by whose request. The
 * state only moves forward through `claim`, so one change is never carried out twice, whichever tab or app asks.
 *
 * Whoever carries one out reports how far it is. When nothing is heard any more, what is known until then becomes the outcome, with its
 * way back; a report that still comes later replaces it.
 */

type Row = { id: string; budget_sync_id: string; client_id: string | null; app: string | null; state: string; plan: string; outcome: string | null; created_at: string; decided_at: string | null };

export const CHANGE_MAX_BYTES = 2_000_000;
/** Kept for the assistant, and for each app: an app that suggests a lot takes no way back from anybody else. */
const MAX_PER_BUDGET = 500;
/** An app that keeps on suggesting must not bury the rest. */
const MAX_WAITING_PER_APP = 25;

const item = z.object({ what: z.string().max(1000), now: z.string().max(5000).nullable(), next: z.string().max(5000).nullable(), note: z.string().max(500).optional(), steps: z.array(z.looseObject({ do: z.string().max(20) })).min(1).max(50) });
const planInput = z.object({ title: z.string().trim().min(1).max(500), items: z.array(item).min(1).max(MAX_ITEMS), warnings: z.array(z.string().max(1000)).max(50), statement: z.literal(true).optional() });
/** One line can take several steps, and each has a way back of its own. */
const MAX_UNDO = MAX_ITEMS * 50;
const progressInput = z.object({ items: z.array(z.union([z.object({ ok: z.literal(true) }), z.object({ ok: z.literal(false), reason: z.string().max(1000) })])).max(MAX_UNDO), undo: z.array(item).max(MAX_UNDO), unsent: z.boolean().optional() });
const outcomeInput = progressInput.omit({ unsent: true }).extend({ wrote: z.boolean(), notes: z.array(z.string().max(1000)).max(50) });

type Action = "apply" | "undo";
/** What is kept in `outcome`. `running` while it is carried out; `lost` once that ended without word, with what was there before it. */
type Kept = ChangeOutcome & { running?: ChangeProgress & { at: string }; /** The last sign of life; also before the first progress. */ alive?: string; lost?: { action: Action; before: ChangeOutcome | null } };
const NOTHING: ChangeOutcome = { items: [], undo: [], wrote: false, notes: [] };
const keptOf = (row: Row): Kept | null => (row.outcome ? (JSON.parse(row.outcome) as Kept) : null);
/** Without what only the bookkeeping needs. */
const plainOutcome = (kept: Kept | null): ChangeOutcome | null => (kept?.items.length || kept?.undo.length ? { items: kept.items, undo: kept.undo, wrote: kept.wrote, notes: kept.notes } : null);

const toRecord = (row: Row): ChangeRecord => ({
  id: row.id, budgetSyncId: row.budget_sync_id, app: row.app, state: (CHANGE_STATES as readonly string[]).includes(row.state) ? (row.state as ChangeState) : "failed",
  plan: JSON.parse(row.plan) as ChangePlan, outcome: plainOutcome(keptOf(row)), createdAt: row.created_at, decidedAt: row.decided_at,
});

const requireBudget = (value: string): string => { const id = value.trim(); if (!id || id.length > 200) throw new AppDbValidationError("budgetSyncId is required"); return id; };

export const CHANGES_AT_ONCE = 100;
/** The newest first, and what still waits before everything else. As many as are kept can be asked for, whoever prepared them. */
export function listAiChanges(db: SqliteDatabase, budgetSyncId: string, limit = CHANGES_AT_ONCE): ChangeRecord[] {
  settleLost(db);
  return db.prepare("SELECT * FROM ai_changes WHERE budget_sync_id = ? ORDER BY state = 'waiting' DESC, created_at DESC, id LIMIT ?").all<Row>(requireBudget(budgetSyncId), Math.max(Math.trunc(limit) || CHANGES_AT_ONCE, 1)).map(toRecord);
}

const rowOf = (db: SqliteDatabase, budgetSyncId: string, id: string) => db.prepare("SELECT * FROM ai_changes WHERE budget_sync_id = ? AND id = ?").get<Row>(requireBudget(budgetSyncId), id);

export function getAiChange(db: SqliteDatabase, budgetSyncId: string, id: string): ChangeRecord | null {
  settleLost(db);
  const row = rowOf(db, budgetSyncId, id);
  return row ? toRecord(row) : null;
}

/** A change this app prepared itself: an app sees and touches no others. */
export function getAppChange(db: SqliteDatabase, clientId: string, id: string): ChangeRecord | null {
  settleLost(db);
  const row = db.prepare("SELECT * FROM ai_changes WHERE id = ? AND client_id = ?").get<Row>(id, clientId);
  return row ? toRecord(row) : null;
}

/** The latest changes this app prepared for its budget, the newest first. */
export function listAppChanges(db: SqliteDatabase, clientId: string, limit: number): ChangeRecord[] {
  settleLost(db);
  return db.prepare("SELECT * FROM ai_changes WHERE client_id = ? ORDER BY created_at DESC, id LIMIT ?").all<Row>(clientId, limit).map(toRecord);
}

/** How many changes wait for an answer, whoever prepared them. */
export function countPendingChanges(db: SqliteDatabase, budgetSyncId: string): number {
  settleLost(db);
  return db.prepare("SELECT COUNT(*) AS n FROM ai_changes WHERE budget_sync_id = ? AND state = 'waiting'").get<{ n: number }>(requireBudget(budgetSyncId))?.n ?? 0;
}

/** How many of an app's suggestions wait for an answer. */
export function countWaitingChanges(db: SqliteDatabase, budgetSyncId: string): number {
  settleLost(db);
  return db.prepare("SELECT COUNT(*) AS n FROM ai_changes WHERE budget_sync_id = ? AND state = 'waiting' AND client_id IS NOT NULL").get<{ n: number }>(requireBudget(budgetSyncId))?.n ?? 0;
}

/** `earlier`: the changes prepared before in the same conversation. One that this is another version of can no longer be applied. */
export function saveAiChange(db: SqliteDatabase, budgetSyncId: string, plan: unknown, client: { id: string; label: string } | null, earlier: readonly string[] = []): ChangeRecord {
  const budget = requireBudget(budgetSyncId), parsed = planInput.safeParse(plan);
  if (!parsed.success) throw new AppDbValidationError("The change is not valid");
  const given = parsed.data as unknown as ChangePlan, before = earlier.length ? earlier.flatMap((id) => { const c = getAiChange(db, budget, id); return c && c.app === null ? [c] : []; }) : [];
  const over = before.filter((c) => c.state === "waiting" && replaces(given, c.plan)).map((c) => c.id), shared = before.flatMap((c) => (over.includes(c.id) ? [] : sharedNote(given, c) ?? []));
  const json = JSON.stringify({ ...given, warnings: [...shared.map((n) => n.slice(0, 1000)), ...given.warnings].slice(0, 50) });
  if (Buffer.byteLength(json) > CHANGE_MAX_BYTES) throw new AppDbValidationError("This change is too large. Prepare it in parts.");
  if (client && (db.prepare("SELECT COUNT(*) AS n FROM ai_changes WHERE client_id = ? AND state = 'waiting'").get<{ n: number }>(client.id)?.n ?? 0) >= MAX_WAITING_PER_APP) {
    throw new AppDbValidationError(`${MAX_WAITING_PER_APP} changes from this app are waiting already. Ask the user to apply or decline them in Bench first.`);
  }
  const id = generateId();
  db.transaction(() => {
    db.prepare("INSERT INTO ai_changes (id, budget_sync_id, client_id, app, state, plan, created_at) VALUES (?, ?, ?, ?, 'waiting', ?, ?)").run(id, budget, client?.id ?? null, client?.label ?? null, json, new Date().toISOString());
    for (const old of over) db.prepare("UPDATE ai_changes SET state = 'replaced', decided_at = ? WHERE budget_sync_id = ? AND id = ? AND state = 'waiting'").run(new Date().toISOString(), budget, old);
    // What is being carried out stays, however old: its outcome is still to come.
    db.prepare("DELETE FROM ai_changes WHERE budget_sync_id = ? AND client_id IS ? AND state NOT IN ('applying', 'undoing') AND id NOT IN (SELECT id FROM ai_changes WHERE budget_sync_id = ? AND client_id IS ? ORDER BY created_at DESC, id LIMIT ?)").run(budget, client?.id ?? null, budget, client?.id ?? null, MAX_PER_BUDGET);
  })();
  return getAiChange(db, budget, id)!;
}

const FROM: Record<"apply" | "undo" | "decline", { from: readonly string[]; to: ChangeState }> = { apply: { from: ["waiting"], to: "applying" }, decline: { from: ["waiting"], to: "declined" }, undo: { from: UNDO_FROM, to: "undoing" } };

/** What undoing a change would write, as one short text. A late report can add to it without changing the state. */
export const undoMark = ({ outcome }: Pick<ChangeRecord, "outcome">): string => createHash("sha256").update(JSON.stringify(outcome?.undo ?? [])).digest("base64url");

/** Takes a change up, for whoever is first. Null when it is not there; an error when it is past that point. `mark`: only when undoing it still writes what somebody said yes to. */
export function claimAiChange(db: SqliteDatabase, budgetSyncId: string, id: string, action: keyof typeof FROM, mark?: string, /** What the user takes of it. */ choice?: Choice): ChangeRecord | null {
  const budget = requireBudget(budgetSyncId), { from, to } = FROM[action];
  const row = mark === undefined ? undefined : rowOf(db, budget, id), meanwhile = "What this would undo has changed meanwhile, so nothing was undone. Look at it and try again.";
  const asked = action === "apply" && choice ? rowOf(db, budget, id) : undefined;
  let taking: string | null = null;
  if (asked?.state === "waiting") try { taking = JSON.stringify(chosen(toRecord(asked).plan, choice!)); } catch (error) { throw error instanceof NotPossible ? new AppDbValidationError(error.message) : error; }
  if (row && undoMark(toRecord(row)) !== mark) throw new AppDbValidationError(meanwhile);
  const taken = db.prepare(`UPDATE ai_changes SET state = ?, decided_at = ?, plan = COALESCE(?, plan) WHERE budget_sync_id = ? AND id = ? AND state IN (${from.map(() => "?").join(", ")})${row ? " AND outcome IS ?" : ""}`).run(to, new Date().toISOString(), taking, budget, id, ...from, ...(row ? [row.outcome] : [])).changes > 0;
  const record = getAiChange(db, budget, id);
  if (record && !taken && row && from.includes(record.state)) throw new AppDbValidationError(meanwhile);
  if (record && !taken) throw new AppDbValidationError(`This change is ${WORDS[record.state]} already.`);
  return record;
}
const WORDS: Record<ChangeState, string> = { waiting: "waiting", applying: "being applied", applied: "applied", partly: "partly applied", failed: "tried", declined: "declined", replaced: "replaced by a later one", undoing: "being undone", undone: "undone" };

const actionOf = (state: string): Action | null => (state === "applying" ? "apply" : state === "undoing" ? "undo" : null);
/** Writes only when the row is still as it was read: the server and an app's worker write to it over connections of their own. */
const store = (db: SqliteDatabase, row: Row, state: ChangeState, kept: Kept | null, decidedAt: string | null = row.decided_at, plan = row.plan): boolean =>
  db.prepare("UPDATE ai_changes SET state = ?, outcome = ?, decided_at = ?, plan = ? WHERE id = ? AND state = ? AND outcome IS ? AND decided_at IS ?").run(state, kept && JSON.stringify(kept), decidedAt, plan, row.id, row.state, row.outcome, row.decided_at).changes > 0;
/** Does it again from what is there now when somebody else was faster. */
function swapping<T>(work: () => T | typeof AGAIN): T {
  for (let left = 20; left > 0; left--) { const done = work(); if (done !== AGAIN) return done as T; }
  throw new Error("The change is being written by something else.");
}
const AGAIN = Symbol("again");
/** Where a change stands when nothing of an undo was done. */
const beforeUndo = (outcome: ChangeOutcome | null): ChangeState => (outcome?.items.every((i) => i.ok) ? "applied" : "partly");

/** The state and record that an outcome leaves behind. `before`: what an undo started from. */
function settled(action: Action, plan: ChangePlan, before: ChangeOutcome | null, outcome: ChangeOutcome): [ChangeState, ChangeOutcome] {
  const done = outcome.items.filter((i) => i.ok).length, all = outcome.items.length;
  if (action === "apply") return [done === all ? "applied" : outcome.wrote && (done > 0 || outcome.undo.length > 0) ? "partly" : "failed", outcome];
  // What could not be taken back stays there to try again; the rest is done with.
  const reasons = outcome.items.flatMap((i) => (i.ok ? [] : [i.reason])), stays = plan.items.filter((i, n) => before?.items[n]?.ok && !isReversible({ items: [i] })).length;
  if (done === all && stays) reasons.push(`Everything that can be undone was. ${stays === 1 ? "One line cannot be, and stays as it was applied." : `${stays} lines cannot be, and stay as they were applied.`}`);
  return [done === all ? (stays ? "partly" : "undone") : done === 0 ? beforeUndo(before) : "partly", { ...(before ?? NOTHING), undo: (before?.undo ?? []).filter((_, i) => !outcome.items[i]?.ok), notes: [...new Set([...reasons, ...outcome.notes])].slice(0, 10) }];
}

/**
 * Records what came of it. `run` is the time it was taken up: with it, the same report can be sent again when its answer got lost, and
 * one that was given up on can still report.
 */
export function finishAiChange(db: SqliteDatabase, budgetSyncId: string, id: string, outcome: unknown, run: string): ChangeRecord | null {
  const parsed = outcomeInput.safeParse(outcome);
  if (!parsed.success) throw new AppDbValidationError("The outcome is not valid");
  return swapping(() => {
    const row = rowOf(db, budgetSyncId, id);
    if (!row) return null;
    const kept = keptOf(row), running = actionOf(row.state), action = running ?? kept?.lost?.action ?? null;
    if (run !== row.decided_at) throw new AppDbValidationError("This change is not being worked on.");
    // It was recorded already: this is the same report again.
    if (!action) return toRecord(row);
    const before = running ? plainOutcome(kept) : kept!.lost!.before;
    if (parsed.data.items.length !== (action === "apply" ? toRecord(row).plan.items : before?.undo ?? []).length) throw new AppDbValidationError("The outcome does not fit this change.");
    const [state, next] = settled(action, toRecord(row).plan, before, parsed.data as unknown as ChangeOutcome);
    return store(db, row, state, next) ? toRecord(rowOf(db, budgetSyncId, id)!) : AGAIN;
  });
}

/** Keeps how far it is; without `progress`, only that it still goes on. False when nobody waits for this any more. */
export function reportAiChange(db: SqliteDatabase, budgetSyncId: string, id: string, run: string, progress?: unknown): boolean {
  const now = new Date().toISOString(), parsed = progress === undefined ? null : progressInput.safeParse(progress);
  if (parsed && !parsed.success) throw new AppDbValidationError("The progress is not valid");
  return swapping(() => {
    const row = rowOf(db, budgetSyncId, id);
    if (!row || row.decided_at !== run || !actionOf(row.state)) return false;
    const kept = keptOf(row);
    // One that was held up on its way must not take the place of a later one.
    const late = !!parsed && (kept?.running?.items.length ?? 0) > parsed.data.items.length;
    const running = parsed && !late ? { ...(parsed.data as unknown as ChangeProgress), at: now } : kept?.running;
    return store(db, row, row.state as ChangeState, { ...(kept ?? NOTHING), alive: now, ...(running ? { running } : {}) }) || AGAIN;
  });
}

/** Whether this run may go on writing: nobody has given up on it, and the change was not taken up again. */
export const isAiChangeRunning = (db: SqliteDatabase, budgetSyncId: string, id: string, run: string): boolean => { const row = rowOf(db, budgetSyncId, id); return !!row && row.decided_at === run && !!actionOf(row.state); };

const LOST = "Bench was interrupted before this was confirmed. Check it in Actual.";
/** Ends a change that will not report any more. When its work never began, it is as if it had not been taken up. */
export function endAiChange(db: SqliteDatabase, budgetSyncId: string, id: string, run: string): ChangeRecord | null {
  swapping(() => { const row = rowOf(db, budgetSyncId, id); return !row || row.decided_at !== run || !actionOf(row.state) || end(db, row) || AGAIN; });
  return getAiChange(db, budgetSyncId, id);
}
const UNSURE = "It was written, but the Actual server had not confirmed it when Bench was interrupted. Check it in Actual.";
/** False when the row was written to meanwhile. No line is written before the first progress is kept, so without any nothing was begun. */
function end(db: SqliteDatabase, row: Row): boolean {
  const kept = keptOf(row), action = actionOf(row.state)!, before = plainOutcome(kept);
  if (!kept?.running) return action === "undo" ? store(db, row, beforeUndo(before), before) : store(db, row, "waiting", null, null, JSON.stringify(whole(toRecord(row).plan)));
  const { items: known, undo, unsent } = kept.running, items = unsent ? known.map((i) => (i.ok ? { ok: false as const, reason: UNSURE } : i)) : known, all = (action === "apply" ? toRecord(row).plan.items : before?.undo ?? []).length;
  const outcome: ChangeOutcome = { items: [...items, ...Array.from({ length: Math.max(0, all - items.length) }, () => ({ ok: false as const, reason: LOST }))], undo, wrote: true, notes: action === "apply" ? [LOST] : [] };
  const [state, next] = settled(action, toRecord(row).plan, before, outcome);
  // Never "not applied": the line it stopped at may have been written.
  return store(db, row, state === "failed" ? "partly" : state, { ...next, lost: { action, before } });
}

/** Whoever carries a change out says so at least every minute; after this long without word they are gone. */
const LOST_AFTER_MS = 10 * 60_000;
/** One whose page or server ended without a last report. One that never kept any progress waits again. */
function settleLost(db: SqliteDatabase): void {
  const since = new Date(Date.now() - LOST_AFTER_MS).toISOString();
  for (const row of db.prepare("SELECT * FROM ai_changes WHERE state IN ('applying', 'undoing') AND decided_at < ?").all<Row>(since)) {
    const kept = keptOf(row), heard = [kept?.alive, kept?.running?.at].filter((t) => t !== undefined).sort().at(-1) ?? "";
    // One that reports at this very moment is not lost: then nothing is stored here.
    if (heard < since) end(db, row);
  }
}

/** Forgets what is over. What waits stays, and so does what is being carried out. */
export function clearAiChanges(db: SqliteDatabase, budgetSyncId: string): number {
  settleLost(db);
  return db.prepare("DELETE FROM ai_changes WHERE budget_sync_id = ? AND state NOT IN ('waiting', 'applying', 'undoing')").run(requireBudget(budgetSyncId)).changes;
}
