import { memoryInput, type AiMemory } from "@/lib/ai/memory";
import { AppDbValidationError } from "./errors";
import type { SqliteDatabase } from "./types";

type Row = { facts: string; questions: string };

const texts = (json: string): string[] => { try { const list: unknown = JSON.parse(json); return Array.isArray(list) ? list.filter((t): t is string => typeof t === "string") : []; } catch { return []; } };

export function readAiMemory(db: SqliteDatabase, budgetSyncId: string): AiMemory {
  const row = db.prepare("SELECT facts, questions FROM ai_memory WHERE budget_sync_id = ?").get<Row>(budgetSyncId);
  return { facts: texts(row?.facts ?? "[]"), questions: texts(row?.questions ?? "[]") };
}

/** Saves the facts, the questions or both; what is not given stays as it is. */
export function saveAiMemory(db: SqliteDatabase, budgetSyncId: string, input: unknown): AiMemory {
  const budget = budgetSyncId.trim();
  if (!budget) throw new AppDbValidationError("budgetSyncId is required");
  const parsed = memoryInput.safeParse(input);
  if (!parsed.success) throw new AppDbValidationError(parsed.error.issues[0]?.message ?? "This could not be saved");
  const next = { ...readAiMemory(db, budget), ...Object.fromEntries(Object.entries(parsed.data).filter(([, v]) => v !== undefined)) };
  db.prepare("INSERT INTO ai_memory (budget_sync_id, facts, questions, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT(budget_sync_id) DO UPDATE SET facts = excluded.facts, questions = excluded.questions, updated_at = excluded.updated_at")
    .run(budget, JSON.stringify(next.facts), JSON.stringify(next.questions), new Date().toISOString());
  return next;
}
