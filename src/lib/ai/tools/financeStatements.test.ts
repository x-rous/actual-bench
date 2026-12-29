import type { CategoryInfo } from "@/lib/financial-insights/breakdowns";
import { buildLedger, type AccountFact, type FinancialFacts } from "@/lib/financial-insights/measures";
import { buildStatements, type StatementEntry } from "@/lib/financial-insights/statements";
import { runAiTool } from "./run";
import type { ToolSource } from "./source";

/** The statements as the assistant gives them: the tab's own figures, written out as rows. Made-up figures. */

const accounts: AccountFact[] = [
  { id: "bank", name: "Checking", accountClass: "bank", offBudget: false }, { id: "card", name: "Card", accountClass: "credit-card", offBudget: false }, { id: "fund", name: "Broker", accountClass: "investment", offBudget: true },
  { id: "loan", name: "Car Loan", accountClass: "loan", offBudget: true }, { id: "old", name: "Old", accountClass: "savings", offBudget: false, closed: true },
];
const info = (id: string, name: string, groupName: string, isIncome: boolean, order: number): [string, CategoryInfo] => [id, { id, name, groupName, hidden: false, isIncome, order }];
const categories = new Map([info("pay", "Salary", "Income", true, 1), info("food", "Food", "Living", false, 2), info("fuel", "Fuel", "Living", false, 3)]);
const entry = (id: string, accountId: string, amountMinor: number, over: Partial<StatementEntry> = {}): StatementEntry => ({ id, accountId, amountMinor, date: "2026-05-12", categoryId: null, transferAccountId: null, transferId: null, parentId: null, startingBalance: false, ...over });
const move = (id: string, from: string, to: string, amount: number) => [entry(`${id}1`, from, -amount, { transferAccountId: to, transferId: `${id}2` }), entry(`${id}2`, to, amount, { transferAccountId: from, transferId: `${id}1` })];
const ENTRIES = [
  entry("open", "bank", 100_000, { date: "2026-04-02", startingBalance: true }), entry("owe", "loan", -500_000, { date: "2026-04-02", startingBalance: true }),
  entry("pay", "bank", 300_000, { categoryId: "pay" }), entry("food", "bank", -40_000, { categoryId: "food" }), entry("fuel", "card", -10_000, { categoryId: "fuel" }), ...move("settle", "bank", "card", 4_000), ...move("invest", "bank", "fund", 50_000),
];
const source = (entries = ENTRIES, basisIssue: string | null = null) => {
  const facts: FinancialFacts = {
    accounts, excluded: new Set(), incomeCategories: new Set(["pay"]), movement: entries.filter((r) => !r.startingBalance).map((r) => ({ month: r.date.slice(0, 7), accountId: r.accountId, categoryId: r.categoryId, transferAccountId: r.transferAccountId, amountMinor: r.amountMinor, count: 1 })),
    startingBalances: entries.filter((r) => r.startingBalance).map((r) => ({ month: r.date.slice(0, 7), accountId: r.accountId, amountMinor: r.amountMinor })), uncategorizedIn: [], transfersIn: [], reclassified: [], loanCosts: [],
  };
  return {
    today: "2026-06-15", budgetName: "Test", insights: async () => ({ facts, categories, excluded: [], notes: [] }), firstDayOfWeek: async () => 0,
    financeStatements: async (period: Parameters<typeof buildStatements>[0]["period"]) => buildStatements({ ledger: buildLedger(facts), period, categories, entries, assetEntries: [], savedClassifications: [], basisIssue }),
  } as unknown as ToolSource;
};
const run = async (input: object, from = source()) => { const a = await runAiTool(from, "get_statement", { period: "2026-05", ...input }); if (!a.ok) throw new Error(a.error); return { ...a.result, said: a.result.notes!.join("\n") }; };

it("gives the income statement by group and line, and the result", async () => {
  const r = await run({ which: "income" });
  expect(r.totals).toEqual({ total_income: "3,000.00", total_expenses: "500.00", net_surplus: "2,500.00" });
  expect(r.rows).toEqual([["Income", "Income", "Salary", "3,000.00"], ["Expenses", "Living", "Food", "-400.00"], ["Expenses", "Living", "Fuel", "-100.00"], ["Expenses", "Living", "All of the group", "-500.00"]]);
  expect(r.display).toBe("table");
});

it("gives the cash flow with every section, and leads from the result to the change in cash", async () => {
  const r = await run({ which: "cash-flow" });
  // 1,000.00 at the start; + 3,000 - 400 - 40 to the card - 500 invested.
  expect(r.totals).toEqual({ cash_at_start: "1,000.00", from_operating_activities: "2,560.00", from_investing_activities: "-500.00", from_financing_activities: "0.00", change_in_cash: "2,060.00", cash_at_end: "3,060.00" });
  expect(r.said).toContain("Net surplus / deficit 2,500.00; Card purchases versus cash settlements 60.00; Net investing activities -500.00. Together 2,060.00.");
});

it("gives the balance sheet with what is owed as a positive amount, without empty accounts", async () => {
  const r = await run({ which: "balance-sheet" });
  expect(r.totals).toEqual({ as_of: "2026-05-31", total_assets: "3,560.00", total_liabilities: "5,060.00", net_worth: "-1,500.00" });
  expect(r.rows).toEqual([["Assets", "Cash & checking", "Checking", "3,060.00"], ["Assets", "Investments", "Broker", "500.00"], ["Liabilities", "Loans", "Car Loan", "5,000.00"], ["Liabilities", "Credit cards", "Card", "60.00"]]);
  expect(r.said).toContain("1 account with nothing on it left out"); expect((await run({ which: "balance-sheet", period: "this-month" })).totals!.as_of).toBe("2026-06-15");
});

it("says what is not certain instead of hiding it", async () => {
  const lump = await run({ which: "cash-flow" }, source([...ENTRIES, ...move("repay", "bank", "loan", 20_000)]));
  expect(lump.totals!.other_movements).toBe("-200.00"); expect(lump.said).toMatch(/Not certain, 1 entry of -200.00 together: Loan payments: allocation unidentified/);
  const review = await run({ which: "income" }, source(ENTRIES, "2 asset entries need review"));
  expect(review.totals!.net_surplus).toBe("not certain, 2,500.00 so far"); expect(review.said).toContain("needs a look first: 2 asset entries need review");
});

it("asks for whole months", async () => {
  const a = await runAiTool(source(), "get_statement", { which: "income", period: "2026-05-03 to 2026-05-10" });
  expect(a.ok ? "" : a.error).toContain("whole months");
});
