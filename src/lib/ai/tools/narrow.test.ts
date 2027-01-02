import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { readFactsBetween } from "@/features/financial-insights/lib/insightsData";
import type { CategoryInfo } from "@/lib/financial-insights/breakdowns";
import type { FinancialFacts } from "@/lib/financial-insights/measures";
import { readMovement, readPayeeRows, readStartingBalances, readTransfersIn, readUncategorizedIn } from "@/lib/financial-insights/reads";
import type { ConnectionInstance } from "@/store/connection";
import { tidied } from "./definitions";
import { transactionFilters } from "./detailTools";
import { categoryScope } from "./names";
import { runAiTool } from "./run";
import type { ToolSource } from "./source";

/**
 * What is counted and what is left out, on Actual's own engine. The right answers are added up here from the list of entries, by other
 * code than what is tested, and what is counted and what is left out always have to make the whole.
 */

const mockRun = jest.fn();
jest.mock("@/lib/api/query", () => ({ runQuery: (_connection: unknown, body: { ActualQLquery: Record<string, unknown> }) => mockRun(body.ActualQLquery) }));

type Query = { [method: string]: (value: unknown) => Query };
// eslint-disable-next-line @typescript-eslint/no-require-imports
const api = require("@actual-app/api") as { init(o: object): Promise<unknown>; shutdown(): Promise<void>; deleteTransaction(id: string): Promise<unknown>; runImport(name: string, run: () => Promise<void>): Promise<void>; createAccount(a: object, balance: number): Promise<string>; createCategoryGroup(g: object): Promise<string>; createCategory(c: object): Promise<string>; getCategoryGroups(): Promise<{ id: string; is_income: boolean }[]>; getPayees(): Promise<{ id: string; name: string; transfer_acct?: string }[]>; addTransactions(account: string, rows: object[], options?: object): Promise<unknown>; q(table: string): Query; aqlQuery(q: Query): Promise<{ data: unknown[] }> };

const TODAY = "2026-06-15", none = {} as ConnectionInstance, dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "narrow-"));

/** Every entry that is spending or income. `of`: a part of a split receipt, with the note of the whole receipt. */
type Entry = { date: string; account: string; payee: string; category: string | null; amount: number; notes?: string; cleared?: boolean; reconciled?: boolean; of?: { id: string; notes?: string }; sold?: true };
const ENTRIES: Entry[] = [
  { date: "2026-04-03", account: "Bank", payee: "Work", category: "Salary", amount: 300_000, cleared: true, reconciled: true }, { date: "2026-05-04", account: "Bank", payee: "Work", category: "Salary", amount: 310_000, cleared: true },
  { date: "2026-04-05", account: "Bank", payee: "Landlord", category: "Rent", amount: -90_000, cleared: true, reconciled: true }, { date: "2026-05-05", account: "Bank", payee: "Landlord", category: "Rent", amount: -91_000, cleared: true, notes: "went up" },
  { date: "2026-04-09", account: "Visa", payee: "PK Mart", category: "Groceries", amount: -4_100, notes: "" }, { date: "2026-05-09", account: "Visa", payee: "PK Mart", category: "Groceries", amount: -5_200, notes: "#trip" },
  { date: "2026-05-10", account: "Travel", payee: "PK Mart Online", category: "Fun", amount: -700, notes: "a stand #tripod" }, { date: "2026-05-11", account: "Travel", payee: "Joe's Diner", category: "Fun", amount: -2_300, notes: "dinner #trip #extra" },
  { date: "2026-05-12", account: "Wallet", payee: "Joe's Diner", category: null, amount: -900 }, { date: "2026-05-13", account: "Wallet", payee: "Found", category: null, amount: 450, notes: "on the street" },
  { date: "2026-05-14", account: "Bank", payee: "Fuel; Oil Shop", category: "Fuel", amount: -6_100, notes: "##trip is not a tag", cleared: true }, { date: "2026-05-15", account: "Bank", payee: "Amazon, Inc", category: "Home", amount: -3_300, notes: "#Garden" },
  { date: "2026-05-16", account: "Visa", payee: "PK Mart", category: "Groceries", amount: 1_000, notes: "refund" },
  { date: "2026-05-20", account: "Visa", payee: "PK Mart", category: "Groceries", amount: -2_000, of: { id: "whole", notes: "#trip" } }, { date: "2026-05-20", account: "Visa", payee: "PK Mart", category: "Fun", amount: -1_500, of: { id: "whole", notes: "#trip" } },
  { date: "2026-05-21", account: "Visa", payee: "PK Mart", category: "Groceries", amount: -800, of: { id: "part" } }, { date: "2026-05-21", account: "Visa", payee: "PK Mart", category: "Fun", amount: -1_100, notes: "#trip", of: { id: "part" } },
  // Recorded in Assets as something else than spending.
  { date: "2026-05-22", account: "Visa", payee: "PK Mart", category: "Fun", amount: -7_777, sold: true }, { date: "2026-05-23", account: "Bank", payee: "PK Mart", category: null, amount: -8_888, sold: true },
];
const GROUPS: Record<string, string> = { Groceries: "[L1] Living", Fuel: "[L1] Living", Home: "[L1] Living", Rent: "Home", Fun: "Extras", Salary: "Income" };
const CARDS = ["Visa", "Travel"], MAY = { period: "2026-05" };
const has = (tag: string) => (e: Entry) => (e.notes ?? "").split(/\s+/).includes(tag);

let source: ToolSource, asked: Record<string, unknown>[] = [];
const excluded = [{ id: "old", name: "Old Shares" }];

beforeAll(async () => {
  for (const method of ["log", "info", "warn", "error"] as const) jest.spyOn(console, method).mockImplementation(() => undefined);
  await api.init({ dataDir, verbose: false });
  const id: Record<string, string> = {};
  await api.runImport("Invented", async () => {
    for (const name of ["Bank", "Wallet", ...CARDS]) id[name] = await api.createAccount({ name }, 0);
    id.Loan = await api.createAccount({ name: "Loan", offbudget: true }, 0);
    const income = (await api.getCategoryGroups()).find((g) => g.is_income)!, group: Record<string, string> = { Income: income.id };
    for (const name of new Set(Object.values(GROUPS))) group[name] ??= await api.createCategoryGroup({ name });
    for (const [name, of] of Object.entries(GROUPS)) id[name] = await api.createCategory({ name, group_id: group[of], is_income: of === "Income" });
    const into = Object.fromEntries((await api.getPayees()).filter((p) => p.transfer_acct).map((p) => [p.transfer_acct, p.id]));
    const written = (e: Entry) => ({ date: e.date, amount: e.amount, payee_name: e.payee, category: e.category ? id[e.category] : undefined, notes: e.notes, cleared: !!e.cleared, reconciled: !!e.reconciled });
    for (const account of ["Bank", "Wallet", ...CARDS]) {
      const own = ENTRIES.filter((e) => e.account === account), whole = own.filter((e) => !e.of).map(written);
      for (const receipt of new Set(own.flatMap((e) => e.of?.id ?? []))) {
        const parts = own.filter((e) => e.of?.id === receipt);
        whole.push({ ...written({ ...parts[0], category: null, amount: parts.reduce((n, p) => n + p.amount, 0), notes: parts[0].of!.notes }), subtransactions: parts.map((p) => ({ amount: p.amount, category: id[p.category!], notes: p.notes })) } as never);
      }
      await api.addTransactions(id[account], whole);
    }
    await api.addTransactions(id.Bank, [
      { date: "2026-04-01", amount: 50_000, payee_name: "Starting Balance", starting_balance_flag: true }, { date: "2026-05-25", amount: -5_000, payee: into[id.Visa], notes: "#trip" }, { date: "2026-05-26", amount: -40_000, payee: into[id.Loan], category: id.Rent },
    ], { runTransfers: true });
  });
  mockRun.mockImplementation(async (query: Record<string, unknown>) => {
    asked.push(query);
    let q = api.q(query.table as string);
    for (const part of ["options", "filter", "select", "groupBy", "orderBy", "limit", "offset"]) if (query[part] !== undefined) q = q[part](query[part]);
    return { data: (await api.aqlQuery(q)).data };
  });
  const categories = new Map<string, CategoryInfo>(Object.entries(GROUPS).map(([name, groupName]) => [id[name], { id: id[name], name, groupName, hidden: false, isIncome: groupName === "Income" }]));
  const all = (await mockRun({ table: "transactions", select: ["id", "amount", "payee"] })).data as { id: string; amount: number; payee: string }[];
  const facts: FinancialFacts = {
    accounts: [
      { id: id.Bank, name: "Bank", accountClass: "bank", offBudget: false, groupId: "g1", groupName: "Everyday" }, { id: id.Wallet, name: "Wallet", accountClass: "cash", offBudget: false },
      ...CARDS.map((name) => ({ id: id[name], name, accountClass: "credit-card" as const, offBudget: false, groupId: "g2", groupName: "Plastic" })), { id: id.Loan, name: "Loan", accountClass: "loan", offBudget: true },
    ],
    excluded: new Set(["old"]), incomeCategories: new Set([id.Salary]), movement: await readMovement(none, TODAY), startingBalances: await readStartingBalances(none, TODAY), uncategorizedIn: await readUncategorizedIn(none, TODAY), transfersIn: await readTransfersIn(none, TODAY), loanCosts: [],
    reclassified: ENTRIES.filter((e) => e.sold).map((e) => { const row = all.find((r) => r.amount === e.amount)!; return { id: row.id, payeeId: row.payee, date: e.date, month: e.date.slice(0, 7), accountId: id[e.account], categoryId: e.category && id[e.category], amountMinor: e.amount, to: "assetSale" as const }; }),
  };
  const payees = (await api.getPayees()).map((p) => ({ id: p.id, name: p.name, transferAccountId: p.transfer_acct ?? null }));
  source = {
    today: TODAY, insights: async () => ({ facts, categories, excluded, notes: [] }), factsBetween: (from, to, where) => readFactsBetween(none, facts, from, to, where), firstDayOfWeek: async () => 0,
    accounts: async () => facts.accounts.map((a) => ({ id: a.id, name: a.name, offBudget: a.offBudget, closed: false, groupId: a.groupId })), tags: async () => [{ id: "t", name: "trip" }],
    payees: async () => payees, payeeRows: (from, to, where) => readPayeeRows(none, from, to, TODAY, where), query: async (query) => (await mockRun(query)).data,
  } as Partial<ToolSource> as ToolSource;
}, 60_000);
afterAll(async () => { await api.shutdown(); fs.rmSync(dataDir, { recursive: true, force: true }); });
beforeEach(() => { asked = []; });

const minor = (value: unknown) => Math.round(Number(String(value ?? 0).replaceAll(",", "")) * 100);
async function ask(name: string, input: object) {
  const answer = await runAiTool(source, name, input);
  if (!answer.ok) throw new Error(answer.error);
  return answer.result;
}
const refusal = async (name: string, input: object) => { const answer = await runAiTool(source, name, input); return answer.ok ? null : answer.error; };
const isIncome = (e: Entry) => (e.category === null ? e.amount > 0 : e.category === "Salary");
const inMay = (e: Entry) => e.date.startsWith("2026-05") && !e.sold;
const sumOf = (test: (e: Entry) => boolean, kind = "spending", when = inMay) => { const own = ENTRIES.filter((e) => when(e) && isIncome(e) === (kind === "income") && test(e)); return { total: own.reduce((n, e) => (kind === "income" ? n + e.amount : n - e.amount), 0), count: own.length }; };
const at = (...names: string[]) => (e: Entry) => names.includes(e.payee), on = (...names: (string | null)[]) => (e: Entry) => names.includes(e.category), from = (...names: string[]) => (e: Entry) => names.includes(e.account);

const NARROW: [string, object, (e: Entry) => boolean][] = [
  ["several categories", { category: "Groceries; Fuel" }, on("Groceries", "Fuel")], ["a list of them", { category: ["Groceries", "Fuel"] }, on("Groceries", "Fuel")], ["with a comma", { category: "groceries, fuel" }, on("Groceries", "Fuel")],
  ["a group", { category: "Living" }, on("Groceries", "Fuel", "Home")], ["a group and a category", { category: "Living; Rent" }, on("Groceries", "Fuel", "Home", "Rent")], ["a group by its old option", { group: "Home" }, on("Rent")], ["a category that is named as a group is", { category: "Home" }, on("Home")],
  ["one in a group", { category: "Living > Home" }, on("Home")], ["with the group beside it", { category: "Fuel", group: "Living" }, on("Fuel")], ["no category and one more", { category: "Uncategorized; Fun" }, on(null, "Fun")],
  ["one payee, not one like it", { payee: "PK Mart" }, at("PK Mart")], ["every payee a part fits", { payee: "mart" }, at("PK Mart", "PK Mart Online")], ["several payees", { payee: "Joes Diner; pk mart online" }, at("Joe's Diner", "PK Mart Online")],
  ["a payee written with a semicolon", { payee: "Fuel; Oil Shop" }, at("Fuel; Oil Shop")], ["a payee written with a comma", { payee: "Amazon, Inc" }, at("Amazon, Inc")],
  ["an account group", { account: "Plastic" }, from(...CARDS)], ["several accounts", { account: "Wallet; Visa" }, from("Wallet", "Visa")], ["a type and an account", { account: "credit-card; Wallet" }, from("Wallet", ...CARDS)], ["accounts under another name", { accounts: ["Bank", "Wallet"] }, from("Bank", "Wallet")],
  ["a tag", { tag: "trip" }, has("#trip")], ["tags, one only in notes and in other letters", { tag: "#trip; garden" }, (e) => has("#trip")(e) || has("#Garden")(e)], ["any tag", { tag: "any" }, (e) => ["#trip", "#tripod", "#Garden", "#extra"].some((t) => has(t)(e))], ["no tag", { tag: "none" }, (e) => !["#trip", "#tripod", "#Garden", "#extra"].some((t) => has(t)(e))],
  ["with a note", { notes: "with" }, (e) => !!e.notes], ["without a note", { notes: "without" }, (e) => !e.notes], ["words in the note", { notes: "DINNER" }, (e) => !!e.notes?.includes("dinner")],
  ["cleared", { state: "cleared" }, (e) => !!e.cleared], ["not cleared", { state: "not-cleared" }, (e) => !e.cleared], ["not reconciled", { state: "not-reconciled" }, (e) => !e.reconciled],
  ["from an amount", { min_amount: "20" }, (e) => Math.abs(e.amount) >= 2_000], ["between amounts", { min_amount: 8, max_amount: "23.00" }, (e) => Math.abs(e.amount) >= 800 && Math.abs(e.amount) <= 2_300],
  ["all of them together", { category: "Fun", account: "credit-card", tag: "trip", min_amount: "12" }, (e) => e.category === "Fun" && CARDS.includes(e.account) && has("#trip")(e) && Math.abs(e.amount) >= 1_200],
];

describe("what is counted", () => {
  it.each(NARROW)("%s", async (_what, input, test) => {
    const right = sumOf(test);
    for (const group_by of ["category", "group", "payee", "account", "month"]) {
      const result = await ask("get_spending", { ...MAY, ...input, group_by });
      expect([group_by, minor(result.totals!.spent ?? result.totals!.total)]).toEqual([group_by, right.total]);
      // Every way of splitting it up reaches the total. By payee, what has no category is named beside the list.
      if (group_by === "payee" && !("payee" in input)) continue;
      const column = result.columns!.includes("total") ? result.columns!.indexOf("total") : 1;
      expect([group_by, result.rows!.reduce((n, r) => n + minor(r[column]), 0)]).toEqual([group_by, right.total]);
      if (result.totals!.transactions !== undefined) expect([group_by, result.totals!.transactions]).toEqual([group_by, right.count]);
    }
  });

  it.each(NARROW)("the same in a comparison: %s", async (_what, input, test) => {
    if (["notes", "state", "min_amount"].some((o) => o in input)) return expect(await refusal("compare_periods", { ...MAY, ...input })).toContain("compare_periods takes");
    const { totals } = await ask("compare_periods", { ...MAY, ...input }), values = Object.values(totals!);
    expect(values.slice(0, 2).map(minor)).toEqual([sumOf(test).total, sumOf(test, "spending", (e) => e.date.startsWith("2026-04") && !e.sold).total]);
  });

  it.each(NARROW)("the same beside income: %s", async (_what, input, test) => {
    if (["notes", "state", "min_amount"].some((o) => o in input)) return expect(await refusal("get_income_and_spending", { ...MAY, ...input })).toContain("get_income_and_spending takes");
    const { totals } = await ask("get_income_and_spending", { ...MAY, ...input });
    expect([totals!.received, totals!.spent].map(minor)).toEqual([sumOf(test, "income").total, sumOf(test).total]);
  });

  it.each(NARROW)("the same in a list: %s", async (_what, input, test) => {
    // A list holds every entry, also what Assets records as something else, and money both ways.
    const own = ENTRIES.filter((e) => e.date.startsWith("2026-05") && test(e)), { totals } = await ask("search_transactions", { ...MAY, ...input, transfers: "exclude", limit: 50 });
    const moved = "category" in input && !JSON.stringify(input).includes("Uncategorized") && test({ category: "Rent" } as Entry) || (input as { group?: string }).group === "Home" ? -40_000 : 0;
    expect(minor(totals!.total_of_all_matches)).toBe(own.reduce((n, e) => n + e.amount, 0) + moved);
  });

  it("matches any note phrase and counts a transaction matching two phrases once", async () => {
    const result = await ask("search_transactions", { ...MAY, notes: ["went up", "dinner", "#extra"] });
    expect(result.totals).toMatchObject({ matching_transactions: 2, total_of_all_matches: "-933.00" });
    expect(result.rows?.map((row) => row[5])).toEqual(["dinner #trip #extra", "went up"]);
    expect(result.title).toContain('"went up" or "dinner" or "#extra"');
    const literal = await ask("search_transactions", { ...MAY, notes: "Spotify OR OPEN AI OR GPT OR Qulb" });
    expect(literal.totals?.matching_transactions).toBe(0);
    expect(literal.hints?.join(" ")).toContain("retry with a notes array");
  });

  it("reads one payee by month at once", async () => {
    const byMonth = await ask("get_spending", { period: "2026-04 to 2026-05", payee: "PK Mart", group_by: "month" });
    expect(byMonth.rows).toEqual([["2026-04", "41.00", 1], ["2026-05", "96.00", 6]]);
    expect(asked.length).toBeLessThan(8);
  });

  it("says which payees it took, how much each is, and which it did not", async () => {
    const both = await ask("get_spending", { ...MAY, payee: "mart" }), one = await ask("get_spending", { ...MAY, payee: "pk mart" });
    expect(both.title).toBe('Spending at "mart" by category, May 2026');
    expect(both.notes!.join(" ")).toContain("2 payees are counted together: PK Mart 96.00; PK Mart Online 7.00.");
    expect(one.title).toBe("Spending at PK Mart by category, May 2026");
    expect(one.notes!.join(" ")).toContain("similar name: PK Mart Online.");
  });

  it("gives spent and says why there is no money out for a part", async () => {
    const part = await ask("get_spending", { ...MAY, count: "money-out", category: "Fun" });
    expect(part.totals).toEqual({ total: "56.00" }); expect(part.notes![0]).toContain("known for the whole budget only");
    expect((await ask("get_spending", MAY)).totals).toHaveProperty("money_out");
  });
});

const WITHOUT: [string, object, (e: Entry) => boolean][] = [
  ["a category", { category: "Rent" }, on("Rent")], ["a group and what has no category", { category: "Living; Uncategorized" }, on("Groceries", "Fuel", "Home", null)], ["an account", { account: "Bank" }, from("Bank")], ["cards", { account: "credit-card" }, from(...CARDS)],
  ["a payee", { payee: "Joe's Diner" }, at("Joe's Diner")], ["payees", { payee: ["pk mart", "Landlord"] }, at("PK Mart", "Landlord")], ["a tag", { tag: "#trip" }, has("#trip")], ["tags", { tag: "trip; Garden" }, (e) => has("#trip")(e) || has("#Garden")(e)], ["everything with a tag", { tag: "any" }, (e) => ["#trip", "#tripod", "#Garden", "#extra"].some((t) => has(t)(e))],
  ["one of each", { category: "Fuel", account: "Wallet", payee: "PK Mart Online", tag: "trip" }, (e) => e.category === "Fuel" || e.account === "Wallet" || e.payee === "PK Mart Online" || has("#trip")(e)],
];

describe("what is left out", () => {
  it.each(WITHOUT)("%s", async (_what, without, test) => {
    for (const [more, only] of [[{}, () => true], [{ category: "Living; Extras; Rent" }, (e: Entry) => e.category !== null], [{ account: "credit-card; Wallet" }, (e: Entry) => e.account !== "Bank"]] as [object, (e: Entry) => boolean][]) {
      const kept = sumOf((e) => only(e) && !test(e)), left = sumOf((e) => only(e) && test(e)), input = { ...MAY, ...more, without };
      // Something is always left here, so a refusal is a failure.
      const result = await ask("get_spending", input);
      expect(minor(result.totals!.total)).toBe(kept.total);
      expect(minor(result.totals!.left_out)).toBe(left.total);
      expect(result.notes!.join(" ")).toMatch(/Left out: .+ together\. With it the total would be/);
      const beside = await ask("get_income_and_spending", input), compared = await ask("compare_periods", input);
      expect(minor(beside.totals!.spent)).toBe(kept.total);
      expect(minor(Object.values(compared.totals!)[0])).toBe(kept.total);
      expect(compared.notes!.join(" ")).toContain("Left out: ");
    }
  });
  it.each(WITHOUT)("the same in a list: %s", async (_what, without, test) => {
    const all = ENTRIES.filter((e) => e.date.startsWith("2026-05")), left = all.filter(test), kept = all.filter((e) => !test(e)), add = (list: Entry[]) => list.reduce((n, e) => n + e.amount, 0);
    const result = await ask("search_transactions", { ...MAY, without });
    expect([result.totals!.matching_transactions, minor(result.totals!.total_of_all_matches)]).toEqual([kept.length, add(kept)]);
    expect(result.notes!.join(" ")).toContain(`${left.length} transactions, ${(add(left) / 100).toLocaleString("en-US", { minimumFractionDigits: 2 })} together.`);
  });
  it("names a payee like the one left out, which is still counted", async () => {
    expect((await ask("get_spending", { ...MAY, without: { payee: "PK Mart" } })).notes!.join(" ")).toContain("Not left out, with a similar name: PK Mart Online.");
  });
  it("names what is left out in the title, and only spent", async () => {
    const result = await ask("get_spending", { ...MAY, without: { category: "Rent", tag: "trip" } });
    expect(result.title).toBe("Spending without Rent and #trip by category, May 2026");
    expect(result.totals).not.toHaveProperty("money_out"); expect(result.notes!.join(" ")).toContain("known for the whole budget only");
  });
});

describe("by tag, payee and account", () => {
  it("puts an entry with two tags under both, and in the total once", async () => {
    const result = await ask("get_spending", { ...MAY, group_by: "tag" }), bare = sumOf((e) => !["#trip", "#tripod", "#Garden", "#extra"].some((t) => has(t)(e)));
    // The fuel entry only looks tagged, the parts of the split that is tagged as a whole have no tag, and the card payment is a transfer.
    expect(result.rows!.map((r) => [r[0], r[1], r[3]])).toEqual([["#trip", "86.00", 3], ["#Garden", "33.00", 1], ["#extra", "23.00", 1], ["#tripod", "7.00", 1], ["No tag", (bare.total / 100).toLocaleString("en-US", { minimumFractionDigits: 2 }), bare.count]]);
    const all = sumOf(() => true); expect(minor(result.totals!.total)).toBe(all.total);
    expect(result.rows!.reduce((n, r) => n + minor(r[1]), 0)).toBe(all.total + 2_300);
    expect(result.notes!.join(" ")).toContain("1 entry has more than one tag"); expect(result.notes!.join(" ")).toContain("Still counted: 2 parts of split transactions, 35.00");
    expect((await ask("get_spending", { ...MAY, group_by: "tag", tag: "trip; garden" })).rows!.map((r) => r[0])).toEqual(["#trip", "#Garden"]);
    expect((await ask("get_spending", { ...MAY, group_by: "tag", without: { tag: "any" } })).rows!.map((r) => r[0])).toEqual(["No tag"]);
    expect(await refusal("get_spending", { ...MAY, group_by: "tag", monthly: true })).toContain("Tags cannot be split by month");
  });
  it.each<[string, (e: Entry) => string, object, (e: Entry) => boolean]>([
    ["payee", (e) => e.payee, {}, () => true], ["account", (e) => e.account, {}, () => true], ["payee", (e) => e.payee, { payee: "mart; diner", without: { tag: "trip" } }, (e) => /mart|diner/i.test(e.payee) && !has("#trip")(e)], ["account", (e) => e.account, { payee: "mart" }, (e) => /mart/i.test(e.payee)],
  ])("compares every %s, and the rows reach the total", async (group_by, nameOf, more, test) => {
    const result = await ask("compare_periods", { ...MAY, ...more, group_by, limit: 50 }), inApril = (e: Entry) => e.date.startsWith("2026-04") && !e.sold;
    const names = [...new Set(ENTRIES.filter((e) => (inMay(e) || inApril(e)) && !isIncome(e) && test(e)).map(nameOf))];
    const right = names.map((n) => [n, sumOf((e) => nameOf(e) === n && test(e)).total, sumOf((e) => nameOf(e) === n && test(e), "spending", inApril).total]);
    expect(result.columns![0]).toBe(group_by); expect(result.title).toContain(` by ${group_by}, `);
    expect(new Set(result.rows!.map((r) => JSON.stringify([r[0], minor(r[1]), minor(r[2])])))).toEqual(new Set(right.map((r) => JSON.stringify(r))));
  });
});

describe("split receipts", () => {
  it("says which parts only the whole receipt has the tag of", async () => {
    const tagged = await ask("get_spending", { ...MAY, tag: "trip" }), others = await ask("get_spending", { ...MAY, without: { tag: "trip" } }), fun = await ask("get_spending", { ...MAY, tag: "trip", category: "Fun" });
    expect(tagged.notes!.join(" ")).toContain("Not counted: 2 parts of split transactions, 35.00 together.");
    expect(others.notes!.join(" ")).toContain("Still counted: 2 parts of split transactions, 35.00 together.");
    expect(fun.notes!.join(" ")).toContain("Not counted: 1 part of split transactions, 15.00 together.");
    expect((await ask("search_transactions", { ...MAY, tag: "trip" })).notes!.join(" ")).toContain("Not counted: 2 parts of split transactions, -35.00 together.");
    expect((await ask("get_spending", { period: "2026-04", without: { tag: "trip" } })).notes!.join(" ")).not.toContain("split");
  });
});

describe("names with a mark in them", () => {
  const list = (...names: [string, string][]) => names.map(([name, groupName]) => ({ name, groupName }));
  const read = (all: { name: string; groupName: string }[], input: object) => categoryScope(all, (tidied("get_spending", input) as { category: string }).category)!.items.map((c) => c.name);
  it("never takes a list for one name, nor one name for a list", () => {
    const all = list(["Fuel", "Car"], ["Oil", "Car"], ["Fuel; Oil", "Car"], ["Food; Drinks", "Living"], ["Food", "Living"], ["Drinks", "Living"], ["a", "Food"], ["b", "Drinks"], ["c", "Food; Drinks"]);
    expect(read(all, { category: ["Fuel", "Oil"] })).toEqual(["Fuel", "Oil"]); expect(read(all, { category: "Fuel; Oil" })).toEqual(["Fuel; Oil"]);
    expect(read(all, { category: "Living > Food; Drinks" })).toEqual(["Food; Drinks"]);
    expect(read(all, { group: "Food; Drinks" })).toEqual(["c"]); expect(read(all, { group: ["Food", "Drinks"] })).toEqual(["a", "b"]); expect(read(all, { group: "Food; Car" })).toEqual(["a", "Fuel", "Oil", "Fuel; Oil"]);
  });
  it("keeps a group with a name that is written like a list, and with every name of a list", () => {
    const all = list(["Fuel; Oil", "Living"], ["Fuel", "Living"], ["Oil", "Living"], ["Oil", "Car"], ["Food, Drinks", "Living"]), living = (category: unknown) => categoryScope(all, (tidied("get_spending", { group: "Living", category }) as { category: string }).category)!.items.map((c) => `${c.groupName}/${c.name}`);
    expect(living("Fuel; Oil")).toEqual(["Living/Fuel; Oil"]); expect(living("Living > Fuel; Oil")).toEqual(["Living/Fuel; Oil"]); expect(living(["Fuel", "Oil"])).toEqual(["Living/Fuel", "Living/Oil"]);
    expect(living("Oil; Fuel")).toEqual(["Living/Oil", "Living/Fuel"]); expect(living("Fuel, Food")).toEqual(["Living/Fuel", "Living/Food, Drinks"]); expect(living("Food, Drinks")).toEqual(["Living/Food, Drinks"]);
  });
  it("looks for a category in all the groups that were given, and nowhere else", () => {
    const all = list(["Fuel", "Living"], ["Fuel", "Car"], ["Fuel", "Work"], ["Rent", "Home"], ["Food", "Food; Drinks"], ["Food", "Living"], ["Tea; Milk", "Food; Drinks"]);
    const found = (group: unknown, category: unknown) => categoryScope(all, (tidied("get_spending", { group, category }) as { category: string }).category)!.items.map((c) => `${c.groupName}/${c.name}`);
    // Home has no Fuel, which must not send the search through the whole budget.
    expect(found(["Living", "Home"], "Fuel")).toEqual(["Living/Fuel"]); expect(found("Living; Car", "Fuel")).toEqual(["Living/Fuel", "Car/Fuel"]); expect(found(["Living", "Home"], ["Fuel", "Rent"])).toEqual(["Living/Fuel", "Home/Rent"]);
    expect(found("Food; Drinks", "Food")).toEqual(["Food; Drinks/Food"]); expect(found("Food; Drinks", "foo")).toEqual(["Food; Drinks/Food"]); expect(found("Food; Drinks", "Tea; Milk")).toEqual(["Food; Drinks/Tea; Milk"]);
    expect(found("Living", "Fuel")).toEqual(["Living/Fuel"]); expect(found(["Living", "Home"], "all")).toEqual(["Living/Fuel", "Living/Food", "Home/Rent"]);
    expect(found("Living; Home", "all")).toEqual(["Living/Fuel", "Living/Food", "Home/Rent"]); expect(found("Food; Drinks", "all")).toEqual(["Food; Drinks/Food", "Food; Drinks/Tea; Milk"]);
    // Rent is a category, not a group.
    for (const group of [["Living", "Rent"], "Living; Rent"]) expect(() => found(group, "all")).toThrow('no category group called "Rent"');
    expect(() => found(["Home", "Car"], "Food")).toThrow("no category in those groups"); expect(() => found(["Living", "Garden"], "Fuel")).toThrow("no category group");
  });
  it("reads a name with a line break in it, and lines as a list", () => {
    const all = list(["Eating\nout", "Living"], ["Eating", "Living"], ["out", "Living"], ["Rent", "Home"]);
    expect(read(all, { category: "Eating\nout" })).toEqual(["Eating\nout"]); expect(read(all, { category: ["Eating", "out"] })).toEqual(["Eating", "out"]); expect(read(all, { category: "Eating\nRent" })).toEqual(["Eating", "Rent"]);
  });
  it("refuses a text without a name instead of counting everything", async () => {
    for (const input of [{ account: ";" }, { category: ";" }, { payee: " ; , " }, { tag: ";" }, { group: ";" }, { account: ["", ""] }, { without: { account: ";" } }]) expect([input, await refusal("get_spending", { ...MAY, ...input })]).toEqual([input, expect.stringContaining("There is no name in")]);
  });
  it("takes the whole group for all, also beside a category like Allowance", () => {
    const all = list(["Allowance", "Children"], ["School", "Children"]);
    expect(read(all, { category: "Children > all" })).toEqual(["Allowance", "School"]); expect(read(all, { group: "Children" })).toEqual(["Allowance", "School"]);
    expect(read([...all, ...list(["All", "Children"])], { category: "Children > all" })).toEqual(["All"]);
    const three = [...all, ...list(["All", "Children"])];
    expect(read(three, { group: "Children" })).toEqual(["Allowance", "School", "All"]); expect(read(three, { group: "Children", category: "All" })).toEqual(["All"]);
  });
  it("reads tags with commas, with a semicolon, and among many like it", async () => {
    const spent = async (tag: unknown, over: Partial<ToolSource> = {}) => { const answer = await runAiTool({ ...source, ...over }, "get_spending", { ...MAY, tag }); if (!answer.ok) throw new Error(answer.error); return [minor(answer.result.totals!.total), answer.result.title]; };
    const both = sumOf((e) => has("#trip")(e) || has("#Garden")(e)).total;
    expect((await spent("trip, garden"))[0]).toBe(both); expect((await spent(["trip", "garden"]))[0]).toBe(both);
    expect((await spent("food;fun", { tags: async () => [{ id: "a", name: "food;fun" }, { id: "b", name: "food" }] as never }))[1]).toContain("#food;fun");
    // Found by the whole tag, so notes with #tripod do not stand in its way.
    asked = []; await spent("TRIPOD"); expect(asked.filter((q) => JSON.stringify(q.select) === '["notes"]').every((q) => q.limit === undefined && JSON.stringify(q.filter).includes("$regexp"))).toBe(true);
  });
  it("reads accounts that the settings leave out beside others", async () => {
    const wallet = sumOf(from("Wallet")).total, rest = sumOf((e) => e.account !== "Bank").total;
    for (const account of ["Old Shares; Bank", "Old Shares, Bank", ["Old Shares", "Bank"]]) expect(minor((await ask("get_spending", { ...MAY, without: { account } })).totals!.total)).toBe(rest);
    expect(await refusal("get_spending", { ...MAY, account: "Bank, Old Shares" })).toContain("left out of Financial Insights");
    const snapshot = await source.insights(), renamed = { ...source, insights: async () => ({ ...snapshot, excluded: [{ id: "old", name: "Hidden" }], facts: { ...snapshot.facts, accounts: snapshot.facts.accounts.map((a) => (a.name === "Wallet" ? { ...a, name: "Hidden; Wallet" } : a)) } }) } as ToolSource;
    const one = await runAiTool(renamed, "get_spending", { ...MAY, account: "Hidden; Wallet" }); expect(one.ok && minor(one.result.totals!.total)).toBe(wallet);
  });
  it("answers for a budget that has no account to count", async () => {
    const snapshot = await source.insights(), empty = { ...source, insights: async () => ({ ...snapshot, facts: { ...snapshot.facts, accounts: [], movement: [], startingBalances: [], reclassified: [] } }) } as ToolSource;
    expect(await runAiTool(empty, "get_spending", MAY)).toMatchObject({ ok: true });
  });
});

it("counts entries of a category that came to nothing", async () => {
  const snapshot = await source.insights(), [visa] = snapshot.facts.accounts.filter((a) => a.name === "Visa"), fuel = [...snapshot.categories.values()].find((c) => c.name === "Fuel")!;
  const row = { month: "2026-05", accountId: visa.id, categoryId: fuel.id, transferAccountId: null, count: 1 };
  const even = { ...source, factsBetween: async () => ({ ...snapshot.facts, reclassified: [], uncategorizedIn: [], movement: [{ ...row, amountMinor: -10_000 }, { ...row, amountMinor: 10_000 }] }), query: async (q: { select: unknown[] }) => (q.select.includes("notes") && q.select.includes("id") ? [{ id: "x", category: fuel.id, account: visa.id, amount: -10_000, "payee.transfer_acct": null, notes: "#trip" }] : []) } as unknown as ToolSource;
  const answer = await runAiTool(even, "get_spending", { ...MAY, category: "Fuel", state: "not-cleared", group_by: "tag" });
  expect(answer.ok && answer.result.totals).toMatchObject({ total: "0.00", transactions: 2 });
  expect(answer.ok && answer.result.rows).toEqual([["#trip", "100.00", null, 1], ["No tag", "-100.00", null, 1]]);
  // The same when nothing but the tags is asked for.
  const plain = await runAiTool({ ...even, insights: async () => ({ ...snapshot, facts: { ...(await even.factsBetween("", "")), accounts: snapshot.facts.accounts } }) }, "get_spending", { ...MAY, group_by: "tag" });
  expect(plain.ok && plain.result.rows).toEqual([["#trip", "100.00", null, 1], ["No tag", "-100.00", null, 1]]);
});

it("takes out what Assets records as it is now, not as it was read before", async () => {
  const { facts } = await source.insights(), older = { ...facts, reclassified: facts.reclassified.map((r) => ({ ...r, amountMinor: r.amountMinor + 1_000 })) };
  const now = await readFactsBetween(none, older, "2026-05-01", "2026-05-31");
  expect(now.reclassified.map((r) => [r.id, r.amountMinor, r.to])).toEqual(expect.arrayContaining(facts.reclassified.map((r) => [r.id, r.amountMinor, r.to]))); expect(now.reclassified).toHaveLength(2);
});

it("lists what needs a category the same way alone, beside others and left out", async () => {
  const { facts, categories } = await source.insights(), byName = (name: string) => facts.accounts.find((a) => a.name === name)!.id;
  const count = async (input: object) => { const { filters, leavingOut } = await transactionFilters(source, input); return (await source.query<{ id: string }>({ table: "transactions", options: { splits: "inline" }, select: ["id"], filter: { $and: [...filters, ...leavingOut] } })).map((r) => r.id); };
  const into = (await api.getPayees()).find((p) => p.transfer_acct === byName("Loan"))!.id, before = await count({ category: "Uncategorized" });
  await api.addTransactions(byName("Bank"), [{ date: "2026-05-27", amount: -1_234, payee: into }], { runTransfers: true });
  const alone = await count({ category: "Uncategorized" }), fuel = await count({ category: "Fuel" }), every = await count({ transfers: "include" });
  expect(alone).toHaveLength(before.length + 1); expect(categories.size).toBeGreaterThan(0);
  expect(new Set(await count({ category: "Uncategorized; Fuel" }))).toEqual(new Set([...alone, ...fuel]));
  expect(new Set([...(await count({ transfers: "include", without: { category: "Uncategorized" } })), ...alone])).toEqual(new Set(every));
  expect((await count({ transfers: "include", without: { category: "Uncategorized" } })).filter((id) => alone.includes(id))).toEqual([]);
  // The other tests know nothing of it.
  await api.deleteTransaction(alone.find((id) => !before.includes(id))!);
});

describe("names that fit nothing", () => {
  it.each<[string, object, string]>([
    ["category", { category: "Groceries; Yacht" }, 'called "Yacht"'], ["payee", { payee: "Nowhere" }, 'no payee with "Nowhere"'], ["tag", { tag: "tri" }, 'no tag called "#?tri"'], ["account", { account: "Bank; Vault" }, 'no account called "Vault"'],
    ["left-out tag", { without: { tag: "lisbon" } }, 'no tag called "#?lisbon"'], ["left-out payee", { without: { payee: "Nowhere" } }, "no payee"], ["left-out category", { without: { category: "Yacht" } }, "Yacht"], ["an option it does not have", { without: { notes: "x" } }, "without takes the same four"],
  ])("refuses it and never gives a silent zero: %s", async (_what, input, error) => {
    for (const name of ["get_spending", "compare_periods", "get_income_and_spending", "search_transactions"]) expect(await refusal(name, { ...MAY, ...input })).toMatch(new RegExp(error));
  });
  it("tells spending from income", async () => {
    expect(await refusal("get_spending", { ...MAY, category: "Salary" })).toContain("is for income, not spending");
    expect(minor((await ask("get_income_and_spending", { ...MAY, category: "Salary; Rent" })).totals!.kept)).toBe(310_000 - 91_000);
    expect(await refusal("get_spending", { ...MAY, account: "Bank", without: { account: "Bank" } })).toContain("Nothing is left to count");
    expect(await refusal("get_spending", { ...MAY, account: "Old Shares" })).toContain("left out of Financial Insights");
    expect((await ask("get_spending", { ...MAY, without: { account: "Old Shares" } })).totals).toHaveProperty("money_out");
  });
});

it("finds a transfer by the account it went to", async () => {
  expect((await ask("search_transactions", { ...MAY, payee: "Loan" })).totals).toMatchObject({ matching_transactions: 1, total_of_all_matches: "-400.00" });
});

it("keeps a change as strict as it was: one category, one account, and nothing new", async () => {
  const change = (input: object) => transactionFilters(source, input, { forChange: true });
  await expect(change({ category: "Groceries; Fuel" })).rejects.toThrow("no category");
  await expect(change({ category: "Living" })).rejects.toThrow("category group");
  await expect(change({ account: "Plastic" })).rejects.toThrow("no account");
  await expect(change({ account: "Visa; Travel" })).rejects.toThrow("no account");
  expect((await change({ payee: "pk mart" })).filters[0]).toEqual({ "payee.name": { $like: "%pk mart%" } });
});
