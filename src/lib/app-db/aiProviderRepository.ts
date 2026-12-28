import { AI_PRIVACY_LEVELS, AI_PROVIDER_KINDS, AI_PROVIDER_PRESETS, aiProviderInput, aiProviderPatch, type AiPrivacyLevel, type AiProvider, type AiProviderKind } from "@/lib/ai/providers";
import { deleteAiProviderKey, hasAiProviderKey, putAiProviderKey } from "@/lib/credentials/aiProviderSecrets";
import { isLocalHost } from "@/lib/security/outboundGuard";
import { generateId } from "@/lib/uuid";
import type { z } from "zod";
import { AppDbValidationError } from "./errors";
import type { SqliteDatabase } from "./types";

/**
 * The AI providers the user has connected. The first one added is the default, and there is always one default while any exist.
 * A key belongs to the address it was entered for: changing the address without entering the key again drops it, so a key can
 * never be sent to another server.
 */

type Row = { id: string; kind: string; label: string; base_url: string; model: string; privacy: string; is_default: number; enabled: number; favourites: string; created_at: string; updated_at: string };

const MAX_PROVIDERS = 20;

function readFavourites(json: string): string[] {
  try { const list: unknown = JSON.parse(json); return Array.isArray(list) ? list.filter((m): m is string => typeof m === "string") : []; } catch { return []; }
}

function parse<T extends z.ZodType>(schema: T, value: unknown): z.output<T> {
  const result = schema.safeParse(value);
  if (!result.success) throw new AppDbValidationError(result.error.issues[0]?.message ?? "Invalid provider");
  return result.data;
}

/** A row written by a newer version, with a kind this one does not know, is skipped. */
function toProvider(db: SqliteDatabase, row: Row): AiProvider | null {
  if (!(AI_PROVIDER_KINDS as readonly string[]).includes(row.kind)) return null;
  return {
    id: row.id, kind: row.kind as AiProviderKind, label: row.label, baseUrl: row.base_url, model: row.model,
    // An unknown level is read as the strictest one.
    privacy: (AI_PRIVACY_LEVELS as readonly string[]).includes(row.privacy) ? (row.privacy as AiPrivacyLevel) : "zero-retention",
    isDefault: row.is_default === 1, enabled: row.enabled === 1, favourites: readFavourites(row.favourites), hasKey: hasAiProviderKey(db, row.id), createdAt: row.created_at, updatedAt: row.updated_at,
  };
}

/** A key sent over plain HTTP can be read on the way, so that is only for a server at home. */
function assertKeyIsSafe(baseUrl: string): void {
  const { protocol, hostname } = new URL(baseUrl);
  if (protocol === "http:" && !isLocalHost(hostname)) throw new AppDbValidationError("Use an https:// address: over http:// your API key could be read on the way. Plain http:// works for a server on your own network, or without a key.");
}

const normalizeUrl = (url: string) => url.trim().replace(/\/+$/, "");

export function listAiProviders(db: SqliteDatabase): AiProvider[] {
  return db.prepare("SELECT * FROM ai_providers ORDER BY created_at, id").all<Row>().flatMap((row) => toProvider(db, row) ?? []);
}

export function getAiProvider(db: SqliteDatabase, id: string): AiProvider | null {
  const row = db.prepare("SELECT * FROM ai_providers WHERE id = ?").get<Row>(id);
  return row ? toProvider(db, row) : null;
}

export function createAiProvider(db: SqliteDatabase, input: unknown): AiProvider {
  const value = parse(aiProviderInput, input);
  const preset = AI_PROVIDER_PRESETS[value.kind];
  const baseUrl = normalizeUrl(preset.fixedUrl ? preset.baseUrl : value.baseUrl ?? preset.baseUrl);
  if (!baseUrl) throw new AppDbValidationError("Enter the server's address");
  if (preset.key === "required" && !value.apiKey) throw new AppDbValidationError(`${preset.label} needs an API key`);
  if (value.apiKey) assertKeyIsSafe(baseUrl);
  const id = generateId();
  const now = new Date().toISOString();
  db.transaction(() => {
    const count = db.prepare("SELECT COUNT(*) AS n FROM ai_providers").get<{ n: number }>()?.n ?? 0;
    if (count >= MAX_PROVIDERS) throw new AppDbValidationError(`Bench keeps up to ${MAX_PROVIDERS} AI providers`);
    db.prepare("INSERT INTO ai_providers (id, kind, label, base_url, model, privacy, is_default, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .run(id, value.kind, value.label, baseUrl, value.model, value.privacy, count === 0 ? 1 : 0, now, now);
    if (value.apiKey) putAiProviderKey(db, id, value.apiKey, value.label);
  })();
  return getAiProvider(db, id)!;
}

export function updateAiProvider(db: SqliteDatabase, id: string, input: unknown): AiProvider | null {
  const patch = parse(aiProviderPatch, input);
  const current = getAiProvider(db, id);
  if (!current) return null;
  const preset = AI_PROVIDER_PRESETS[current.kind];
  const baseUrl = preset.fixedUrl || patch.baseUrl === undefined ? current.baseUrl : normalizeUrl(patch.baseUrl);
  if (preset.key === "required" && patch.apiKey === null) throw new AppDbValidationError(`${preset.label} needs an API key`);
  // A key stays only while the address does.
  if (patch.apiKey || (current.hasKey && patch.apiKey !== null && patch.baseUrl !== undefined && baseUrl === current.baseUrl)) assertKeyIsSafe(baseUrl);
  db.transaction(() => {
    if (patch.isDefault) db.prepare("UPDATE ai_providers SET is_default = CASE WHEN id = ? THEN 1 ELSE 0 END").run(id);
    db.prepare("UPDATE ai_providers SET label = ?, base_url = ?, model = ?, privacy = ?, enabled = ?, favourites = ?, updated_at = ? WHERE id = ?")
      .run(patch.label ?? current.label, baseUrl, patch.model ?? current.model, patch.privacy ?? current.privacy, (patch.enabled ?? current.enabled) ? 1 : 0, JSON.stringify([...new Set(patch.favourites ?? current.favourites)]), new Date().toISOString(), id);
    if (patch.apiKey) putAiProviderKey(db, id, patch.apiKey, patch.label ?? current.label);
    else if (patch.apiKey === null || baseUrl !== current.baseUrl) deleteAiProviderKey(db, id);
  })();
  return getAiProvider(db, id);
}

export function deleteAiProvider(db: SqliteDatabase, id: string): boolean {
  return db.transaction(() => {
    const deleted = db.prepare("DELETE FROM ai_providers WHERE id = ?").run(id).changes > 0;
    deleteAiProviderKey(db, id);
    if (deleted && !db.prepare("SELECT 1 AS ok FROM ai_providers WHERE is_default = 1").get()) {
      db.prepare("UPDATE ai_providers SET is_default = 1 WHERE id = (SELECT id FROM ai_providers ORDER BY enabled DESC, created_at, id LIMIT 1)").run();
    }
    return deleted;
  })() as boolean;
}
