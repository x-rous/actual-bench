import { createHash, randomBytes } from "node:crypto";
import { dayIn, MCP_ACCESS, MCP_CALLS_KEPT, mcpClientInput, type McpAccess, type McpCall, type McpClient } from "@/lib/mcp/clients";
import { generateId } from "@/lib/uuid";
import { AppDbValidationError } from "./errors";
import type { SqliteDatabase } from "./types";

/**
 * The AI apps that may use a budget through the MCP server. A token is made here, handed out once and kept only as a hash: it is
 * 256 random bits, so a plain hash cannot be guessed back, and a copy of the database opens nothing.
 */

type Row = { id: string; label: string; connection_fingerprint: string; access: string; time_zone: string; created_at: string; last_used_at: string | null; expires_on: string | null; address: string | null };

export const MCP_TOKEN_PREFIX = "abmcp_";
/** The secret of an app that signs in. It is kept where a token would be, and its prefix keeps it from being used as one. */
export const MCP_SECRET_PREFIX = "abmcs_";
/** An access token such an app got by signing in (`mcpSignInRepository`). */
export const MCP_ACCESS_PREFIX = "abmca_";
const MAX_CLIENTS = 20;
/** Writing the time of every call would be a write for each lookup. */
const LAST_USED_STEP_MS = 60_000;

export const hashOf = (token: string) => createHash("sha256").update(token).digest("hex");

const toClient = (row: Row): McpClient => ({
  id: row.id, label: row.label, connectionFingerprint: row.connection_fingerprint,
  // A level this version does not know is read as the lowest one.
  access: (MCP_ACCESS as readonly string[]).includes(row.access) ? (row.access as McpAccess) : "read",
  timeZone: row.time_zone, createdAt: row.created_at, lastUsedAt: row.last_used_at, expiresOn: row.expires_on, address: row.address,
});

export function listMcpClients(db: SqliteDatabase): McpClient[] {
  return db.prepare("SELECT * FROM mcp_clients ORDER BY created_at, id").all<Row>().map(toClient);
}

export function createMcpClient(db: SqliteDatabase, input: unknown): { client: McpClient; token: string } {
  const parsed = mcpClientInput.safeParse(input);
  if (!parsed.success) throw new AppDbValidationError(parsed.error.issues[0]?.message ?? "Invalid app");
  const { label, connectionFingerprint, access, timeZone, expiresOn, address } = parsed.data;
  if (expiresOn && expiresOn < dayIn(timeZone)) throw new AppDbValidationError("The last day is in the past");
  if ((db.prepare("SELECT COUNT(*) AS n FROM mcp_clients").get<{ n: number }>()?.n ?? 0) >= MAX_CLIENTS) throw new AppDbValidationError(`Bench keeps up to ${MAX_CLIENTS} connected apps`);
  const token = `${address ? MCP_SECRET_PREFIX : MCP_TOKEN_PREFIX}${randomBytes(32).toString("base64url")}`, id = generateId();
  db.prepare("INSERT INTO mcp_clients (id, label, token_hash, connection_fingerprint, access, time_zone, created_at, expires_on, address) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)")
    .run(id, label, hashOf(token), connectionFingerprint, access, timeZone, new Date().toISOString(), expiresOn, address);
  return { client: toClient(db.prepare("SELECT * FROM mcp_clients WHERE id = ?").get<Row>(id)!), token };
}

/** The app a token belongs to, or null; whether its last day is over is for the caller to check (`isExpired`). Notes that it was used. */
export function clientOfToken(db: SqliteDatabase, token: string, now = new Date()): McpClient | null {
  const row = token.startsWith(MCP_TOKEN_PREFIX) ? db.prepare("SELECT * FROM mcp_clients WHERE token_hash = ?").get<Row>(hashOf(token))
    : token.startsWith(MCP_ACCESS_PREFIX) ? db.prepare("SELECT c.* FROM mcp_sign_ins s JOIN mcp_clients c ON c.id = s.client_id WHERE s.hash = ? AND s.kind = 'access' AND s.expires_at > ?").get<Row>(hashOf(token), now.toISOString()) : null;
  if (!row) return null;
  if (!row.last_used_at || now.getTime() - Date.parse(row.last_used_at) > LAST_USED_STEP_MS) db.prepare("UPDATE mcp_clients SET last_used_at = ? WHERE id = ?").run(now.toISOString(), row.id);
  return toClient(row);
}

export function deleteMcpClient(db: SqliteDatabase, id: string): boolean {
  return db.prepare("DELETE FROM mcp_clients WHERE id = ?").run(id).changes > 0;
}

/** Notes one call and lets go of the oldest beyond those that are kept. An app that was disconnected meanwhile leaves nothing. */
export function logMcpCall(db: SqliteDatabase, clientId: string, call: Omit<McpCall, "id">): void {
  db.prepare("INSERT INTO mcp_calls (client_id, at, tool, ok, size_bytes, took_ms) SELECT id, ?, ?, ?, ?, ? FROM mcp_clients WHERE id = ?").run(call.at, call.tool, call.ok ? 1 : 0, call.sizeBytes, call.tookMs, clientId);
  db.prepare("DELETE FROM mcp_calls WHERE client_id = ? AND id <= (SELECT id FROM mcp_calls WHERE client_id = ? ORDER BY id DESC LIMIT 1 OFFSET ?)").run(clientId, clientId, MCP_CALLS_KEPT);
}

/** The latest calls of one app, the newest first. */
export function listMcpCalls(db: SqliteDatabase, clientId: string): McpCall[] {
  return db.prepare("SELECT id, at, tool, ok, size_bytes, took_ms FROM mcp_calls WHERE client_id = ? ORDER BY id DESC LIMIT ?").all<{ id: number; at: string; tool: string; ok: number; size_bytes: number; took_ms: number }>(clientId, MCP_CALLS_KEPT)
    .map((r) => ({ id: r.id, at: r.at, tool: r.tool, ok: r.ok === 1, sizeBytes: r.size_bytes, tookMs: r.took_ms }));
}
