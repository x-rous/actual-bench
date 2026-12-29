import { failureOf } from "./failure";
import { runAiTool, TOOL_FAILED } from "./tools/run";
import type { ToolSource } from "./tools/source";

const withAccounts = (accounts: () => Promise<unknown>) => ({ today: "2026-06-15", accounts, insights: accounts }) as unknown as ToolSource;
const fails = (error: unknown) => withAccounts(async () => { throw error; });

let log: jest.SpyInstance;
beforeEach(() => { log = jest.spyOn(console, "error").mockImplementation(() => undefined); });
afterEach(() => log.mockRestore());

it.each([
  ["a server that is away", Object.assign(new Error("x"), { code: "network-failure" }), "connection"],
  ["a server the browser cannot reach", new TypeError("Failed to fetch"), "unknown"],
  ["an HTTP API server that does not answer", { kind: "api", status: 0, message: "x" }, "connection"],
  ["an HTTP API server that is busy", { kind: "api", status: 503, message: "x" }, "connection"],
  ["a refused key", { kind: "api", status: 401, message: "x" }, "connection"],
  ["a request the HTTP API server could not work with", { kind: "api", status: 500, message: "x" }, "unknown"],
  ["a mistake in the code", new TypeError("Cannot read properties of undefined"), "bench"],
])("tells %s apart", (_what, error, kind) => expect(failureOf(error).kind).toBe(kind));

it("leaves a trace of a failure without what was asked, or any name or figure", async () => {
  const answer = await runAiTool(fails(new TypeError("Cannot read Holiday Fund 1,234.56")), "get_account_balance", { account: "Secret Savings" });
  expect(answer).toMatchObject({ ok: false, kind: "bench", error: expect.stringContaining("Bench itself") });
  const line = log.mock.calls.flat().join(" ");
  expect(line).toContain("get_account_balance failed"); expect(line).toContain("TypeError"); expect(line).toContain("failure.test");
  expect(line).not.toMatch(/Holiday|1,234|Secret/);
  expect(JSON.stringify(answer)).not.toMatch(/Holiday|1,234/);
});

it("does not call a question that was wrong a failure", async () => {
  const answer = await runAiTool(withAccounts(async () => Object.assign([], { facts: { accounts: [] } })), "get_account_balance", { account: "Nowhere" });
  expect(answer).toMatchObject({ ok: false, kind: "asked" });
  expect(log).not.toHaveBeenCalled();
});

it("does not ask for a better query when the budget could not be reached", async () => {
  const query = (error: unknown) => runAiTool({ query: async () => { throw error; } } as unknown as ToolSource, "run_query", { table: "payees", select: ["name"] });
  expect(await query({ kind: "api", status: 0, message: "x" })).toMatchObject({ kind: "connection", error: expect.not.stringContaining("correct the query") });
  expect(await query(new Error("no such column"))).toMatchObject({ kind: "asked", error: expect.stringContaining("correct the query") });
  expect(await runAiTool(fails(new Error("x")), "get_account_balance", { account: "A" })).toMatchObject({ error: TOOL_FAILED });
});
