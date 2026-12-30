import { createHash, randomBytes } from "node:crypto";
import { isExpired, type McpClient } from "@/lib/mcp/clients";
import { generateId } from "@/lib/uuid";
import { hashOf, listMcpClients, MCP_ACCESS_PREFIX, MCP_SECRET_PREFIX } from "./mcpClientRepository";
import type { SqliteDatabase } from "./types";

/**
 * What an app that signs in was given (OAuth 2.1: authorization code with PKCE, then an access token and a refresh token). As with
 * the tokens of the other apps, each is 256 random bits, handed out once and kept only as a hash. All of it goes with the app.
 */

const CODE_MS = 2 * 60_000, ACCESS_MS = 60 * 60_000, REFRESH_MS = 60 * 24 * 60 * 60_000;
/** How long a refresh token still works after it was used: two requests at once, or an answer that got lost, are no theft. */
const REUSE_MS = 60_000;

type Row = { hash: string; client_id: string; grant_id: string; redirect_uri: string | null; challenge: string | null; expires_at: string; used_at: string | null };
type Kind = "code" | "access" | "refresh";
export type Tokens = { accessToken: string; refreshToken: string; expiresIn: number };

function give(db: SqliteDatabase, kind: Kind, prefix: string, lastsMs: number, of: { clientId: string; grantId: string; redirectUri?: string; challenge?: string }, now: Date): string {
  const secret = `${prefix}${randomBytes(32).toString("base64url")}`;
  db.prepare("INSERT INTO mcp_sign_ins (hash, client_id, grant_id, kind, redirect_uri, challenge, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?)")
    .run(hashOf(secret), of.clientId, of.grantId, kind, of.redirectUri ?? null, of.challenge ?? null, new Date(now.getTime() + lastsMs).toISOString());
  return secret;
}

function giveTokens(db: SqliteDatabase, clientId: string, grantId: string, now: Date): Tokens {
  return {
    accessToken: give(db, "access", MCP_ACCESS_PREFIX, ACCESS_MS, { clientId, grantId }, now),
    refreshToken: give(db, "refresh", "abmcr_", REFRESH_MS, { clientId, grantId }, now),
    expiresIn: ACCESS_MS / 1000,
  };
}

const find = (db: SqliteDatabase, kind: Kind, clientId: string, secret: string, now: Date) =>
  db.prepare("SELECT * FROM mcp_sign_ins WHERE hash = ? AND kind = ? AND client_id = ? AND expires_at > ?").get<Row>(hashOf(secret), kind, clientId, now.toISOString());
const use = (db: SqliteDatabase, row: Row, now: Date) => db.prepare("UPDATE mcp_sign_ins SET used_at = ? WHERE hash = ?").run(now.toISOString(), row.hash);
/** Somebody has a copy: everything that came from that sign-in stops working. */
const endGrant = (db: SqliteDatabase, row: Row) => db.prepare("DELETE FROM mcp_sign_ins WHERE client_id = ? AND grant_id = ?").run(row.client_id, row.grant_id);

/** An app that signs in, by its id. */
export const signInClient = (db: SqliteDatabase, id: string): McpClient | null => listMcpClients(db).find((c) => c.id === id && c.address) ?? null;

/** The same, once it has shown its secret. */
export function clientWithSecret(db: SqliteDatabase, id: string, secret: string): McpClient | null {
  if (!secret.startsWith(MCP_SECRET_PREFIX)) return null;
  return db.prepare("SELECT id FROM mcp_clients WHERE id = ? AND token_hash = ?").get(id, hashOf(secret)) ? signInClient(db, id) : null;
}

/** The user allowed the app: a code it can trade once, within two minutes. */
export function giveCode(db: SqliteDatabase, clientId: string, redirectUri: string, challenge: string, now = new Date()): string {
  db.prepare("DELETE FROM mcp_sign_ins WHERE expires_at <= ?").run(now.toISOString());
  return give(db, "code", "abmcc_", CODE_MS, { clientId, grantId: generateId(), redirectUri, challenge }, now);
}

/** Trades a code for tokens. Null when it is unknown, over, used before, or was not asked for by this app in this way. */
export function tradeCode(db: SqliteDatabase, client: McpClient, asked: { code: string; redirectUri: string; verifier: string }, now = new Date()): Tokens | null {
  return db.transaction(() => {
    const row = find(db, "code", client.id, asked.code, now);
    if (!row) return null;
    if (row.used_at) { endGrant(db, row); return null; }
    use(db, row, now);
    const matches = row.redirect_uri === asked.redirectUri && /^[A-Za-z0-9._~-]{43,128}$/.test(asked.verifier) && createHash("sha256").update(asked.verifier).digest("base64url") === row.challenge;
    return matches && !isExpired(client, now) ? giveTokens(db, client.id, row.grant_id, now) : null;
  })();
}

/** Trades a refresh token for new tokens; the old one is over. One that comes back later was copied, so that sign-in ends. */
export function tradeRefresh(db: SqliteDatabase, client: McpClient, refreshToken: string, now = new Date()): Tokens | null {
  return db.transaction(() => {
    const row = find(db, "refresh", client.id, refreshToken, now);
    if (!row || isExpired(client, now)) return null;
    if (row.used_at && now.getTime() - Date.parse(row.used_at) > REUSE_MS) { endGrant(db, row); return null; }
    if (!row.used_at) use(db, row, now);
    db.prepare("DELETE FROM mcp_sign_ins WHERE expires_at <= ?").run(now.toISOString());
    return giveTokens(db, client.id, row.grant_id, now);
  })();
}
