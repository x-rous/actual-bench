import { z } from "zod";
import { CONVERSATION_MAX_BYTES } from "@/lib/ai/chatTypes";
import { AppDbConflictError, AppDbValidationError } from "./errors";
import type { SqliteDatabase } from "./types";

/** AI Assistant conversations, each belonging to one budget. The messages are stored as the page sent them. */

export type AiConversationSummary = { id: string; title: string; providerId: string | null; model: string; /** Kept at the top of the list, and never removed to make room. */ pinned: boolean; createdAt: string; updatedAt: string };
export type AiConversation = AiConversationSummary & { messages: unknown[] };

type Row = { budget_sync_id: string; id: string; title: string; provider_id: string | null; model: string; messages: string; pinned: number; created_at: string; updated_at: string };

const MAX_PER_BUDGET = 200;

const input = z.object({
  title: z.string().trim().min(1).max(200),
  providerId: z.string().max(100).nullable(),
  model: z.string().max(200),
  isNew: z.boolean(),
  /** When it was last saved, as far as the page knows. */
  basedOn: z.string().max(40).optional(),
  /** The conversation this one is a copy of. */
  copyOf: z.string().max(200).optional(),
  messages: z.array(z.looseObject({ id: z.string(), role: z.enum(["user", "assistant"]), parts: z.array(z.looseObject({ type: z.string() })) })).min(1).max(1000),
});

const patch = z.strictObject({ title: z.string().trim().min(1).max(200).optional(), pinned: z.boolean().optional() });

const toSummary = (row: Omit<Row, "messages">): AiConversationSummary => ({ id: row.id, title: row.title, providerId: row.provider_id, model: row.model, pinned: row.pinned === 1, createdAt: row.created_at, updatedAt: row.updated_at });

function requireId(value: string, name: string): string {
  const id = value.trim();
  if (!id || id.length > 200) throw new AppDbValidationError(`${name} is required`);
  return id;
}

export function listAiConversations(db: SqliteDatabase, budgetSyncId: string): AiConversationSummary[] {
  return db.prepare("SELECT budget_sync_id, id, title, provider_id, model, pinned, created_at, updated_at FROM ai_conversations WHERE budget_sync_id = ? ORDER BY updated_at DESC, id").all<Row>(requireId(budgetSyncId, "budgetSyncId")).map(toSummary);
}

export function getAiConversation(db: SqliteDatabase, budgetSyncId: string, id: string): AiConversation | null {
  const row = db.prepare("SELECT * FROM ai_conversations WHERE budget_sync_id = ? AND id = ?").get<Row>(requireId(budgetSyncId, "budgetSyncId"), id);
  return row ? { ...toSummary(row), messages: JSON.parse(row.messages) as unknown[] } : null;
}

/** The conversation a change was prepared in, the one used last when it was continued in a copy. Null when it is not saved any more. */
export async function conversationOfChange(db: SqliteDatabase, budgetSyncId: string, changeId: string): Promise<{ id: string; title: string } | null> {
  const budget = requireId(budgetSyncId, "budgetSyncId"), change = requireId(changeId, "change"), text = `"change":${JSON.stringify(change)}`;
  const read = db.prepare("SELECT title, messages FROM ai_conversations WHERE budget_sync_id = ? AND id = ? AND instr(messages, ?) > 0");
  // One at a time, so other requests get their turn in between.
  for (const { id } of db.prepare("SELECT id FROM ai_conversations WHERE budget_sync_id = ? ORDER BY updated_at DESC").all<{ id: string }>(budget)) {
    await new Promise((resolve) => setImmediate(resolve));
    const found = read.get<{ title: string; messages: string }>(budget, id, text);
    // The text alone could stand anywhere: it has to be the result of a call that prepared it, as the chat shows it.
    const messages = found ? (JSON.parse(found.messages) as { role?: string; parts?: { type?: string; state?: string; output?: { change?: unknown } | null }[] }[]) : [];
    if (found && messages.some((m) => m.role === "assistant" && m.parts?.some((p) => (p.type?.startsWith("tool-") || p.type === "dynamic-tool") && p.state === "output-available" && p.output?.change === change))) return { id, title: found.title };
  }
  return null;
}

const SNIPPET = 90;
/** The conversations in which somebody wrote this, or an answer says it, with the words around it. Looked-up figures are not searched. Other requests get their turn between two conversations. */
export async function searchAiConversations(db: SqliteDatabase, budgetSyncId: string, text: string): Promise<{ id: string; snippet: string }[]> {
  const budget = requireId(budgetSyncId, "budgetSyncId"), wanted = text.trim().slice(0, 100).toLowerCase(), found: { id: string; snippet: string }[] = [];
  if (wanted.length < 2) return found;
  const read = db.prepare("SELECT messages FROM ai_conversations WHERE budget_sync_id = ? AND id = ?");
  // One at a time: a conversation can be large, and they are not all needed in memory together.
  for (const { id } of listAiConversations(db, budget)) {
    await new Promise((resolve) => setImmediate(resolve));
    const messages = JSON.parse(read.get<{ messages: string }>(budget, id)?.messages ?? "[]") as { parts?: { type: string; text?: unknown }[] }[];
    for (const part of messages.flatMap((m) => m.parts ?? [])) {
      if (part.type !== "text" || typeof part.text !== "string") continue;
      // As it is shown first, without its formatting; then as it was written, for a #tag or a_name.
      const said = [part.text.replace(/[*_`#|]+/g, ""), part.text].map((t) => t.replace(/\s+/g, " ")).find((t) => t.toLowerCase().includes(wanted));
      if (said === undefined) continue;
      const at = said.toLowerCase().indexOf(wanted);
      const from = Math.max(0, at - 25);
      found.push({ id, snippet: `${from ? "…" : ""}${said.slice(from, from + SNIPPET).trim()}${said.length > from + SNIPPET ? "…" : ""}` });
      break;
    }
  }
  return found;
}

/** Creates or replaces a conversation, unless another tab went on with it since `basedOn`; a title the user typed stays. One that was saved before and is gone was deleted, and stays deleted: null. Past the limit, the ones used longest ago go first, but never a pinned one. */
export function saveAiConversation(db: SqliteDatabase, budgetSyncId: string, id: string, body: unknown): AiConversationSummary | null {
  const budget = requireId(budgetSyncId, "budgetSyncId");
  const key = requireId(id, "id");
  const parsed = input.safeParse(body);
  if (!parsed.success) throw new AppDbValidationError("The conversation is not valid");
  const { title, providerId, model, messages, isNew, basedOn, copyOf } = parsed.data;
  const json = JSON.stringify(messages);
  if (Buffer.byteLength(json) > CONVERSATION_MAX_BYTES) throw new AppDbValidationError("This conversation is too long to save. Start a new one.");
  if (!isNew && !db.prepare("SELECT 1 AS ok FROM ai_conversations WHERE budget_sync_id = ? AND id = ?").get(budget, key)) return null;
  // The page may not know that its first save arrived, and then still calls it new.
  const isDeleted = (which: string) => !!db.prepare("SELECT 1 AS ok FROM ai_conversation_deletions WHERE budget_sync_id = ? AND id = ?").get(budget, which);
  // Nor does a copy bring back what was deleted before the copy was made.
  if (isDeleted(key) || (isNew && copyOf && isDeleted(copyOf))) return null;
  db.transaction(() => {
    const was = db.prepare("SELECT updated_at FROM ai_conversations WHERE budget_sync_id = ? AND id = ?").get<{ updated_at: string }>(budget, key)?.updated_at;
    if (basedOn && was && was !== basedOn) throw new AppDbConflictError("This conversation was continued somewhere else.");
    // Always later than before, so two saves within a millisecond can be told apart.
    const now = new Date(Math.max(Date.now(), was ? Date.parse(was) + 1 : 0)).toISOString();
    db.prepare(
      `INSERT INTO ai_conversations (budget_sync_id, id, title, provider_id, model, messages, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(budget_sync_id, id) DO UPDATE SET title = CASE WHEN renamed = 1 THEN title ELSE excluded.title END, provider_id = excluded.provider_id, model = excluded.model, messages = excluded.messages, updated_at = excluded.updated_at`
    ).run(budget, key, title, providerId, model, json, now, now);
    db.prepare(
      "DELETE FROM ai_conversations WHERE budget_sync_id = ? AND pinned = 0 AND id NOT IN (SELECT id FROM ai_conversations WHERE budget_sync_id = ? AND pinned = 0 ORDER BY updated_at DESC, id LIMIT ?)"
    ).run(budget, budget, MAX_PER_BUDGET);
  })();
  return toSummary(db.prepare("SELECT * FROM ai_conversations WHERE budget_sync_id = ? AND id = ?").get<Row>(budget, key)!);
}

/** Renames or pins a conversation. It keeps its place by date: nothing was asked in it. */
export function updateAiConversation(db: SqliteDatabase, budgetSyncId: string, id: string, body: unknown): AiConversationSummary | null {
  const budget = requireId(budgetSyncId, "budgetSyncId"), parsed = patch.safeParse(body);
  if (!parsed.success) throw new AppDbValidationError("The title must have 1 to 200 characters");
  const { title, pinned } = parsed.data;
  if (title !== undefined) db.prepare("UPDATE ai_conversations SET title = ?, renamed = 1 WHERE budget_sync_id = ? AND id = ?").run(title, budget, id);
  if (pinned !== undefined) db.prepare("UPDATE ai_conversations SET pinned = ? WHERE budget_sync_id = ? AND id = ?").run(pinned ? 1 : 0, budget, id);
  const row = db.prepare("SELECT * FROM ai_conversations WHERE budget_sync_id = ? AND id = ?").get<Row>(budget, id);
  return row ? toSummary(row) : null;
}

export function deleteAiConversation(db: SqliteDatabase, budgetSyncId: string, id: string): boolean {
  return deleted(db, requireId(budgetSyncId, "budgetSyncId"), "AND id = ?", id) > 0;
}

export function deleteAllAiConversations(db: SqliteDatabase, budgetSyncId: string): number {
  return deleted(db, requireId(budgetSyncId, "budgetSyncId"), "");
}

/** Only the ids of deleted conversations are kept, and for good: a page left open can save at any later time. */
function deleted(db: SqliteDatabase, budget: string, which: "" | "AND id = ?", ...id: string[]): number {
  return db.transaction(() => {
    db.prepare(`INSERT OR REPLACE INTO ai_conversation_deletions (budget_sync_id, id, deleted_at) SELECT budget_sync_id, id, ? FROM ai_conversations WHERE budget_sync_id = ? ${which}`).run(new Date().toISOString(), budget, ...id);
    return db.prepare(`DELETE FROM ai_conversations WHERE budget_sync_id = ? ${which}`).run(budget, ...id).changes;
  })();
}
