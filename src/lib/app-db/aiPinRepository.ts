import { randomUUID } from "node:crypto";
import { MAX_PINS, pinInput, pinRequest, type AiPin } from "@/lib/ai/pins";
import { AppDbValidationError } from "./errors";
import type { SqliteDatabase } from "./types";

type Row = { id: string; title: string; tool: string; input: string; created_at: string };

const requireBudget = (id: string) => { const budget = id.trim(); if (!budget) throw new AppDbValidationError("budgetSyncId is required"); return budget; };
/** One whose lookup is no longer there, or takes other options now, is left out. */
function toPin(row: Row): AiPin[] {
  let kept: unknown;
  try { kept = JSON.parse(row.input); } catch { return []; }
  const input = pinInput(row.tool, kept);
  return input ? [{ id: row.id, title: row.title, tool: row.tool as AiPin["tool"], input, createdAt: row.created_at }] : [];
}

/** What is pinned to the Overview of a budget, the oldest first. */
export const listAiPins = (db: SqliteDatabase, budgetSyncId: string): AiPin[] =>
  db.prepare("SELECT id, title, tool, input, created_at FROM ai_pins WHERE budget_sync_id = ? ORDER BY created_at, id").all<Row>(budgetSyncId).flatMap(toPin);

/** Pins a lookup. The same one twice is one pin. */
export function addAiPin(db: SqliteDatabase, budgetSyncId: string, request: unknown): AiPin[] {
  const budget = requireBudget(budgetSyncId), parsed = pinRequest.safeParse(request);
  const input = parsed.success ? pinInput(parsed.data.tool, parsed.data.input) : null;
  if (!parsed.success || !input) throw new AppDbValidationError("This cannot be pinned");
  const { title, tool } = parsed.data, text = JSON.stringify(input);
  return db.transaction(() => {
    const there = db.prepare("SELECT tool, input FROM ai_pins WHERE budget_sync_id = ?").all<Pick<Row, "tool" | "input">>(budget);
    if (!there.some((p) => p.tool === tool && p.input === text)) {
      if (there.length >= MAX_PINS) throw new AppDbValidationError(`Overview has room for ${MAX_PINS} pins. Remove one there first.`);
      db.prepare("INSERT INTO ai_pins (id, budget_sync_id, title, tool, input, created_at) VALUES (?, ?, ?, ?, ?, ?)").run(randomUUID(), budget, title, tool, text, new Date().toISOString());
    }
    return listAiPins(db, budget);
  })();
}

export function removeAiPin(db: SqliteDatabase, budgetSyncId: string, id: string): AiPin[] {
  const budget = requireBudget(budgetSyncId);
  db.prepare("DELETE FROM ai_pins WHERE budget_sync_id = ? AND id = ?").run(budget, id);
  return listAiPins(db, budget);
}
