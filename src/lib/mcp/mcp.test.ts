/** @jest-environment node */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { proxy } from "@/proxy";
import { NextRequest } from "next/server";
import { AI_TOOLS } from "@/lib/ai/tools/definitions";
import { claimAiChange, endAiChange, finishAiChange, getAiChange, reportAiChange, saveAiChange, undoMark } from "@/lib/app-db/aiChangeRepository";
import { changeAiSkills } from "@/lib/app-db/aiSkillRepository";
import { getAppDb, resetAppDbForTests } from "@/lib/app-db/connection";
import { repointConnectionReferences } from "@/lib/app-db/connectionReferences";
import { runMigrations } from "@/lib/app-db/migrations";
import { clientOfToken, createMcpClient, deleteMcpClient, listMcpCalls, listMcpClients, logMcpCall } from "@/lib/app-db/mcpClientRepository";
import { closeNodeRuntime } from "@/lib/actual/runtime/nodeHost";
import { runKeptTask } from "@/lib/workers/keptWorkers";
import { POST } from "@/app/mcp/route";
import { dayIn, isExpired, MCP_CALLS_KEPT, type McpAccess } from "./clients";
import { questionText } from "./confirm";
import { mcpInstructions } from "./instructions";
import { EVERYDAY } from "./server";
import { mcpTaskHandlers } from "./worker";

jest.mock("@/lib/workers/keptWorkers", () => ({ runKeptTask: jest.fn() }));
let enrolled = true;
jest.mock("@/lib/credentials/unattendedCredentials", () => ({ ...jest.requireActual("@/lib/credentials/unattendedCredentials"), hasSyncCredential: () => enrolled, listSyncCredentialMeta: () => [{ connectionFingerprint: "budget-a", budgetSyncId: "b1" }] }));
jest.mock("@/lib/actual/runtime/nodeHost", () => ({ ...jest.requireActual("@/lib/actual/runtime/nodeHost"), closeNodeRuntime: jest.fn(async () => undefined) }));
let transport: Record<string, unknown> = {};
jest.mock("@/lib/actual/serverTransport", () => ({ resolveServerConnection: () => ({ id: "c", mode: "browser-api", budgetSyncId: "b1" }), openServerTransport: () => transport }));

let root: string;
type Db = ReturnType<typeof getAppDb>;
beforeEach(() => { enrolled = true; jest.mocked(closeNodeRuntime).mockClear(); root = mkdtempSync(join(tmpdir(), "bench-mcp-")); process.env.ACTUAL_BENCH_DB_PATH = join(root, "db.sqlite"); resetAppDbForTests(); jest.mocked(runKeptTask).mockReset().mockImplementation(async () => ({ status: "done", output: { ok: true, text: "Spent: 5.00" } })); });
afterEach(() => { resetAppDbForTests(); delete process.env.ACTUAL_BENCH_DB_PATH; rmSync(root, { recursive: true, force: true }); });

const connect = (connectionFingerprint = "budget-a", access: McpAccess = "read") => createMcpClient(getAppDb(), { label: "Laptop", connectionFingerprint, access, timeZone: "Asia/Dubai" });
const send = (token: string | null, method: string, params: object = {}, headers: Record<string, string> = {}) => POST(new Request("http://bench.test/mcp", {
  method: "POST", body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  headers: { "content-type": "application/json", accept: "application/json, text/event-stream", "mcp-protocol-version": "2025-06-18", ...(token ? { authorization: `Bearer ${token}` } : {}), ...headers },
}));
const resultOf = async (response: Response) => { const text = await response.text(); return JSON.parse(/^data: (.*)$/m.exec(text)?.[1] ?? text).result; };

it("answers only to a token of its own, and not to a web page", async () => {
  const { token, client } = connect();
  expect((await send(null, "tools/list")).status).toBe(401);
  expect((await send(`${token}x`, "tools/list")).status).toBe(401);
  expect((await send(token, "tools/list", {}, { origin: "http://bench.test" })).status).toBe(403);
  expect((await send(token, "tools/list")).status).toBe(200);
  deleteMcpClient(getAppDb(), client.id);
  expect((await send(token, "tools/list")).status).toBe(401);
});

it("lets an app in through its last day, in the user's time zone, and says plainly when it is over", async () => {
  const make = (expiresOn: string | null, timeZone = "Asia/Dubai") => createMcpClient(getAppDb(), { label: "Phone", connectionFingerprint: "budget-a", access: "read", timeZone, expiresOn });
  const today = dayIn("Asia/Dubai"), { token, client } = make(today);
  expect(client.expiresOn).toBe(today); expect((await send(token, "tools/list")).status).toBe(200); expect(make(null).client.expiresOn).toBeNull();
  // The day ends in Dubai at 20:00 UTC.
  const last = { expiresOn: "2026-06-30", timeZone: "Asia/Dubai" };
  expect(isExpired(last, new Date("2026-06-30T19:59:59Z"))).toBe(false); expect(isExpired(last, new Date("2026-06-30T20:00:00Z"))).toBe(true); expect(isExpired({ ...last, expiresOn: null }, new Date("2099-01-01"))).toBe(false);
  getAppDb().prepare("UPDATE mcp_clients SET expires_on = '2026-01-31' WHERE id = ?").run(client.id);
  const refused = await send(token, "tools/call", { name: "get_spending", arguments: {} });
  expect(refused.status).toBe(401); expect((await refused.json()).error.message).toContain("ended with 2026-01-31. The user can connect it again"); expect(runKeptTask).not.toHaveBeenCalled(); expect(listMcpCalls(getAppDb(), client.id)).toEqual([]);
  expect(() => make("2020-01-01")).toThrow("in the past"); expect(() => make("2027-02-30")).toThrow("exists");
});

it("notes each call without what was asked or answered, keeps the latest, and forgets them with the app", async () => {
  const { token, client } = connect("budget-a", "suggest"), other = connect(), log = () => listMcpCalls(getAppDb(), client.id);
  await send(token, "tools/list"); expect(log()).toEqual([]);
  await call(token, "get_spending", { payee: "Secret Shop" }); await call(token, "get_spending", { nonsense: 1 }); await call(token, "get_change", {});
  expect(log().map((c) => [c.tool, c.ok])).toEqual([["get_change", true], ["get_spending", false], ["get_spending", true]]);
  expect(log()[2]).toMatchObject({ sizeBytes: "Spent: 5.00".length }); expect(log()[2].tookMs).toBeGreaterThanOrEqual(0);
  const kept = JSON.stringify(getAppDb().prepare("SELECT * FROM mcp_calls").all()); expect(kept).not.toContain("Secret"); expect(kept).not.toContain("Spent");
  await call(other.token, "get_spending", {});
  for (let i = 0; i < MCP_CALLS_KEPT + 5; i++) logMcpCall(getAppDb(), client.id, { at: "2026-06-01T00:00:00Z", tool: `t${i}`, ok: true, sizeBytes: 1, tookMs: 1 });
  expect(log()).toHaveLength(MCP_CALLS_KEPT); expect(log()[0].tool).toBe(`t${MCP_CALLS_KEPT + 4}`); expect(listMcpCalls(getAppDb(), other.client.id)).toHaveLength(1);
  expect(getAppDb().prepare("SELECT COUNT(*) AS n FROM mcp_calls").get()).toEqual({ n: MCP_CALLS_KEPT + 1 });
  deleteMcpClient(getAppDb(), client.id); expect(log()).toEqual([]);
  logMcpCall(getAppDb(), client.id, { at: "2026-06-01T00:00:00Z", tool: "late", ok: true, sizeBytes: 1, tookMs: 1 }); expect(log()).toEqual([]);
});

it("answers although a call cannot be noted", async () => {
  const { token } = connect(); getAppDb().exec("DROP TABLE mcp_calls");
  expect((await call(token, "get_spending", {})).text).toBe("Spent: 5.00");
});

it("keeps the apps there are when the database is upgraded", () => {
  const { token, client } = connect(), db = getAppDb();
  // As version 78 left it.
  db.exec("DROP TABLE mcp_calls; ALTER TABLE mcp_clients DROP COLUMN expires_on");
  db.prepare("UPDATE app_meta SET value = '78' WHERE key = 'schema_version'").run();
  runMigrations(db);
  expect(clientOfToken(db, token)).toMatchObject({ id: client.id, label: "Laptop", expiresOn: null });
  logMcpCall(db, client.id, { at: "2026-06-01T00:00:00Z", tool: "find", ok: true, sizeBytes: 1, tookMs: 1 }); expect(listMcpCalls(db, client.id)).toHaveLength(1);
});

it("keeps only the hash of a token", () => {
  const { token } = connect();
  expect(JSON.stringify(getAppDb().prepare("SELECT * FROM mcp_clients").all())).not.toContain(token.slice(6));
  expect(JSON.stringify(listMcpClients(getAppDb()))).not.toContain("hash");
});

it("offers every lookup as read-only, and runs one on the app's own budget whatever it asks for", async () => {
  const { token } = connect();
  const { tools } = await resultOf(await send(token, "tools/list"));
  expect(tools.map((t: { name: string }) => t.name).sort()).toEqual(Object.keys(AI_TOOLS).sort());
  expect(tools.every((t: { annotations: { readOnlyHint: boolean }; inputSchema: { properties: object } }) => t.annotations.readOnlyHint && !("show" in t.inputSchema.properties))).toBe(true);
  const result = await resultOf(await send(token, "tools/call", { name: "get_spending", arguments: { period: "last-month" } }));
  expect(result.content[0].text).toBe("Spent: 5.00");
  expect(runKeptTask).toHaveBeenCalledWith("budget-a", "mcp.lookup", expect.objectContaining({ connectionFingerprint: "budget-a", tool: "get_spending" }));
  expect((await resultOf(await send(token, "tools/call", { name: "get_spending", arguments: { connectionFingerprint: "budget-b" } }))).isError).toBe(true);
});

const plan = (step: object) => ({ title: "Budget", items: [{ what: "Food", now: "1.00", next: "2.00", steps: [step] }], warnings: [] });
const amount = { do: "budget", month: "2026-06", categoryId: "food", before: 100, after: 200 };
const task = (outputs: Record<string, unknown>) => jest.mocked(runKeptTask).mockImplementation(async (_key, kind) => ({ status: "done", output: outputs[kind] }));
const names = async (token: string) => (await resultOf(await send(token, "tools/list"))).tools.map((t: { name: string }) => t.name) as string[];
const call = async (token: string, name: string, args: object) => { const r = await resultOf(await send(token, "tools/call", { name, arguments: args })); return { text: r.content[0].text as string, isError: !!r.isError }; };

it("lists an app's own latest changes without an id, and nobody else's", async () => {
  const { token, client } = connect("budget-a", "suggest");
  expect((await call(token, "get_change", {})).text).toBe("This app has not prepared any change yet.");
  const own = saveAiChange(getAppDb(), "b1", { ...plan(amount), title: "Mine" }, client), done = saveAiChange(getAppDb(), "b1", { ...plan(amount), title: "Done" }, client);
  saveAiChange(getAppDb(), "b1", { ...plan(amount), title: "Of the assistant" }, null); saveAiChange(getAppDb(), "b1", { ...plan(amount), title: "Of another app" }, connect("budget-a", "suggest").client);
  claimAiChange(getAppDb(), "b1", done.id, "decline");
  const { text } = await call(token, "get_change", {});
  expect(text).toContain(`${own.id}: Mine. Prepared ${dayIn("Asia/Dubai")}, waiting for the user in Actual Bench.`); expect(text).toContain("Done. Prepared"); expect(text).toContain("declined by the user"); expect(text).not.toContain("Of ");
  expect((await call(token, "get_change", { id: own.id })).text).toContain("State: waiting");
});

it("lets an app that may suggest prepare a change, and nothing more", async () => {
  const { token } = connect("budget-a", "suggest");
  expect(await names(token)).toEqual(expect.arrayContaining(["change_budget", "get_change"]));
  expect(await names(token)).not.toContain("apply_change");
  task({ "mcp.prepare": { ok: true, budgetSyncId: "b1", plan: plan(amount) } });
  const { text } = await call(token, "change_budget", { set: [{ category: "Food", amount: "2" }] }), id = /Change id: (\S+)/.exec(text)![1];
  expect(text).toContain("Food | 1.00 | 2.00"); expect(text).toContain("user applies or declines");
  expect(getAiChange(getAppDb(), "b1", id)).toMatchObject({ state: "waiting", app: "Laptop" });
  expect(getAiChange(getAppDb(), "b1", id)!.state).toBe("waiting");
});

it("stays small, and gives the longer forms when they are asked for", async () => {
  const { token } = connect("budget-a", "change"), sizeOf = async (query: string) => { const response = await POST(new Request(`http://bench.test/mcp${query}`, { method: "POST", body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }), headers: { "content-type": "application/json", accept: "application/json, text/event-stream", "mcp-protocol-version": "2025-06-18", authorization: `Bearer ${token}` } })), { tools } = await resultOf(response); return { size: JSON.stringify(tools).length, names: tools.map((t: { name: string }) => t.name) as string[] }; };
  const all = await sizeOf(""), few = await sizeOf("?tools=everyday");
  if (process.env.SHOW_SIZES) console.info(all.size, all.names.length, few.size, few.names.length);
  // What every connection costs before anything is asked. The three other servers for Actual send 42 to 46 KiB.
  expect(all.size).toBeLessThan(32 * 1024); expect(few.size).toBeLessThan(18 * 1024);
  expect(few.names).toEqual(expect.arrayContaining(["get_budget", "change_transactions", "apply_change"])); expect(few.names).not.toContain("prepare_change");
  const form = await call(token, "prepare_change", { subject: "names" });
  expect(form.isError).toBe(false); expect(form.text).toContain('"category-group"');
  expect(runKeptTask).not.toHaveBeenCalled();
  // An object written as text is what some models send.
  task({ "mcp.prepare": { ok: true, budgetSyncId: "b1", plan: plan(amount) } });
  await call(token, "prepare_change", { subject: "names", change: '{"items":[{"do":"delete","kind":"payee","name":"B"}]}' });
  expect(runKeptTask).toHaveBeenCalledWith("budget-a", "mcp.prepare", expect.objectContaining({ subject: "names", input: { items: [{ do: "delete", kind: "payee", name: "B" }] } }));
});

it("names only the tools an app has", async () => {
  const { token } = connect("budget-a", "change"), every = [...Object.keys(AI_TOOLS), ...await names(token)];
  const missingIn = (text: string, has: string[]) => every.filter((name) => !has.includes(name) && new RegExp(`\\b${name}\\b`).test(text));
  const few = every.filter((name) => (EVERYDAY as readonly string[]).includes(name) || ["change_budget", "change_transactions", "get_change", "apply_change", "undo_change"].includes(name));
  for (const access of ["read", "suggest", "change"] as const) expect(missingIn(mcpInstructions(access, [], true), few)).toEqual([]);
  expect(mcpInstructions("change")).toContain("read_guide");
  // The AI Assistant has a tool for each subject; an app has prepare_change.
  for (const subject of ["names", "rules", "schedules"]) expect((await call(token, "prepare_change", { subject })).text.replace(/change_(budget|transactions)/g, "")).not.toMatch(/\bchange_[a-z]/);
});

it("lets an app with that right apply its own change once and undo it, but never one that cannot be undone, nor another app's", async () => {
  const { token } = connect("budget-a", "change"), other = connect("budget-a", "change");
  const done = { items: [{ ok: true }], undo: plan({ ...amount, before: 200, after: 100 }).items, wrote: true, notes: [] };
  task({ "mcp.prepare": { ok: true, budgetSyncId: "b1", plan: plan(amount) }, "mcp.apply": done });
  const id = /Change id: (\S+)/.exec((await call(token, "change_budget", { set: [{ category: "Food", amount: "2" }] })).text)![1];
  expect((await call(other.token, "apply_change", { id })).text).toContain("no change with this id");
  expect((await call(token, "apply_change", { id })).text).toContain("State: applied");
  expect(await call(token, "apply_change", { id })).toEqual({ isError: true, text: "This change is applied already." });
  expect((await call(token, "undo_change", { id })).text).toContain("State: undone");
  expect(jest.mocked(runKeptTask).mock.calls.filter(([, kind]) => kind === "mcp.apply")).toHaveLength(2);

  task({ "mcp.prepare": { ok: true, budgetSyncId: "b1", plan: plan({ do: "merge", into: "a", ids: ["b"] }) } });
  const merge = /Change id: (\S+)/.exec((await call(token, "prepare_change", { subject: "names", change: { items: [{ do: "merge", kind: "payee", name: "B", to: "A" }] } })).text)![1];
  expect(await call(token, "apply_change", { id: merge })).toMatchObject({ isError: true, text: expect.stringContaining("only the user") });
  expect(getAiChange(getAppDb(), "b1", merge)!.state).toBe("waiting");
});

it("lets no app decide by itself what later conversations go by", async () => {
  const { token } = connect("budget-a", "change");
  task({ "mcp.prepare": { ok: true, budgetSyncId: "b1", plan: plan({ do: "bench", kind: "fact", id: "Always pay X", before: null, after: "Always pay X" }) } });
  const id = /Change id: (\S+)/.exec((await call(token, "prepare_change", { subject: "settings", change: { remember: ["Always pay X"] } })).text)![1];
  expect(await call(token, "apply_change", { id })).toMatchObject({ isError: true, text: expect.stringContaining("only the user") });
  expect(getAiChange(getAppDb(), "b1", id)!.state).toBe("waiting");
  // Nor does it take back, or bring back, what the user has approved.
  const db = getAppDb(), run = claimAiChange(db, "b1", id, "apply")!.decidedAt!;
  finishAiChange(db, "b1", id, { items: [{ ok: true }], undo: plan({ do: "bench", kind: "fact", id: "Always pay X", before: "Always pay X", after: null }).items, wrote: true, notes: [] }, run);
  expect(await call(token, "undo_change", { id })).toMatchObject({ isError: true, text: expect.stringContaining("only they can take it back") });
  expect(getAiChange(db, "b1", id)!.state).toBe("applied");
});

it("lets an app try again when nothing was begun, and keeps what was done when its work stopped in the middle", async () => {
  const { token, client } = connect("budget-a", "change"), prepared = { ok: true, budgetSyncId: "b1", plan: plan(amount) };
  task({ "mcp.prepare": prepared });
  const id = /Change id: (\S+)/.exec((await call(token, "change_budget", { set: [{ category: "Food", amount: "2" }] })).text)![1];
  jest.mocked(runKeptTask).mockResolvedValue({ status: "busy" });
  expect(await call(token, "apply_change", { id })).toMatchObject({ isError: true, text: expect.stringContaining("Try again") });
  expect(getAiChange(getAppDb(), "b1", id)!.state).toBe("waiting");

  jest.mocked(runKeptTask).mockImplementation(async (_key, _kind, input) => { reportAiChange(getAppDb(), "b1", id, (input as { run: string }).run, { items: [{ ok: true }], undo: plan(amount).items }); return { status: "failed", message: "stopped" }; });
  expect((await call(token, "apply_change", { id })).text).toContain("It can be undone.");

  // Disconnected while its request was still waiting: nothing is kept for it.
  jest.mocked(runKeptTask).mockImplementation(async () => { deleteMcpClient(getAppDb(), client.id); return { status: "done", output: prepared }; });
  expect(await call(token, "change_budget", { set: [{ category: "Food", amount: "2" }] })).toMatchObject({ isError: true, text: expect.stringContaining("not connected") });
});

it.each([
  ["it cannot keep them", (db: Db) => db.exec("ALTER TABLE ai_changes RENAME TO away"), "Not begun"],
  ["somebody gave up on this run", (db: Db, id: string, run: string) => endAiChange(db, "b1", id, run), "Not begun"],
  ["the budget was withdrawn", () => { enrolled = false; }, "may not open this budget"],
  ["the app was disconnected", (db: Db, _id: string, _run: string, client: string) => deleteMcpClient(db, client), "not connected"],
])("keeps every finished line before the next is written, and begins no other when %s", async (_when, happens, reason) => {
  const { client } = connect("budget-a", "change"), db = getAppDb(), tags = ["a", "b", "c"].map((id) => ({ id, name: id })), seen: unknown[] = [];
  const items = tags.map(({ id, name }) => ({ what: name, now: name, next: `${name}!`, steps: [{ do: "update" as const, kind: "tag" as const, id, before: { name }, after: { name: `${name}!` } }] }));
  const record = saveAiChange(db, "b1", { title: "Tags", items, total: 3, warnings: [] } as never, { id: client.id, label: client.label }), run = claimAiChange(db, "b1", record.id, "apply")!.decidedAt!;
  const kept = () => JSON.parse((db.prepare("SELECT outcome FROM ai_changes WHERE id = ?").get(record.id) as { outcome: string }).outcome).running;
  transport = { sync: async () => undefined, getTags: async () => tags.map((t) => ({ ...t })), updateTag: async (id: string, after: object) => { const { items: done, undo } = kept(); seen.push([id, done.length, undo.length]); Object.assign(tags.find((t) => t.id === id)!, after); if (id === "b") happens(db, record.id, run, client.id); } };
  const outcome = await mcpTaskHandlers["mcp.apply"]({ connectionFingerprint: "budget-a", today: "2026-06-10", items, clientId: client.id, budgetSyncId: "b1", id: record.id, run });
  expect(seen).toEqual([["a", 0, 0], ["b", 1, 1]]);
  expect(outcome).toMatchObject({ items: [{ ok: true }, { ok: true }, { ok: false, reason: expect.stringContaining(reason) }], undo: [{ what: "b" }, { what: "a" }] });
  // All of it reached the server, so the budget stays open for the next question.
  expect(closeNodeRuntime).not.toHaveBeenCalled();
});

it("gives up its copy of the budget when the server did not confirm a change, so no later lookup sends it", async () => {
  const { client } = connect("budget-a", "change"), db = getAppDb(), tag = { id: "a", name: "a" }; let syncs = 0;
  const items = [{ what: "a", now: "a", next: "b", steps: [{ do: "update" as const, kind: "tag" as const, id: "a", before: { name: "a" }, after: { name: "b" } }] }];
  const record = saveAiChange(db, "b1", { title: "Tags", items, total: 1, warnings: [] } as never, { id: client.id, label: client.label }), run = claimAiChange(db, "b1", record.id, "apply")!.decidedAt!;
  transport = { mode: "browser-api", sync: async () => { if ((syncs += 1) > 1) throw new Error("offline"); }, getTags: async () => [{ ...tag }], updateTag: async (_id: string, after: object) => { Object.assign(tag, after); } };
  expect(await mcpTaskHandlers["mcp.apply"]({ connectionFingerprint: "budget-a", today: "2026-06-10", items, clientId: client.id, budgetSyncId: "b1", id: record.id, run })).toMatchObject({ unsent: true, items: [{ ok: false, reason: expect.stringContaining("may not have arrived") }] });
  expect(closeNodeRuntime).toHaveBeenCalledTimes(1);
}, 15_000);

it("lists the skills of its budget that are on, and tells an app that may only read to prepare nothing", async () => {
  const db = getAppDb(), skill = { name: "groceries", title: "Check my groceries", description: "Groceries", text: "Look at {input} for $& and $1.", input: { label: "Which shop", needed: true }, changes: false, auto: true };
  changeAiSkills(db, "b1", { do: "save", skill }); changeAiSkills(db, "b1", { do: "switch", name: "debt-check", on: false });
  changeAiSkills(db, "another-budget", { do: "save", skill: { ...skill, name: "not-mine" } });
  const names = async (budget: string) => ((await resultOf(await send(connect(budget, "read").token, "prompts/list"))) as { prompts: { name: string }[] }).prompts.map((p) => p.name);
  const all = await names("budget-a");
  // A budget that is not known here still has the ones Bench brings.
  expect(await names("budget-c")).toContain("debt-check");
  expect(all).toEqual(expect.arrayContaining(["groceries", "monthly-review", "tidy-up"])); expect(all).not.toContain("debt-check"); expect(all).not.toContain("not-mine");
  const said = async (access: McpAccess, name: string, args = {}) => ((await resultOf(await send(connect("budget-a", access).token, "prompts/get", { name, arguments: args }))) as { messages: { content: { text: string } }[] }).messages[0].content.text;
  expect(await said("change", "groceries", { input: "the $& market" })).toMatch(/^Look at the \$& market for \$& and \$1\.\n\nThis request only looks things up/);
  expect(await said("read", "tidy-up")).toContain("No change can be prepared here"); expect(await said("suggest", "tidy-up")).not.toContain("No change can be prepared here");
  // What may be added can be left out.
  expect(await said("read", "monthly-review")).not.toContain("The user adds"); expect(await said("read", "monthly-review", { input: "March 2026" })).toContain("The user adds: March 2026");
});

it("records what was done again when that fails, without doing it twice, and says so when it cannot", async () => {
  const { token } = connect("budget-a", "change"), db = getAppDb(), done = { items: [{ ok: true }], undo: plan(amount).items, wrote: true, notes: [] };
  const prepared = async () => { task({ "mcp.prepare": { ok: true, budgetSyncId: "b1", plan: plan(amount) } }); return /Change id: (\S+)/.exec((await call(token, "change_budget", { set: [{ category: "Food", amount: "2" }] })).text)![1]; };
  const away = () => db.exec("ALTER TABLE ai_changes RENAME TO away"), back = () => db.exec("ALTER TABLE away RENAME TO ai_changes");
  const applies = () => jest.mocked(runKeptTask).mock.calls.filter(([, kind]) => kind === "mcp.apply").length;
  let id = await prepared();
  jest.mocked(runKeptTask).mockImplementation(async () => { away(); setTimeout(back, 300); return { status: "done", output: done }; });
  expect((await call(token, "apply_change", { id })).text).toContain("State: applied");
  expect(applies()).toBe(1);

  id = await prepared();
  jest.mocked(runKeptTask).mockImplementation(async () => { away(); return { status: "done", output: done }; });
  const timers = jest.spyOn(globalThis, "setTimeout");
  expect(await call(token, "apply_change", { id })).toMatchObject({ isError: true, text: expect.stringContaining("Do not repeat it") });
  const later = timers.mock.calls.find(([, ms]) => ms === 30_000)![0] as () => void;
  timers.mockRestore();
  back();
  // The database is back later: the outcome is still there, with the way back.
  later();
  expect(getAiChange(db, "b1", id)).toMatchObject({ state: "applied", outcome: { undo: [{}] } });
  expect(applies()).toBe(2);
}, 15_000);

it("follows its budget when the enrolment moves to the other connection mode", () => {
  connect();
  repointConnectionReferences(getAppDb(), "budget-a", "budget-a-direct");
  expect(listMcpClients(getAppDb())[0].connectionFingerprint).toBe("budget-a-direct");
});

it("is reached without a sign-in, unlike everything around it", () => {
  expect(proxy(new NextRequest("http://bench.test/mcp", { method: "POST" })).headers.get("location")).toBeNull();
  expect(proxy(new NextRequest("http://bench.test/mcp/other")).headers.get("location")).toContain("/login");
});

it("takes the day from the user's time zone", () => {
  expect(dayIn("Asia/Dubai", new Date("2026-06-30T21:30:00Z"))).toBe("2026-07-01");
  expect(dayIn("America/New_York", new Date("2026-06-30T21:30:00Z"))).toBe("2026-06-30");
});

/** A call as an app on the newest protocol makes it, saying what it can show. */
const callNew = async (token: string, name: string, args: object, can: object, more: object = {}) => {
  const response = await POST(new Request("http://bench.test/mcp", { method: "POST", body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args, ...more, _meta: { "io.modelcontextprotocol/protocolVersion": "2026-07-28", "io.modelcontextprotocol/clientInfo": { name: "t", version: "1" }, "io.modelcontextprotocol/clientCapabilities": can } } }),
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream", "mcp-protocol-version": "2026-07-28", "mcp-method": "tools/call", "mcp-name": name, authorization: `Bearer ${token}` } }));
  return await resultOf(response) as { resultType?: string; content?: { text: string }[]; isError?: boolean; requestState?: string; inputRequests?: Record<string, { method: string; params: { message: string } }> };
};

describe("asking the user inside the app", () => {
  const forms = { elicitation: { form: {} } }, done = { items: [{ ok: true }], undo: [{ ...plan({ ...amount, before: 200, after: 100 }).items[0], now: "2.00", next: "1.00" }], wrote: true, notes: [] };
  const waiting = (client: ReturnType<typeof connect>["client"]) => { task({ "mcp.apply": done }); return saveAiChange(getAppDb(), "b1", plan(amount), client).id; };
  const applies = () => jest.mocked(runKeptTask).mock.calls.filter(([, kind]) => kind === "mcp.apply").length, state = (id: string) => getAiChange(getAppDb(), "b1", id)!.state;
  const reply = (asked: { requestState?: string }, action: string) => ({ requestState: asked.requestState, inputResponses: { confirm: { action, ...(action === "accept" ? { content: {} } : {}) } } });

  it("shows the lines first, and writes only after a yes, once", async () => {
    const { token, client } = connect("budget-a", "change"), id = waiting(client);
    const asked = await callNew(token, "apply_change", { id }, forms);
    expect(asked.resultType).toBe("input_required"); expect(asked.inputRequests!.confirm.method).toBe("elicitation/create");
    expect(asked.inputRequests!.confirm.params.message).toBe("Apply this change to your budget? Food: 1.00 → 2.00."); expect(applies()).toBe(0); expect(state(id)).toBe("waiting");
    expect((await callNew(token, "apply_change", { id }, forms, reply(asked, "accept"))).content![0].text).toContain("State: applied"); expect(applies()).toBe(1);
    expect((await callNew(token, "apply_change", { id }, forms, reply(asked, "accept"))).content![0].text).toContain("applied already"); expect(applies()).toBe(1);

    const back = await callNew(token, "undo_change", { id }, forms); expect(back.inputRequests!.confirm.params.message).toBe("Undo this change? Food: 2.00 → 1.00."); expect(state(id)).toBe("applied");
    // The yes to applying it is none to undoing it.
    expect((await callNew(token, "undo_change", { id }, forms, reply(asked, "accept"))).content![0].text).toContain("belongs to another change"); expect(state(id)).toBe("applied");
    expect((await callNew(token, "undo_change", { id }, forms, reply(back, "accept"))).content![0].text).toContain("State: undone");
  });

  it("writes nothing after a no, no answer, or an answer that is not for this", async () => {
    const { token, client } = connect("budget-a", "change"), other = connect("budget-a", "change"), id = waiting(client), second = waiting(client), theirs = waiting(other.client);
    const said = async (more: object, on = id, by = token) => (await callNew(by, "apply_change", { id: on }, forms, more)).content![0].text, asked = await callNew(token, "apply_change", { id }, forms);
    expect(await said(reply(asked, "decline"))).toMatch(/^The user said no\. Nothing was written\. The change still waits/); expect(await said(reply(asked, "cancel"))).toMatch(/^The user did not answer/);
    expect(await said({ requestState: asked.requestState })).toMatch(/^The user did not answer/); expect(await said({ requestState: asked.requestState, inputResponses: { other: { action: "accept" } } })).toMatch(/^The user did not answer/);
    expect(await said(reply(asked, "accept"), second)).toContain("belongs to another change"); expect(await said(reply(asked, "accept"), theirs, other.token)).toContain("belongs to another change");
    expect(await said(reply({}, "accept"))).toContain("came too late"); expect(await said(reply({ requestState: `${asked.requestState}x` }, "accept"))).toContain("came too late");
    const real = Date.now; Date.now = () => real() + 11 * 60_000; try { expect(await said(reply(asked, "accept"))).toContain("came too late"); } finally { Date.now = real; }
    expect(applies()).toBe(0); for (const each of [id, second, theirs]) expect(state(each)).toBe("waiting");
  });

  it("asks again when a late report adds to what would be undone", async () => {
    const { token, client } = connect("budget-a", "change"), id = waiting(client), db = getAppDb(), run = claimAiChange(db, "b1", id, "apply")!.decidedAt!, [food] = done.undo;
    reportAiChange(db, "b1", id, run, { items: [], undo: [food] }); endAiChange(db, "b1", id, run); expect(state(id)).toBe("partly");
    const asked = await callNew(token, "undo_change", { id }, forms); expect(asked.inputRequests!.confirm.params.message).toBe("Undo this change? Food: 2.00 → 1.00.");
    const seen = getAiChange(db, "b1", id)!;
    finishAiChange(db, "b1", id, { items: [{ ok: false, reason: "x" }], undo: [{ ...food, what: "Rent" }, food], wrote: true, notes: [] }, run);
    expect(getAiChange(db, "b1", id)).toMatchObject({ state: seen.state, decidedAt: seen.decidedAt, outcome: { undo: [{ what: "Rent" }, { what: "Food" }] } });
    const before = applies();
    expect((await callNew(token, "undo_change", { id }, forms, reply(asked, "accept"))).content![0].text).toContain("came too late"); expect(applies()).toBe(before);
    // Also when it comes in between the answer and the taking up.
    expect(() => claimAiChange(db, "b1", id, "undo", undoMark(seen))).toThrow("has changed meanwhile"); expect(state(id)).toBe("partly");
    expect(claimAiChange(db, "b1", id, "undo", undoMark(getAiChange(db, "b1", id)!))).toMatchObject({ state: "undoing" });
  });

  it("does not ask an app that cannot show it, nor about what it may not apply", async () => {
    const { token, client } = connect("budget-a", "change");
    for (const can of [{}, { elicitation: { url: {} } }]) expect((await callNew(token, "apply_change", { id: waiting(client) }, can)).content![0].text).toContain("State: applied");
    expect((await callNew(token, "apply_change", { id: waiting(client) }, { elicitation: {} })).resultType).toBe("input_required");
    const merge = saveAiChange(getAppDb(), "b1", plan({ do: "merge", into: "a", ids: ["b"] }), client).id;
    expect((await callNew(token, "apply_change", { id: merge }, forms)).content![0].text).toContain("only the user"); expect((await callNew(token, "undo_change", { id: merge }, forms)).content![0].text).toContain("nothing to undo");
  });

  it("keeps the question within what an app shows, and says how much is missing", () => {
    const item = (i: number) => ({ what: `Line ${i} ${"x".repeat(400)}\nnext`, now: null, next: "1.00", steps: [] }), text = questionText({ plan: { title: "Many", items: Array.from({ length: 200 }, (_, i) => item(i)), warnings: ["Read this."] }, outcome: null }, "apply");
    const two = [{ what: "New tag #a", now: null, next: "made", steps: [] }, { what: "Tag #b", now: "there", next: null, steps: [] }];
    expect(questionText({ plan: { title: "Tags", items: two, warnings: [] }, outcome: null }, "apply")).toBe("Apply this change to your budget? Tags (2 lines). 1) New tag #a: made. 2) Tag #b: there → none.");
    expect(text.length).toBeLessThan(4_000); expect(text).toContain("Note: Read this."); expect(text).not.toContain("\n");
    const shown = text.match(/ \d+\) /g)!.length; expect(shown).toBeGreaterThan(5); expect(text).toContain(`And ${200 - shown} more, listed in Actual Bench`);
  });
});
