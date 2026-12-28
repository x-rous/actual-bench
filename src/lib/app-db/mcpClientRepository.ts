import { createHash, randomBytes } from "node:crypto";
import { MCP_ACCESS, mcpClientInput, type McpAccess, type McpClient } from "@/lib/mcp/clients";
import { generateId } from "@/lib/uuid";
import { AppDbValidationError } from "./errors";
import type { SqliteDatabase } from "./types";

/**
 * The AI apps that may use a budget through the MCP server. A token is made here, handed out once and kept only as a hash: it is
 * 256 random bits, so a plain hash cannot be guessed back, and a copy of the database opens nothing.
 */

type Row = { id: string; label: string; connection_fingerprint: string; access: string; time_zone: string; created_at: string; last_used_at: string | null };

export const MCP_TOKEN_PREFIX = "abmcp_";
const MAX_CLIENTS = 20;
/** Writing the time of every call would be a write for each lookup. */
const LAST_USED_STEP_MS = 60_000;

const hashOf = (token: string) => createHash("sha256").update(token).digest("hex");

const toClient = (row: Row): McpClient => ({
  id: row.id, label: row.label, connectionFingerprint: row.connection_fingerprint,
  // A level this version does not know is read as the lowest one.
  access: (MCP_ACCESS as readonly string[]).includes(row.access) ? (row.access as McpAccess) : "read",
  timeZone: row.time_zone, createdAt: row.created_at, lastUsedAt: row.last_used_at,
});

export function listMcpClients(db: SqliteDatabase): McpClient[] {
  return db.prepare("SELECT * FROM mcp_clients ORDER BY created_at, id").all<Row>().map(toClient);
}

export function createMcpClient(db: SqliteDatabase, input: unknown): { client: McpClient; token: string } {
  const parsed = mcpClientInput.safeParse(input);
  if (!parsed.success) throw new AppDbValidationError(parsed.error.issues[0]?.message ?? "Invalid app");
  const { label, connectionFingerprint, access, timeZone } = parsed.data;
  if ((db.prepare("SELECT COUNT(*) AS n FROM mcp_clients").get<{ n: number }>()?.n ?? 0) >= MAX_CLIENTS) throw new AppDbValidationError(`Bench keeps up to ${MAX_CLIENTS} connected apps`);
  const token = `${MCP_TOKEN_PREFIX}${randomBytes(32).toString("base64url")}`, id = generateId();
  db.prepare("INSERT INTO mcp_clients (id, label, token_hash, connection_fingerprint, access, time_zone, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)")
    .run(id, label, hashOf(token), connectionFingerprint, access, timeZone, new Date().toISOString());
  return { client: toClient(db.prepare("SELECT * FROM mcp_clients WHERE id = ?").get<Row>(id)!), token };
}

/** The app a token belongs to, or null. Notes that it was used. */
export function clientOfToken(db: SqliteDatabase, token: string, now = new Date()): McpClient | null {
  if (!token.startsWith(MCP_TOKEN_PREFIX)) return null;
  const row = db.prepare("SELECT * FROM mcp_clients WHERE token_hash = ?").get<Row>(hashOf(token));
  if (!row) return null;
  if (!row.last_used_at || now.getTime() - Date.parse(row.last_used_at) > LAST_USED_STEP_MS) db.prepare("UPDATE mcp_clients SET last_used_at = ? WHERE id = ?").run(now.toISOString(), row.id);
  return toClient(row);
}

export function deleteMcpClient(db: SqliteDatabase, id: string): boolean {
  return db.prepare("DELETE FROM mcp_clients WHERE id = ?").run(id).changes > 0;
}
