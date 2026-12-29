import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { readFactsBetween } from "@/features/financial-insights/lib/insightsData";
import type { CategoryInfo } from "@/lib/financial-insights/breakdowns";
import type { FinancialFacts } from "@/lib/financial-insights/measures";
import { readMovement, readPayeeRows, readStartingBalances, readTransfersIn, readUncategorizedIn } from "@/lib/financial-insights/reads";
import type { ConnectionInstance } from "@/store/connection";
import { anyPeriod, comparedPeriods, daysPeriod } from "./periods";
import { runAiTool } from "./run";
import type { ToolSource } from "./source";

/**
 * Spending and income of exact days, read from Actual's own engine on a small invented budget. The days of a month have to add up to
 * what the month has always been.
 */

const mockRun = jest.fn();
jest.mock("@/lib/api/query", () => ({ runQuery: (_connection: unknown, body: { ActualQLquery: Record<string, unknown> }) => mockRun(body.ActualQLquery) }));

type Query = { [method: string]: (value: unknown) => Query };
// eslint-disable-next-line @typescript-eslint/no-require-imports
const api = require("@actual-app/api") as { init(o: object): Promise<unknown>; shutdown(): Promise<void>; runImport(name: string, run: () => Promise<void>): Promise<void>; createAccount(a: object, balance: number): Promise<string>; createCategoryGroup(g: object): Promise<string>; createCategory(c: object): Promise<string>; getCategoryGroups(): Promise<{ id: string; is_income: boolean }[]>; getPayees(): Promise<{ id: string; name: string; transfer_acct?: string }[]>; addTransactions(id: string, entries: object[], options?: object): Promise<unknown>; q(table: string): Query; aqlQuery(q: Query): Promise<{ data: unknown[] }> };

const TODAY = "2026-06-15", none = {} as ConnectionInstance, dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "days-"));
let source: ToolSource, week = 0;

beforeAll(async () => {
  for (const method of ["log", "info", "warn", "error"] as const) jest.spyOn(console, method).mockImplementation(() => undefined);
  await api.init({ dataDir, verbose: false });
  const id: Record<string, string> = {};
  await api.runImport("Invented", async () => {
    id.bank = await api.createAccount({ name: "Bank" }, 0); id.card = await api.createAccount({ name: "Card" }, 0); id.loan = await api.createAccount({ name: "Loan", offbudget: true }, 0);
    const income = (await api.getCategoryGroups()).find((g) => g.is_income)!, living = await api.createCategoryGroup({ name: "Living" });
    id.food = await api.createCategory({ name: "Food", group_id: living }); id.fun = await api.createCategory({ name: "Fun", group_id: living }); id.pay = await api.createCategory({ name: "Pay", group_id: income.id, is_income: true });
    const into = Object.fromEntries((await api.getPayees()).filter((p) => p.transfer_acct).map((p) => [p.transfer_acct, p.id]));
    await api.addTransactions(id.bank, [
      { date: "2026-05-01", amount: 100_000, payee_name: "Starting Balance", starting_balance_flag: true },
      { date: "2026-05-04", amount: 300_000, payee_name: "Work", category: id.pay }, { date: "2026-05-05", amount: -2_050, payee_name: "Shop", category: id.food }, { date: "2026-05-09", amount: -700, payee_name: "Kiosk" },
      { date: "2026-05-20", amount: -40_000, payee: into[id.loan] }, { date: "2026-05-21", amount: -10_000, payee: into[id.card] }, { date: "2026-05-28", amount: 450, payee_name: "Found" },
      { date: "2026-06-07", amount: -1_100, payee_name: "Shop", category: id.food }, { date: "2026-06-08", amount: -2_200, payee_name: "Shop", category: id.food }, { date: "2026-06-13", amount: -3_300, payee_name: "Cinema", category: id.fun }, { date: "2026-06-14", amount: -4_400, payee_name: "Shop", category: id.food },
    ], { runTransfers: true });
    await api.addTransactions(id.card, [
      { date: "2026-05-15", amount: -6_000, payee_name: "Shop", subtransactions: [{ amount: -4_500, category: id.food }, { amount: -1_500, category: id.fun }] }, { date: "2026-05-16", amount: 900, payee_name: "Shop", category: id.food }, { date: "2026-05-31", amount: -5_555, payee_name: "Cinema", category: id.fun },
      // Sold and recorded in Assets, so it is no spending.
      { date: "2026-05-12", amount: -9_999, payee_name: "Fee", category: id.fun },
    ]);
  });
  mockRun.mockImplementation(async (asked: Record<string, unknown>) => {
    let query = api.q(asked.table as string);
    for (const part of ["options", "filter", "select", "groupBy"]) if (asked[part] !== undefined) query = query[part](asked[part]);
    return { data: (await api.aqlQuery(query)).data };
  });
  const categories = new Map<string, CategoryInfo>([["food", "Food"], ["fun", "Fun"], ["pay", "Pay"]].map(([key, name]) => [id[key], { id: id[key], name, groupName: key === "pay" ? "Income" : "Living", hidden: false, isIncome: key === "pay" }]));
  const facts: FinancialFacts = {
    accounts: [{ id: id.bank, name: "Bank", accountClass: "bank", offBudget: false }, { id: id.card, name: "Card", accountClass: "credit-card", offBudget: false }, { id: id.loan, name: "Loan", accountClass: "loan", offBudget: true }],
    excluded: new Set(), incomeCategories: new Set([id.pay]), movement: await readMovement(none, TODAY), startingBalances: await readStartingBalances(none, TODAY), uncategorizedIn: await readUncategorizedIn(none, TODAY), transfersIn: await readTransfersIn(none, TODAY), loanCosts: [],
    reclassified: [{ id: ((await mockRun({ table: "transactions", filter: { amount: -9_999 }, select: ["id"] })) as { data: { id: string }[] }).data[0].id, payeeId: null, date: "2026-05-12", month: "2026-05", accountId: id.card, categoryId: id.fun, amountMinor: -9_999, to: "assetSale" }],
  };
  const payees = (await api.getPayees()).map((p) => ({ id: p.id, name: p.name, transferAccountId: p.transfer_acct ?? null }));
  source = {
    today: TODAY, insights: async () => ({ facts, categories, excluded: [], notes: [] }), factsBetween: (from, to) => readFactsBetween(none, facts, from, to), firstDayOfWeek: async () => week,
    payees: async () => payees, payeeRows: (from, to) => readPayeeRows(none, from, to, TODAY), query: async (asked) => (await mockRun(asked)).data,
  } as Partial<ToolSource> as ToolSource;
}, 60_000);
afterAll(async () => { await api.shutdown(); fs.rmSync(dataDir, { recursive: true, force: true }); });

const minor = (value: unknown) => Math.round(Number(String(value ?? 0).replaceAll(",", "")) * 100);
async function ask(name: string, input: object) {
  const answer = await runAiTool(source, name, input);
  if (!answer.ok) throw new Error(answer.error);
  return answer.result;
}
const spentIn = async (period: string, more: object = {}) => { const { totals } = await ask("get_spending", { period, ...more }); return minor(totals!.spent ?? totals!.total); };

it.each<[string, object]>([["everything", {}], ["a category", { category: "Food" }], ["an account", { account: "Card" }], ["a type of account", { account: "bank" }], ["a payee", { payee: "Shop" }], ["a payee by month", { payee: "Shop", group_by: "month" }], ["by payee", { group_by: "payee" }], ["income", { kind: "income" }]])("adds up to the month from its days: %s", async (_what, more) => {
  const month = await spentIn("2026-05", more);
  expect(month).not.toBe(0);
  for (const cut of ["05", "09", "12", "15", "28"]) {
    const next = String(Number(cut) + 1).padStart(2, "0");
    expect([cut, (await spentIn(`2026-05-01 to 2026-05-${cut}`, more)) + (await spentIn(`2026-05-${next} to 2026-05-31`, more))]).toEqual([cut, month]);
  }
});

it("gives the figures of the days themselves", async () => {
  // Split parts and the refund are counted; the card payment, the loan payment and the fee in Assets are not.
  expect(await spentIn("2026-05-10 to 2026-05-30")).toBe(4_500 + 1_500 - 900);
  expect(await spentIn("2026-05-12")).toBe(0);
  const all = await ask("get_spending", { period: "2026-05-15 to 2026-05-31" });
  expect(all.totals).toMatchObject({ spent: "106.55", loan_principal: "400.00", money_out: "506.55" });
  expect(all.period).toEqual({ from: "2026-05-15", to: "2026-05-31" });
  expect((await ask("get_spending", { period: "2026-05-15 to 2026-05-19" })).totals).toEqual({ total: "51.00" });
});

it("follows the first day of the week set in Actual", async () => {
  week = 0; expect(await spentIn("last week")).toBe(1_100 + 2_200 + 3_300);
  week = 1; expect(await spentIn("last-week")).toBe(2_200 + 3_300 + 4_400);
  const compared = await ask("compare_periods", { period: "last-week" });
  expect(compared.title).toContain("08 Jun 2026 – 14 Jun 2026 compared with 01 Jun 2026 – 07 Jun 2026");
  expect(compared.totals).toMatchObject({ change: "88.00" });
});

it("splits days over two months, and averages only whole ones", async () => {
  const both = await ask("get_income_and_spending", { period: "2026-05-28 to 2026-06-08" });
  expect(both.rows!.map((r) => [r[0], r[2]])).toEqual([["2026-05", "55.55"], ["2026-06", "33.00"]]);
  expect(both.totals).toMatchObject({ received: "4.50", spent: "88.55", months_in_average: 0, average_spent_per_month: null });
  expect(both.notes!.join(" ")).toContain("first or last month is not whole");
  expect((await ask("get_income_and_spending", { period: "2026-04-20 to 2026-06-08" })).totals).toMatchObject({ months_in_average: 1 });
});

it("keeps figures of month ends to whole months", async () => {
  expect(await runAiTool(source, "get_net_worth", { period: "last-week" })).toMatchObject({ ok: false, error: expect.stringContaining("Use whole months here") });
});

it.each([
  ["this week", 1, "2026-06-15", TODAY], ["last 2 weeks", 1, "2026-06-01", "2026-06-14"], ["next week", 1, "2026-06-22", "2026-06-28"], ["this-quarter", 0, "2026-04-01", TODAY], ["last quarter", 0, "2026-01-01", "2026-03-31"], ["last 2 quarters", 0, "2025-10-01", "2026-03-31"],
  ["Q4 2025", 0, "2025-10-01", "2025-12-31"], ["2026-Q1", 0, "2026-01-01", "2026-03-31"], ["since March", 0, "2026-03-01", TODAY], ["since November", 0, "2025-11-01", TODAY], ["since 2026-03-14", 0, "2026-03-14", TODAY], ["since last month", 0, "2026-05-01", TODAY], ["from 5 May 2026 to 9 May 2026", 0, "2026-05-05", "2026-05-09"],
])("reads %s", (text, start, from, to) => expect(daysPeriod(text, TODAY, start)).toEqual({ from, to }));

it("takes whole months as months however they were written", () => {
  expect(anyPeriod("since March", TODAY, null)).toMatchObject({ months: ["2026-03", "2026-04", "2026-05", "2026-06"], partial: true });
  expect(anyPeriod("since March", TODAY, null).days).toBeUndefined();
  expect(anyPeriod("2026-05-01 to 2026-05-31", TODAY, null).days).toBeUndefined();
  expect(() => anyPeriod("since 2026-08", TODAY, null)).toThrow("future");
});

it("compares days with as many days before them", () => {
  const compared = (text: string, to?: string) => { const { earlier } = comparedPeriods(to, anyPeriod(text, TODAY, null, undefined, 1), TODAY, null, text, 1); return [earlier.startDate, earlier.endDate]; };
  expect(compared("2026-05-11 to 2026-05-20")).toEqual(["2026-05-01", "2026-05-10"]);
  // Monday so far beside the Monday before.
  expect(compared("this-week")).toEqual(["2026-06-08", "2026-06-08"]);
  // A week that begins on the first of a month is still a week, and so are single days.
  const first = comparedPeriods(undefined, anyPeriod("this-week", "2026-06-03", null, undefined, 1), "2026-06-03", null, "this-week", 1);
  expect([first.later.startDate, first.later.endDate, first.earlier.startDate, first.earlier.endDate]).toEqual(["2026-06-01", "2026-06-03", "2026-05-25", "2026-05-27"]);
  expect(anyPeriod("today", "2026-06-01", null)).toMatchObject({ days: true, startDate: "2026-06-01", endDate: "2026-06-01" }); expect(anyPeriod("this-quarter", TODAY, null).days).toBeUndefined();
  expect(compared("2026-05-11 to 2026-05-20", "year-ago")).toEqual(["2025-05-11", "2025-05-20"]);
  expect(compared("2026-05-11 to 2026-05-20", "2026-04")).toEqual(["2026-04-01", "2026-04-30"]);
});
