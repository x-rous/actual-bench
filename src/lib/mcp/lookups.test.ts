/** @jest-environment node */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createBudgetSource } from "@/features/ai-assistant/lib/budgetSource";
import { AI_TOOLS } from "@/lib/ai/tools/definitions";
import type { ToolSource } from "@/lib/ai/tools/source";
import { getAppDb, resetAppDbForTests } from "@/lib/app-db/connection";
import { createMcpClient } from "@/lib/app-db/mcpClientRepository";
import { keptWorkerInUse, runKeptTask } from "@/lib/workers/keptWorkers";
import { POST } from "@/app/mcp/route";
import { waitingFor } from "./answers";
import type { McpAccess } from "./clients";
import { mcpInstructions } from "./instructions";
import { wordsFor } from "./wording";
import { mcpTaskHandlers } from "./worker";

/** What an app gets back from a lookup, from its request to the budget and back. Only the thread and the budget are stand-ins. */

jest.mock("@/lib/workers/keptWorkers", () => ({ runKeptTask: jest.fn(), keptWorkerInUse: jest.fn(() => false) }));
jest.mock("@/lib/actual/serverTransport", () => ({ resolveServerConnection: () => ({ id: "c", mode: "http-api", budgetSyncId: "b1" }), openServerTransport: () => ({}) }));
jest.mock("@/features/ai-assistant/lib/budgetSource", () => ({ createBudgetSource: jest.fn() }));

let root: string, accounts: jest.Mock;
beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), "bench-mcp-lookups-")); process.env.ACTUAL_BENCH_DB_PATH = join(root, "db.sqlite"); resetAppDbForTests();
  jest.spyOn(console, "error").mockImplementation(() => undefined);
  accounts = jest.fn(async () => [{ id: "a", name: "Checking" }]);
  jest.mocked(createBudgetSource).mockReset().mockImplementation(() => ({ today: "2026-06-15", accounts, insights: async () => ({ facts: { accounts: [] }, categories: new Map(), excluded: [], notes: [] }), query: async () => [], loans: async () => [], schedules: async () => [], cards: async () => ({ cards: [], unreadable: 0 }), planNames: async () => ({ names: [], unreadable: 0 }), accountEntries: async () => [] }) as unknown as ToolSource);
  jest.mocked(runKeptTask).mockReset().mockImplementation(async (_key, kind, input) => ({ status: "done", output: await mcpTaskHandlers[kind as "mcp.lookup"](input) }));
  await mcpTaskHandlers["mcp.close"]();
});
afterEach(() => { jest.restoreAllMocks(); resetAppDbForTests(); delete process.env.ACTUAL_BENCH_DB_PATH; rmSync(root, { recursive: true, force: true }); });

const connect = (access: McpAccess = "read") => createMcpClient(getAppDb(), { label: "Laptop", connectionFingerprint: "budget-a", access, timeZone: "Asia/Dubai" }).token;
async function send(token: string, method: string, params: object, query = "") {
  const response = await POST(new Request(`http://bench.test/mcp${query}`, {
    method: "POST", body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream", "mcp-protocol-version": "2025-06-18", authorization: `Bearer ${token}` },
  }));
  const text = await response.text();
  return JSON.parse(/^data: (.*)$/m.exec(text)?.[1] ?? text).result;
}
async function call(token: string, name: string, args: object, query?: string) {
  const result = await send(token, "tools/call", { name, arguments: args }, query);
  return { text: result.content[0].text as string, isError: !!result.isError };
}
type Listed = { name: string; description: string; inputSchema: { properties: object; additionalProperties?: boolean } };
const listed = async (token: string, query?: string): Promise<Listed[]> => (await send(token, "tools/list", {}, query)).tools;

it("keeps what was read after a question that was wrong, and reads again after a failure", async () => {
  const token = connect(), opened = () => jest.mocked(createBudgetSource).mock.calls.length;
  expect(await call(token, "get_account_balance", { account: "Chekking" })).toMatchObject({ isError: true });
  await call(token, "get_account_balance", { account: "Chekking" });
  expect(opened()).toBe(1);
  accounts.mockRejectedValueOnce(new Error("fetch failed"));
  expect((await call(token, "get_account_balance", { account: "Checking" })).text).toContain("Could not reach the Actual server");
  await call(token, "get_account_balance", { account: "Chekking" });
  expect(opened()).toBe(2);
});

it("repairs small slips for apps as well, and says what a lookup takes for the rest", async () => {
  const token = connect(), sent = () => (jest.mocked(runKeptTask).mock.calls.at(-1)![2] as { input: object }).input;
  await call(token, "get_budget", { month: "2026-03", category: null });
  expect(sent()).toEqual({ period: "2026-03" });
  await call(token, "get_spending", { accounts: ["credit-card"], payee: "" });
  expect(sent()).toMatchObject({ account: "credit-card" });

  jest.mocked(runKeptTask).mockClear();
  const refused = await call(token, "get_spending", { month: "2026-03" });
  expect(refused.isError).toBe(true);
  expect(refused.text).toContain('"month"'); expect(refused.text).toContain("get_spending takes period, group_by");
  expect(refused.text).not.toContain("show");
  expect((await call(token, "get_spending", { show: "chart" })).isError).toBe(true);
  // Nothing has to be opened to say so.
  expect(runKeptTask).not.toHaveBeenCalled();
});

it("says what a change takes, and answers an empty one with its form", async () => {
  const token = connect("suggest");
  const refused = await call(token, "change_budget", { nonsense: 1 });
  expect(refused.isError).toBe(true); expect(refused.text).toContain('"nonsense"');
  expect((await call(token, "prepare_change", { subject: "names", change: null })).text).toContain("Call prepare_change again");
  expect((await call(token, "prepare_change", { subject: "payees" })).text).toContain("one of names, ");
  expect(runKeptTask).not.toHaveBeenCalled();
});

it("still shows apps the strict form of every tool", async () => {
  for (const tool of await listed(connect("change"))) expect([tool.name, tool.inputSchema.additionalProperties]).toEqual([tool.name, false]);
});

const ASSISTANT_ONLY = /paper ?clip|attach|beside the question|under (?:the|your) (?:answer|question)|\bshow\b.{0,20}\bchart/i;
const NAMES = [...Object.keys(AI_TOOLS).filter((name) => name.includes("_")), "change_budget", "change_transactions", "prepare_change", "get_change", "apply_change", "undo_change"];
const lacking = (text: string, tools: string[]) => NAMES.filter((name) => !tools.includes(name) && new RegExp(`\\b${name}\\b`).test(text));

it.each<[McpAccess, string]>([["read", ""], ["suggest", ""], ["change", ""], ["read", "?tools=everyday"], ["change", "?tools=everyday"]])("tells an app with %s%s nothing that only the AI Assistant has, and no tool it lacks", async (access, query) => {
  const token = connect(access), all = await listed(token, query), tools = all.map((t) => t.name), everyday = !!query;
  const said = all.map((t) => [t.name, JSON.stringify({ ...t, name: "", title: "" })]);
  said.push(["instructions", mcpInstructions(access, [], everyday)]);
  const asks: [string, object][] = [
    ["get_upcoming", { text: "Nowhere" }], ["get_spending", { period: "2027-01" }], ["get_account_balance", { account: "Checking", bank_says: "5.00" }], ["get_account_balance", { account: "x", nonsense: 1 }],
    ["check_statement", { account: "Checking" }], ["check_statement", { account: "Checking", file: "a.csv" }], ["check_statement", { account: "Checking", text: "Date,Amount,Description\n2026-06-01,-5.00,Shop\n2026-06-02,-6.00,Cafe" }],
    ["run_query", { table: "accounts", select: ["name"], account_types: ["loan"] }], ["get_cashflow_plan", {}],
  ];
  for (const [name, input] of asks) if (tools.includes(name)) said.push([name, (await call(token, name, input, query)).text]);
  for (const [name, text] of said) expect([name, ASSISTANT_ONLY.exec(text)?.[0], lacking(text, tools)]).toEqual([name, undefined, []]);
});

it("takes tools that are not there out of advice, and leaves the rest", () => {
  const advice = "That is in the future. For what is planned use get_upcoming, get_budget or get_cashflow_plan. Ask again.";
  expect(wordsFor(advice, ["get_upcoming", "get_budget", "get_cashflow_plan"])).toBe(advice);
  expect(wordsFor(advice, ["get_upcoming", "get_budget"])).toBe("That is in the future. For what is planned use get_upcoming or get_budget. Ask again.");
  expect(wordsFor(advice, [])).toBe("That is in the future. Ask again.");
  expect(wordsFor("Use change_names for it.", ["prepare_change"])).toBe("Use prepare_change (subject names) for it.");
});

it("says what an app waits for", () => {
  expect(waitingFor("budget-a")()).toContain("still being opened");
  jest.mocked(keptWorkerInUse).mockReturnValueOnce(true);
  expect(waitingFor("budget-a")()).toContain("one thing at a time");
});
