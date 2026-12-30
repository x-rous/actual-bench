import type { CategoryInfo } from "@/lib/financial-insights/breakdowns";
import type { ToolSource } from "./source";
import { categoryScope, pickCategory } from "./names";
import { transactionFilters } from "./detailTools";
import { runAiTool } from "./run";

/** What people ask about their budget in Actual's own terms, with names as they really look in a budget. */

type Row = { id: string; name: string; group: string; isIncome?: boolean; hidden?: boolean };
const rows: Row[] = [
  { id: "fuel", name: "T:Fuel", group: "[L3] Transportation" }, { id: "bus", name: "T:Public transport", group: "[L3] Transportation" },
  { id: "food", name: "🛒 Groceries", group: "[L1] Living" }, { id: "care", name: "Healthcare", group: "[L1] Living" }, { id: "power", name: "Utilities - Power", group: "[L1] Living" }, { id: "water", name: "Utilities - Water", group: "[L1] Living" },
  { id: "old", name: "Old", group: "[L1] Living", hidden: true }, { id: "pay", name: "Salary", group: "Income", isIncome: true },
];
const infos: CategoryInfo[] = rows.map((r) => ({ id: r.id, name: r.name, groupName: r.group, groupId: r.group, hidden: !!r.hidden, isIncome: !!r.isIncome }));

/** Budgeted, spent and carried over, for each category and month. */
const cells: Record<string, Record<string, [number, number, number]>> = {
  "2026-05": { fuel: [120_000, 90_000, 30_000], bus: [5_000, 7_500, -2_500], food: [60_000, 60_000, 0], care: [0, 4_000, -4_000], pay: [0, 500_000, 0] },
  "2026-06": { fuel: [120_000, 20_000, 130_000], food: [60_000, 10_000, 50_000], pay: [0, 500_000, 0] },
  "2026-07": { fuel: [125_000, 0, 255_000] }, "2026-08": { fuel: [130_000, 0, 385_000] }, "2026-09": {},
};
const budgetMonth = async (month: string) => ({
  month, incomeAvailable: 0, lastMonthOverspent: -6_500, forNextMonth: 1_000, totalBudgeted: 0, toBudget: 4_200, fromLastMonth: 0, totalIncome: cells[month].pay?.[1] ?? 0, totalSpent: 0, totalBalance: 0,
  categoryGroups: [...new Set(rows.map((r) => r.group))].map((g) => ({ id: g, name: g, is_income: g === "Income", hidden: false, categories: rows.filter((r) => r.group === g).map((r) => { const [budgeted, spent, balance] = cells[month][r.id] ?? [0, 0, 0]; return { id: r.id, name: r.name, group_id: g, is_income: !!r.isIncome, hidden: !!r.hidden, budgeted, spent: r.isIncome ? 0 : 0 - spent, received: r.isIncome ? spent : 0, balance, carryover: r.id === "care" }; }) })),
});

const asked: object[] = [];
const source = (over: Partial<ToolSource> = {}) => ({
  today: "2026-06-15", budgetName: "Test", budgetType: async () => "envelope", budgetMonths: async () => Object.keys(cells), budgetMonth, rules: async () => [], schedules: async () => [], payees: async () => [],
  accounts: async () => [{ id: "bank", name: "Main Bank", offBudget: false, closed: false }, { id: "card", name: "Visa", offBudget: false, closed: false }],
  tags: async () => [{ id: "t", name: "trip", description: "Holidays" }], notes: async () => new Map([["fuel", "Full tank twice a month"], ["account-bank", "Joint account"], ["budget-2026-06", "Tight month"]]),
  categories: async () => ({ groups: [...new Set(rows.map((r) => r.group))].map((g) => ({ id: g, name: g, isIncome: g === "Income", hidden: false, categoryIds: [] })), categories: rows.map((r) => ({ id: r.id, name: r.name, groupId: r.group, isIncome: !!r.isIncome, hidden: !!r.hidden })) }),
  insights: async () => ({ facts: { accounts: [{ id: "bank", name: "Main Bank", accountClass: "bank", offBudget: false }, { id: "card", name: "Visa", accountClass: "credit-card", offBudget: false }], movement: [], startingBalances: [] }, categories: new Map(infos.map((c) => [c.id, c])), excluded: [], notes: [] }),
  query: async (q: object) => { asked.push(q); return []; }, ...over,
}) as unknown as ToolSource;
const run = async (name: string, input: object, over?: Partial<ToolSource>) => { const r = await runAiTool(source(over), name, input); if (!r.ok) throw new Error(r.error); return r.result; };
const failure = async (name: string, input: object) => { const r = await runAiTool(source(), name, input); return r.ok ? null : r.error; };

describe("names as people say them", () => {
  const scope = (o: { category?: string; group?: string }) => categoryScope(infos, o.group ? `${o.group} > ${o.category ?? "all"}` : o.category)!.items.map((c) => c.id);
  it("finds a category or a group behind codes and emoji, whichever of the two was said", () => {
    expect([scope({ category: "Fuel" }), scope({ group: "fuel" }), scope({ category: "groceries" })]).toEqual([["fuel"], ["fuel"], ["food"]]);
    expect([scope({ category: "Transportation" }), scope({ group: "transportation" })]).toEqual([["fuel", "bus"], ["fuel", "bus"]]);
    expect(scope({ category: "utility" })).toEqual(["power", "water"]);
    expect(scope({ category: "Fuel", group: "Living" })).toEqual(["fuel"]);
  });
  it("lets a change touch one category only, and says when the name is a group", () => {
    expect(pickCategory(infos, "fuel").id).toBe("fuel");
    expect(() => pickCategory(infos, "utilities")).toThrow(/more than one category/);
    expect(() => pickCategory(infos, "transportation")).toThrow(/is a category group, not a category\. In it: T:Fuel; T:Public transport/);
  });
});

describe("the budget", () => {
  it("gives one category over months, also those to come", async () => {
    const r = await run("get_budget", { category: "Fuel", period: "2026-06 to 2026-08" });
    expect(r.rows).toEqual([["2026-06", "1,200.00", "200.00", "1,000.00", "1,300.00"], ["2026-07", "1,250.00", "0.00", "1,250.00", "2,550.00"], ["2026-08", "1,300.00", "0.00", "1,300.00", "3,850.00"]]);
    expect(r.totals).toMatchObject({ budgeted: "3,750.00", spent: "200.00", balance_at_end: "3,850.00" });
    expect(await run("get_budget", { group: "Fuel", period: "2026-06 to 2026-08" })).toMatchObject({ rows: r.rows, totals: r.totals });
  });
  it("tells nothing budgeted from no budget", async () => {
    const r = await run("get_budget", { category: "Fuel", period: "2026-09" });
    expect([r.totals?.budgeted, r.notes?.[0]]).toEqual(["0.00", expect.stringContaining("Nothing is budgeted")]);
    expect(await failure("get_budget", { category: "Fuel", period: "2027-05" })).toContain("Budgets run from May 2026 to Sep 2026");
  });
  it("adds up a group, and compares a whole budget with what was spent", async () => {
    expect((await run("get_budget", { group: "Transportation", month: "2026-05" })).totals).toMatchObject({ budgeted: "1,250.00", spent: "975.00", balance: "275.00" });
    const all = await run("get_budget", { period: "2026-05 to 2026-06" });
    expect(all.totals).toMatchObject({ income: "10,000.00", budgeted: "3,650.00", spent: "1,915.00" });
    expect(all.rows?.find((r) => r[0] === "T:Public transport")).toEqual(["T:Public transport", "50.00", "75.00", "-25.00", 1, "0.00", "[L3] Transportation"]);
    expect((await run("get_budget", {})).totals).toMatchObject({ to_budget: "42.00", held_for_next_month: "10.00", overspent_last_month: "65.00" });
  });
  it("says how the month may end from what usually comes after this day", async () => {
    const query = (async (q: { filter: { $and: object[] } }) => {
      const text = JSON.stringify(q.filter); if (text.includes('"$gte":"2026-05-01"')) return [{ category: "fuel", total: -90_000 }];
      return text.includes('"$gt":"2026-05-15"') ? [{ category: "food", total: -55_000 }, { category: "fuel", total: 1_000 }] : [];
    }) as never;
    const r = await run("get_month_forecast", {}, { query });
    // Groceries: 100.00 spent and 550.00 usually to come, with 500.00 left. A refund is not counted on.
    expect(r.rows?.[0]).toEqual(["🛒 Groceries", "600.00", "100.00", "550.00", "650.00", "-50.00", "[L1] Living"]);
    expect(r.totals).toMatchObject({ spent_so_far: "300.00", likely_still_to_come: "550.00", likely_spent_at_month_end: "850.00", likely_under_budget_by: "950.00", categories_likely_short: 1 });
    expect(r.notes?.join(" ")).toContain("Spent is as the budget counts it");
    // What is short in one category is never how far the whole is over.
    expect(r.notes?.join(" ")).toContain("1 category is likely to end below zero, 50.00 together.");
    expect(await failure("get_month_forecast", {})).toContain("no complete month");
    // The 31st of May is not still to come on the last day of June.
    const lastDay = await run("get_month_forecast", {}, { today: "2026-06-30", query: (async (q: object) => (JSON.stringify(q).includes("$gte") ? [{ category: "food", total: -1 }] : [{ category: "food", total: -55_000 }])) as never });
    expect(lastDay.totals).toMatchObject({ likely_still_to_come: "0.00" });
  });
  it("tells the two kinds of budget apart: savings against a plan, or money still to give out", async () => {
    const tracking = { budgetType: async () => "tracking" as const, budgetMonth: async (m: string) => { const b = await budgetMonth(m); for (const g of b.categoryGroups) for (const c of g.categories) if (c.is_income) c.budgeted = 450_000; return b as never; } };
    // 4,500.00 planned to come in less 1,850.00 planned to go out; 5,000.00 less 1,615.00 is what happened.
    const past = await run("get_budget", { period: "2026-05" }, tracking);
    expect(past.totals).toMatchObject({ savings_planned: "2,650.00", saved: "3,385.00" }); expect(past.totals).not.toHaveProperty("to_budget");
    expect((await run("get_budget", {}, tracking)).totals).toHaveProperty("saved_so_far");
    // Nothing is saved yet in a month that has not started.
    expect(Object.keys((await run("get_budget", { period: "2026-08" }, tracking)).totals!).filter((k) => k.startsWith("saved"))).toEqual([]);
    expect((await run("get_budget", { category: "Fuel" }, tracking)).notes?.join(" ")).toContain("not money set aside");
    expect((await run("get_budget", { category: "Fuel" })).notes?.join(" ")).toContain("money still set aside");
    expect((await run("get_budget", {})).totals).not.toHaveProperty("savings_planned");
  });
  it("leaves hidden categories out of a whole tracking budget only", async () => {
    const withHidden = { budgetType: async () => "tracking" as const, budgetMonth: async (m: string) => { const b = await budgetMonth(m); for (const g of b.categoryGroups) for (const c of g.categories) if (c.hidden) { c.budgeted = 7_000; c.spent = -9_000; } return b as never; } };
    expect((await run("get_budget", { period: "2026-05" }, withHidden)).totals).toMatchObject({ budgeted: "1,850.00", spent: "1,615.00" });
    // The same goes for income nobody sees any more.
    const income = { ...withHidden, budgetMonth: async (m: string) => { const b = await budgetMonth(m), g = b.categoryGroups.find((x) => x.is_income)!; g.categories[0].budgeted = 450_000; g.categories.push({ ...g.categories[0], id: "gone", name: "Old job", hidden: true, budgeted: 99_000 }); return b as never; } };
    expect((await run("get_budget", { period: "2026-05" }, income)).totals).toMatchObject({ income_budgeted: "4,500.00", savings_planned: "2,650.00" });
    expect((await run("get_budget", { period: "2026-05" }, { ...withHidden, budgetType: async () => "envelope" })).totals).toMatchObject({ budgeted: "1,920.00" });
    expect((await run("get_budget", { period: "2026-05", category: "Old" }, withHidden)).totals).toMatchObject({ budgeted: "70.00", spent: "90.00" });
  });
  it("keeps to the months or groups a question is about", async () => {
    expect((await run("get_budget", { category: "Fuel", period: "2026-05 to 2026-06", only: "not-budgeted" })).rows).toEqual([]);
    expect((await run("get_budget", { category: "Public transport", period: "2026-05 to 2026-06", only: "overspent" })).rows).toEqual([["2026-05", "50.00", "75.00", "-25.00", "-25.00"]]);
    const both = { budgetMonth: async (m: string) => { const b = await budgetMonth(m); for (const g of b.categoryGroups) for (const c of g.categories) if (!c.is_income) { c.budgeted = 0; c.spent = -100; } return b as never; } };
    expect((await run("get_budget", { period: "2026-05 to 2026-06", by: "group" }, both)).rows?.map((r) => r[4])).toEqual([2, 2, null]);
  });
  it("finds the categories by month, also when others of that month have a budget", async () => {
    const r = await run("get_budget", { period: "2026-05 to 2026-06", by: "month", only: "not-budgeted" });
    expect(r.columns?.slice(0, 4)).toEqual(["month", "categories", "budgeted", "spent"]); expect(r.rows?.map((x) => x.slice(0, 4))).toEqual([["2026-05", 1, "0.00", "40.00"]]); expect(r.totals).toMatchObject({ months: 1, spent: "40.00" });
  });
  it("lists what was spent without a budget, and income as received", async () => {
    expect((await run("get_budget", { period: "2026-05", only: "not-budgeted" })).rows?.map((r) => r[0])).toEqual(["Healthcare"]);
    expect((await run("get_budget", { period: "2026-05", category: "Salary" })).totals).toMatchObject({ received: "5,000.00" });
  });
});

describe("which entries a change is about", () => {
  it("never widens what was asked for", async () => {
    const s = source();
    await expect(transactionFilters(s, { category: "utilities" }, { forChange: true })).rejects.toThrow(/more than one category/);
    await expect(transactionFilters(s, { category: "transportation" }, { forChange: true })).rejects.toThrow(/is a category group/);
    expect(JSON.stringify((await transactionFilters(s, { category: "Uncategorized" }, { forChange: true })).filters)).not.toContain("transfer_acct.offbudget");
    expect((await transactionFilters(s, { category: "Uncategorized" }, { forChange: true })).transfers).toBe("exclude");
    expect((await transactionFilters(s, { category: "utilities" })).filters).toHaveLength(1);
  });
});

describe("one account or name", () => {
  const entry = (id: string, date: string, amount: number, cleared = true) => ({ id, date, amount, cleared, "payee.name": "Shop", notes: null });
  const bank = (balance: number, open: number, entries: object[]): Partial<ToolSource> => ({ query: (async (q: { select: unknown[]; groupBy?: unknown }) => (q.groupBy ? [{ account: "bank", cleared: true, total: balance - open, count: 9 }, { account: "bank", cleared: false, total: open, count: 1 }] : q.select.includes("cleared") ? entries : [])) as never });
  it("explains why the bank shows another balance", async () => {
    const waiting = await run("get_account_balance", { account: "main", bank_says: "100.00" }, bank(7_500, -2_500, [entry("a", "2026-06-14", -2_500, false)]));
    expect(waiting.totals).toMatchObject({ bank: "100.00", balance: "75.00", cleared: "100.00", difference: "25.00" });
    expect(waiting.notes?.[0]).toContain("agrees with the cleared entries");
    const twice = await run("get_account_balance", { account: "main", bank_says: "100.00" }, bank(7_500, 0, [entry("a", "2026-06-14", -2_500), entry("b", "2026-06-13", -2_500)]));
    expect(twice.rows?.map((r) => r[0])).toEqual(["possibly entered twice", "possibly entered twice"]);
  });
  it("adds up weeks from the first day set in Actual, and tells own transfers apart", async () => {
    const query = (async (q: { filter: object; groupBy?: unknown }) => { const text = JSON.stringify(q.filter); return text.includes("transfer_acct") ? [{ total: text.includes("$lt") ? -500 : 0, count: 1 }] : q.groupBy ? (text.includes('"amount":{"$lt"') ? [{ at: "2026-06-07", total: -100 }, { at: "2026-06-08", total: -200 }, { at: "2026-06-14", total: -500 }] : []) : [{ total: 10_000, count: 3 }]; }) as never;
    const r = await run("get_account_balance", { account: "main", period: "2026-06-01 to 2026-06-14", by: "week" }, { query, firstDayOfWeek: async () => 1 });
    expect(r.rows).toEqual([["2026-06-01", "99.00", "0.00", "1.00"], ["2026-06-08", "92.00", "0.00", "7.00"]]);
    expect(r.totals).toMatchObject({ balance_before: "100.00", of_that_to_own_accounts: "5.00", change: "-8.00", balance_at_end: "92.00" });
    // From Sunday the 7th begins the second week, and the 14th a third.
    const sunday = await run("get_account_balance", { account: "main", period: "2026-06-01 to 2026-06-14", by: "week" }, { query, firstDayOfWeek: async () => 0 });
    expect(sunday.rows!.map((x) => [x[0], x[3]])).toEqual([["2026-06-07", "3.00"], ["2026-06-14", "5.00"]]);
  });
  it("gives the note and the settings, and finds notes by their text", async () => {
    const r = await run("get_details", { kind: "group", name: "fuel" });
    expect([r.title, r.notes?.[0]]).toEqual(["Category T:Fuel", "Note: Full tank twice a month"]);
    expect((await run("get_details", { kind: "category", name: "Transportation" })).title).toBe("Category group [L3] Transportation");
    expect((await run("get_details", { kind: "month", name: "2026-06" })).notes).toEqual([expect.stringContaining("envelope budget"), "Note: Tight month"]);
    expect((await run("find", { kind: "note", text: "joint" })).rows).toEqual([["note", "account Main Bank", "Joint account"]]);
    expect((await run("find", { kind: "tag" })).rows).toEqual([["tag", "#trip", "Holidays"]]);
  });
  it("asks Actual for entries by state, group and page", async () => {
    asked.length = 0;
    await run("search_transactions", { category: "Transportation", state: "not-cleared", tag: "trip", skip: 20 }, { query: (async (q: { limit?: number }) => { asked.push(q); return q.limit ? [] : [{ total: -100, count: 30 }]; }) as never });
    const q = JSON.stringify(asked);
    expect(q).toContain('{"category":{"$oneof":["fuel","bus"]}}'); expect(q).toContain('{"cleared":false}'); expect(q).toContain("#trip"); expect(q).toContain('"offset":20');
  });
});

describe("paying off debts", () => {
  const loan = (name: string, owedMinor: number, ratePercent: number, repaymentMinor: number | null) => ({ name, state: "active", lent: false, owedMinor, ratePercent, schedule: { repaymentMinor, overdue: null } });
  const card = (over: object) => ({ name: "Visa", accountId: "card", owedMinor: 100_000, inPlansMinor: 0, aprPercent: 24, minimumMinor: 5_000, bill: null, ...over });
  const over = (loans: object[], cards: object[] = []) => ({ loans: async () => loans as never, cards: async () => ({ cards: cards as never, unreadable: 0 }) });
  it("compares both ways with paying as now", async () => {
    // Without interest the sums are plain: 1,000.00 and 300.00, each with 100.00 a month.
    const plain = await run("plan_debts", { extra: "100" }, over([loan("Car", 100_000, 0, 10_000), loan("Sofa", 30_000, 0, 10_000)]));
    expect(plain.totals).toMatchObject({ owed: "1,300.00", paid_each_month_now: "200.00", as_now_free_of_debt: "2027-04", smallest_first_free_of_debt: "2026-11", highest_rate_first_saves: "0.00" });
    expect(plain.rows).toEqual([["Sofa", "300.00", "0%", "100.00", "2026-09", "2026-08", "2026-08"], ["Car", "1,000.00", "0%", "100.00", "2027-04", "2026-11", "2026-11"]]);
    const real = await run("plan_debts", { extra: "100" }, over([loan("Car", 100_000, 5, 5_000)], [card({ owedMinor: 200_000 })]));
    expect(real.rows?.map((r) => r[0])).toEqual(["Visa", "Car"]); expect(real.notes?.join(" ")).toMatch(/Highest rate first costs [\d.]+ less interest/);
  });
  it("counts loans not repaid monthly by the month, leaves out plans in the card's balance, and keeps what is paid off", async () => {
    // A tiny debt is gone first either way, but what is left over goes to the one with the highest rate.
    const first = await run("plan_debts", { extra: "100" }, over([loan("Big", 1_000_000, 24, 30_000), loan("Tiny", 10_000, 0, 10_000)]));
    expect(first.totals).toMatchObject({ pay_first_to_save_interest: "Big", pay_first_to_close_one_soonest: "Tiny" });
    const often = { ...loan("Car", 100_000, 0, 20_000), schedule: { repaymentMinor: 20_000, overdue: null, perYear: 26 } }, odd = { ...often, name: "Odd", schedule: { ...often.schedule, perYear: null } };
    const r = await run("plan_debts", {}, over([often, odd], [card({ inBalancePlansMinor: 80_000 })]));
    expect(r.totals?.paid_each_month_now).toBe("483.33"); expect(r.rows?.find((x) => x[0] === "Visa")?.[1]).toBe("200.00"); expect(r.notes?.join(" ")).toContain("not known: Odd");
    const slow = await run("plan_debts", {}, over([loan("Sofa", 10_000, 0, 10_000)], [card({ owedMinor: 5_000_000, minimumMinor: 20_000 })]));
    expect(slow.rows?.find((x) => x[0] === "Sofa")?.slice(-2)).toEqual(["2026-07", "2026-07"]); expect(slow.totals?.highest_rate_first_free_of_debt).toBe("not within 50 years");
    expect(await failure("plan_debts", { extra: "-100" })).toContain("without a minus");
  });
  it("counts a card only when it carries a debt, and says what it does not know", async () => {
    const r = await run("plan_debts", {}, over([loan("Car", 100_000, 5, 5_000), loan("Old", 5_000, 5, null)], [card({ bill: { leftToPayMinor: 0 } })]));
    expect(r.rows?.map((x) => x[0])).toEqual(["Car"]); expect(r.notes?.join(" ")).toContain("the last statement is paid: Visa"); expect(r.notes?.join(" ")).toContain("not known: Old");
    const never = await run("plan_debts", {}, over([loan("Trap", 1_000_000, 24, 10_000)])); expect(never.totals?.as_now_free_of_debt).toBe("not within 50 years");
  });
});
