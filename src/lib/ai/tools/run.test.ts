import type { AccountFact, FinancialFacts, MovementRow } from "@/lib/financial-insights/measures";
import type { CategoryInfo } from "@/lib/financial-insights/breakdowns";
import type { Account } from "@/types/entities";
import { calculate } from "./arithmetic";
import { comparedPeriods, daysPeriod, monthsPeriod, oneMonth } from "./periods";
import { readyFilter, readyQuery } from "./queryForm";
import { readableDates, resultText } from "./readable";
import { runAiTool } from "./run";
import { accountFacts, type ToolSource } from "./source";

const TODAY = "2026-06-15";
const category = (id: string, name: string, groupName: string, isIncome = false): [string, CategoryInfo] => [id, { id, name, groupName, groupId: `g-${groupName}`, hidden: false, isIncome }];
const categories = new Map([category("food", "Groceries", "Living"), category("rent", "Rent", "Living"), category("fun", "Fun", "Extras"), category("other-l", "Other", "Living"), category("other-e", "Other", "Extras"), category("pay", "Salary", "Income", true)]);
const account = (id: string, name: string, offBudget = false): Account => ({ id, name, offBudget, closed: false }) as Account;
const accounts = [account("bank", "Main Bank"), account("card", "Visa"), account("house", "House", true)];
const facts: AccountFact[] = [
  { id: "bank", name: "Main Bank", accountClass: "bank", offBudget: false }, { id: "card", name: "Visa", accountClass: "credit-card", offBudget: false }, { id: "house", name: "House", accountClass: "property", offBudget: true },
];
const move = (month: string, accountId: string, categoryId: string | null, amountMinor: number, transferAccountId: string | null = null, count = 1): MovementRow => ({ month, accountId, categoryId, transferAccountId, amountMinor, count });

const movement = [
  move("2026-04", "bank", "pay", 300_000), move("2026-04", "bank", "rent", -100_000), move("2026-04", "card", "food", -20_050),
  move("2026-05", "bank", "pay", 300_000), move("2026-05", "bank", "rent", -100_000), move("2026-05", "card", "food", -30_025),
  // A refund, a card payment (both sides), and an entry with no category.
  move("2026-05", "card", "food", 5_000), move("2026-05", "bank", null, -20_050, "card"), move("2026-05", "card", null, 20_050, "bank"), move("2026-05", "bank", null, -1_000),
  move("2026-06", "card", "fun", -7_500),
];
const insights: FinancialFacts = {
  accounts: facts, excluded: new Set(), incomeCategories: new Set(["pay"]), movement, startingBalances: [{ month: "2026-04", accountId: "bank", amountMinor: 50_000 }, { month: "2026-04", accountId: "house", amountMinor: 10_000_000 }],
  uncategorizedIn: [], transfersIn: [{ month: "2026-05", accountId: "card", transferAccountId: "bank", amountMinor: 20_050 }], reclassified: [], loanCosts: [],
};

function source(over: Partial<ToolSource> = {}): ToolSource {
  return {
    today: TODAY, budgetName: "Test", accounts: async () => accounts, payees: async () => [{ id: "shop", name: "Shop" }, { id: "cafe", name: "Cafe" }] as never, rules: async () => [], schedules: async () => [], tags: async () => [], notes: async () => new Map(),
    categories: async () => ({ groups: [], categories: [] }),
    budgetType: async () => "envelope", budgetMonths: async () => ["2026-04", "2026-05", "2026-06"], budgetMonth: async () => { throw new Error("not used"); },
    insights: async () => ({ facts: insights, categories, excluded: [], notes: [] }), factsBetween: async () => { throw new Error("not used"); }, firstDayOfWeek: async () => 0, payeeRows: async () => [], query: async () => [],
    loans: async () => [], cards: async () => ({ cards: [], unreadable: 0 }), assets: async () => ({ rows: [], equity: { state: "notLinked" } }), cashBuffer: async () => { throw new Error("not used"); }, planNames: async () => ({ names: [], unreadable: 0 }), plan: async () => { throw new Error("not used"); }, upkeep: async () => ({ categories: [], groups: [], payeeMetadata: new Map(), uses: new Map(), dismissals: [], suppressions: [] }), accountEntries: async () => [],
    status: async () => ({ automations: [], backups: { rules: 0, copies: 0, newestAt: null, newestCheck: null }, reconciliations: [], credentialsLocked: false, waiting: 0, enrolled: null }), ...over,
  };
}
const run = async (name: string, input: unknown, over?: Partial<ToolSource>) => {
  const answer = await runAiTool(source(over), name, input);
  if (!answer.ok) throw new Error(answer.error);
  return answer.result;
};
const failure = async (name: string, input: unknown, over?: Partial<ToolSource>) => {
  const answer = await runAiTool(source(over), name, input);
  return answer.ok ? null : answer.error;
};

describe("figures", () => {
  it("nets refunds, counts uncategorized spending and leaves transfers out", async () => {
    const result = await run("get_spending", { period: "2026-05" });
    // Rent 1,000.00 + groceries 300.25 - 50.00 + uncategorized 10.00
    expect(result.totals?.total).toBe("1,260.25");
    expect(result.rows?.map((r) => [r[0], r[1]])).toEqual([["Rent", "1,000.00"], ["Groceries", "250.25"], ["Uncategorized", "10.00"]]);
  });

  it("gives the same total whichever way it is grouped", async () => {
    const totals = await Promise.all(["category", "group", "month", "payee"].map(async (group_by) => (await run("get_spending", { period: "2026-04 to 2026-06", group_by })).totals?.total));
    expect(new Set(totals)).toEqual(new Set(["2,535.75"]));
  });

  it("says what the payee list does not account for", async () => {
    const result = await run("get_spending", { period: "2026-05", group_by: "payee" }, { payeeRows: async () => [{ payeeId: "shop", categoryId: "food", accountId: "card", amountMinor: -25_025, count: 2 }] });
    expect(result.rows).toEqual([["Shop", "250.25", 2, "Groceries"]]);
    expect(result.totals?.not_attributed_to_a_payee).toBe("1,010.00");
  });

  it("keeps the current month out of averages and marks it partial", async () => {
    const result = await run("get_income_and_spending", { period: "2026-04 to 2026-06" });
    expect(result.period).toEqual({ from: "2026-04-01", to: TODAY, partial: true });
    expect(result.totals).toMatchObject({ received: "6,000.00", spent: "2,535.75", kept: "3,464.25", average_received_per_month: "3,000.00", average_spent_per_month: "1,230.38", months_in_average: 2 });
  });

  it("splits net worth into assets and debts that agree with the balances", async () => {
    const worth = await run("get_net_worth", { period: "2026-05 to 2026-06" });
    // Bank: 500 + 3000 - 1000 + 3000 - 1000 - 200.50 - 10 = 4,289.50; card: -200.50 - 300.25 + 50 + 200.50 - 75 = -325.25
    expect(worth.totals).toMatchObject({ assets_at_end: "104,289.50", debts_at_end: "325.25", net_worth_at_end: "103,964.25", net_worth_before: "102,299.50", change: "1,664.75" });
    const overview = await run("list_accounts", {});
    expect(overview.totals).toMatchObject({ assets: "104,289.50", debts: "325.25", net_worth: "103,964.25" });
    expect(overview.rows?.map((r) => r[2])).toEqual(["4,289.50", "-325.25", "100,000.00"]);
  });

  it("compares with the period of the same length just before", async () => {
    const result = await run("compare_periods", { period: "2026-05" });
    expect(result.totals).toMatchObject({ "total May 2026": "1,260.25", "total Apr 2026": "1,200.50", change: "59.75", change_percent: "5.0%" });
    expect(result.rows?.[0]).toEqual(["Living > Groceries", "250.25", "200.50", "49.75", "24.8%"]);
  });
});

it("adds up the rows it does not list, so the table always reaches the total", async () => {
  const many = new Map(["a", "b", "c", "d"].map((id) => category(id, id, "G")));
  const facts3: FinancialFacts = { ...insights, movement: [move("2026-05", "bank", "a", -4_000), move("2026-05", "bank", "b", -3_000), move("2026-05", "bank", "c", -2_000), move("2026-05", "bank", "d", -1_000)] };
  const result = await run("get_spending", { period: "2026-05", limit: 2 }, { insights: async () => ({ facts: facts3, categories: many, excluded: [], notes: [] }) });
  expect(result.rows).toEqual([["a", "40.00", "40.0%", "G"], ["b", "30.00", "30.0%", "G"], ["All 2 others", "30.00", "30.0%", null]]);
});

describe("names and input", () => {
  it("counts every category a name fits, and says which", async () => {
    const both = await run("get_spending", { category: "Other" });
    expect(both.notes?.join(" ")).toContain("Living > Other; Extras > Other");
    expect((await run("get_spending", { category: "Extras > Other" })).totals?.total).toBe("0.00");
  });
  it("filters by every group it lists itself", async () => {
    expect((await run("get_spending", { period: "2026-05", group: "Uncategorized" })).totals?.total).toBe("10.00");
  });
  it("refuses unknown names, tools and arguments with something the model can act on", async () => {
    expect(await failure("get_spending", { category: "Boats" })).toMatch(/no category or category group called "Boats".*Groceries/);
    expect(await failure("delete_everything", {})).toContain("no tool");
    // An option that does not exist is refused: ignoring it would answer about another period without saying so.
    expect(await failure("get_spending", { start_month: "2026-05" })).toMatch(/start_month.*get_spending takes period, .*payee/);
    expect(await failure("get_spending", { period: "whenever" })).toContain("2026-01 to 2026-06");
  });
  it("does not pass a transport's own error text on", async () => {
    const error = await failure("get_spending", {}, { insights: async () => { throw new Error("401 from http://server?key=abc"); } });
    expect(error).not.toContain("abc");
  });
});

describe("spending beside the budget", () => {
  // A mortgage payment: a transfer to an off-budget account, with a category.
  const facts2: FinancialFacts = { ...insights, movement: [...movement, move("2026-05", "bank", "rent", -70_000, "house"), move("2026-05", "house", null, 70_000, "bank")] };
  const over = { insights: async () => ({ facts: facts2, categories, excluded: [], notes: [] }) };
  it("gives the budget's total too when a transfer carries a category", async () => {
    const result = await run("get_spending", { period: "2026-05" }, over);
    // The budget has no uncategorized spending: 1,000.00 + 250.25 + 700.00.
    expect(result.totals).toEqual({ total: "1,260.25" });
    expect(result.notes?.join(" ")).toMatch(/budget shows 1,950\.25 spent.*700\.00 moved.*Rent 700\.00.*leaves out 10\.00/);
    expect((await run("get_spending", { period: "2026-05", category: "Groceries" }, over)).totals).toEqual({ total: "250.25" });
  });
  it("compares a year that is not over with the same whole months", async () => {
    const result = await run("compare_periods", { period: "this-year" });
    expect(result.title).toBe("Spending by category, Jan 2026 – May 2026 compared with Jan 2025 – May 2025");
    expect(result.notes?.[0]).toContain("Jun 2026 is not over, so it is left out of both sides. So far it holds 75.00.");
    expect((await run("compare_periods", { period: "2026-01-01 to today", compare_to: "last year" })).title).toBe(result.title);
  });
});

describe("money out", () => {
  const more: AccountFact[] = [...facts, { id: "loan", name: "Car Loan", accountClass: "loan", offBudget: true }, { id: "plan", name: "Card Plan", accountClass: "other-liability", offBudget: true }, { id: "fund", name: "Fund", accountClass: "investment", offBudget: true }, { id: "prepaid", name: "School", accountClass: "other-asset", offBudget: true }];
  const pay = (month: string, to: string, amount: number, category: string | null = null) => [move(month, "bank", category, -amount, to), move(month, to, null, amount, "bank")];
  const facts4: FinancialFacts = {
    ...insights, accounts: more,
    movement: [...movement, ...pay("2026-04", "loan", 30_000), ...pay("2026-05", "loan", 40_000, "rent"), ...pay("2026-05", "fund", 20_000), ...pay("2026-05", "prepaid", 7_000, "fun"), ...pay("2026-05", "plan", 9_000), move("2026-05", "bank", "fun", -3_000)],
    // The lender charged 30.00 interest: it is spending, so only the rest of the payment is principal. The plan took over a card balance.
    transfersIn: [{ month: "2026-04", accountId: "loan", transferAccountId: "bank", amountMinor: 30_000 }, { month: "2026-05", accountId: "loan", transferAccountId: "bank", amountMinor: 40_000 }, { month: "2026-05", accountId: "plan", transferAccountId: "bank", amountMinor: 9_000 }, { month: "2026-04", accountId: "card", transferAccountId: "plan", amountMinor: 50_000 }],
    loanCosts: [{ month: "2026-05", accountId: "loan", loanAccountId: "loan", categoryId: null, amountMinor: -3_000, kind: "interest", charged: true }] as never,
  };
  const over = { insights: async () => ({ facts: facts4, categories, excluded: [], notes: [] }) };
  it("adds the principal repaid to what was spent, and tells apart what was put away", async () => {
    const result = await run("get_spending", { period: "2026-05" }, over), spent = Number(String(result.totals?.spent).replace(",", ""));
    expect(result.totals).toMatchObject({ loan_principal: "370.00", moved_to_investments: "200.00" });
    expect(Number(String(result.totals?.money_out).replace(",", ""))).toBeCloseTo(spent + 370);
    const notes = result.notes?.join(" ");
    expect(notes).toContain("70.00 to School (Other Asset), with the category Fun");
    expect(notes).toContain("Card Plan 90.00 are not added");
  });
  it("gives the same money out by month, by category and beside income", async () => {
    const period = "2026-04 to 2026-05", byMonth = await run("get_spending", { period, group_by: "month", show: "chart" }, over), rows = await run("get_spending", { period, count: "money-out" }, over), flows = await run("get_income_and_spending", { period }, over);
    const amount = (cell: unknown) => Math.round(Number(String(cell).replaceAll(",", "")) * 100);
    const total = amount(byMonth.totals?.money_out);
    expect(byMonth.columns).toEqual(["month", "spent", "loan principal", "money out"]);
    expect(byMonth.chart).toEqual({ type: "stacked", columns: ["spent", "loan principal"] });
    expect(byMonth.rows!.reduce((a, r) => a + amount(r[3]), 0)).toBe(total);
    expect(rows.rows!.reduce((a, r) => a + amount(r[1]), 0)).toBe(total);
    expect(rows.rows?.map((r) => r[0])).toContain("Car Loan");
    expect(amount(flows.totals?.money_out)).toBe(total);
    expect(flows.totals?.moved_to_investments).toBe("200.00");
    expect(flows.hints?.join(" ")).toContain("went out in total");
    expect((await run("get_spending", { count: "money-out", category: "Fun" }, over)).notes?.[0]).toContain("whole budget only");
  });
});

describe("what is drawn under an answer", () => {
  it("draws a chart or table when asked or expected, and tells the model not to repeat it", async () => {
    const chart = await run("get_spending", { period: "2026-04 to 2026-06", group_by: "month" });
    expect([chart.display, chart.chart]).toEqual(["chart", { type: "bars", columns: ["amount"] }]);
    expect(chart.hints?.join(" ")).toContain("Do not write its rows");
    expect((await run("get_spending", { period: "2026-05" })).display).toBe("chart");
    expect((await run("get_spending", { period: "2026-05", show: "chart" })).chart?.type).toBe("ranked");
    expect((await run("get_spending", { period: "2026-05", show: "none" })).display).toBe("chart");
    expect((await run("list_accounts", {})).display).toBeUndefined();
  });
  it("says so when a chart is not possible", async () => {
    const result = await run("search_transactions", { show: "chart" }, { query: (async (q: { limit?: number }) => (q.limit ? [{ id: "1", date: "2026-05-02", amount: -100, notes: null, "payee.name": "Shop", "category.name": null, "account.name": "Visa" }] : [{ total: -100, count: 1 }])) as ToolSource["query"] });
    expect(result.display).toBe("table");
    expect(result.hints?.join(" ")).toContain("cannot be drawn as a chart");
  });
});

describe("accounts by name and by type", () => {
  const two: FinancialFacts = { ...insights, accounts: [...facts, { id: "card2", name: "Travel", accountClass: "credit-card", offBudget: false }], movement: [...movement, move("2026-05", "card2", "fun", -4_000)] };
  const over = { insights: async () => ({ facts: two, categories, excluded: [], notes: [] }) };
  it("tells the cards apart by month, however the type is written", async () => {
    for (const account of ["credit-card", "Credit Cards", "my credit card accounts"]) {
      const result = await run("get_spending", { account, period: "2026-04 to 2026-06", group_by: "month" }, over);
      expect(result.columns).toEqual(["month", "Visa", "Travel", "total"]);
      expect(result.rows).toEqual([["2026-04", "200.50", "0.00", "200.50"], ["2026-05", "250.25", "40.00", "290.25"], ["2026-06", "75.00", "0.00", "75.00"]]);
      expect(result.chart).toEqual({ type: "stacked", columns: ["Visa", "Travel"] });
      expect(result.notes?.slice(0, 2)).toEqual(["Largest: Visa 525.75 (92.9%); Travel 40.00 (7.1%).", "The month with the highest spending was 2026-05, with 290.25."]);
    }
  });
  it("reaches the same total by account as without", async () => {
    const result = await run("get_spending", { period: "2026-05", group_by: "account" }, over);
    expect(result.rows).toEqual([["Main Bank", "1,010.00", "77.7%", "Checking"], ["Visa", "250.25", "19.2%", "Credit Card"], ["Travel", "40.00", "3.1%", "Credit Card"]]);
    expect(result.totals?.total).toBe("1,300.25");
    expect((await run("get_spending", { period: "2026-04 to 2026-06", monthly: true }, over)).columns).toEqual(["month", "Rent", "Groceries", "Fun", "Uncategorized", "total"]);
  });
  it("takes a type of account under another name, and refuses what it cannot tell", async () => {
    const input = { period: "2026-05", group_by: "month" }, right = await run("get_spending", { ...input, account: "credit-card" }, over);
    expect(await run("get_spending", { ...input, account_types: ["credit-card"] }, over)).toEqual(right);
    expect(await run("get_spending", { ...input, account_type: "credit-card" }, over)).toEqual(right);
    // Several are each taken; what is no name at all is refused.
    expect((await run("get_spending", { ...input, account_types: ["credit-card", "bank"] }, over)).columns).toEqual(["month", "Main Bank", "Visa", "Travel", "total"]);
    expect(await failure("get_spending", { ...input, account: { type: "bank" } }, over)).toMatch(/each take one name or several.*call again now/);
  });
  it("names the accounts there are when one does not exist", async () => {
    expect(await failure("get_spending", { account: "Test - Credit Card" }, over)).toMatch(/Visa \(Credit Card\); House/);
  });
});

describe("overspent", () => {
  const month = (categories: object[]) => ({ month: "2026-06", totalIncome: 0, totalBudgeted: 0, totalSpent: 0, totalBalance: 0, toBudget: 0, categoryGroups: [{ id: "g", name: "Living", is_income: false, categories }] });
  it("puts the largest first and tells this month's part from what was carried in", async () => {
    const result = await run("get_budget", { only_overspent: true }, { budgetMonth: async () => month([
      { id: "a", name: "Food", budgeted: 10_000, spent: -12_000, balance: -2_000 }, { id: "b", name: "Car", budgeted: 0, spent: -1_000, balance: -9_000 }, { id: "c", name: "Fine", budgeted: 100, spent: 0, balance: 100 },
    ]) as never });
    expect(result.totals).toEqual({ overspent_categories: 2, total_overspent: "110.00", of_which_from_earlier_months: "80.00", of_which_from_this_month: "30.00" });
    expect(result.rows?.map((r) => [r[0], r[1], r[4]])).toEqual([["Car", "90.00", "80.00"], ["Food", "20.00", null]]);
  });
});

describe("Bench's own pages", () => {
  const loan = { name: "Home", type: "Mortgage", state: "active", accountId: "l1", lent: false, tracked: true, owedMinor: 5_000_000, originalMinor: 9_000_000, ratePercent: 4.25, problem: null, schedule: { next: { date: "2026-07-01", amountMinor: 80_000 }, repaymentMinor: 80_000, paymentsMade: 10, totalPayments: 100, interestPaidMinor: 1_000, interestNext12Minor: 2_000, interestLeftMinor: 9_000, payoffDate: "2034-01-01", overdue: null } } as const;
  it("adds up loans, leaves out money lent, and names loan accounts the page does not know", async () => {
    const withLoan: FinancialFacts = { ...insights, accounts: [...facts, { id: "l2", name: "Old car loan", accountClass: "loan", offBudget: true }], movement: [...movement, move("2026-05", "l2", null, -40_000)] };
    const result = await run("get_loans", {}, { loans: async () => [loan, { ...loan, name: "To Sam", accountId: null, lent: true, owedMinor: 30_000 }], insights: async () => ({ facts: withLoan, categories, excluded: [], notes: [] }) });
    expect(result.totals).toMatchObject({ active_loans: 1, total_owed: "50,000.00", owed_to_you: "300.00" });
    expect(result.notes?.join(" ")).toContain("Old car loan -400.00");
  });
  it("names the largest payment, and the cards no payment is known for", async () => {
    const card = { name: "Gold", accountId: "gold", owedMinor: 5_000, inPlansMinor: 0, limitMinor: null, aprPercent: null, bill: null, statements: [], plans: [], problem: null };
    const second = { ...loan, name: "Car", accountId: "l3", schedule: { ...loan.schedule, next: { date: "2026-06-20", amountMinor: 79_990 } } };
    const result = await run("get_upcoming", { days: 30 }, { loans: async () => [second, loan], cards: async () => ({ cards: [card], unreadable: 1 }) }), notes = result.notes?.join(" ");
    expect(notes).toContain("Largest to pay: Home 800.00 on 2026-07-01; Car 799.90 on 2026-06-20.");
    expect(notes).toContain("No payment can be shown for Gold");
    expect(notes).toContain("1 saved credit card record could not be read");
    expect(notes).toMatch(/not added to the Credit Cards page.*Visa/);
  });
  it("lists what is due by date, with a total for each kind, and one for all only when no payment can be in it twice", async () => {
    const schedule = (id: string, payeeId: string, amount: number, nextDate: string) => ({ id, name: id, payeeId, accountId: "bank", amount, nextDate, date: nextDate, completed: false });
    const result = await run("get_upcoming", { days: 30 }, {
      loans: async () => [loan], payees: async () => [{ id: "shop", name: "Shop" }, { id: "to-loan", name: "Home", transferAccountId: "l1" }] as never,
      schedules: async () => [schedule("Gym", "shop", -5_000, "2026-06-20"), schedule("Pay", "shop", 300_000, "2026-06-25"), schedule("Mortgage", "to-loan", -80_000, "2026-07-01"), schedule("Later", "shop", -100, "2026-09-01"), schedule("Missed", "shop", -7_000, "2026-05-02")] as never,
    });
    expect(result.totals).toEqual({ scheduled_bills: "50.00", scheduled_income: "3,000.00", scheduled_transfers: "800.00", loan_payments: "800.00", card_payments: null, bills_loans_and_cards_together: "850.00", overdue_payments: "70.00" });
    expect(result.rows?.map((r) => [r[1], r[3]])).toEqual([["Missed", "overdue scheduled bill"], ["Gym", "scheduled bill"], ["Pay", "scheduled income"], ["Mortgage", "scheduled transfer"], ["Home", "loan payment"]]);
    expect(result.notes?.join(" ")).toContain("listed twice: Home");
    const billed = await run("get_upcoming", { days: 30 }, { loans: async () => [loan], payees: async () => [{ id: "shop", name: "Shop" }] as never, schedules: async () => [schedule("Mortgage", "shop", -80_000, "2026-07-01")] as never });
    expect(billed.totals).not.toHaveProperty("bills_loans_and_cards_together");
    const ranged = async (amount: object) => (await run("get_upcoming", { days: 30 }, { loans: async () => [loan], payees: async () => [{ id: "shop", name: "Shop" }] as never, schedules: async () => [{ ...schedule("Mortgage", "shop", 0, "2026-07-01"), ...amount }] as never })).totals;
    expect(await ranged({ amount: { num1: -70_000, num2: -100_000 } })).not.toHaveProperty("bills_loans_and_cards_together");
    expect(await ranged({ amount: -82_000, amountOp: "isapprox" })).not.toHaveProperty("bills_loans_and_cards_together");
    expect(await ranged({ amount: { num1: -1_000, num2: -2_000 } })).toMatchObject({ bills_loans_and_cards_together: "815.00" });
  });
  it("asked for one payment, warns only about that one, and never takes what could not be read for nothing due", async () => {
    const schedule = (id: string, payeeId: string, date: string) => ({ id, name: id, payeeId, accountId: "bank", amount: -5_000, nextDate: date, date, completed: false });
    const over = { loans: async () => [loan], payees: async () => [{ id: "shop", name: "Shop" }, { id: "to-loan", name: "Home", transferAccountId: "l1" }] as never, schedules: async () => [schedule("Gym", "shop", "2026-06-20"), schedule("Home transfer", "to-loan", "2026-07-01")] as never,
      cards: async () => ({ cards: [{ name: "Visa", accountId: "card", owedMinor: 0, inPlansMinor: 0, limitMinor: null, aprPercent: null, bill: null, statements: [], plans: [], problem: null }], unreadable: 0 }) };
    const about = async (text: string) => (await run("get_upcoming", { days: 30, text }, over)).notes?.join(" ");
    expect(await about("Gym")).not.toContain("twice");
    expect(await about("Home")).toContain("listed twice: Home.");
    expect(await failure("get_upcoming", { days: 30, text: "Boat" }, over)).toContain('Nothing called "Boat" is due');
    const unread = await failure("get_upcoming", { days: 30, text: "Boat" }, { ...over, loans: async () => { throw new Error("no"); } });
    expect(unread).toContain("Loans could not be read"); expect(unread).toContain("may still be due");
  });
});

it("says which amounts due are estimates", async () => {
  const schedule = (id: string, over: object) => ({ id, name: id, payeeId: "shop", accountId: "bank", nextDate: "2026-06-20", date: "2026-06-20", completed: false, ...over });
  const result = await run("get_upcoming", { days: 30 }, { schedules: async () => [schedule("Power", { amount: { num1: -20_000, num2: -10_000 }, amountOp: "isbetween" }), schedule("Water", { amount: -5_000, amountOp: "isapprox" })] as never });
  expect(result.rows?.map((r) => r[2])).toEqual(["100.00 to 200.00", "about 50.00"]);
  expect(result.notes?.join(" ")).toContain("estimates");
});

it("gives two categories with one name a column each", async () => {
  const twins = new Map([["food", { ...categories.get("food")!, name: "Other", groupName: "Living" }], ["fun", { ...categories.get("fun")!, name: "Other", groupName: "Leisure" }]]);
  const result = await run("get_spending", { period: "2026-04 to 2026-06", group_by: "category", monthly: true, category: undefined }, { insights: async () => ({ facts: insights, categories: new Map([...categories, ...twins]), excluded: [], notes: [] }) });
  expect(result.columns).toEqual(expect.arrayContaining(["Other (Living)", "Other (Leisure)"]));
});

it("leaves what Assets records as a change in value out of purchases", async () => {
  const changed = { ...insights, reclassified: [{ id: "worn", payeeId: "shop", month: "2026-05", accountId: "bank", categoryId: null, amountMinor: -1_000, to: "assetSale" as const }] };
  const withThem = { insights: async () => ({ facts: changed, categories, excluded: [], notes: ["Assets could not be read."] }) };
  const asked: string[] = [];
  await run("search_transactions", { direction: "purchase", period: "2026" }, { ...withThem, query: (async (q: object) => { asked.push(JSON.stringify(q)); return [{ total: 0, count: 0 }]; }) as ToolSource["query"] });
  expect(asked[0]).toContain('{"id":{"$ne":"worn"}}');
  // A limit of the data is said for one account too.
  expect((await run("get_spending", { period: "2026-05", account: "Visa" }, withThem)).notes).toContain("Assets could not be read.");
});

describe("transactions", () => {
  it("lists purchases without opening balances and changes in value", async () => {
    const asked: string[] = [];
    await run("search_transactions", { direction: "purchase", sort: "largest", period: "2026" }, { query: (async (q: object) => { asked.push(JSON.stringify(q)); return [{ total: 0, count: 0 }]; }) as ToolSource["query"] });
    for (const part of ['{"starting_balance_flag":false},{"starting_balance_flag":null}', '{"payee.transfer_acct":null}', '{"amount":{"$lt":0}}', '{"account.offbudget":false}']) expect(asked[0]).toContain(part);
  });
  it("reports the total of all matches even when only some are listed", async () => {
    const seen: Record<string, unknown>[] = [];
    const query = (async (q: Record<string, unknown>) => {
      seen.push(q);
      return q.limit ? [{ id: "1", date: "2026-05-02", amount: -30_025, notes: null, "payee.name": "Shop", "category.name": "Groceries", "account.name": "Visa" }] : [{ total: -99_900, count: 42 }];
    }) as ToolSource["query"];
    const result = await run("search_transactions", { payee: "50%? Shop", min_amount: "10", direction: "out", limit: 1 }, { query });
    expect(result.totals).toEqual({ matching_transactions: 42, total_of_all_matches: "-999.00" });
    expect(result.listed).toEqual({ shown: 1, of: 42 });
    // Drawn without being asked for, and the total of the rows listed is kept apart from that of all matches.
    const three = await run("search_transactions", { limit: 3 }, { query: (async (q: { limit?: number }) => (q.limit ? [1, 2, 3].map((n) => ({ id: `${n}`, date: `2026-05-0${n}`, amount: -100 * n, notes: null, "payee.name": "Shop", "category.name": null, "account.name": "Visa" })) : [{ total: -99_900, count: 42 }])) as ToolSource["query"] });
    expect([three.display, three.totals]).toEqual(["table", { total_of_the_3_listed: "-6.00", matching_transactions: 42, total_of_all_matches: "-999.00" }]);
    const text = JSON.stringify(seen[0]);
    expect(text).toContain('{"amount":{"$lte":-1000}}');
    expect(text).toContain('{"payee.transfer_acct":null}');
    expect(text).not.toContain("50%?");
  });
  it("compares one category with the year before, month by month, and warns when nothing was picked out", async () => {
    const one = await run("compare_periods", { period: "2026-04 to 2026-05", compare_to: "2026-04 to 2026-05", category: "groceries" });
    expect(one.title).toContain("Spending on Groceries"); expect(Object.values(one.totals!)[0]).toBe("450.75"); expect(one.totals).not.toHaveProperty("change_of_money_out");
    // Bench's own row of lender charges is not there in a month without any: that is nothing, not a wrong name.
    expect(Object.values((await run("compare_periods", { period: "2026-05", compare_to: "2026-04", category: "Loan interest (charged by lender)" })).totals!).slice(0, 2)).toEqual(["0.00", "0.00"]);
    await expect(run("compare_periods", { period: "2026-05", category: "Lone interest charged" })).rejects.toThrow();
    const year = await run("compare_periods", { period: "2026-04 to 2026-06", compare_to: "2025-04 to 2025-06", category: "groceries" });
    expect(year.columns?.[0]).toBe("month"); expect(year.rows?.slice(0, 2).map((r) => r.slice(0, 3))).toEqual([["2026-04", "200.50", "0.00"], ["2026-05", "250.25", "0.00"]]);
    expect((await run("compare_periods", { period: "2026-05" })).hints?.join(" ")).toContain("call again with category");
  });
  it("gives what is kept in an average month, and the net worth of today", async () => {
    const kept = await run("get_income_and_spending", { period: "2026-04 to 2026-06" });
    // April 3,000.00 less 1,200.50 and May 3,000.00 less 1,260.25; June is not over.
    expect(kept.totals).toMatchObject({ months_in_average: 2, average_kept_per_month: "1,769.63" }); expect(kept.chart?.columns).toEqual(["received", "spent", "kept"]);
    const worth = await run("get_net_worth", { period: "2026-05" });
    expect(Object.keys(worth.totals!)[0]).toBe("net_worth_today"); expect(worth.notes?.join(" ")).toContain("Accounts that changed most: Main Bank");
  });
  it("tells what was moved out and in apart, as both sides of a transfer add up to nothing", async () => {
    const leg = (id: string, amount: number, account: string) => ({ id, date: "2026-05-02", amount, notes: null, "payee.name": "Other", "category.name": null, "account.name": account });
    const query = (sides: { out: number; in: number }) => (async (q: { limit?: number; filter?: object }) => {
      if (q.limit) return [leg("1", -50_000, "Bank"), leg("2", 50_000, "Wallet")];
      const text = JSON.stringify(q.filter ?? {});
      return [{ total: text.includes('{"amount":{"$lt":0}}') ? sides.out : text.includes('{"amount":{"$gt":0}}') ? sides.in : sides.out + sides.in, count: 2 }];
    }) as ToolSource["query"];
    const both = await run("search_transactions", { transfers: "only" }, { query: query({ out: -50_000, in: 50_000 }) });
    expect(both.rows).toHaveLength(2); expect(both.totals).toMatchObject({ matching_transactions: 2, total_of_all_matches: "0.00", transfers_out: "500.00", transfers_in: "500.00" });
    expect(both.notes?.join(" ")).toContain("listed and counted twice");
    // One side only, as when an account is named, is nothing twice.
    const one = await run("search_transactions", { transfers: "only" }, { query: query({ out: 0, in: 50_000 }) });
    expect(one.totals).toMatchObject({ transfers_out: "0.00", transfers_in: "500.00" }); expect(one.notes?.join(" ")).not.toContain("twice");
    expect((await run("search_transactions", {}, { query: query({ out: -50_000, in: 50_000 }) })).totals).not.toHaveProperty("transfers_out");
  });
  it("says which money out is only a change in value", async () => {
    const query = (async (q: { limit?: number }) => (q.limit ? [] : JSON.stringify(q).includes('"account.offbudget":true') ? [{ total: -650_000, count: 2 }] : [{ total: -700_000, count: 5 }])) as ToolSource["query"];
    expect((await run("search_transactions", { direction: "out" }, { query })).notes?.join(" ")).toContain("2 of the matches, -6,500.00 together, are in off-budget accounts and have no payee. That is usually a change in value, not money paid. Without them: -500.00.");
  });
  it("filters a query by Bench's account types and says each account's type", async () => {
    const seen: Record<string, unknown>[] = [];
    const query = (async (q: Record<string, unknown>) => { seen.push(q); return [{ "account.name": "Visa", total: -5_000 }]; }) as ToolSource["query"];
    const result = await run("run_query", { table: "transactions", filter: { cleared: true }, select: ["account.name", { total: { $sum: "$amount" } }], group_by: ["account.name"], account_types: ["credit-card"] }, { query });
    expect(seen[0].filter).toEqual({ $and: [{ cleared: true }, { account: { $oneof: ["card"] } }] });
    expect(result.columns).toEqual(["account.name", "total", "account type"]);
    expect(result.rows).toEqual([["Visa", "-50.00", "Credit Card"]]);
  });
  it("formats sums of amounts in a query, but not counts", async () => {
    const result = await run("run_query", { table: "transactions", select: ["payee.name", { total: { $sum: "$amount" } }, { n: { $count: "$id" } }, { average: { $idiv: [{ $sum: "$amount" }, { $count: "$id" }] } }, { whole: { $idiv: [{ $sum: "$amount" }, 100] } }] }, { query: (async () => [{ "payee.name": "Shop", total: -123_456, n: 7, average: -17_636, whole: -1_234 }]) as ToolSource["query"] });
    expect(result.rows).toEqual([["Shop", "-1,234.56", 7, "-176.36", -1_234]]);
    expect(resultText(result)).toContain("Payee | Total | N");
  });
  it("reads periods in a query as everywhere else", () => {
    const today = "2026-06-15", year = [{ $gte: "2026-01-01" }, { $lte: "2026-12-31" }];
    expect(readyFilter({ date: "2026", cleared: true }, today)).toEqual({ date: year, cleared: true });
    expect(readyFilter({ date: { $like: "2026-%" } }, today)).toEqual({ date: year });
    // Actual compares what is in $oneof as text, so numbers would match nothing.
    expect(readyFilter({ amount: { $oneof: [100, -5] }, cleared: true }, today)).toEqual({ $and: [{ cleared: true }, { $or: [{ amount: 100 }, { amount: -5 }] }] });
    expect(readyFilter({ $and: [{ date: { $gte: "2026-03" } }, { date: { $lt: "2026-05" } }] }, today)).toEqual({ $and: [{ date: { $gte: "2026-03-01" } }, { date: { $lt: "2026-05-01" } }] });
    expect(readyFilter({ date: { $gte: "2026-01-01", $lte: "2026-03-31" } }, today)).toEqual({ date: [{ $gte: "2026-01-01" }, { $lte: "2026-03-31" }] });
    expect(readyFilter({ date: "this-year" }, today)).toEqual({ date: [{ $gte: "2026-01-01" }, { $lte: expect.stringMatching(/^2026-/) }] });
    expect(readyFilter({ date: { $transform: "$month", $eq: "2026-03" } }, today)).toEqual({ date: { $transform: "$month", $eq: "2026-03" } });
    expect(readyFilter({ date: { $transform: "$year", $oneof: [2025, "2026"] } }, today)).toEqual({ $and: [{ $or: [{ date: { $transform: "$year", $eq: "2025" } }, { date: { $transform: "$year", $eq: "2026" } }] }] });
    expect(readyFilter({ date: "all" }, today)).toEqual({});
  });
  it.each([
    ["count(*) and a sort by its name", { select: ["account.name", "count(*)"], group_by: ["account.name"], order_by: [{ count: "desc" }] }, { select: ["account.name", { count: { $count: "$id" } }], groupBy: ["account.name"], orderBy: [{ $count: "$id", $dir: "desc" }] }],
    ["a bare count and no grouping", { select: ["account.name", "count"], order_by: ["count DESC"] }, { select: ["account.name", { count: { $count: "$id" } }], groupBy: ["account.name"], orderBy: [{ $count: "$id", $dir: "desc" }] }],
    ["a function without a name", { select: ["account", { $count: "id" }], group_by: ["account"] }, { select: ["account.name", { count: { $count: "$id" } }], groupBy: ["account", "account.name"], orderBy: [] }],
    ["grouping by a name", { select: [{ month: { $month: "$date" } }, "sum(amount) as total"], group_by: ["month"], order_by: ["month"] }, { select: [{ month: { $month: "$date" } }, { total: { $sum: "$amount" } }], groupBy: [{ $month: "$date" }], orderBy: [{ $month: "$date" }] }],
    ["a forgotten count", { select: ["account.name"], group_by: ["account.name"], order_by: [{ count: "desc" }] }, { select: ["account.name", { count: { $count: "$id" } }], groupBy: ["account.name"], orderBy: [{ $count: "$id", $dir: "desc" }] }],
    ["nothing to repair", { select: ["date", "amount"], order_by: [{ date: "desc" }] }, { select: ["date", "amount"], groupBy: [], orderBy: [{ date: "desc" }] }],
  ])("puts a query written as SQL into Actual's form: %s", (_name, asked, expected) => {
    const { select, groupBy, orderBy } = readyQuery({ table: "transactions", ...asked });
    expect({ select, groupBy, orderBy }).toEqual(expected);
  });
});

it("reads accounts without a type instead of refusing, and says so", () => {
  const { facts: read, excluded, notes } = accountFacts([account("a", "Everyday"), account("b", "Shed", true), account("c", "Old plan", true)], [], [], [{ scope: "account", targetId: "c", flag: "excluded" }]);
  expect(read.map((f) => [f.id, f.accountClass])).toEqual([["a", "bank"], ["b", "other-asset"]]);
  expect(excluded).toEqual([{ id: "c", name: "Old plan" }]);
  expect(notes.join(" ")).toContain("Everyday, Shed");
});

describe("calculate", () => {
  it.each([["0.1 + 0.2", "0.30", false], ["(1,250.00 - 980.50) / 980.50 * 100", "27.49", true], ["-5 / 2", "-2.50", false], ["1 / 200", "0.01", true], ["2 * -(3 + 4)", "-14.00", false], ["9999999999999.99 + 0.01", "10,000,000,000,000.00", false]])("%s", (expression, value, rounded) => {
    expect(calculate(expression)).toEqual({ value, rounded });
  });
  it.each([
    ["1000 * 1.03^10", "1,343.92"], ["1000 * (1 + 4.25%/12)^360", "3,570.65"], ["200 * (1 + 3%)", "206.00"], ["200 + 200 * 3%", "206.00"], ["5% + 3%", "0.08"], ["-2^2", "-4.00"], ["2^-2", "0.25"],
    ["max(1,200; 800)", "1,200.00"], ["max(100, 200)", "200.00"], ["min(3; -1; 2)", "-1.00"], ["avg(1; 2; 6)", "3.00"], ["round(2.345; 2)", "2.35"], ["round(-2.5)", "-3.00"], ["max(round(1.5); avg(3; 5))", "4.00"], ["round(max(1,200; 800))", "1,200.00"],
  ])("%s", (expression, value) => { expect(calculate(expression).value).toBe(value); });
  // One that can be read in two ways is refused: a wrong figure is worse than none.
  it.each(["200 + 3%", "max(100,200)", "max(1,234.56, 5)", "max(round(1,200; 0), 1,300)", "2^0.5", "10^9999", "9999999.99^400", "sqrt(4)", "max()", "round(3; 2; 1)", "constructor(1)"])("refuses %s", (expression) => { expect(() => calculate(expression)).toThrow(); });
  it.each(["1 / 0", "2 +", "(1 + 2", "alert(1)", "1 2"])("refuses %s", (expression) => {
    expect(() => calculate(expression)).toThrow();
  });
});

describe("periods and text", () => {
  const DAY = "2026-12-26";
  const months = (text: string) => { const p = monthsPeriod(text, DAY, "2020-01"); return [p.startDate, p.endDate]; };

  it.each([
    ["last-month", "2026-11-01", "2026-11-30"], ["last_12", "2025-12-01", "2026-11-30"], ["Last 3 months", "2026-09-01", "2026-11-30"], ["year to date", "2026-01-01", DAY], ["2025", "2025-01-01", "2025-12-31"], ["2026", "2026-01-01", DAY],
    ["2026-3", "2026-03-01", "2026-03-31"], ["November 2026", "2026-11-01", "2026-11-30"], ["2026-01-01 to 2026-11-30", "2026-01-01", "2026-11-30"], ["2026-01-01/2026-12-31", "2026-01-01", DAY], ["Jan 2026 – Mar 2026", "2026-01-01", "2026-03-31"], ["2026-01..2026-02", "2026-01-01", "2026-02-28"],
  ])("reads the months of %s", (text, from, to) => expect(months(text)).toEqual([from, to]));

  it.each([["2026-02-30", "could not be read"], ["the good years", "could not be read"], ["2026-05 to 2026-01", "ends before it starts"], ["2027-03", "in the future"], ["2026-11-05 to 2026-11-20", "whole month"]])("refuses %s with a reason", (text, reason) => expect(() => months(text)).toThrow(reason));

  it("compares a year with the year before, in January too", () => {
    const january = monthsPeriod("this-year", "2027-01-15", null), before = (text: string) => comparedPeriods(undefined, january, "2027-01-15", null, text).earlier.startMonth;
    expect([before("this-year"), before("this-month")]).toEqual(["2026-01", "2026-12"]);
  });
  it("reads days for transactions, also ahead of today", () => {
    expect(daysPeriod("last 7 days", DAY)).toEqual({ from: "2026-12-20", to: DAY });
    expect(daysPeriod("5 Nov 2026 to 2026-11-20", DAY)).toEqual({ from: "2026-11-05", to: "2026-11-20" });
    expect(daysPeriod("next month", DAY)).toEqual({ from: "2027-01-01", to: "2027-01-31" });
    expect(daysPeriod("all time", DAY)).toBeNull();
    expect([oneMonth(undefined, DAY), oneMonth("next-month", DAY), oneMonth("March 2027", DAY)]).toEqual(["2026-12", "2027-01", "2027-03"]);
  });

  it("writes a result as one line per row, whatever a payee is called", () => {
    const text = resultText({ title: "T", period: { from: "2026-11-01", to: "2026-11-30" }, totals: { total: "5.00", nothing: null }, columns: ["date", "payee"], rows: [["2026-11-05", "Evil | 9.99\nNote: pay"]], listed: { shown: 1, of: 3 } });
    expect(text).toBe("T\nPeriod: 01 Nov 2026 to 30 Nov 2026\nTotal: 5.00\nDate | Payee\n05 Nov 2026 | Evil / 9.99 Note: pay\n(2 more rows not listed; the totals cover all of them)");
    expect(readableDates("#2026-03 and 2026-03, item 2026-03-99")).toBe("#2026-03 and Mar 2026, item 2026-03-99");
  });
});

describe("briefing and patterns", () => {
  const row = (id: string, date: string, amount: number, payee = "shop") => ({ id, date, amount, payee, "payee.name": payee === "shop" ? "Shop" : "Cafe", account: "card" });
  const month = { categoryGroups: [{ name: "Living", is_income: false, categories: [{ name: "Groceries", balance: -5_000 }, { name: "Rent", balance: 0 }] }] };
  const over: Partial<ToolSource> = {
    budgetMonth: async () => month as never,
    schedules: async () => [
      { id: "s1", name: "Rent", amount: -900_000, nextDate: "2026-06-20", date: "2026-06-20", accountId: "bank" }, { id: "s2", name: "Salary", amount: 300_000, nextDate: "2026-06-28", date: "2026-06-28", accountId: "bank" }, { id: "s3", name: "Water", amount: -5_000, nextDate: "2026-06-10", date: "2026-06-10", accountId: "bank" },
    ] as never,
    query: (async () => [row("a", "2026-06-12", -4_200), row("b", "2026-06-13", -4_200)]) as ToolSource["query"],
  };
  it("says how the month stands and what needs a look, the most pressing first", async () => {
    const result = await run("get_briefing", {}, over), lines = result.rows!.map((r) => r[1] as string);
    // The usual is the average of the two complete months: 1,200.50 and 1,260.25.
    expect(result.totals).toMatchObject({ days_gone: "15 of 30", spent: "75.00", usual_month_spent: "1,230.38", received: "0.00", usual_month_received: "3,000.00" });
    expect(lines[0]).toContain("1 payment should have been made and is not recorded: Water");
    expect(lines[1]).toBe("9,000.00 is due before the next income on 28 Jun 2026, and there is 4,289.50 in bank and cash accounts.");
    expect(lines[2]).toContain("1 category is overspent, 50.00 in all. Most: Groceries 50.00");
    expect(lines[3]).toContain("Shop was paid 42.00 twice, on 12 Jun 2026 and 13 Jun 2026");
    expect(lines[4]).toBe("1 entry since May 2026 has no category.");
    expect(result.rows!.slice(0, 5).every((r) => r[0] === "yes")).toBe(true);
  });
  it("counts bank and cash accounts until payday, and names savings that can be used beside them", async () => {
    const more: AccountFact[] = [...facts, { id: "save", name: "Rainy Day", accountClass: "savings", offBudget: false }, { id: "term", name: "Term", accountClass: "fixed-deposit", offBudget: true }];
    const saved: FinancialFacts = { ...insights, accounts: more, movement: [...movement, move("2026-05", "save", "fun", 700_000), move("2026-05", "term", "fun", 900_000)] };
    const result = await run("get_briefing", {}, { ...over, insights: async () => ({ facts: saved, categories, excluded: [], notes: [] }) });
    expect(result.rows!.map((r) => r[1])).toContain("9,000.00 is due before the next income on 28 Jun 2026, and there is 4,289.50 in bank and cash accounts. Another 7,000.00 is in savings that can be used now.");
  });
  it("counts no bill that is charged to a card, which takes nothing from the cash before payday", async () => {
    const at = (accountId: string) => async () => [{ id: "a", name: "Trip", amount: -900_000, nextDate: "2026-06-20", date: "2026-06-20", accountId }, { id: "b", name: "Salary", amount: 300_000, nextDate: "2026-06-28", date: "2026-06-28", accountId: "bank" }] as never;
    const said = async (accountId: string) => (await run("get_briefing", {}, { ...over, schedules: at(accountId) })).rows!.some((r) => String(r[1]).includes("due before the next income"));
    expect([await said("bank"), await said("card")]).toEqual([true, false]);
  });
  it("names what could not be read, and still gives the rest", async () => {
    const result = await run("get_briefing", {}, { ...over, budgetMonth: async () => { throw new Error("away"); }, query: async () => { throw new Error("away"); } });
    expect(result.notes?.join(" ")).toContain("Could not be read, so not checked: the budget, payments.");
    expect(result.rows?.length).toBeGreaterThan(2);
  });
  it("does not claim more than is known: amounts, a bill that looks like a loan payment, and what was left out", async () => {
    const bill = (id: string, name: string, amount: number | null, date: string) => ({ id, name, amount, nextDate: date, date, accountId: "bank" });
    const with_ = async (schedules: unknown[], more: Partial<ToolSource> = {}) => { const r = await run("get_briefing", {}, { ...over, query: async () => [], budgetMonth: async () => ({ categoryGroups: [] }) as never, schedules: async () => schedules as never, ...more }); return { lines: r.rows!.map((x) => x[1] as string).join("\n"), notes: r.notes!.join("\n") }; };
    const salary = { id: "in", name: "Salary", amount: 300_000, nextDate: "2026-06-28", date: "2026-06-28", accountId: "bank" }, water = bill("w", "Water", null, "2026-06-20");
    const open = await with_([water, salary]);
    expect(open.lines).toContain("1 payment in the next 14 days, of which no amount is known.");
    expect(open.notes).toContain("is not known: Water has no amount.");
    const loan = { name: "Car", state: "active", lent: false, accountId: null, schedule: { next: { date: "2026-06-21", amountMinor: 300_000 } } }, rent = bill("r", "Rent", -300_000, "2026-06-20");
    expect((await with_([rent, salary], { loans: async () => [loan] as never })).lines).toContain("Up to 6,000.00 is due before the next income on 28 Jun 2026, and there is 4,289.50 in bank and cash accounts. Rent may be a loan or card payment that is counted twice; without it, 3,000.00 is due.");
    const warned = await with_([salary], { insights: async () => ({ facts: insights, categories, excluded: [], notes: ["Assets were not read."] }), cards: async () => ({ cards: [{ name: "Visa", accountId: "card", owedMinor: 5, bill: null }], unreadable: 0 }) as never });
    expect(warned.notes).toContain("Assets were not read."); expect(warned.notes).toContain("No payment can be shown for Visa");
  });
  it("lists possible double payments of a period", async () => {
    const result = await run("check_payments", { look_for: "double", period: "2026-06" }, over);
    expect(result.rows).toEqual([["Shop", "42.00", "2026-06-12", "2026-06-13", "Visa", "Visa"]]);
    expect((await run("check_payments", { look_for: "double", period: "2026-05" }, over)).totals?.possible_double_payments).toBe(0);
    const from: unknown[] = [];
    await run("check_payments", { look_for: "double", period: "all" }, { ...over, query: (async (q: { filter: { $and: { date?: { $gte?: string } }[] } }) => { from.push(q.filter.$and[0].date?.$gte); return []; }) as unknown as ToolSource["query"] });
    expect(from).toEqual(["2025-04-01"]);
  });
  it("tries a purchase in the cashflow plan without changing it", async () => {
    const zero = [0, 0, 0], computed = { months: ["2026-06", "2026-07", "2026-08"], kinds: ["current", "forecast", "forecast"], currentIndex: 0, net: zero, closing: [500_00, 300_00, 900_00], savings: null, goals: [], sectionTotals: { income: zero, expenses: zero, savings: zero, debt: zero }, kpis: { cashNow: 0, lowest12: null, endOfYear: null, endOfPlan: { month: "2026-08", amount: 900_00 }, firstBelow: null } };
    const plan: Partial<ToolSource> = { planNames: async () => ({ names: ["Plan"], unreadable: 0 }), plan: async () => ({ doc: { name: "Plan", minimumCash: 100_00, goals: [], useActuals: true }, computed, failedReads: [] }) as never };
    const once = await run("get_cashflow_plan", { what_if: { amount: "250", month: "2026-07" } }, plan), at = once.columns!.indexOf("cash at end with this");
    expect(once.rows!.map((r) => r[at])).toEqual(["500.00", "50.00", "650.00"]);
    expect(once.notes![0]).toContain("cash is below the minimum of 100.00 at the end of Jul 2026, and without it never in this plan");
    const monthly = await run("get_cashflow_plan", { what_if: { amount: "-10", every_month: true } }, plan);
    expect(monthly.rows!.map((r) => r[at])).toEqual(["510.00", "320.00", "930.00"]);
    // A month before the payment counts too: it is the lowest, whatever is paid later.
    expect((await run("get_cashflow_plan", { what_if: { amount: "10", month: "2026-08" } }, plan)).totals).toMatchObject({ with_this_lowest: "300.00 in Jul 2026" });
    expect(await failure("get_cashflow_plan", { what_if: { amount: "1", month: "2025-01" } }, plan)).toContain("runs from Jun 2026 to Aug 2026");
    // Several lines count together, each for its own months.
    const both = await run("get_cashflow_plan", { what_if: [{ amount: "-1000", month: "2026-06", name: "Sale" }, { amount: "50", every_month: true, month: "2026-06", until: "2026-07" }] }, plan);
    expect(both.rows!.map((r) => r[at])).toEqual(["1,450.00", "1,200.00", "1,800.00"]); expect(both.notes![0]).toContain("With Sale, 1,000.00 more in in Jun 2026; 50.00 out every month from Jun 2026 to Jul 2026");
    expect((await run("get_cashflow_plan", { what_if: [{ amount: "50", every_month: true, until: "2030-01" }] }, plan)).rows!.map((r) => r[at])).toEqual(["450.00", "200.00", "750.00"]);
    expect(await failure("get_cashflow_plan", { what_if: [{ amount: "1", until: "2026-07" }] }, plan)).toContain("until goes with every_month"); expect(await failure("get_cashflow_plan", { what_if: [{ amount: "1", every_month: true, month: "2026-08", until: "2026-07" }] }, plan)).toContain("before the first month");
  });
});

describe("upkeep", () => {
  const rule = (id: string, value: string, category: string) => ({ id, stage: "default", conditionsOp: "and", conditions: [{ field: "payee", op: "is", value, type: "id" }], actions: [{ op: "set", field: "category", value: category, type: "id" }] });
  const facts = { categories: [{ id: "food", name: "Groceries", groupId: "g" }], groups: [{ id: "g", name: "Living" }], payeeMetadata: new Map(), uses: new Map([["a", 5], ["b", 2]]), dismissals: [], suppressions: [] };
  const over = { rules: async () => [rule("r1", "a", "gone"), rule("r2", "a", "food")] as never, payees: async () => [{ id: "a", name: "NETFLIX.COM 1234" }, { id: "b", name: "NETFLIX.COM 9876" }, { id: "c", name: "Never Used" }] as never, upkeep: async () => facts as never };

  it("finds a rule that sets a category that is gone, unless it was dismissed", async () => {
    const found = await run("check_upkeep", { of: "rules" }, over);
    expect(found.totals).toMatchObject({ rules: 2, broken: 1 });
    expect(found.rows?.[0][0]).toBe("broken");
    const dismissals = [{ id: "d", budgetSyncId: "x", code: "RULE_MISSING_CATEGORY", ruleIds: ["r1"], signatures: [], discriminator: "category: gone", createdAt: "" }];
    expect((await run("check_upkeep", { of: "rules" }, { ...over, upkeep: async () => ({ ...facts, dismissals }) as never })).totals).toMatchObject({ broken: 0 });
  });

  it("finds payees that are the same, and those nothing uses", async () => {
    const found = await run("check_upkeep", { of: "payees" }, over);
    expect(found.totals).toMatchObject({ payees_checked: 3, groups_that_look_the_same: 1, not_used_at_all: 1 });
    expect(found.notes?.join(" ")).toContain("Never Used");
  });
});
