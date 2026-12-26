import { z } from "zod";
import { CHANGE_STATES, MAX_ITEMS, UNDO_FROM, type ChangeOutcome, type ChangePlan, type ChangeRecord, type ChangeState } from "@/lib/ai/changes/types";
import { generateId } from "@/lib/uuid";
import { AppDbValidationError } from "./errors";
import type { SqliteDatabase } from "./types";

/**
 * Changes an AI prepared for a budget: what waits for a yes, and afterwards the record of what was done and by whose request. The
 * state only moves forward through `claim`, so one change is never carried out twice, whichever tab or app asks.
 */

type Row = { id: string; budget_sync_id: string; client_id: string | null; app: string | null; state: string; plan: string; outcome: string | null; created_at: string; decided_at: string | null };

export const CHANGE_MAX_BYTES = 2_000_000;
const MAX_PER_BUDGET = 500;
/** An app that keeps on suggesting must not bury the rest. */
const MAX_WAITING_PER_APP = 25;

const item = z.object({ what: z.string().max(1000), now: z.string().max(5000).nullable(), next: z.string().max(5000).nullable(), steps: z.array(z.looseObject({ do: z.string().max(20) })).min(1).max(50) });
const planInput = z.object({ title: z.string().trim().min(1).max(500), items: z.array(item).min(1).max(MAX_ITEMS), warnings: z.array(z.string().max(1000)).max(50) });
const outcomeInput = z.object({
  items: z.array(z.union([z.object({ ok: z.literal(true) }), z.object({ ok: z.literal(false), reason: z.string().max(1000) })])).max(MAX_ITEMS),
  undo: z.array(item).max(MAX_ITEMS * 50), wrote: z.boolean(), notes: z.array(z.string().max(1000)).max(50),
});

const toRecord = (row: Row): ChangeRecord => ({
  id: row.id, budgetSyncId: row.budget_sync_id, app: row.app, state: (CHANGE_STATES as readonly string[]).includes(row.state) ? (row.state as ChangeState) : "failed",
  plan: JSON.parse(row.plan) as ChangePlan, outcome: row.outcome ? (JSON.parse(row.outcome) as ChangeOutcome) : null, createdAt: row.created_at, decidedAt: row.decided_at,
});

const requireBudget = (value: string): string => { const id = value.trim(); if (!id || id.length > 200) throw new AppDbValidationError("budgetSyncId is required"); return id; };

/** The newest first, and what still waits before everything else. */
export function listAiChanges(db: SqliteDatabase, budgetSyncId: string, limit = 100): ChangeRecord[] {
  return db.prepare("SELECT * FROM ai_changes WHERE budget_sync_id = ? ORDER BY state = 'waiting' DESC, created_at DESC, id LIMIT ?").all<Row>(requireBudget(budgetSyncId), limit).map(toRecord);
}

export function getAiChange(db: SqliteDatabase, budgetSyncId: string, id: string): ChangeRecord | null {
  const row = db.prepare("SELECT * FROM ai_changes WHERE budget_sync_id = ? AND id = ?").get<Row>(requireBudget(budgetSyncId), id);
  return row ? toRecord(row) : null;
}

/** A change this app prepared itself: an app sees and touches no others. */
export function getAppChange(db: SqliteDatabase, clientId: string, id: string): ChangeRecord | null {
  const row = db.prepare("SELECT * FROM ai_changes WHERE id = ? AND client_id = ?").get<Row>(id, clientId);
  return row ? toRecord(row) : null;
}

/** How many of an app's suggestions wait for an answer. */
export function countWaitingChanges(db: SqliteDatabase, budgetSyncId: string): number {
  return db.prepare("SELECT COUNT(*) AS n FROM ai_changes WHERE budget_sync_id = ? AND state = 'waiting' AND client_id IS NOT NULL").get<{ n: number }>(requireBudget(budgetSyncId))?.n ?? 0;
}

export function saveAiChange(db: SqliteDatabase, budgetSyncId: string, plan: unknown, client: { id: string; label: string } | null): ChangeRecord {
  const budget = requireBudget(budgetSyncId), parsed = planInput.safeParse(plan);
  if (!parsed.success) throw new AppDbValidationError("The change is not valid");
  const json = JSON.stringify(parsed.data);
  if (Buffer.byteLength(json) > CHANGE_MAX_BYTES) throw new AppDbValidationError("This change is too large. Prepare it in parts.");
  if (client && (db.prepare("SELECT COUNT(*) AS n FROM ai_changes WHERE client_id = ? AND state = 'waiting'").get<{ n: number }>(client.id)?.n ?? 0) >= MAX_WAITING_PER_APP) {
    throw new AppDbValidationError(`${MAX_WAITING_PER_APP} changes from this app are waiting already. Ask the user to apply or decline them in Bench first.`);
  }
  const id = generateId();
  db.transaction(() => {
    db.prepare("INSERT INTO ai_changes (id, budget_sync_id, client_id, app, state, plan, created_at) VALUES (?, ?, ?, ?, 'waiting', ?, ?)").run(id, budget, client?.id ?? null, client?.label ?? null, json, new Date().toISOString());
    db.prepare("DELETE FROM ai_changes WHERE budget_sync_id = ? AND id NOT IN (SELECT id FROM ai_changes WHERE budget_sync_id = ? ORDER BY created_at DESC, id LIMIT ?)").run(budget, budget, MAX_PER_BUDGET);
  })();
  return getAiChange(db, budget, id)!;
}

const FROM: Record<"apply" | "undo" | "decline", { from: readonly string[]; to: ChangeState }> = { apply: { from: ["waiting"], to: "applying" }, decline: { from: ["waiting"], to: "declined" }, undo: { from: UNDO_FROM, to: "undoing" } };

/** Takes a change up, for whoever is first. Null when it is not there; an error when it is past that point. */
export function claimAiChange(db: SqliteDatabase, budgetSyncId: string, id: string, action: keyof typeof FROM): ChangeRecord | null {
  const budget = requireBudget(budgetSyncId), { from, to } = FROM[action];
  const taken = db.prepare(`UPDATE ai_changes SET state = ?, decided_at = ? WHERE budget_sync_id = ? AND id = ? AND state IN (${from.map(() => "?").join(", ")})`).run(to, new Date().toISOString(), budget, id, ...from).changes > 0;
  const record = getAiChange(db, budget, id);
  if (record && !taken) throw new AppDbValidationError(`This change is ${WORDS[record.state]} already.`);
  return record;
}
const WORDS: Record<ChangeState, string> = { waiting: "waiting", applying: "being applied", applied: "applied", partly: "partly applied", failed: "tried", declined: "declined", undoing: "being undone", undone: "undone" };

/** Records what came of it. Only for a change that was taken up. */
export function finishAiChange(db: SqliteDatabase, budgetSyncId: string, id: string, outcome: unknown): ChangeRecord | null {
  const record = getAiChange(db, budgetSyncId, id), parsed = outcomeInput.safeParse(outcome);
  if (!parsed.success) throw new AppDbValidationError("The outcome is not valid");
  if (!record) return null;
  if (record.state !== "applying" && record.state !== "undoing") throw new AppDbValidationError("This change is not being worked on.");
  const done = parsed.data.items.filter((i) => i.ok).length, all = parsed.data.items.length;
  let state: ChangeState = done === all ? "applied" : parsed.data.wrote && (done > 0 || parsed.data.undo.length > 0) ? "partly" : "failed", kept: unknown = parsed.data;
  if (record.state === "undoing") {
    state = done === all ? "undone" : done === 0 && record.outcome?.items.every((i) => i.ok) ? "applied" : "partly";
    // What could not be taken back stays there to try again; the rest is done with.
    kept = { ...record.outcome, undo: (record.outcome?.undo ?? []).filter((_, i) => !parsed.data.items[i]?.ok), notes: parsed.data.items.flatMap((i) => (i.ok ? [] : [i.reason])).filter((r, i, l) => l.indexOf(r) === i).slice(0, 10) };
  }
  db.prepare("UPDATE ai_changes SET state = ?, outcome = ? WHERE budget_sync_id = ? AND id = ?").run(state, JSON.stringify(kept), record.budgetSyncId, id);
  return getAiChange(db, budgetSyncId, id);
}

/** After this long without word, whatever was carrying a change out is gone. */
const LOST_AFTER_MS = 60 * 60_000;

/** Forgets what is over. What waits stays, and so does what may still be running. */
export function clearAiChanges(db: SqliteDatabase, budgetSyncId: string): number {
  return db.prepare("DELETE FROM ai_changes WHERE budget_sync_id = ? AND state <> 'waiting' AND (state NOT IN ('applying', 'undoing') OR decided_at < ?)").run(requireBudget(budgetSyncId), new Date(Date.now() - LOST_AFTER_MS).toISOString()).changes;
}
