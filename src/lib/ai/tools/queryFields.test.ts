import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fieldAt, TABLES, TABLE_NAMES } from "./queryFields";
import { runAiTool } from "./run";
import type { ToolSource } from "./source";

/** The list of tables and fields against Actual's own schema, and the queries it makes possible on Actual's own engine, with invented figures. */

type Query = { [method: string]: (value: unknown) => Query };
// eslint-disable-next-line @typescript-eslint/no-require-imports
const api = require("@actual-app/api") as {
  init(o: object): Promise<unknown>; shutdown(): Promise<void>; runImport(name: string, run: () => Promise<void>): Promise<void>; createAccount(a: object, balance: number): Promise<string>; createCategoryGroup(g: object): Promise<string>;
  createCategory(c: object): Promise<string>; deleteCategory(id: string): Promise<unknown>; addTransactions(account: string, rows: object[]): Promise<unknown>; setBudgetAmount(month: string, category: string, amount: number): Promise<void>;
  getCategories(): Promise<{ id: string; name: string }[]>; q(table: string): Query; aqlQuery(q: Query): Promise<{ data: Record<string, unknown>[] }>;
};

type ActualField = { type: string; ref?: string };
/** Actual does not export its schema, so it is read out of the package. */
function actualSchema(): Record<string, Record<string, ActualField>> {
  const text = fs.readFileSync(require.resolve("@actual-app/api"), "utf8").replaceAll("\r\n", "\n"), start = text.indexOf("\nvar schema = {"), end = text.indexOf("\n};", start);
  if (start < 0 || end < 0) throw new Error("Actual's schema is no longer where this test looks for it.");
  return new Function("f", `${text.slice(start, end + 3)}\nreturn schema;`)((type: string, options?: object) => ({ type, ...options })) as Record<string, Record<string, ActualField>>;
}
const NOT_OFFERED = ["payee_locations", "preferences"];
const KINDS: Record<string, string[]> = { id: ["id"], /* Actual has the category of a budget line as plain text. */ string: ["text", "id"], boolean: ["yes/no"], date: ["date"], integer: ["number", "amount", "month"], float: ["number"], json: ["json"], "json/fallback": ["json", "amount"] };

const TODAY = "2026-06-15", dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "fields-")), id: Record<string, string> = {};
let kind: "envelope" | "tracking" = "envelope", asked: Record<string, unknown>[] = [];
const actual = async (query: Record<string, unknown>) => {
  let q = api.q(query.table as string);
  for (const part of ["options", "filter", "select", "groupBy", "orderBy", "limit"]) if (query[part] !== undefined) q = q[part](query[part]);
  return (await api.aqlQuery(q)).data;
};
const source = {
  today: TODAY, budgetType: async () => kind, firstDayOfWeek: async () => 0,
  categories: async () => ({ groups: [], categories: await api.getCategories() }),
  insights: async () => ({ facts: { accounts: [{ id: id.Bank, name: "Bank", accountClass: "bank" }] }, categories: new Map(["Food", "Fun"].map((name) => [id[name], { id: id[name], name }])) }),
  query: async (query: Record<string, unknown>) => { asked.push(query); return actual(query); },
} as unknown as ToolSource;

beforeAll(async () => {
  for (const method of ["log", "info", "warn", "error"] as const) jest.spyOn(console, method).mockImplementation(() => undefined);
  await api.init({ dataDir, verbose: false });
  await api.runImport("Invented", async () => {
    id.Bank = await api.createAccount({ name: "Bank" }, 0);
    const group = await api.createCategoryGroup({ name: "Living" });
    for (const name of ["Food", "Fun", "Gone"]) id[name] = await api.createCategory({ name, group_id: group });
    await api.addTransactions(id.Bank, [{ date: "2026-05-02", amount: -1_250, payee_name: "Shop", category: id.Food }, { date: "2026-05-03", amount: -300, payee_name: "Cafe", category: id.Fun }]);
  });
  for (const [month, name, amount] of [["2025-12", "Food", 7_000], ["2026-04", "Food", 10_000], ["2026-05", "Food", 12_345], ["2026-05", "Fun", 5_000], ["2026-05", "Gone", 90_000], ["2026-06", "Food", 11_000]] as const) await api.setBudgetAmount(month, id[name], amount);
  await api.deleteCategory(id.Gone);
}, 60_000);
afterAll(async () => { await api.shutdown(); fs.rmSync(dataDir, { recursive: true, force: true }); });
beforeEach(() => { asked = []; kind = "envelope"; });

const ask = async (input: object) => { const answer = await runAiTool(source, "run_query", input); if (!answer.ok) throw new Error(answer.error); return answer.result; };
const refusal = async (input: object) => { const answer = await runAiTool(source, "run_query", input); return answer.ok ? null : answer.error; };
const budgeted = async (extra: object) => (await ask({ table: "zero_budgets", select: [{ b: { $sum: "$amount" } }], ...extra })).rows?.[0]?.[0];

describe("the list of fields", () => {
  const schema = actualSchema();
  it("has every table of Actual but those left out on purpose", () => { expect([...TABLE_NAMES, ...NOT_OFFERED].sort()).toEqual(Object.keys(schema).sort()); });
  it.each(TABLE_NAMES)("has the fields of %s as Actual has them", (table) => {
    const own = TABLES[table].fields;
    expect(Object.keys(own).sort()).toEqual(Object.keys(schema[table]).sort());
    for (const [name, field] of Object.entries(own)) {
      const theirs = schema[table][name];
      expect([name, KINDS[theirs.type]]).toEqual([name, expect.arrayContaining([field.type])]);
      expect([name, field.ref]).toEqual([name, theirs.ref]);
    }
  });
  it.each(TABLE_NAMES)("gives examples for %s that Actual runs", async (table) => {
    kind = table === "reflect_budgets" ? "tracking" : "envelope";
    for (const example of TABLES[table].examples) await expect(ask(JSON.parse(example))).resolves.toHaveProperty("title");
  });
  it("follows a path only where an id goes on", () => {
    expect(fieldAt("transactions", "category.group.name")?.type).toBe("text");
    for (const wrong of ["amount.name", "nothing", "constructor", "payee.nothing", ""]) expect(fieldAt("transactions", wrong)).toBeNull();
  });
});

describe("a query with only a table", () => {
  it("gives the fields without asking Actual", async () => {
    const { text } = await ask({ table: "Zero_Budgets" });
    expect(text).toContain("- category: id, goes on to categories (category.name)"); expect(text).toContain("- amount: amount, budgeted"); expect(text).not.toContain("tombstone"); expect(asked).toEqual([]);
  });
  it("does not pass over what else was asked", async () => { for (const extra of [{ filter: { month: "2026-05" } }, { period: "2026-05" }]) expect(await refusal({ table: "zero_budgets", ...extra })).toContain("select"); });
  it("refuses a table that is not there", async () => { expect(await refusal({ table: "budgets" })).toContain("zero_budgets"); expect(await refusal({ table: "constructor" })).toBeTruthy(); });
});

describe("budget tables", () => {
  it.each([
    ["2026-05", "173.45"], [202605, "173.45"], ["202605", "173.45"], ["2026-05-01", "173.45"], [{ $like: "2026-05%" }, "173.45"], ["2026", "383.45"], [2026, "383.45"], [{ $gte: "2026-05" }, "283.45"], [{ $gt: "2026-05" }, "110.00"], [{ $lt: "2026-05" }, "170.00"],
    [{ $lte: 202605 }, "343.45"], [{ $ne: "2026-05" }, "280.00"], [{ $oneof: ["2026-04", 202606] }, "210.00"], [{ $oneof: ["2026"] }, "383.45"], [{ $gte: "2025-12", $lte: "2026-04" }, "170.00"], [[{ $gte: "2025-12" }, { $lt: "2026-04" }], "70.00"],
  ])("counts the months of %j", async (month, total) => { expect(await budgeted({ filter: { month } })).toBe(total); });
  it("reads months inside $or", async () => { expect(await budgeted({ filter: { $or: [{ month: "2026-04" }, { month: "2025-12" }] } })).toBe("170.00"); });
  it.each([["soon"], ["%"], [""], [null], ["all"], [{ $notlike: "2026%" }], [{ $ne: "2026" }], [{ $oneof: ["2026-05", "soon"] }]])("refuses the month %j instead of counting every month", async (month) => {
    expect(await refusal({ table: "zero_budgets", filter: { month }, select: ["amount"] })).toBeTruthy(); expect(asked).toEqual([]);
  });
  it("takes a period, in whole months", async () => {
    const result = await ask({ table: "zero_budgets", period: "2026-05-10 to 2026-06-03", select: [{ b: { $sum: "$amount" } }] });
    expect([result.rows?.[0]?.[0], result.period]).toEqual(["283.45", { from: "2026-05-01", to: "2026-06-30" }]);
  });
  it("leaves out what was budgeted for a category deleted since", async () => {
    expect((await actual({ table: "zero_budgets", filter: { month: 202605 }, select: [{ b: { $sum: "$amount" } }] }))[0].b).toBe(107_345);
    expect((await ask({ table: "zero_budgets", period: "2026-05", select: ["month", "category.name", "amount"], order_by: ["category.name"] })).rows).toEqual([["2026-05", "Food", "123.45"], ["2026-05", "Fun", "50.00"]]);
  });
  it("says when the table is not the one in use", async () => {
    const query = { table: "zero_budgets", select: ["amount"] };
    expect((await ask(query)).notes?.join()).not.toContain("not in use"); kind = "tracking"; expect((await ask(query)).notes?.join()).toContain("reflect_budgets");
  });
  it("explains that a category cannot be followed from reflect_budgets", async () => { expect(await refusal({ table: "reflect_budgets", select: ["category.name"] })).toContain('Select "category"'); });
  it("writes the name of a category of reflect_budgets", async () => {
    const own = { ...source, budgetType: async () => "tracking", query: async () => [{ month: 202605, category: id.Food, amount: 4_000 }] } as unknown as ToolSource;
    const answer = await runAiTool(own, "run_query", { table: "reflect_budgets", select: ["month", "category", "amount"] });
    expect(answer.ok && answer.result.rows).toEqual([["2026-05", "Food", "40.00"]]);
  });
});

describe("names of fields", () => {
  it("takes a field under another name, with or without the sign, and sorts and groups by it", async () => {
    for (const field of ["payee.name", "$payee.name"]) expect((await ask({ table: "transactions", select: [{ shop: field }, { paid: "$amount" }], order_by: ["shop"] })).rows).toEqual([["Cafe", "-3.00"], ["Shop", "-12.50"]]);
    expect((await ask({ table: "transactions", select: [{ shop: "$payee.name" }, { paid: { $sum: "$amount" } }], group_by: ["shop"], order_by: [{ shop: "desc" }] })).rows).toEqual([["Shop", "-12.50"], ["Cafe", "-3.00"]]);
  });
  it.each([
    [{ select: ["payee_name"] }, "payee.name"], [{ select: ["amount"], filter: { memo: "x" } }, "notes"], [{ select: ["amount"], filter: { $or: [{ category_group: "x" }] } }, "category.group"],
    [{ select: [{ n: { $sum: "$amounts" } }] }, "amount"], [{ select: ["amount"], order_by: [{ dates: "desc" }] }, "date"],
  ])("refuses %j before running it and names the nearest", async (query, near) => {
    expect(await refusal({ table: "transactions", ...query })).toMatch(new RegExp(`Did you mean [^?]*${near.replace(".", "\\.")}`)); expect(asked).toEqual([]);
  });
});
