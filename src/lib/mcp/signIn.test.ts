/** @jest-environment node */
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NextRequest } from "next/server";
import { GET as serverDocument } from "@/app/.well-known/oauth-authorization-server/route";
import { GET as resourceDocument } from "@/app/.well-known/oauth-protected-resource/mcp/route";
import { GET as rootDocument } from "@/app/.well-known/oauth-protected-resource/route";
import { POST as answerRoute } from "@/app/api/mcp-sign-in/route";
import { POST as mcp } from "@/app/mcp/route";
import { POST as tokenRoute } from "@/app/oauth/token/route";
import { getAppDb, resetAppDbForTests } from "@/lib/app-db/connection";
import { clientOfToken, createMcpClient, deleteMcpClient } from "@/lib/app-db/mcpClientRepository";
import { runMigrations } from "@/lib/app-db/migrations";
import { giveCode, tradeCode, tradeRefresh } from "@/lib/app-db/mcpSignInRepository";
import { proxy } from "@/proxy";
import { benchAddress } from "./clients";
import { isChatGptRedirect, readSignInRequest } from "./signIn";

/** Signing in, as ChatGPT does it: read where, ask the user, trade the code, use the token, renew it. */

let root: string;
beforeEach(() => { root = mkdtempSync(join(tmpdir(), "bench-signin-")); process.env.ACTUAL_BENCH_DB_PATH = join(root, "db.sqlite"); delete process.env.ACTUAL_BENCH_AUTH; resetAppDbForTests(); });
afterEach(() => { resetAppDbForTests(); delete process.env.ACTUAL_BENCH_DB_PATH; delete process.env.ACTUAL_BENCH_AUTH; rmSync(root, { recursive: true, force: true }); });

const BENCH = "https://bench.example.com", BACK = "https://chatgpt.com/connector_platform_oauth_redirect";
const VERIFIER = "v".repeat(50), CHALLENGE = createHash("sha256").update(VERIFIER).digest("base64url");
const connect = (more: object = {}) => createMcpClient(getAppDb(), { label: "ChatGPT", connectionFingerprint: "budget-a", access: "read", timeZone: "UTC", address: BENCH, ...more });
const get = (host = "bench.example.com") => new Request("http://127.0.0.1:3000/x", { headers: { host } });
const asks = (id: string, more: Record<string, string> = {}) => new URLSearchParams({ response_type: "code", client_id: id, redirect_uri: BACK, state: "s 1&2", code_challenge: CHALLENGE, code_challenge_method: "S256", resource: `${BENCH}/mcp`, ...more });
const decide = async (query: URLSearchParams, allow = true) => { const r = await answerRoute(new Request("http://x/api/mcp-sign-in", { method: "POST", body: JSON.stringify({ query: query.toString(), allow }) })); return { status: r.status, body: await r.json() }; };
const trade = async (form: Record<string, string>, headers: Record<string, string> = {}) => { const r = await tokenRoute(new Request("http://x/oauth/token", { method: "POST", body: new URLSearchParams(form), headers })); return { status: r.status, body: await r.json(), headers: r.headers }; };
const use = (token: string | null) => mcp(new Request("http://x/mcp", { method: "POST", body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }), headers: { "content-type": "application/json", accept: "application/json, text/event-stream", "mcp-protocol-version": "2025-06-18", host: "bench.example.com", ...(token ? { authorization: `Bearer ${token}` } : {}) } }));
const codeFor = async (id: string) => new URL((await decide(asks(id))).body.url).searchParams.get("code")!;

it("signs in from the first refusal to a renewed token", async () => {
  const { client, token: secret } = connect();
  const refused = await use(null);
  expect(refused.status).toBe(401); expect(refused.headers.get("www-authenticate")).toContain(`resource_metadata="${BENCH}/.well-known/oauth-protected-resource/mcp"`);
  const resource = await resourceDocument(get()).json(); expect(resource).toMatchObject({ resource: `${BENCH}/mcp`, authorization_servers: [BENCH] }); expect(await rootDocument(get()).json()).toEqual(resource);
  const server = await serverDocument(get()).json();
  expect(server).toMatchObject({ issuer: BENCH, authorization_endpoint: `${BENCH}/oauth/authorize`, token_endpoint: `${BENCH}/oauth/token`, code_challenge_methods_supported: ["S256"], authorization_response_iss_parameter_supported: true }); expect(server.registration_endpoint).toBeUndefined();

  const back = new URL((await decide(asks(client.id))).body.url);
  expect(back.origin + back.pathname).toBe(BACK); expect(back.searchParams.get("state")).toBe("s 1&2"); expect(back.searchParams.get("iss")).toBe(BENCH);
  const form = { grant_type: "authorization_code", code: back.searchParams.get("code")!, redirect_uri: BACK, code_verifier: VERIFIER, resource: `${BENCH}/mcp`, client_id: client.id, client_secret: secret };
  const first = await trade(form);
  expect(first.status).toBe(200); expect(first.headers.get("cache-control")).toBe("no-store"); expect(first.body).toMatchObject({ token_type: "Bearer", expires_in: 3600 });
  expect((await use(first.body.access_token)).status).toBe(200);

  const basic = { authorization: `Basic ${Buffer.from(`${client.id}:${secret}`).toString("base64")}` };
  const second = await trade({ grant_type: "refresh_token", refresh_token: first.body.refresh_token }, basic);
  expect(second.status).toBe(200); expect(second.body.refresh_token).not.toBe(first.body.refresh_token); expect((await use(second.body.access_token)).status).toBe(200);

  const kept = JSON.stringify(getAppDb().prepare("SELECT * FROM mcp_sign_ins").all()) + JSON.stringify(getAppDb().prepare("SELECT * FROM mcp_clients").all());
  for (const plain of [secret, form.code, first.body.access_token, second.body.refresh_token]) expect(kept).not.toContain(plain);
  deleteMcpClient(getAppDb(), client.id);
  expect((await use(second.body.access_token)).status).toBe(401); expect(getAppDb().prepare("SELECT COUNT(*) AS n FROM mcp_sign_ins").get()).toEqual({ n: 0 });
});

it("gives nothing for a wrong secret, code, verifier, return address or resource, and none of its secrets is a token", async () => {
  const { client, token: secret } = connect(), other = connect();
  const good = { grant_type: "authorization_code", redirect_uri: BACK, code_verifier: VERIFIER, client_id: client.id, client_secret: secret };
  const why = async (more: Record<string, string>) => { const r = await trade({ ...good, code: await codeFor(client.id), ...more }); return `${r.status} ${r.body.error}`; };
  expect(await why({ client_secret: other.token })).toBe("401 invalid_client"); expect(await why({ client_id: other.client.id })).toBe("401 invalid_client"); expect(await why({ client_secret: "" })).toBe("401 invalid_client");
  expect(await why({ code: "abmcc_x" })).toBe("400 invalid_grant"); expect(await why({ code: await codeFor(other.client.id) })).toBe("400 invalid_grant");
  expect(await why({ code_verifier: "w".repeat(50) })).toBe("400 invalid_grant"); expect(await why({ code_verifier: "" })).toBe("400 invalid_grant");
  expect(await why({ redirect_uri: "https://chatgpt.com/connector/oauth/other" })).toBe("400 invalid_grant"); expect(await why({ resource: "https://elsewhere.example/mcp" })).toBe("400 invalid_target");
  expect(await why({ grant_type: "client_credentials" })).toBe("400 unsupported_grant_type");
  const code = await codeFor(client.id), tokens = (await trade({ ...good, code: await codeFor(client.id) })).body;
  for (const no of [secret, code, tokens.refresh_token, client.id]) expect((await use(no)).status).toBe(401);
  expect((await trade({ ...good, code }, { origin: "https://evil.example" })).status).toBe(403);
});

it("ends a sign-in whose code or refresh token comes back, but not for two requests at once", () => {
  const db = getAppDb(), { client } = connect(), t = (s: number) => new Date(Date.parse("2026-06-01T10:00:00Z") + s * 1000);
  const start = (at: number) => { const code = giveCode(db, client.id, BACK, CHALLENGE, t(at)); return { code, trade: (now: number) => tradeCode(db, client, { code, redirectUri: BACK, verifier: VERIFIER }, t(now)) }; };
  const a = start(0), first = a.trade(10)!, bystander = start(0).trade(5)!;
  expect(clientOfToken(db, first.accessToken, t(20))?.id).toBe(client.id); expect(a.trade(30)).toBeNull(); expect(clientOfToken(db, first.accessToken, t(31))).toBeNull();
  const again = tradeRefresh(db, client, bystander.refreshToken, t(40))!; expect(again).not.toBeNull(); expect(tradeRefresh(db, client, bystander.refreshToken, t(60))).not.toBeNull();
  expect(tradeRefresh(db, client, bystander.refreshToken, t(200))).toBeNull(); expect(clientOfToken(db, again.accessToken, t(201))).toBeNull(); expect(tradeRefresh(db, client, again.refreshToken, t(201))).toBeNull();
  expect(start(0).trade(121)).toBeNull();
  const hour = start(0).trade(1)!; expect(clientOfToken(db, hour.accessToken, t(3600))).not.toBeNull(); expect(clientOfToken(db, hour.accessToken, t(3602))).toBeNull(); expect(tradeRefresh(db, client, hour.refreshToken, t(3602))).not.toBeNull();
});

it("sends the user back only to ChatGPT, and says no in the app's own terms", async () => {
  const { client } = connect(), db = getAppDb(), kind = (more: Record<string, string>) => readSignInRequest(db, asks(client.id, more));
  for (const uri of ["https://chatgpt.com.evil.example/connector_platform_oauth_redirect", "http://chatgpt.com/connector_platform_oauth_redirect", `${BACK}?x=1`, `${BACK}/`, "https://chatgpt.com/connector/oauth/a/../../b", "https://chatgpt.com/connector/oauth/a?b", "https://evil.example", ""]) { expect(isChatGptRedirect(uri)).toBe(false); expect(kind({ redirect_uri: uri }).kind).toBe("invalid"); }
  expect(isChatGptRedirect("https://chatgpt.com/connector/oauth/AbC_12-3")).toBe(true);
  expect(kind({ client_id: "nobody" }).kind).toBe("invalid"); expect(readSignInRequest(db, new URLSearchParams(`${asks(client.id)}&redirect_uri=https://evil.example`)).kind).toBe("invalid");
  for (const [more, error] of [[{ response_type: "token" }, "unsupported_response_type"], [{ code_challenge_method: "plain" }, "invalid_request"], [{ code_challenge: "" }, "invalid_request"], [{ resource: "https://elsewhere.example/mcp" }, "invalid_target"]] as const) {
    const asked = kind(more); if (asked.kind !== "refuse") throw new Error(asked.kind);
    const url = new URL(asked.url); expect(url.origin).toBe("https://chatgpt.com"); expect(url.searchParams.get("error")).toBe(error); expect(url.searchParams.get("iss")).toBe(BENCH); expect(url.searchParams.has("code")).toBe(false);
  }
  const no = new URL((await decide(asks(client.id), false)).body.url); expect(no.searchParams.get("error")).toBe("access_denied"); expect(no.searchParams.has("code")).toBe(false); expect(no.searchParams.get("iss")).toBe(BENCH);
  expect((await decide(asks("nobody"))).status).toBe(400); expect(db.prepare("SELECT COUNT(*) AS n FROM mcp_sign_ins").get()).toEqual({ n: 0 });
  // An app with a token of its own does not sign in.
  expect(readSignInRequest(db, asks(connect({ address: null }).client.id)).kind).toBe("invalid");
});

it("has no sign-in without a password, or before such an app is connected, and none after its last day", async () => {
  connect({ address: null }); expect(serverDocument(get()).status).toBe(404); expect((await use(null)).headers.get("www-authenticate")).toBe('Bearer realm="Actual Bench"');
  const { client, token: secret } = connect(); expect(serverDocument(get()).status).toBe(200);
  const code = await codeFor(client.id), form = { grant_type: "authorization_code", code, redirect_uri: BACK, code_verifier: VERIFIER, client_id: client.id, client_secret: secret };
  process.env.ACTUAL_BENCH_AUTH = "none";
  expect(serverDocument(get()).status).toBe(404); expect(resourceDocument(get()).status).toBe(404); expect((await trade(form)).status).toBe(404); expect((await decide(asks(client.id))).status).toBe(400);
  delete process.env.ACTUAL_BENCH_AUTH;
  getAppDb().prepare("UPDATE mcp_clients SET expires_on = '2026-01-31' WHERE id = ?").run(client.id);
  expect((await trade(form)).body.error).toBe("invalid_grant"); expect(readSignInRequest(getAppDb(), asks(client.id))).toMatchObject({ kind: "invalid", message: expect.stringContaining("ended with 2026-01-31") });
});

it("adds the sign-in to an older database without touching the apps there", async () => {
  const db = getAppDb(), { client, token } = connect({ address: null });
  db.exec("DROP TABLE mcp_sign_ins; ALTER TABLE mcp_clients DROP COLUMN address"); db.prepare("UPDATE app_meta SET value = '79' WHERE key = 'schema_version'").run();
  runMigrations(db); runMigrations(db);
  expect(clientOfToken(db, token)).toMatchObject({ id: client.id, address: null }); expect((await use(token)).status).toBe(200);
  const later = connect(); expect(await codeFor(later.client.id)).toMatch(/^abmcc_/);
});

it("describes only an address the user gave", async () => {
  connect(); expect((await serverDocument(get("evil.example")).json()).issuer).toBe(BENCH);
  connect({ address: "https://two.example.com/mcp" });
  expect(serverDocument(get("evil.example")).status).toBe(404); expect((await serverDocument(get("two.example.com")).json()).issuer).toBe("https://two.example.com");
  for (const bad of ["http://bench.example.com", "https://a:b@bench.example.com", "https://bench.example.com/other", "bench.example.com", ""]) { expect(benchAddress(bad)).toBeNull(); expect(() => connect({ address: bad })).toThrow("https address"); }
});

it("asks for Bench's password before the page that allows an app, and lets ChatGPT's window find its way back", () => {
  const visit = (path: string, method = "GET") => proxy(new NextRequest(`https://bench.example.com${path}`, { method }));
  const page = visit("/oauth/authorize?client_id=a&state=b"), login = new URL(page.headers.get("location")!);
  expect(login.pathname).toBe("/login"); expect(login.searchParams.get("next")).toBe("/oauth/authorize?client_id=a&state=b");
  expect(visit(`/login${login.search}`).headers.has("cross-origin-opener-policy")).toBe(false); expect(visit(`/login${login.search}`).headers.get("content-security-policy")).toContain("frame-ancestors 'none'");
  expect(visit("/login?next=%2Faccounts").headers.get("cross-origin-opener-policy")).toBe("same-origin");
  expect(visit("/api/mcp-sign-in", "POST").status).toBe(401);
  for (const open of ["/oauth/token", "/.well-known/oauth-authorization-server", "/.well-known/oauth-protected-resource", "/.well-known/oauth-protected-resource/mcp"]) expect(visit(open).headers.has("location")).toBe(false);
});
