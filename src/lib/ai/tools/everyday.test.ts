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
  it("counts a loan payment beside a transfer that is not for it, and a card bill less what goes to the card", async () => {
    const loan = { name: "Car", state: "active", lent: false, accountId: "loan", schedule: { next: { date: "2026-06-20", amountMinor: 8_000 } } }, loans = { loans: async () => [loan] as never };
    const end = async (over: Partial<ToolSource>, ...schedules: unknown[]) => { const r = await upcoming(schedules, {}, over); return [r.totals!.balance_at_end, r.said.includes("Counted once")]; };
    expect(await end(loans, due("Extra", "2026-06-25", -1_000, "to-loan"))).toEqual(["160.00", false]);
    expect(await end(loans, due("Car payment", "2026-06-19", -8_050, "to-loan"))).toEqual(["169.50", true]);
    expect(await end(loans, due("Later", "2026-07-08", -8_000, "to-loan"))).toEqual(["90.00", false]);
    // Money that comes back from the loan pays nothing.
    expect(await end(loans, due("Back", "2026-06-20", 8_000, "to-loan"))).toEqual(["250.00", false]);
    const cards = { cards: async () => ({ cards: [{ name: "Visa", accountId: "card", owedMinor: 9_000, bill: { dueDate: "2026-06-25", leftToPayMinor: 9_000 } }], unreadable: 0 }) as never, payees: async () => [...PAYEES, { id: "to-card", name: "Visa", transferAccountId: "card" }] as never };
    expect(await end(cards, due("Card payment", "2026-06-24", -3_000, "to-card"))).toEqual(["160.00", true]);
    expect(await end(cards, due("Card payment", "2026-06-24", -9_000, "to-card"))).toEqual(["160.00", true]);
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
  it("takes what did not come three times in a row as stopped: named, but not in the rows and totals", async () => {
    const gone = each("gym", -5_000, [1, 2, 3]), old = [entry("gym", "2025-11-01", -5_000), entry("gym", "2025-12-01", -5_000)];
    // April, May and June did not come.
    const r = await missing([...old, ...gone, ...each("boss", 300_000, [1, 2, 3, 4, 5]), today]);
    expect(r.rows!.map((x) => x[0])).toEqual(["Employer"]); expect(r.totals).toEqual({ missing_income: 1, missing_payments: 0 });
    expect(r.said).toContain("taken as stopped, and not counted since then: Gym (50.00 every month, last on 2026-03-01)"); expect(r.said).not.toContain("may have been stopped");
    // A payment missed before it stopped is still missing.
    const gap = await missing([...["2025-08-01", "2025-09-01", "2025-10-01", "2025-12-01"].map((d) => entry("gym", d, -5_000)), ...gone, today], { period: "2025-10 to 2026-06" });
    expect(gap.rows!.map((x) => [x[0], x[3]])).toEqual([["Gym", expect.stringMatching(/^2025-1(0-31|1-01)$/)]]);
  });
  it("names an overdue schedule once, not also by its rhythm", async () => {
    const schedules = async () => [{ id: "s", name: "Salary", payeeId: "boss", accountId: "bank", amount: 300_000, nextDate: "2026-06-01", date: "2026-06-01", completed: false }] as never;
    const r = await missing([...each("boss", 300_000, [1, 2, 3, 4, 5]), today], {}, { schedules });
    expect(r.rows!.map((x) => [x[0], x[3], x[5], x[6]])).toEqual([["Salary", "2026-06-01", "2026-05-01", "schedule"]]);
    expect((await missing([today], { period: "2026-04" }, { schedules })).rows).toEqual([]);
    // An earlier gap of the same payee is still shown, without the day the schedule already stands for.
    const gap = await missing([entry("boss", "2025-12-01", 300_000), ...each("boss", 300_000, [1, 2, 3, 5]), today], {}, { schedules });
    expect(gap.rows!.map((x) => [x[0], x[3]])).toEqual([["Salary", "2026-06-01"], ["Employer", expect.stringMatching(/^2026-0(3-31|4-01)$/)]]);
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

const TODAY_LOAN = "2026-06-15";
describe("get_loans over time", () => {
  const row = (date: string, interestMinor: number, principalMinor: number, balanceMinor: number, feesMinor = 0) => ({ date, paidMinor: interestMinor + principalMinor + feesMinor, interestMinor, principalMinor, feesMinor, balanceMinor, ahead: date > TODAY_LOAN });
  const fact = (id: string, name: string, more: object = {}) => ({ id, name, type: "Car", state: "active", lent: false, tracked: true, accountId: null, owedMinor: 1, originalMinor: 2, ratePercent: 5, schedule: null, problem: null, ...more });
  const rows: Record<string, object[]> = {
    car: [row("2025-12-01", 500, 9_500, 90_000), row("2026-05-01", 400, 9_600, 80_400), row("2026-06-01", 390, 9_610, 70_790, 100), row("2026-07-01", 300, 9_700, 61_090), row("2027-01-01", 100, 61_090, 0)],
    home: [row("2026-05-20", 1_000, 4_000, 500_000), row("2026-07-20", 990, 4_010, 495_990)],
  };
  const loans = (input: object, list = [fact("car", "Car"), fact("home", "Home", { tracked: false }), fact("sam", "To Sam", { lent: true })]) => run("get_loans", input, { loans: async () => list as never, loanRows: async (id) => { if (!rows[id]) throw new Error("away"); return { tracked: id === "car", rows: rows[id] as never }; } });

  it("gives what was paid in a period by month, all loans together", async () => {
    const r = await loans({ period: "2026-05 to 2026-06" });
    expect(r.totals).toEqual({ paid_so_far: "251.00", principal_so_far: "232.10", interest_so_far: "17.90", fees_so_far: "1.00" });
    expect(r.rows).toEqual([["2026-05", "150.00", "136.00", "14.00", "0.00", "5,804.00", "yes"], ["2026-06", "101.00", "96.10", "3.90", "1.00", "5,707.90", "yes"]]);
    expect(r.said).toContain("Car 7.90 interest"); expect(r.said).toContain("not from recorded payments: Home");
  });
  it("owes the whole loan from the day it began, and nothing before", async () => {
    const over = { loans: async () => [fact("car", "Car"), fact("home", "Home")] as never, loanRows: async (id: string) => ({ tracked: true, openedOn: id === "home" ? "2026-04-10" : "2025-11-01", rows: rows[id] as never }) };
    const r = await run("get_loans", { period: "2025-12 to 2026-05", by: "month" }, over);
    expect(r.rows!.map((x) => [x[0], x[4]])).toEqual([["2025-12", "900.00"], ["2026-05", "5,804.00"]]);
    const early = { ...over, loanRows: async (id: string) => ({ ...(await over.loanRows(id)), openedOn: "2025-10-01" }) };
    expect((await run("get_loans", { period: "2025-12 to 2026-05", by: "month" }, early)).rows![0][4]).toBe("5,940.00");
  });
  it("adds up fractions of a hundredth before it rounds", async () => {
    const thirds = [1, 2, 3, 4].map((n) => row(`2026-0${n}-01`, 18.794, 0.206, 100)), r = await run("get_loans", { period: "2026", by: "year" }, { loans: async () => [fact("x", "Boat")] as never, loanRows: async () => ({ tracked: true, rows: thirds as never }) });
    expect(r.totals).toMatchObject({ paid_so_far: "0.76", interest_so_far: "0.75", principal_so_far: "0.01" });
  });
  it("tells what is planned from what happened, by year", async () => {
    const r = await loans({ loan: "Car", by: "year" });
    expect(r.rows).toEqual([["2025", "100.00", "95.00", "5.00", "0.00", "900.00", "yes"], ["2026", "301.00", "289.10", "10.90", "1.00", "610.90", "in part"], ["2027", "611.90", "610.90", "1.00", "0.00", "0.00", "no, planned"]]);
    expect(r.totals).toMatchObject({ interest_so_far: "12.90", interest_still_to_come: "4.00" });
  });
  it("reads a year ahead, and says when a loan has nothing in the period or could not be read", async () => {
    expect((await loans({ loan: "Car", period: "2027" })).totals).toMatchObject({ interest_still_to_come: "1.00" });
    await expect(loans({ loan: "Car", period: "2020" })).rejects.toThrow("The first payment is of 2025-12-01, the last of 2027-01-01");
    expect((await loans({ period: "2026-05" }, [fact("car", "Car"), fact("gone", "Boat")])).said).toContain("could not be worked out: Boat");
    await expect(loans({ loan: "Boat", by: "year" }, [fact("gone", "Boat")])).rejects.toThrow("could not be worked out");
  });
});

describe("get_credit_cards: plans, old statements, interest and fees", () => {
  const card = (name: string, accountId: string, more: object = {}) => ({ name, accountId, owedMinor: 50_000, inPlansMinor: 0, limitMinor: null, aprPercent: null, statements: [], plans: [], problem: null, bill: { closingDate: "2026-06-01", dueDate: "2026-06-25", balanceMinor: 1, leftToPayMinor: 1, minimumLeftMinor: 1, status: "Due" }, ...more });
  const cards = (input: object, list: object[], more: MovementRow[] = []) => run("get_credit_cards", input, { cards: async () => ({ cards: list, unreadable: 0 }) as never, insights: async () => ({ facts: { ...insights, accounts: [...facts, { id: "card2", name: "Gold", accountClass: "credit-card", offBudget: false }], movement: [...movement, ...more] }, categories, excluded: [], notes: [] }) });
  it("shows what is in plans only when something is, and says when the last statement is old", async () => {
    const r = await cards({}, [card("Visa", "card", { inPlansMinor: 20_000 }), card("Gold", "card2", { bill: { closingDate: "2026-03-01", dueDate: "2026-03-25", balanceMinor: 1, leftToPayMinor: 1, minimumLeftMinor: 1, status: "Due" } })]);
    expect(r.columns!.slice(0, 3)).toEqual(["card", "owed", "of that in plans"]); expect(r.rows!.map((x) => x[2])).toEqual(["200.00", "0.00"]);
    expect(r.said).toContain("Gold is of 01 Mar 2026"); expect(r.said).not.toContain("Visa is of");
    const plain = await cards({}, [card("Visa", "card")]); expect(plain.columns).not.toContain("of that in plans"); expect(plain.said).not.toContain("Newer statements");
  });
  const charges = [move("2026-04", "card", "interest", -1_500), move("2026-05", "card", "interest", -1_200), move("2026-05", "card", "fee", -5_000), move("2026-06", "card", "fee", 2_000), move("2026-05", "bank", "interest", -9_900)];
  it("adds up interest and fees of a period, less refunds, and names cards it cannot know", async () => {
    const list = [card("Visa", "card", { interestCategoryId: "interest", feeCategoryId: "fee" }), card("Gold", "card2")], r = await cards({ period: "2026-04 to 2026-06" }, list, charges);
    expect(r.totals).toEqual({ interest: "27.00", fees: "30.00", interest_and_fees: "57.00" }); expect(r.rows).toEqual([["Visa", "27.00", "30.00", "57.00"]]); expect(r.said).toContain("Not known for Gold");
    expect((await cards({ card: "Visa", period: "2026-05" }, list, charges)).rows).toEqual([["2026-05", "12.00", "50.00"]]);
    expect((await cards({ card: "Gold", period: "2026-05" }, list, charges)).totals).toEqual({ interest_and_fees: null });
    await expect(cards({ card: "Visa", list: "history", period: "2026-05" }, list, charges)).rejects.toThrow("one of the two");
  });
});

describe("get_net_worth: investments", () => {
  it("tells what was put in and taken out from what was recorded inside", async () => {
    const transfer = (accountId: string, other: string, amountMinor: number): MovementRow => ({ ...move("2026-05", accountId, null, amountMinor), transferAccountId: other });
    const own: FinancialFacts = {
      ...insights, accounts: [...facts, { id: "fund", name: "Index Fund", accountClass: "investment", offBudget: true }], transfersIn: [{ month: "2026-05", accountId: "fund", transferAccountId: "bank", amountMinor: 60_000 }],
      movement: [...movement, move("2026-02", "fund", null, 100_000), transfer("fund", "bank", 45_000), transfer("bank", "fund", -45_000), move("2026-05", "fund", null, 7_500)],
    };
    const over = { insights: async () => ({ facts: own, categories, excluded: [], notes: [] }) };
    // 600.00 went in and 150.00 came out in one month: never one figure of 450.00.
    const r = await run("get_net_worth", { period: "2026-05", investments: true }, over);
    expect(r.totals).toEqual({ value_before: "1,000.00", put_in: "600.00", taken_out: "150.00", recorded_inside: "75.00", value_at_end: "1,525.00", change_in_value: "525.00" });
    expect(r.rows!.map((x) => x.slice(0, 6))).toEqual([["Index Fund", "1,000.00", "600.00", "150.00", "75.00", "1,525.00"]]); expect(r.said).toContain("It is not a return");
    await expect(run("get_net_worth", { period: "2026-05", investments: true })).rejects.toThrow("No account is of the type investment");
  });
});

describe("get_cash_buffer: if less was spent", () => {
  const row = (id: string | null, name: string, group: string, avgMinor: number) => ({ id, name, group, hidden: false, avgMinor, totalMinor: avgMinor });
  // 1,000 a month: food 400, fun 150, trips 50, rent 200, and a loan of 200. 6,000 of cash.
  const buffer = { months: 6, cashMinor: 600_000, grossCashMinor: 600_000, cardsOwedMinor: 0, monthlyNeedMinor: 100_000, spendingMinor: 80_000, spendingMonths: 12, loans: [{ accountId: "loan", name: "Car Loan", monthlyMinor: 20_000 }] };
  const categoriesOf = [row("food", "Food", "Living", 40_000), row("rent", "Rent", "Living", 20_000), row("fun", "Fun", "Leisure", 15_000), row("trips", "Trips", "Leisure", 5_000)];
  const cash = (input: object) => run("get_cash_buffer", input, { cashBuffer: async () => ({ buffer: { state: "ready", value: buffer }, settings: { goalMonths: 6, averageMonths: 12, method: "average", cashBasis: "cash" }, categories: categoriesOf }) as never });
  it("leaves out a group and a loan, and takes another amount", async () => {
    // 1,000 - 200 (Leisure) - 200 (loan) - 100 (food at 300) = 500.
    const r = await cash({ leave_out: "Leisure; Car Loan", amounts: { Food: 300 } });
    expect(r.totals).toMatchObject({ months_of_cover_then: "12.0", months_of_cover_now: "6.0", a_month_would_need: "500.00", a_typical_month_needs: "1,000.00" });
    expect(r.rows).toEqual([["Leisure", "200.00", "0.00"], ["Car Loan", "200.00", "0.00"], ["Food", "400.00", "300.00"]]); expect(r.said).toContain("No income is counted");
  });
  it("gives a whole group one amount, and a loan another payment", async () => { expect((await cash({ amounts: { Leisure: "99.99", "Car Loan": "100" } })).totals!.a_month_would_need).toBe("799.99"); });
  it("refuses an empty name", async () => { for (const name of ["", " "]) await expect(cash({ amounts: { [name]: "100" } })).rejects.toThrow("names is empty"); });
  it("refuses a name twice and one that is not there, and says when nothing is left", async () => {
    await expect(cash({ leave_out: "Leisure", amounts: { Fun: "10" } })).rejects.toThrow("named twice"); await expect(cash({ leave_out: "Boats" })).rejects.toThrow(/not in a typical month.*Living > Food.*Car Loan/);
    expect((await cash({ leave_out: "Living; Leisure; Car Loan" })).said).toContain("Nothing is left to spend");
  });
  it("is what it was without them", async () => { expect((await cash({})).totals!.months_of_cover).toBe("6.0"); });
});
