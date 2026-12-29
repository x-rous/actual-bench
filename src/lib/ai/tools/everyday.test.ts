import type { AccountFact, FinancialFacts, MovementRow } from "@/lib/financial-insights/measures";
import type { CategoryInfo } from "@/lib/financial-insights/breakdowns";
import { runAiTool } from "./run";
import type { ToolSource } from "./source";

/** What was added for ordinary questions: enough until payday, what did not come, what is normal, goals, and how fresh an account is. Made-up figures. */

const TODAY = "2026-06-15";
const facts: AccountFact[] = [
  { id: "bank", name: "Main", accountClass: "bank", offBudget: false }, { id: "wallet", name: "Wallet", accountClass: "cash", offBudget: false }, { id: "card", name: "Visa", accountClass: "credit-card", offBudget: false },
  { id: "save", name: "Rainy Day", accountClass: "savings", offBudget: false }, { id: "loan", name: "Car Loan", accountClass: "loan", offBudget: true },
];
const move = (month: string, accountId: string, categoryId: string | null, amountMinor: number): MovementRow => ({ month, accountId, categoryId, transferAccountId: null, amountMinor, count: 1 });
const categories = new Map<string, CategoryInfo>([["food", { id: "food", name: "Food", groupId: "g", groupName: "Living", hidden: false, isIncome: false }], ["pay", { id: "pay", name: "Pay", groupId: "i", groupName: "Income", hidden: false, isIncome: true }]] as never);
const movement = [move("2026-02", "bank", "pay", 100_000), move("2026-02", "bank", "food", -10_000), move("2026-04", "bank", "food", -40_000), move("2026-05", "bank", "food", -25_000), move("2026-06", "bank", "food", -5_000), move("2026-02", "wallet", "pay", 5_000), move("2026-02", "save", "pay", 90_000)];
const insights: FinancialFacts = { accounts: facts, excluded: new Set(), incomeCategories: new Set(["pay"]), movement, startingBalances: [], uncategorizedIn: [], transfersIn: [], reclassified: [], loanCosts: [] };
const PAYEES = [{ id: "shop", name: "Shop" }, { id: "boss", name: "Employer" }, { id: "gym", name: "Gym" }, { id: "to-save", name: "Rainy Day", transferAccountId: "save" }, { id: "to-loan", name: "Car Loan", transferAccountId: "loan" }, { id: "to-wallet", name: "Wallet", transferAccountId: "wallet" }];

const run = async (name: string, input: unknown, over: Partial<ToolSource> = {}) => {
  const source = {
    today: TODAY, budgetName: "Test", accounts: async () => facts.map((a) => ({ id: a.id, name: a.name, offBudget: a.offBudget, closed: false })), payees: async () => PAYEES, schedules: async () => [], loans: async () => [], cards: async () => ({ cards: [], unreadable: 0 }),
    insights: async () => ({ facts: insights, categories, excluded: [], notes: [] }), firstDayOfWeek: async () => 0, query: async () => [], ...over,
  } as unknown as ToolSource;
  const answer = await runAiTool(source, name, input);
  if (!answer.ok) throw new Error(answer.error);
  return { ...answer.result, said: answer.result.notes?.join("\n") ?? "" };
};

describe("get_upcoming with balances", () => {
  // Cash today: 1,000.00 - 100 - 400 - 250 - 50 = 200.00 in Main, and 50.00 in Wallet.
  const due = (name: string, date: string, amount: number | null, payeeId = "shop", accountId: string | null = "bank") => ({ id: name, name, payeeId, accountId, amount, nextDate: date, date, completed: false });
  const upcoming = (schedules: unknown[], input: object = {}, over: Partial<ToolSource> = {}) => run("get_upcoming", { balances: "all", ...input }, { schedules: async () => schedules as never, ...over });
  const after = (r: { rows?: unknown[][] }) => r.rows!.map((x) => [x[1], x[5]]);

  it("gives the balance after each day, the lowest one, and the lowest before payday", async () => {
    const r = await upcoming([due("Rent", "2026-06-20", -18_000), due("Phone", "2026-06-20", -3_000), due("Salary", "2026-06-28", 300_000, "boss"), due("Trip", "2026-07-05", -310_000)]);
    expect(after(r)).toEqual([["Rent", "40.00"], ["Phone", "40.00"], ["Salary", "3,040.00"], ["Trip", "-60.00"]]);
    expect(r.totals).toMatchObject({ balance_today: "250.00", lowest_balance: "-60.00", lowest_on: "2026-07-05", balance_at_end: "-60.00", lowest_before_next_income: "40.00", next_income_on: "2026-06-28" });
    expect(r.said).toContain("shopping and other spending without a schedule is not"); expect(r.said).toContain("Another 900.00 is in savings that can be used now");
  });
  it("takes nothing for a bill on a card, a transfer inside, or one to savings from another account", async () => {
    const r = await upcoming([due("Stream", "2026-06-18", -2_000, "shop", "card"), due("Pocket money", "2026-06-19", -4_000, "to-wallet"), due("Saving", "2026-06-20", -5_000, "to-save")]);
    expect(after(r)).toEqual([["Stream", "250.00"], ["Pocket money", "250.00"], ["Saving", "200.00"]]);
  });
  it("counts a loan payment once when a scheduled transfer pays it, and says when a bill may be the same", async () => {
    const loan = { name: "Car", state: "active", lent: false, accountId: "loan", schedule: { next: { date: "2026-06-21", amountMinor: 8_000 } } }, loans = { loans: async () => [loan] as never };
    const linked = await upcoming([due("Car payment", "2026-06-21", -8_000, "to-loan")], {}, loans);
    expect(linked.totals!.balance_at_end).toBe("170.00"); expect(linked.said).toContain("Counted once, with the transfer that pays it: Car");
    const doubt = await upcoming([due("Car bill", "2026-06-20", -8_000)], {}, loans);
    expect(doubt.totals!.balance_at_end).toBe("90.00"); expect(doubt.said).toContain("Car bill may be a loan or card payment that is counted twice; without it the balances after it are 80.00 higher");
  });
  it("of one account, leaves out and names what cannot be placed", async () => {
    const loan = { name: "Car", state: "active", lent: false, accountId: "loan", schedule: { next: { date: "2026-06-21", amountMinor: 8_000 } } };
    const r = await upcoming([due("Pocket money", "2026-06-19", -4_000, "to-wallet"), due("Loose", "2026-06-20", -1_000, "shop", null)], { balances: "Main" }, { loans: async () => [loan] as never });
    expect(r.totals).toMatchObject({ balance_today: "200.00", balance_at_end: "160.00" }); expect(r.said).toContain("not known from which account it is paid: Loose, Car"); expect(r.said).not.toContain("in savings that can be used now");
    expect((await upcoming([due("Pocket money", "2026-06-19", -4_000, "to-wallet")], { balances: "Wallet" })).totals!.balance_at_end).toBe("90.00");
  });
  it("names what is overdue and what has no amount, and keeps the balance when one bill is asked for", async () => {
    const list = [due("Water", "2026-06-10", -1_500), due("Power", "2026-06-18", null), due("Rent", "2026-06-20", -18_000), due("Phone", "2026-06-22", -3_000)], r = await upcoming(list);
    expect(after(r)).toEqual([["Water", null], ["Power", "250.00"], ["Rent", "70.00"], ["Phone", "40.00"]]);
    expect(r.said).toContain("every balance is 15.00 lower"); expect(r.said).toContain("because the amount is not known: Power");
    expect(after(await upcoming(list, { text: "Phone" }))).toEqual([["Phone", "40.00"]]);
  });
  it("is the same list as before without it", async () => { const r = await run("get_upcoming", {}, { schedules: async () => [due("Rent", "2026-06-20", -18_000)] as never }); expect(r.columns).toHaveLength(5); expect(r.totals).not.toHaveProperty("balance_today"); });
});

describe("check_payments missing", () => {
  type Entry = { id: string; date: string; amount: number; payee: string; "payee.name": string; account: string };
  let n = 0;
  const entry = (payee: string, date: string, amount: number): Entry => ({ id: `e${(n += 1)}`, date, amount, payee, "payee.name": PAYEES.find((p) => p.id === payee)!.name, account: "bank" });
  const each = (payee: string, amount: number, months: number[], day = 1) => months.map((m) => entry(payee, `2026-${String(m).padStart(2, "0")}-${String(day).padStart(2, "0")}`, amount));
  const missing = (entries: Entry[], input: object = {}, over: Partial<ToolSource> = {}) => run("check_payments", { look_for: "missing", ...input }, { query: (async (q: { filter: { $and: { amount?: object }[] } }) => { const out = JSON.stringify(q.filter).includes('"amount":{"$lt"'); return entries.filter((e) => e.amount < 0 === out).sort((a, b) => b.date.localeCompare(a.date)); }) as never, ...over });
  const today = entry("shop", TODAY, -100);

  it("finds a salary that did not come and a payment missed in between, and is quiet when all came", async () => {
    const r = await missing([...each("boss", 300_000, [1, 2, 3, 4, 5]), ...each("gym", -5_000, [1, 2, 3, 5, 6]), today]);
    expect(r.rows!.map((x) => [x[0], x[1], x[2], x[6]])).toEqual([["Employer", "income", "3,000.00", "every month"], ["Gym", "payment", "50.00", "every month"]]);
    expect(r.rows![1][3]).toMatch(/^2026-0(3-31|4-01)$/); expect(r.totals).toEqual({ missing_income: 1, missing_payments: 1 });
    expect((await missing([...each("boss", 300_000, [1, 2, 3, 4, 5, 6]), today])).said).toContain("Nothing is missing by this rule.");
  });
  it("allows some days for being late, and judges nothing after the newest entry", async () => {
    expect((await missing([...each("boss", 300_000, [1, 2, 3, 4, 5], 14), today])).rows).toEqual([]);
    const behind = await missing([...each("boss", 300_000, [1, 2, 3, 4]), entry("shop", "2026-04-20", -100)]);
    expect(behind.rows).toEqual([]); expect(behind.said).toContain("The newest entry is of 2026-04-20.");
  });
  it("shows what else came around then, and says what may have been stopped", async () => {
    const r = await missing([...each("boss", 300_000, [1, 2, 3, 4, 5]), entry("boss", "2026-06-02", 150_000), ...each("gym", -5_000, [1, 2, 3, 4]), today]);
    expect(r.rows![0]).toEqual(expect.arrayContaining(["Employer", "1,500.00 on 2026-06-02"])); expect(r.said).toContain("may have been stopped: Gym");
  });
  it("names an overdue schedule once, not also by its rhythm", async () => {
    const schedules = async () => [{ id: "s", name: "Salary", payeeId: "boss", accountId: "bank", amount: 300_000, nextDate: "2026-06-01", date: "2026-06-01", completed: false }] as never;
    const r = await missing([...each("boss", 300_000, [1, 2, 3, 4, 5]), today], {}, { schedules });
    expect(r.rows!.map((x) => [x[0], x[3], x[5], x[6]])).toEqual([["Salary", "2026-06-01", "2026-05-01", "schedule"]]);
    expect((await missing([today], { period: "2026-04" }, { schedules })).rows).toEqual([]);
  });
});

describe("get_spending: what is normal", () => {
  it("gives the average and the median of the complete months, months with nothing included", async () => {
    // February 100, March 0, April 400, May 250; June is not over.
    const r = await run("get_spending", { period: "2026-02 to 2026-06", category: "Food" });
    expect(r.totals).toMatchObject({ total: "800.00", average_a_month: "187.50", median_a_month: "175.00", months_in_average: 4 }); expect(r.said).toContain("4 complete months");
  });
  it("does not give one for a single month", async () => { expect((await run("get_spending", { period: "2026-05 to 2026-06", category: "Food" })).totals).not.toHaveProperty("average_a_month"); });
});

describe("get_budget: goals", () => {
  const line = (id: string, name: string, budgeted: number, balance: number) => ({ id, name, budgeted, spent: 0, balance, hidden: false }), asked: { table: string; filter: unknown }[] = [];
  const month = { totalIncome: 0, totalBudgeted: 0, totalSpent: 0, toBudget: 0, categoryGroups: [{ id: "g", name: "Living", is_income: false, categories: [line("food", "Food", 30_000, 10_000), line("car", "Car", 5_000, 80_000), line("trip", "Trip", 0, 0), line("fun", "Fun", 2_000, 2_000)] }] };
  const goals = [{ month: 202606, category: "food", goal: 40_000, long_goal: null }, { month: 202606, category: "car", goal: 75_000, long_goal: 1 }, { month: 202606, category: "trip", goal: 9_000, long_goal: 0 }];
  const over = (type: "envelope" | "tracking" = "envelope") => ({ budgetType: async () => type, budgetMonths: async () => ["2026-05", "2026-06"], budgetMonth: async () => month as never, query: (async (q: never) => { asked.push(q); return goals; }) as never });
  it("holds a goal against what is budgeted, or against the balance for one to save up to", async () => {
    const r = await run("get_budget", { period: "2026-06" }, over());
    expect(r.rows!.map((x) => [x[0], x[4], x[5]])).toEqual([["Food", "400.00", "100.00"], ["Car", "750.00", "reached"], ["Trip", "90.00", "90.00"], ["Fun", null, null]]);
    expect(r.totals).toMatchObject({ categories_with_a_goal: 3, goals_not_reached: 2, still_needed_for_goals: "190.00" });
    await run("get_budget", { period: "2026-06" }, over("tracking")); expect(asked.map((q) => q.table)).toEqual(["zero_budgets", "reflect_budgets"]);
  });
  it("shows them for one category by month, and leaves them out where they would be added up", async () => {
    expect((await run("get_budget", { period: "2026-05 to 2026-06", category: "Food" }, over())).rows!.map((x) => x.slice(-2))).toEqual([[null, null], ["400.00", "100.00"]]);
    expect((await run("get_budget", { period: "2026-05 to 2026-06" }, over())).columns).not.toContain("goal"); expect((await run("get_budget", { period: "2026-06", by: "group" }, over())).columns).not.toContain("goal");
  });
  it("still gives the budget when goals cannot be read", async () => { const r = await run("get_budget", { period: "2026-06" }, { ...over(), query: async () => { throw new Error("away"); } }); expect(r.said).toContain("Goals could not be read."); expect(r.rows).toHaveLength(3); });
});

describe("list_accounts: is it up to date", () => {
  const at = (day: string) => String(Date.parse(`${day}T10:00:00Z`));
  it("shows when each was reconciled and synced", async () => {
    const r = await run("list_accounts", {}, { query: (async () => [{ id: "bank", last_reconciled: at("2026-06-01"), last_sync: at("2026-06-14"), account_sync_source: "simpleFin", account_id: "x" }, { id: "card", last_reconciled: null, last_sync: null, account_sync_source: "simpleFin", account_id: "y" }]) as never });
    expect(r.columns!.slice(4)).toEqual(["last reconciled", "last bank sync"]); expect(r.rows!.slice(0, 3).map((x) => x.slice(4))).toEqual([["2026-06-01", "2026-06-14"], [null, null], [null, "never"]]);
  });
  it("keeps the balances when that cannot be read", async () => { const r = await run("list_accounts", {}, { query: async () => { throw new Error("away"); } }); expect(r.columns).toHaveLength(4); expect(r.said).toContain("could not be read"); });
});
