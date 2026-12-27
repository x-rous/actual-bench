import { MAX_FACTS, MAX_QUESTIONS, memoryInput, type AiMemory } from "@/lib/ai/memory";
import { AppDbValidationError } from "./errors";
import type { SqliteDatabase } from "./types";

type Row = { facts: string; questions: string };

const texts = (json: string): string[] => { try { const list: unknown = JSON.parse(json); return Array.isArray(list) ? list.filter((t): t is string => typeof t === "string") : []; } catch { return []; } };

export function readAiMemory(db: SqliteDatabase, budgetSyncId: string): AiMemory {
  const row = db.prepare("SELECT facts, questions FROM ai_memory WHERE budget_sync_id = ?").get<Row>(budgetSyncId);
  return { facts: texts(row?.facts ?? "[]"), questions: texts(row?.questions ?? "[]") };
}

/** Adds or removes one fact or question; the others stay as they are now, whatever the caller last saw. */
export function saveAiMemory(db: SqliteDatabase, budgetSyncId: string, input: unknown): AiMemory {
  const budget = budgetSyncId.trim();
  if (!budget) throw new AppDbValidationError("budgetSyncId is required");
  const parsed = memoryInput.safeParse(input);
  if (!parsed.success) throw new AppDbValidationError(parsed.error.issues[0]?.message ?? "This could not be saved");
  const { do: action, list, text } = parsed.data;
  return db.transaction(() => {
    const now = readAiMemory(db, budget), has = now[list].includes(text), max = list === "facts" ? MAX_FACTS : MAX_QUESTIONS;
    if (has === (action === "add")) return now;
    if (action === "add" && now[list].length >= max) throw new AppDbValidationError(`Bench keeps up to ${max} ${list === "facts" ? "facts" : "saved questions"} for a budget`);
    const next: AiMemory = { ...now, [list]: action === "add" ? [...now[list], text] : now[list].filter((t) => t !== text) };
    db.prepare("INSERT INTO ai_memory (budget_sync_id, facts, questions, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT(budget_sync_id) DO UPDATE SET facts = excluded.facts, questions = excluded.questions, updated_at = excluded.updated_at")
      .run(budget, JSON.stringify(next.facts), JSON.stringify(next.questions), new Date().toISOString());
    return next;
  })();
}
