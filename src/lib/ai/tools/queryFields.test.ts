import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fieldAt, TABLES, TABLE_NAMES } from "./queryFields";
import { writtenTable, type QueryColumn } from "./queryTable";
import { readableLabel } from "./readable";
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
  for (const part of ["options", "filter", "select", "groupBy", "orderBy", "limit", "offset"]) if (query[part] !== undefined) q = q[part](query[part]);
  return (await api.aqlQuery(q)).data;
};
const source = {
  today: TODAY, budgetType: async () => kind, firstDayOfWeek: async () => 0,
  categories: async () => ({ groups: [{ id: id.Living, name: "Living" }], categories: await api.getCategories() }), accounts: async () => [{ id: id.Bank, name: "Bank" }], payees: async () => [], schedules: async () => [],
  insights: async () => ({ facts: { accounts: [{ id: id.Bank, name: "Bank", accountClass: "bank" }] }, categories: new Map(["Food", "Fun"].map((name) => [id[name], { id: id[name], name }])) }),
  query: async (query: Record<string, unknown>) => { asked.push(query); return actual(query); },
} as unknown as ToolSource;

beforeAll(async () => {
  for (const method of ["log", "info", "warn", "error"] as const) jest.spyOn(console, method).mockImplementation(() => undefined);
  await api.init({ dataDir, verbose: false });
  await api.runImport("Invented", async () => {
    id.Bank = await api.createAccount({ name: "Bank" }, 0);
    const group = id.Living = await api.createCategoryGroup({ name: "Living" });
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
  it("puts the name beside a category of reflect_budgets", async () => {
    const own = { ...source, budgetType: async () => "tracking", query: async () => [{ month: 202605, category: id.Food, amount: 4_000 }] } as unknown as ToolSource;
    const answer = await runAiTool(own, "run_query", { table: "reflect_budgets", select: ["month", "category", "amount"] });
    expect(answer.ok && answer.result.rows).toEqual([["2026-05", id.Food, "Food", "40.00"]]);
    // Both would read "Category" otherwise.
    expect(answer.ok && answer.result.columns!.map(readableLabel)).toEqual(["Month", "Category ID", "Category", "Amount"]);
    const grouped = { ...own, query: async () => [{ category: id.Food, planned: 4_000 }] } as unknown as ToolSource;
    const groups = await runAiTool(grouped, "run_query", { table: "reflect_budgets", select: ["category", { planned: { $sum: "$amount" } }], group_by: ["category"] });
    expect(groups.ok && groups.result.columns!.map(readableLabel)).toEqual(["Category ID", "Category", "Planned"]);
  });
  it("tells an id from its name in any table", async () => {
    const columns = (await ask({ table: "transactions", select: ["category", "category.name", "amount"] })).columns!.map(readableLabel);
    expect(columns).toEqual(["Category ID", "Category", "Amount"]);
    const averaged = (await ask({ table: "transactions", select: ["category", "category.name", { usual: { $avg: "$amount" } }], group_by: ["category", "category.name"] })).columns!.map(readableLabel);
    expect(averaged).toEqual(["Category ID", "Category", "Usual"]);
  });
  it("calls only an id one, once, and never two columns alike", () => {
    const named = (...columns: QueryColumn[]) => writtenTable({ columns, rows: [] }).columns, name = (n: string): QueryColumn => ({ name: n, kind: "text" });
    expect(named({ name: "account_group_id", kind: "id" }, name("account_group_id.name")).map(readableLabel)).toEqual(["Account group ID", "Account group"]);
    // A count somebody called "category".
    expect(named({ name: "category", kind: "other" }, name("category.name"))).toEqual(["category", "category.name"]);
    expect(named({ name: "category", kind: "id" }, name("category.name"), { name: "category id", kind: "amount" })).toEqual(["category id 2", "category.name", "category id"]);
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

describe("names beside ids", () => {
  it.each([
    [{ table: "categories", filter: { name: "Food" }, select: ["name", "group"] }, ["name", "group id", "group.name"], () => ["Food", id.Living, "Living"]],
    [{ table: "accounts", select: ["id"] }, ["id", "name", "account type"], () => [id.Bank, "Bank", "Checking"]],
    [{ table: "transactions", filter: { "payee.name": "Cafe" }, select: ["category.id", "amount"] }, ["category.id", "category.name", "amount"], () => [id.Fun, "Fun", "-3.00"]],
    [{ table: "transactions", filter: { "payee.name": "Cafe" }, select: [{ kind: "category" }] }, ["kind", "kind_name"], () => [id.Fun, "Fun"]],
    [{ table: "zero_budgets", period: "2026-04", select: ["category", { b: { $sum: "$amount" } }], group_by: ["category"] }, ["category id", "category.name", "b"], () => [id.Food, "Food", "100.00"]],
  ])("adds the name for %j", async (query, columns, row) => { const result = await ask(query); expect(result.columns).toEqual(columns); expect(result.rows).toEqual([row()]); });
  it("shows an account, category or payee of a transaction by name alone, and adds nothing that is there already", async () => {
    expect((await ask({ table: "transactions", select: ["payee", "category.id", "category.name"] })).columns).toEqual(["payee.name", "category.id", "category.name"]);
  });
  it("adds the names to everything", async () => { expect((await ask({ table: "zero_budgets", period: "2026-04", select: ["*"] })).columns).toEqual(["month", "category id", "category.name", "amount", "carryover", "goal", "long_goal"]); });
  it("says what a note is written on", async () => {
    const ids = [id.Food, id.Living, `account-${id.Bank}`, "budget-2026-05", "gone"], own = { ...source, query: async () => ids.map((n) => ({ id: n, note: "x" })) } as unknown as ToolSource;
    for (const select of [["id", "note"], ["*"]]) {
      const answer = await runAiTool(own, "run_query", { table: "notes", select });
      expect(answer.ok && answer.result.rows?.map((r) => r[1])).toEqual(["Food", "Living (group)", "Bank", "Budget of 2026-05", null]);
    }
  });
});

describe("the next rows and how many there are", () => {
  const query = { table: "zero_budgets", period: "2025-12 to 2026-06", select: ["month", "category.name", "amount"], order_by: ["month"], limit: 2 };
  it("goes on where it stopped, each row once", async () => {
    const whole = (await ask({ ...query, limit: 50 })).rows!, seen: unknown[] = [];
    for (let skip = 0; skip < whole.length; skip += 2) { const result = await ask({ ...query, skip }); expect(result.listed).toEqual({ shown: result.rows!.length, of: whole.length }); seen.push(...result.rows!); }
    expect(seen).toEqual(whole); expect(whole.length).toBeGreaterThan(4);
  });
  it("counts groups", async () => {
    const months = { table: "zero_budgets", period: "2025-12 to 2026-06", select: ["month", { b: { $sum: "$amount" } }], group_by: ["month"], order_by: ["month"] }, all = await ask(months);
    expect(all.listed).toBeUndefined();
    const next = await ask({ ...months, limit: 1, skip: 1 });
    expect([next.rows, next.listed, next.hints?.join()]).toEqual([[all.rows![1]], { shown: 1, of: all.rows!.length }, expect.stringContaining("skip 2")]);
  });
  it("asks once where everything fits, and has no next rows for a total", async () => {
    await ask({ ...query, limit: 50 }); expect(asked).toHaveLength(1);
    expect((await ask({ table: "transactions", select: [{ t: { $sum: "$amount" } }], skip: 5 })).rows).toEqual([["-15.50"]]);
  });
  it("says so when there are no more, and at the last ones", async () => {
    const past = await ask({ ...query, skip: 90 }); expect(past.rows).toEqual([]); expect(past.notes?.join()).toContain("There are only"); expect(past.hints).toBeUndefined();
    expect((await ask({ table: "transactions", select: ["amount"], skip: 1 })).hints).toBeUndefined();
  });
  it("takes the words of ActualQL and SQL for the same", async () => { expect((await ask({ table: "transactions", select: ["payee.name"], groupBy: ["payee.name"], orderBy: ["payee.name"], offset: 1 })).rows).toEqual([["Shop", 1]]); });
});

describe("what was changed in a query", () => {
  const notes = async (query: object) => (await ask({ table: "transactions", ...query })).notes!.join(" ");
  it("is said where it changes the answer", async () => {
    expect(await notes({ select: ["payee.name"], group_by: ["payee.name"] })).toContain("a count was added");
    expect(await notes({ select: ["payee.name", { t: { $sum: "$amount" } }] })).toContain("Grouped by payee.name, because");
    expect(await notes({ select: ["payee.name", "date", { t: { $sum: "$amount" } }], group_by: ["payee.name"] })).toContain("Grouped by date as well");
    expect(await notes({ select: ["payee.name", { t: { $sum: "$amount" } }], group_by: ["payee.name", "t"] })).toContain("left out of the grouping");
  });
  it("is not said where nothing was", async () => { expect(await notes({ select: ["payee.name", { t: { $sum: "$amount" } }], group_by: ["payee.name"] })).toBe(await notes({ select: ["amount"] })); });
});

describe("splits", () => {
  beforeAll(async () => { await api.addTransactions(id.Bank, [{ date: "2026-03-01", amount: -900, payee_name: "Market", subtransactions: [{ amount: -600, category: id.Food }, { amount: -300, category: id.Fun }] }]); });
  const total = { table: "transactions", period: "2026-03", select: [{ n: { $count: "$id" } }, { t: { $sum: "$amount" } }] };
  it("come as their parts, or as one", async () => {
    expect((await ask(total)).rows).toEqual([[2, "-9.00"]]);
    const whole = await ask({ ...total, whole_splits: true }); expect(whole.rows).toEqual([[1, "-9.00"]]); expect(whole.notes?.join()).toContain("counts as one entry");
  });
  it("are only for transactions", async () => { expect(await refusal({ table: "payees", select: ["name"], whole_splits: true })).toContain("transactions table only"); });
});

it("reads the goals of a month as get_budget asks for them, on Actual's own engine", async () => {
  const { internal } = api as unknown as { internal: { db: { update(table: string, row: object): Promise<void> } } };
  await internal.db.update("zero_budgets", { id: `202606-${id.Food}`, goal: 15_000, long_goal: null });
  await internal.db.update("zero_budgets", { id: `202605-${id.Fun}`, goal: 4_000, long_goal: 1 });
  const line = (name: string, budgeted: number, balance: number) => ({ id: id[name], name, budgeted, spent: 0, balance, hidden: false });
  const month = (food: number) => ({ totalIncome: 0, totalBudgeted: 0, totalSpent: 0, toBudget: 0, categoryGroups: [{ id: id.Living, name: "Living", is_income: false, categories: [line("Food", food, 0), line("Fun", 5_000, 4_700)] }] });
  const budget = async (input: object) => { const answer = await runAiTool({ ...source, budgetMonths: async () => ["2026-05", "2026-06"], budgetMonth: async (m: string) => month(m === "2026-05" ? 12_345 : 11_000) } as unknown as ToolSource, "get_budget", input); if (!answer.ok) throw new Error(answer.error); return answer.result; };
  expect((await budget({ period: "2026-06" })).rows!.map((r) => [r[0], r[4], r[5]])).toEqual([["Food", "150.00", "40.00"], ["Fun", null, null]]);
  expect((await budget({ period: "2026-05" })).rows!.map((r) => [r[0], r[4], r[5]])).toEqual([["Food", null, null], ["Fun", "40.00", "reached"]]);
});
