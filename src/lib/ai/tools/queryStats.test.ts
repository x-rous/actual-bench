import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { savedFilter } from "./querySaved";
import { runAiTool } from "./run";
import type { ToolSource } from "./source";

/** Statistics and saved filters on Actual's own engine, with invented figures. The right answers are worked out here by other code, or by Actual itself. */

type Query = { [method: string]: (value: unknown) => Query };
type Row = Record<string, unknown>;
// eslint-disable-next-line @typescript-eslint/no-require-imports
const api = require("@actual-app/api") as {
  init(o: object): Promise<unknown>; shutdown(): Promise<void>; runImport(name: string, run: () => Promise<void>): Promise<void>; createAccount(a: object, balance: number): Promise<string>; createCategoryGroup(g: object): Promise<string>;
  createCategory(c: object): Promise<string>; addTransactions(account: string, rows: object[], options?: object): Promise<unknown>; getPayees(): Promise<{ id: string; name: string; transfer_acct?: string }[]>; q(table: string): Query; aqlQuery(q: Query): Promise<{ data: Row[] }>;
  internal: { send(name: string, args: object): Promise<unknown> };
};

const TODAY = "2026-06-15", dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "stats-")), id: Record<string, string> = {};
type Entry = { date: string; payee: string; category: "Food" | "Fun" | null; amount: number; notes?: string; cleared?: boolean };
const ENTRIES: Entry[] = [
  { date: "2026-02-03", payee: "Market", category: "Food", amount: -1_000 }, { date: "2026-02-20", payee: "Market", category: "Food", amount: -2_001, notes: "#Trip big" }, { date: "2026-02-21", payee: "Joe's", category: "Fun", amount: -500, notes: "" },
  { date: "2026-04-02", payee: "Market", category: "Food", amount: -4_000, cleared: true }, { date: "2026-04-05", payee: "Cinema", category: "Fun", amount: -1_500, notes: "with #trip #sun" }, { date: "2026-04-06", payee: "Cinema", category: "Fun", amount: -100, notes: "##trip" },
  { date: "2026-05-01", payee: "Joe's", category: "Food", amount: -930, notes: "50% off" }, { date: "2026-05-09", payee: "Market", category: "Food", amount: 250, notes: "Refund" }, { date: "2026-05-31", payee: "Unknown", category: null, amount: -77 },
  { date: "2026-06-02", payee: "Market", category: "Food", amount: -600 },
];
const actual = async (query: Row) => {
  let q = api.q(query.table as string);
  for (const part of ["options", "filter", "select", "groupBy", "orderBy", "limit", "offset"]) if (query[part] !== undefined) q = q[part](query[part]);
  return (await api.aqlQuery(q)).data;
};
let asked: Row[] = [], saved: { name: string; query: string }[] = [];
const source = {
  today: TODAY, budgetType: async () => "envelope", firstDayOfWeek: async () => 0, categories: async () => ({ groups: [{ id: id.Living, name: "Living" }], categories: ["Food", "Fun"].map((name) => ({ id: id[name], name })) }), accounts: async () => [{ id: id.Bank, name: "Bank" }, { id: id.Loan, name: "Loan" }],
  payees: async () => api.getPayees(), schedules: async () => [], insights: async () => ({ facts: { accounts: [] }, categories: new Map(["Food", "Fun"].map((name) => [id[name], { id: id[name], name, groupId: id.Living, groupName: "Living" }])) }),
  query: async (query: Row) => { asked.push(query); return actual(query); }, savedQueries: async () => saved,
} as unknown as ToolSource;

beforeAll(async () => {
  for (const method of ["log", "info", "warn", "error"] as const) jest.spyOn(console, method).mockImplementation(() => undefined);
  await api.init({ dataDir, verbose: false });
  await api.runImport("Invented", async () => {
    id.Bank = await api.createAccount({ name: "Bank" }, 0); id.Loan = await api.createAccount({ name: "Loan", offbudget: true }, 0);
    id.Living = await api.createCategoryGroup({ name: "Living" });
    for (const name of ["Food", "Fun"]) id[name] = await api.createCategory({ name, group_id: id.Living });
    await api.addTransactions(id.Bank, ENTRIES.map((e) => ({ date: e.date, amount: e.amount, payee_name: e.payee, category: e.category ? id[e.category] : undefined, notes: e.notes, cleared: !!e.cleared })));
    await api.addTransactions(id.Loan, [{ date: "2025-01-01", amount: -9_000, payee_name: "Lender", imported_payee: "LENDER Ltd" }]);
    const into = (await api.getPayees()).find((p) => p.transfer_acct === id.Loan)!.id;
    await api.addTransactions(id.Bank, [{ date: "2025-01-02", amount: -300, payee: into }], { runTransfers: true });
    await api.addTransactions(id.Bank, [{ date: "2025-01-03", amount: -900, payee_name: "Market", notes: "#trip", subtransactions: [{ amount: -600, category: id.Food, notes: "part" }, { amount: -300 }] }]);
  });
  for (const p of await api.getPayees()) id[p.name] ??= p.id;
}, 60_000);
afterAll(async () => { await api.shutdown(); fs.rmSync(dataDir, { recursive: true, force: true }); });
beforeEach(() => { asked = []; saved = []; });

const run = (input: object, from = source, place: "assistant" | "app" = "assistant") => runAiTool(from, "run_query", input, { place });
const ask = async (input: object) => { const answer = await run(input); if (!answer.ok) throw new Error(answer.error); return answer.result; };
const refusal = async (input: object, from = source, place: "assistant" | "app" = "assistant") => { const answer = await run(input, from, place); return answer.ok ? null : answer.error; };
const money = (minor: number) => (Math.round(minor) / 100).toFixed(2).replace(/\B(?=(\d{3})+\.)/, ",");
const year = { table: "transactions", period: "2026" }, MONTH = { month: { $month: "$date" } }, byMonth = [{ $month: "$date" }];
const groups = (key: (e: Entry) => string | null) => { const all = new Map<string | null, number[]>(); for (const e of ENTRIES) all.set(key(e), [...(all.get(key(e)) ?? []), e.amount]); return all; };
const mean = (v: number[]) => v.reduce((a, b) => a + b, 0) / v.length, middle = (v: number[]) => { const s = [...v].sort((a, b) => a - b), h = Math.floor(s.length / 2); return s.length % 2 ? s[h] : (s[h - 1] + s[h]) / 2; };

describe("statistics of the entries of each group", () => {
  it("are over all of them", async () => {
    const result = await ask({ ...year, select: ["payee.name", { a: { $avg: "$amount" } }, { m: { $median: "$amount" } }, { low: { $min: "$amount" } }, { high: { $max: "$amount" } }, { t: { $sum: "$amount" } }], group_by: ["payee.name"], order_by: ["payee.name"] });
    expect(result.rows).toEqual([...groups((e) => e.payee)].sort(([a], [b]) => (a! < b! ? -1 : 1)).map(([name, v]) => [name, money(mean(v)), money(middle(v)), money(Math.min(...v)), money(Math.max(...v)), money(v.reduce((a, b) => a + b, 0))]));
    expect(result.columns).toEqual(["payee.name", "a", "m", "low", "high", "t"]);
  });
  it("can be written as in SQL, stand alone, and be of dates and sizes", async () => {
    expect((await ask({ ...year, select: ["avg(amount)", "max(date) as last", { size: { $average: { $abs: "$amount" } } }] })).rows).toEqual([[money(mean(ENTRIES.map((e) => e.amount))), "2026-06-02", money(mean(ENTRIES.map((e) => Math.abs(e.amount))))]]);
  });
  it("can be sorted by, before the rows are cut", async () => {
    const input = { ...year, select: ["payee.name", { a: { $avg: "$amount" } }], group_by: ["payee.name"], limit: 1 }, all = [...groups((e) => e.payee)].map(([n, v]) => [n, mean(v)] as const).sort((a, b) => a[1] - b[1]);
    expect((await ask({ ...input, order_by: ["a"] })).rows).toEqual([[all[0][0], money(all[0][1])]]);
    expect((await ask({ ...input, order_by: [{ a: "desc" }], skip: 1 })).rows).toEqual([[all.at(-2)![0], money(all.at(-2)![1])]]);
  });
  it("open on their page with every entry they are of", async () => {
    const opened = async (more: object) => { const result = await ask({ ...year, limit: 1, ...more }); expect(result.queryIsData).toBe(true); return (await actual(result.query as Row)) as Row[]; };
    const byPayee = await opened({ select: ["payee.name", { t: { $sum: "$amount" } }, { a: { $avg: "$amount" } }, { m: { $max: "$amount" } }], group_by: ["payee.name"], order_by: ["a"] });
    expect(Object.keys(byPayee[0]).sort()).toEqual(["amount", "id", "payee.name"]);
    for (const [name, values] of groups((e) => e.payee)) expect(byPayee.filter((r) => r["payee.name"] === name).map((r) => Number(r.amount)).sort()).toEqual([...values].sort());
    expect((await opened({ select: ["avg(amount)"] })).map((r) => Number(r.amount)).sort()).toEqual(ENTRIES.map((e) => e.amount).sort());
    expect((await opened({ select: [MONTH, { size: { $avg: { $abs: "$amount" } } }], group_by: byMonth })).map((r) => Number(r.size)).sort()).toEqual(ENTRIES.map((e) => Math.abs(e.amount)).sort());
    expect(await opened({ select: [MONTH, { typical: { $median: { $sum: "$amount" } } }], group_by: byMonth })).toHaveLength(groups((e) => e.date.slice(0, 7)).size);
    expect((await ask({ ...year, select: ["payee.name", "amount"], limit: 1 }))).toMatchObject({ query: { limit: 1 } });
  });
  it("can be sorted by several, in the order given", async () => {
    const input = { ...year, select: ["payee.name", { n: { $max: "$account.name" } }, { low: { $min: "$amount" } }], group_by: ["payee.name"] }, low = [...groups((e) => e.payee)].map(([n, v]) => [n, Math.min(...v)] as const).sort((a, b) => a[1] - b[1]).map(([n]) => n);
    const names = async (way: string) => (await ask({ ...input, order_by: ["n", { low: way }] })).rows!.map((r) => r[0]);
    expect(await names("asc")).toEqual(low); expect(await names("desc")).toEqual([...low].reverse());
    expect(await refusal({ ...input, order_by: ["n", "payee.name", "low"] })).toContain("statistics first");
  });
  it("are refused when an amount changed between the total and the entries", async () => {
    let calls = 0; const moving = { ...source, query: async (query: Row) => { const rows = await actual(query); calls += 1; return calls === 2 ? rows.map((r, i) => (i ? r : Object.fromEntries(Object.entries(r).map(([k, v]) => [k, typeof v === "number" ? v - 1 : v])))) : rows; } } as ToolSource;
    const input = { ...year, select: ["payee.name", { t: { $sum: "$amount" } }, { a: { $avg: "$amount" } }], group_by: ["payee.name"] };
    expect(await refusal(input, moving)).toContain("The budget changed while it was read"); expect(await refusal(input)).toBeNull();
  });
  it("keep a group without a name apart", async () => { expect((await ask({ ...year, select: ["category.name", { a: { $avg: "$amount" } }], group_by: ["category.name"] })).rows).toContainEqual([null, "-0.77"]); });
});

describe("one figure over all rows", () => {
  const months = [...groups((e) => e.date.slice(0, 7))].map(([, v]) => v.reduce((a, b) => a + b, 0));
  it("is a total, also when few rows are listed", async () => {
    const result = await ask({ ...year, select: [MONTH, { t: { $sum: "$amount" } }, { typical: { $median: { $sum: "$amount" } } }, { usual: "avg(sum(amount))" }], group_by: byMonth, order_by: [MONTH.month], limit: 1 });
    expect(result.totals).toEqual({ typical: money(middle(months)), usual: money(mean(months)) });
    expect(result.rows).toEqual([["2026-02", money(months[0])]]);
    expect(result.notes?.join(" ")).toMatch(/without entries has no row.*not over yet/);
  });
  it("needs a grouping", async () => { expect(await refusal({ ...year, select: [{ a: { $avg: { $sum: "$amount" } } }] })).toContain("needs a grouping"); });
});

describe("figures beside the others", () => {
  const select = [MONTH, { t: { $sum: "$amount" } }, { part: { $share: { $sum: "$amount" } } }, { sofar: { $running: { $sum: "$amount" } } }, { change: { $change: { $sum: "$amount" } } }];
  const months = [...groups((e) => e.date.slice(0, 7))].map(([m, v]) => ({ m, t: v.reduce((a, b) => a + b, 0) })), total = months.reduce((n, r) => n + r.t, 0);
  const right = months.map(({ m, t }, i) => [m, money(t), `${((t / total) * 100).toFixed(1)}%`, money(months.slice(0, i + 1).reduce((n, r) => n + r.t, 0)), i ? money(t - months[i - 1].t) : null]);
  it.each([["asc"], ["desc"]])("follow the months, sorted %s", async (way) => { expect((await ask({ ...year, select, group_by: byMonth, order_by: [{ month: way }] })).rows).toEqual(way === "asc" ? right : [...right].reverse()); });
  it("follow the months also when sorted by the amount, or not at all", async () => {
    expect((await ask({ ...year, select, group_by: byMonth, order_by: ["t"] })).rows).toEqual(months.map((r, i) => ({ ...r, i })).sort((a, b) => a.t - b.t).map(({ i }) => right[i]));
    expect((await ask({ ...year, select, group_by: byMonth })).rows).toEqual(right);
  });
  it("cover the rows that are not listed", async () => { expect((await ask({ ...year, select, group_by: byMonth, order_by: ["month"], limit: 1, skip: 3 })).rows).toEqual([right[3]]); });
  it("go category by category where there are several", async () => {
    const result = await ask({ ...year, select: [MONTH, "category.name", { change: { $change: { $sum: "$amount" } } }], group_by: [...byMonth, "category.name"], order_by: ["month", "category.name"] });
    expect(result.rows).toEqual([["2026-02", "Food", null], ["2026-02", "Fun", null], ["2026-04", "Food", money(-4_000 + 3_001)], ["2026-04", "Fun", money(-1_600 + 500)], ["2026-05", null, null], ["2026-05", "Food", money(-680 + 4_000)], ["2026-06", "Food", money(-600 + 680)]]);
    expect(result.notes?.join(" ")).toContain("for each category.name");
  });
  it("run over entries one by one from the oldest, however they are listed", async () => {
    let n = 0; const right = ENTRIES.map((e) => [e.date, money(e.amount), money((n += e.amount))]);
    for (const order_by of [undefined, [{ date: "asc" }]]) expect((await ask({ ...year, select: ["date", "amount", { balance: { $running: "$amount" } }], order_by })).rows).toEqual(right);
    expect((await ask({ ...year, select: ["date", "amount", { balance: { $running: "$amount" } }], order_by: [{ date: "desc" }] })).rows).toEqual([...right].reverse());
  });
  it("take a field for its sum where rows are groups, and say so", async () => { expect((await ask({ ...year, select: ["payee.name", { part: { $share: "$amount" } }], group_by: ["payee.name"], order_by: [{ part: "desc" }], limit: 1 })).notes?.join(" ")).toContain("part is worked out from the sum of amount"); });
});

describe("what cannot be worked out", () => {
  it.each([
    [{ select: [{ a: { $abs: { $avg: "$amount" } } }] }, "stand on their own"], [{ select: [{ a: { $avg: { $median: "$amount" } } }] }, "statistic of a statistic"], [{ select: [{ a: { $avg: "$payee.name" } }] }, "needs numbers"],
    [{ select: [{ a: { $avg: "$amout" } }] }, "Did you mean amount"], [{ select: ["payee.name", { a: { $avg: "$amount" } }], group_by: ["a"] }, "cannot be grouped by"], [{ select: ["payee.name"], order_by: [{ $avg: "$amount" }] }, "Actual could not run"], [{ select: [{ a: { $min: "$raw_synced_data" } }] }, "does not send these two"],
  ])("is refused: %j", async (query, why) => { expect(await refusal({ ...year, ...query })).toContain(why); });
  it("is refused where there are too many entries, instead of taking some of them", async () => {
    const many = { ...source, query: async (query: Row) => ((query.limit as number) > 50_000 ? Array.from({ length: 50_001 }, () => ({ bench_value_0: 1 })) : [{ a: 50_001 }]) } as unknown as ToolSource;
    expect(await refusal({ table: "transactions", select: [{ a: { $avg: "$amount" } }] }, many)).toContain("more than 50,000 entries");
  });
  it("is refused when the budget changed in between", async () => {
    const moved = { ...source, query: async (query: Row) => ((query.limit as number) > 50_000 ? [{ bench_value_0: 1 }] : [{ a: 2 }]) } as unknown as ToolSource;
    expect(await refusal({ table: "transactions", select: [{ a: { $avg: "$amount" } }] }, moved)).toContain("changed while it was read");
  });
});

describe("saved filters", () => {
  const ids = async (filter: Row) => (await actual({ table: "transactions", options: { splits: "inline" }, filter, select: ["id"] })).map((r) => r.id as string).sort();
  const c = (field: string, op: string, value?: unknown, options?: object) => ({ field, op, value, ...(options ? { options } : {}) });
  it.each([
    ...["is", "isNot"].flatMap((op) => [c("payee", op, "Market"), c("category", op, "Food"), c("category", op, null), c("account", op, "Bank"), c("category_group", op, "Living"), c("notes", op, "Refund"), c("imported_payee", op, "lender ltd")]),
    ...["oneOf", "notOneOf"].flatMap((op) => [c("payee", op, ["Market", "Cinema"]), c("category", op, ["Fun"]), c("payee", op, []), c("imported_payee", op, ["Lender LTD", ""])]),
    ...["contains", "doesNotContain"].flatMap((op) => [c("payee", op, "joe's"), c("payee", op, "MARK"), c("notes", op, "TRIP"), c("notes", op, "50%"), c("category", op, "f")]),
    c("payee", "matches", "^(Market|Joe)"), c("notes", "matches", "^with"), c("notes", "is", ""), c("notes", "hasTags", "#trip #sun"), c("notes", "hasTags", "#trip"), c("notes", "hasAnyTag", "sun #Trip"), ...["#trip", "#trip #sun", "#", "a:b"].map((tags) => c("notes", "hasNoneOfTags", tags)), c("notes", "contains", "%"), c("notes", "contains", "5?%"), c("payee", "contains", "M%t"), c("notes", "matches", "^#trip$"), c("notes", "is", "#trip"), c("account_group", "is", null), c("account_group", "isNot", "gone"),
    ...["is", "isapprox", "gt", "gte", "lt", "lte"].flatMap((op) => [c("amount", op, -1_000), c("amount", op, 1_000, { outflow: true }), c("amount", op, 250, { inflow: true }), c("date", op, "2026-04-05")]),
    ...[undefined, { outflow: true }, { inflow: true }].map((options) => c("amount", "isbetween", { num1: 1_600, num2: 100 }, options)), c("amount", "isbetween", { num1: -500, num2: -2_001 }), c("date", "isbetween", { num1: "2026-04-05", num2: "2026-02-20" }),
    c("date", "is", "2026-04", { month: true }), c("date", "is", "2026", { year: true }), c("cleared", "is", true), c("cleared", "is", false), c("reconciled", "is", false), c("transfer", "is", true), c("transfer", "is", false), c("account", "onBudget"), c("account", "offBudget"),
  ])("find what Actual finds: %j", async (condition) => {
    const known = (v: unknown): unknown => (Array.isArray(v) ? v.map(known) : typeof v === "string" && ["payee", "category", "account", "category_group"].includes(condition.field) && !["contains", "doesNotContain", "matches"].includes(condition.op) ? id[v] ?? v : v);
    const real = { ...condition, value: known(condition.value) }, theirs = (await api.internal.send("make-filters-from-conditions", { conditions: [real] })) as { filters: Row[]; errors: unknown[] };
    expect(theirs.errors).toEqual([]); expect(theirs.filters).toHaveLength(1);
    expect(await ids(savedFilter([real] as never, "and"))).toEqual(await ids(theirs.filters[0]));
  });
  it("open by name, with what is asked of them", async () => {
    await api.internal.send("filter-create", { state: { name: "Joe's food", conditionsOp: "and", conditions: [c("payee", "is", id["Joe's"]), c("date", "is", "2026-05", { month: true })] }, filters: [] });
    await api.internal.send("filter-create", { state: { name: "Either", conditionsOp: "or", conditions: [c("payee", "is", id.Cinema), c("date", "is", "2026-05"), c("amount", "gt", 200, { inflow: true })] }, filters: [] });
    const plain = await ask({ saved: "joe's food" });
    expect([plain.title, plain.rows]).toEqual(["Saved filter \"Joe's food\"", [["2026-05-01", "Joe's", "-9.30", "Food", "Bank", "50% off", null]]]);
    const wider = await ask({ saved: "Joe's food", period: "2026", select: [{ t: { $sum: "$amount" } }] }); expect(wider.rows).toEqual([["-14.30"]]); expect(wider.notes?.join()).toContain("were replaced");
    expect((await ask({ saved: "Either", filter: { "category.name": "Fun" }, select: [{ n: { $count: "$id" } }] })).rows).toEqual([[2]]);
    expect(await refusal({ saved: "Either", period: "2026" })).toContain("either-or");
  });
  it("leave the note of a whole split out where Actual is too old to look at it, and say so", async () => {
    await api.internal.send("filter-create", { state: { name: "Trips", conditionsOp: "and", conditions: [c("notes", "hasTags", "#trip")] }, filters: [] });
    const count = { saved: "Trips", select: [{ n: { $count: "$id" } }] }, old = { ...source, query: async (q: Row) => { if (JSON.stringify(q).includes("$parentNotes")) throw { status: 500, message: "Internal Server Error" }; return actual(q); } } as unknown as ToolSource;
    const now = await ask(count), before = await run(count, old);
    const offline = { ...source, query: async (q: Row) => { if (q.table === "transactions") throw new Error("No connection"); return actual(q); } } as unknown as ToolSource;
    expect(await run(count, offline)).toMatchObject({ ok: false });
    expect([now.rows, now.notes?.join() ?? ""]).toEqual([[[3]], expect.not.stringContaining("27.1.0")]);
    expect(before).toMatchObject({ ok: true, result: { rows: [[1]], notes: expect.arrayContaining([expect.stringContaining("27.1.0")]) } });
    await api.internal.send("filter-delete", ((await actual({ table: "transaction_filters", filter: { name: "Trips" }, select: ["id"] }))[0]).id as never);
  });
  it("are listed in words, with names for ids and amounts as people write them", async () => {
    saved = [{ name: "Top shops", query: "{}" }];
    const { rows } = await ask({ saved: "all" });
    expect(rows).toEqual([[expect.any(String), "filter in Actual", expect.any(String)], [expect.any(String), "filter in Actual", expect.any(String)], ["Top shops", "query in Bench", null]]);
    const words = JSON.stringify(rows); expect(words).toContain("Cinema"); expect(words).toContain('\\"2\\"'); expect(words).not.toContain(id.Cinema);
  });
  it("are refused when a filter and a query have the same name", async () => {
    saved = [{ name: "either", query: "{}" }];
    expect(await refusal({ saved: "Either" })).toContain('More than one is called "Either": a filter in Actual and a query in Bench.');
  });
  it("have names inside their conditions in a query", async () => { expect(JSON.stringify((await ask({ table: "transaction_filters", select: ["name", "conditions"] })).rows)).toContain(`Cinema [${id.Cinema}]`); });
  it("say which condition only Actual can use", () => { expect(() => savedFilter([c("date", "is", { frequency: "monthly", start: "2026-01-01" })] as never, "and")).toThrow("only Actual can use"); });
});

describe("saved queries", () => {
  const put = (name: string, query: object) => saved.push({ name, query: JSON.stringify(query) });
  it("run by name, with their own limit, and with another period", async () => {
    put("Shops", { ActualQLquery: { table: "transactions", filter: { $and: [{ date: { $gte: "2026-02-01" } }, { date: { $lte: "2026-02-28" } }, { "category.name": "Food" }] }, groupBy: "payee.name", select: ["payee.name", { t: { $sum: "$amount" } }], orderBy: { t: "asc" }, limit: 1 } });
    expect((await ask({ saved: "shops" })).rows).toEqual([["Market", "-30.01"]]);
    const other = await ask({ saved: "Shops", period: "2026-05" }); expect(other.rows).toEqual([["Joe's", "-9.30"]]); expect(other.listed).toEqual({ shown: 1, of: 2 }); expect(other.notes?.join()).toContain("were replaced");
  });
  it("keep how they count splits", async () => {
    for (const [splits, n] of [["none", 1], ["inline", 2], ["all", 3]] as const) { saved = []; put("S", { table: "transactions", options: { splits }, filter: { date: "2025-01-03" }, calculate: { $count: "$id" } }); expect((await ask({ saved: "S" })).rows).toEqual([[n]]); }
  });
  it("are refused where only the page can run them, or something else is asked with them", async () => {
    put("Dead", { table: "payees", withDead: true, select: ["name"] }); put("Or", { table: "transactions", filter: { $or: [{ date: "2026-05-01" }, { amount: 1 }] }, select: ["amount"] });
    expect(await refusal({ saved: "Dead" })).toContain("only the ActualQL Queries page"); expect(await refusal({ saved: "Or", period: "2026" })).toContain("either-or"); expect(await refusal({ saved: "Or", select: ["date"] })).toContain("whole query");
    expect(await refusal({ saved: "Nothing like it" })).toContain("no saved filter or query");
  });
  it("are never told to a connected app", async () => {
    put("Secret plan", { table: "payees", select: ["name"] });
    const app = { ...source, savedQueries: undefined } as ToolSource, all = await run({ saved: "all" }, app, "app");
    expect(JSON.stringify([all, await refusal({ saved: "Secret plan" }, app, "app"), await refusal({ saved: "zzz" }, app, "app")])).not.toMatch(/Secret plan.*Secret plan|in Bench/);
  });
});

describe("the query to open in ActualQL Queries", () => {
  it("is what Actual was asked, and runs as it is", async () => {
    const { query, queryIsData } = await ask({ ...year, select: [MONTH, { t: { $sum: "$amount" } }], group_by: byMonth, limit: 2 });
    expect(queryIsData).toBeUndefined(); expect(query).toMatchObject({ table: "transactions", limit: 2, select: [MONTH, { t: { $sum: "$amount" } }] }); expect(await actual(query!)).toHaveLength(2);
    const data = (await ask({ ...year, select: [MONTH, { t: { $sum: "$amount" } }, { a: { $avg: "$amount" } }], group_by: byMonth, limit: 2 })).query;
    expect(JSON.stringify(data)).not.toContain("bench_"); expect(await actual(data!)).toHaveLength(ENTRIES.length);
  });
});
