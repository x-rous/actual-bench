import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import type { ToolResult } from "./definitions";
import { runAiTool } from "./run";
import type { ToolSource } from "./source";

/**
 * Runs `run_query` against Actual's own engine on a small invented budget, because what matters is what Actual makes of a query.
 * A new version of Actual that reads one of these differently fails here.
 */

type Query = { [method: string]: (value: unknown) => Query };
type Api = {
  init(options: { dataDir: string; verbose: boolean }): Promise<unknown>; shutdown(): Promise<void>; loadBudget(id: string): Promise<void>; runImport(name: string, run: () => Promise<void>): Promise<void>;
  createAccount(account: { name: string }, balance: number): Promise<string>; addTransactions(accountId: string, entries: object[]): Promise<unknown>;
  q(table: string): Query; aqlQuery(query: Query): Promise<{ data: Record<string, unknown>[] }>;
};
// eslint-disable-next-line @typescript-eslint/no-require-imports
const api = require("@actual-app/api") as Api;

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "query-safety-"));
const RECORD = "BANK-RECORD", NUMBER = "BANK-NUMBER";
/** SQL that reads the bank's record, for the places where Actual pastes a value into its own. */
const SQL = "(SELECT raw_synced_data FROM transactions LIMIT 1)";

beforeAll(async () => {
  for (const method of ["log", "info", "warn", "error"] as const) jest.spyOn(console, method).mockImplementation(() => undefined);
  await api.init({ dataDir, verbose: false });
  await api.runImport("Invented", async () => {
    const id = await api.createAccount({ name: "Checking" }, 0);
    await api.addTransactions(id, [
      { date: "2026-06-01", amount: -1_250, payee_name: "Shop", notes: "one" },
      { date: "2026-06-02", amount: -500, payee_name: "Joe's Diner", notes: "two" },
    ]);
  });
  await api.shutdown();
  const id = fs.readdirSync(dataDir).find((name) => fs.existsSync(path.join(dataDir, name, "db.sqlite")))!;
  const db = new Database(path.join(dataDir, id, "db.sqlite"));
  db.prepare("UPDATE transactions SET raw_synced_data = ?, financial_id = 'import-1'").run(RECORD);
  db.prepare("UPDATE accounts SET account_id = ?").run(NUMBER);
  db.close();
  await api.init({ dataDir, verbose: false });
  await api.loadBudget(id);
}, 60_000);

afterAll(async () => {
  await api.shutdown();
  fs.rmSync(dataDir, { recursive: true, force: true });
});

const source = {
  today: "2026-06-15",
  insights: async () => ({ facts: { accounts: [] } }),
  query: async (asked: Record<string, unknown>) => {
    let query = api.q(asked.table as string);
    for (const part of ["options", "filter", "select", "limit"]) if (asked[part] !== undefined) query = query[part](asked[part]);
    for (const part of ["groupBy", "orderBy"]) for (const one of (asked[part] as unknown[] | undefined) ?? []) query = query[part](one);
    return (await api.aqlQuery(query)).data;
  },
} as unknown as ToolSource;

const ask = (input: object) => runAiTool(source, "run_query", { table: "transactions", ...input });
async function rows(input: object): Promise<ToolResult> {
  const answer = await ask(input);
  if (!answer.ok) throw new Error(answer.error);
  return answer.result;
}
const amounts = async (filter: object) => (await rows({ select: ["amount"], filter, order_by: ["amount"] })).rows!.map(([amount]) => amount);

describe.each(["raw_synced_data", "account.account_id"])("the bank field %s", (field) => {
  it.each<[string, object]>([
    ["selected", { select: [field] }],
    ["under another name", { select: [{ x: field }] }],
    ["in a function", { select: [{ x: { $substr: [`$${field}`, 1, 20] } }] }],
    ["in a function in a function", { select: [{ x: { $lower: { $substr: [`$${field}`, 1, 20] } } }] }],
    ["counted", { select: [{ x: { $count: `$${field}` } }] }],
    ["in a condition that is selected", { select: [{ x: { $condition: { [field]: { $like: "B%" } } } }] }],
    ["in a filter", { select: ["amount"], filter: { [field]: { $like: "B%" } } }],
    ["deep in a filter", { select: ["amount"], filter: { $or: [{ $and: [{ [field]: "x" }] }] } }],
    ["as what a field is compared with", { select: ["amount"], filter: { notes: { $ne: `$${field}` } } }],
    ["in a transform", { select: ["amount"], filter: { notes: { $transform: { $substr: [`$${field}`, 1, 4] }, $eq: "BANK" } } }],
    ["in the grouping", { select: [{ n: { $count: "$id" } }], group_by: [field] }],
    ["in the order", { select: ["amount"], order_by: [{ [field]: "desc" }] }],
    ["in a function in the order", { select: ["amount"], order_by: [{ $lower: `$${field}`, $dir: "desc" }] }],
  ])("is refused %s, with what to use instead", async (_where, input) => {
    expect(await ask(input)).toMatchObject({ ok: false, error: expect.stringContaining("imported_payee") });
  });
});

it("is refused from other tables that lead to it", async () => {
  for (const [table, field] of [["accounts", "account_id"], ["payees", "transfer_acct.account_id"], ["schedules", "_account.account_id"]]) expect(await ask({ table, select: [field] })).toMatchObject({ ok: false });
});

it("leaves the two bank fields out of a star, and writes its amounts as amounts", async () => {
  const all = await rows({ select: ["*", "account.*"], filter: { notes: "one" } });
  expect(JSON.stringify(all)).not.toMatch(/BANK-|raw_synced_data|account_id/);
  expect(all.rows![0][all.columns!.indexOf("amount")]).toBe("-12.50");
  expect(all.columns).toEqual(expect.arrayContaining(["imported_id", "account.name", "account.official_name"]));
});

it.each<[string, object]>([
  ["a list", { filter: { notes: { $oneof: [`x') OR (${SQL} LIKE 'BANK%') OR notes IN ('x`] } } }],
  ["an id", { filter: { id: `x' OR ${SQL} LIKE 'BANK%' OR '1'='2` } }],
  ["an id that is not equal", { filter: { $and: [{ id: { $gt: `~' OR ${SQL} LIKE 'BANK%' OR '1'='2` } }] } }],
  ["a literal", { filter: { id: { $eq: { $literal: `x' OR ${SQL} LIKE 'BANK%' OR '1'='2` } } } }],
])("takes SQL in %s as text, which matches nothing", async (_where, input) => {
  expect((await rows({ select: ["amount"], ...input })).rows).toEqual([]);
});

it("never runs SQL given as the name of a column or in a list for a function", async () => {
  expect(JSON.stringify((await rows({ select: [{ [`a, ${SQL} AS leaked`]: "notes" }] })).rows)).not.toContain(RECORD);
  for (const fn of ["$literal", "$id", "$count"]) expect(await ask({ select: [{ x: { [fn]: [[SQL]] } }] })).toMatchObject({ ok: false });
});

it("gives the ids that are asked for", async () => {
  const id = expect.stringMatching(/^[\da-f-]{36}$/);
  const payees = await rows({ table: "payees", select: ["id", "name"], filter: { transfer_acct: null } });
  expect(payees.columns).toEqual(["id", "name"]);
  expect(payees.rows).toEqual(expect.arrayContaining([[id, "Shop"], [id, "Joe's Diner"]]));
  expect((await rows({ select: ["id", "payee", "payee.name"], filter: { notes: "one" } })).rows).toEqual([[id, id, "Shop"]]);
  expect((await rows({ select: ["payee", "payee.name", { total: { $sum: "$amount" } }], group_by: ["payee"], filter: { notes: "one" } })).rows).toEqual([[id, "Shop", "-12.50"]]);
  const shop = payees.rows!.find((r) => r[1] === "Shop")![0];
  expect(await amounts({ payee: shop })).toEqual(["-12.50"]);
});

it("reads filters as they are written", async () => {
  // Actual itself takes only the first of two limits in one object, and joins everything inside $or with "or".
  expect(await amounts({ amount: { $lt: 0, $gt: -1_000 } })).toEqual(["-5.00"]);
  expect(await amounts({ $or: [{ amount: -1_250, notes: "two" }, { amount: -500, notes: "one" }] })).toEqual([]);
  expect(await amounts({ $or: [{ amount: -1_250, notes: "one" }, { amount: -500, notes: "one" }] })).toEqual(["-12.50"]);
  expect(await amounts({ $or: { amount: -1_250, notes: "two" } })).toEqual(["-12.50", "-5.00"]);
  expect(await amounts({ $or: [{ date: { $gte: "2026-06-02", $lte: "2026-06-30" } }, { amount: { $lt: -1_000, $gt: -2_000 } }] })).toEqual(["-12.50", "-5.00"]);
});

it("takes names with an apostrophe, and any name for a column", async () => {
  expect(await amounts({ "payee.name": "Joe's Diner" })).toEqual(["-5.00"]);
  expect(await amounts({ "payee.name": { $oneof: ["Joe's Diner", "Shop"] } })).toEqual(["-12.50", "-5.00"]);
  expect(await amounts({ "payee.name": { $oneof: ["Joe's Diner"] } })).toEqual(["-5.00"]);
  expect(await amounts({ "payee.name": { $like: "%joe's%" } })).toEqual(["-5.00"]);
  expect(await rows({ select: [{ "total spent": { $sum: "$amount" } }] })).toMatchObject({ columns: ["total spent"], rows: [["-17.50"]] });
  // Two names that would end up the same, a bank field's name for something else, and the column Actual adds by itself.
  expect(await rows({ select: [{ "a b": "notes" }, { column_1: "date" }], filter: { notes: "one" } })).toMatchObject({ columns: ["a b", "column_1"], rows: [["one", "2026-06-01"]] });
  const shop = (await rows({ table: "payees", select: ["id"], filter: { name: "Shop" } })).rows![0][0], account = (await rows({ table: "accounts", select: ["id"] })).rows![0][0];
  const own = await rows({ select: [{ id: "payee" }, { account_id: "account" }], filter: { notes: "one" } });
  expect(own.columns).toEqual(["id", "id_name", "account_id", "account_id_name"]); expect(own.rows).toEqual([[shop, "Shop", account, "Checking"]]);
});

it("takes an empty list of conditions as none, as Actual does", async () => {
  for (const filter of [{ $and: [] }, { $or: [] }, { $and: [], notes: { $ne: "x" } }]) expect(await amounts(filter)).toEqual(["-12.50", "-5.00"]);
  expect(await ask({ select: ["amount"], filter: { $and: "x" } })).toMatchObject({ ok: false });
});
