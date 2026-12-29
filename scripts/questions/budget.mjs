import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

/**
 * An invented budget of 18 months, always the same. `ENTRIES` is what the right answers are added up from, with nothing of Bench in
 * between; `buildBudget` writes the same entries into Actual.
 */

export const TODAY = "2026-06-15";

export const ACCOUNTS = [
  { name: "Everyday Bank", type: "bank", start: 420_000 }, { name: "Rainy Day Savings", type: "savings", start: 800_000 }, { name: "Blue Card", type: "credit-card", start: 0 },
  { name: "Travel Card", type: "credit-card", start: 0 }, { name: "Wallet", type: "cash", start: 6_000 }, { name: "Index Fund", type: "investment", start: 1_500_000, off: true },
  { name: "Elm Street Flat", type: "property", start: 18_000_000, off: true }, { name: "Elm Street Loan", type: "loan", start: -9_600_000, off: true },
];
/** Named as people name things in a budget: with codes in front that nobody says. */
export const GROUPS = {
  Income: ["Salary", "Flat Rent Received"], "[L1] Home": ["Rent", "Power", "Internet", "Flat Upkeep"], "[L2] Living": ["T:Groceries", "T:Fuel", "Pharmacy"],
  "[L3] Fun": ["Restaurants", "Travel", "Gifts", "Streaming"], "[L4] Other": ["Insurance", "Interest"],
};
const PLANNED = { Rent: 150_000, Power: 13_000, Internet: 5_500, "T:Groceries": 48_000, "T:Fuel": 18_000, Pharmacy: 3_000, Restaurants: 20_000, Streaming: 1_300 };

export const MONTHS = Array.from({ length: 18 }, (_, i) => `${2025 + Math.floor(i / 12)}-${String((i % 12) + 1).padStart(2, "0")}`);

/** Numbers that look random and are the same every time. */
let seed = 20_260_615;
const between = (low, high) => { seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648; return low + Math.floor((seed / 2_147_483_648) * (high - low + 1)); };
const pick = (items) => items[between(0, items.length - 1)];

function invent() {
  const entries = [], transfers = [];
  const add = (date, account, payee, category, cents, more = {}) => { if (date < TODAY) entries.push({ date, account, payee, category, cents, notes: "", ...more }); };
  const transfer = (date, from, to, cents, notes = "") => { if (date < TODAY) transfers.push({ date, from, to, cents, notes }); };
  const day = (month, n) => `${month}-${String(n).padStart(2, "0")}`;
  for (const [i, month] of MONTHS.entries()) {
    add(day(month, 25), "Everyday Bank", "Northwind Ltd", "Salary", month < "2026-03" ? 620_000 : 645_000);
    if (month !== "2026-02") add(day(month, 3), "Everyday Bank", "Tenant Elm Street", "Flat Rent Received", 145_000);
    add(day(month, 1), "Everyday Bank", "Hillside Homes", "Rent", -150_000);
    add(day(month, 12), "Everyday Bank", "City Power", "Power", -between(9_100, 16_400));
    add(day(month, 8), "Everyday Bank", "Fibre One", "Internet", month < "2026-02" ? -4_590 : -5_290);
    add(day(month, 17), "Blue Card", "Streamly", "Streaming", -1_299);
    if (i % 4 === 1) add(day(month, 19), "Everyday Bank", "Handy Repairs", "Flat Upkeep", -between(14_000, 52_000));
    if (i % 3 === 0) add(day(month, 11), pick(["Blue Card", "Wallet"]), "Old Town Pharmacy", "Pharmacy", -between(700, 3_900));
    if (i % 5 === 2) add(day(month, 21), "Blue Card", "Paper & Ribbon", "Gifts", -between(2_500, 9_500));
    for (let d = 1; d <= 28; d += 1) {
      const date = day(month, d), weekday = new Date(`${date}T00:00:00Z`).getUTCDay();
      if (weekday === 6) add(date, pick(["Everyday Bank", "Blue Card"]), pick(["Green Market", "Green Market", "Corner Shop", "Best Foods"]), "T:Groceries", -between(6_200, 14_800));
      if (weekday === 4 && between(0, 2)) add(date, pick(["Blue Card", "Everyday Bank", "Wallet"]), pick(["Joe's Diner", "Noodle Bar", "Cafe Luna"]), "Restaurants", -between(1_400, 5_200));
      if (d % 10 === 9 && weekday) add(date, "Blue Card", "Swift Petrol", "T:Fuel", -between(4_100, 6_800));
    }
    transfer(day(month, 26), "Everyday Bank", "Rainy Day Savings", 40_000);
    transfer(day(month, 26), "Everyday Bank", "Index Fund", 25_000);
    transfer(day(month, 5), "Everyday Bank", "Elm Street Loan", 61_000);
    add(day(month, 28), "Elm Street Loan", "Loan interest", null, -(31_800 - i * 100), { interest: true });
    transfer(day(month, 20), "Everyday Bank", "Blue Card", 45_000);
    if (i % 2 === 0) transfer(day(month, 2), "Everyday Bank", "Wallet", 10_000, "Cash machine");
  }
  // One trip, over several accounts and categories, and in the same weeks as everyday life.
  const trip = [["2026-04-10", "Travel Card", "Hotel Tejo", "Travel", -38_400], ["2026-04-10", "Travel Card", "Sky Air", "Travel", -21_950], ["2026-04-11", "Travel Card", "Mercado Central", "T:Groceries", -4_315], ["2026-04-12", "Wallet", "Casa Fado", "Restaurants", -3_870], ["2026-04-13", "Travel Card", "Casa Fado", "Restaurants", -6_425], ["2026-04-13", "Blue Card", "Rota Petrol", "T:Fuel", -5_180], ["2026-04-14", "Everyday Bank", "Mercado Central", "T:Groceries", -2_745]];
  for (const [date, account, payee, category, cents] of trip) add(date, account, payee, category, cents, { notes: "#lisbon" });
  transfer("2026-05-20", "Everyday Bank", "Travel Card", 60_000);
  // Cash taken out, and what became of it.
  transfer("2026-05-06", "Everyday Bank", "Wallet", 30_000, "Cash machine");
  for (const [date, payee, category, cents] of [["2026-05-07", "Flea Market", "Gifts", -8_500], ["2026-05-12", "Cafe Luna", "Restaurants", -2_340], ["2026-05-19", "Corner Shop", "T:Groceries", -3_165], ["2026-05-23", "Barber Tom", null, -2_800]]) add(date, "Wallet", payee, category, cents);
  add("2026-05-18", "Blue Card", "Streamly", "Streaming", -1_299);
  add("2026-05-22", "Blue Card", "Paper & Ribbon", "Gifts", 3_150, { notes: "Returned" });
  add("2026-03-14", "Blue Card", "Home & Garden", "Flat Upkeep", -64_990, { notes: "New boiler part" });
  // One receipt in two categories.
  add("2026-02-10", "Blue Card", "Best Foods", "T:Groceries", -7_410, { split: "a" }); add("2026-02-10", "Blue Card", "Best Foods", "Gifts", -4_590, { split: "a" });
  for (const month of ["2025-06", "2025-12", "2026-05"]) add(day(month, 30), "Index Fund", "Value change", null, between(20_000, 60_000), { value: true });
  return { entries, transfers };
}
export const { entries: ENTRIES, transfers: TRANSFERS } = invent();

const SCHEDULES = [
  { name: "Rent", account: "Everyday Bank", payee: "Hillside Homes", amount: -150_000, start: "2026-07-01", frequency: "monthly" }, { name: "Internet", account: "Everyday Bank", payee: "Fibre One", amount: -5_290, start: "2026-07-08", frequency: "monthly" },
  { name: "Car insurance", account: "Everyday Bank", payee: "Safe Drive", amount: -41_200, start: "2026-06-27", frequency: "yearly" }, { name: "Salary", account: "Everyday Bank", payee: "Northwind Ltd", amount: 645_000, start: "2026-06-25", frequency: "monthly" },
];

/** What an account holds today, from the entries alone. */
export const balanceOf = (name) => ACCOUNTS.find((a) => a.name === name).start + ENTRIES.filter((e) => e.account === name).reduce((n, e) => n + e.cents, 0) + TRANSFERS.reduce((n, t) => n + (t.to === name ? t.cents : 0) - (t.from === name ? t.cents : 0), 0);

/** Writes the entries into a new budget and opens it. Fails when Actual holds anything else than what was written. */
export async function buildBudget(dataDir, root) {
  const api = createRequire(path.join(root, "package.json"))("@actual-app/api"), accounts = {};
  fs.mkdirSync(dataDir, { recursive: true });
  const { send } = await api.init({ dataDir, verbose: false });
  await api.runImport("Invented", async () => {
    for (const a of ACCOUNTS) accounts[a.name] = await api.createAccount({ name: a.name, offbudget: !!a.off }, 0);
  });
  const categories = {};
  for (const group of await api.getCategoryGroups()) if (!group.is_income) await api.deleteCategoryGroup(group.id); else for (const c of group.categories) await api.deleteCategory(c.id);
  const income = (await api.getCategoryGroups()).find((g) => g.is_income);
  for (const [name, names] of Object.entries(GROUPS)) {
    const groupId = name === "Income" ? income.id : await api.createCategoryGroup({ name });
    for (const one of names) categories[one] = await api.createCategory({ name: one, group_id: groupId, is_income: name === "Income" });
  }
  const transferPayee = Object.fromEntries((await api.getPayees()).filter((p) => p.transfer_acct).map((p) => [p.transfer_acct, p.id]));
  for (const a of ACCOUNTS) {
    const mine = ENTRIES.filter((e) => e.account === a.name), whole = mine.filter((e) => !e.split), parts = Object.groupBy(mine.filter((e) => e.split), (e) => e.split);
    await api.addTransactions(accounts[a.name], [
      ...(a.start ? [{ date: "2025-01-01", amount: a.start, payee_name: "Starting Balance", starting_balance_flag: true, cleared: true, ...(a.off ? {} : { category: categories.Salary }) }] : []),
      ...whole.map((e) => ({ date: e.date, amount: e.cents, payee_name: e.payee, notes: e.notes, cleared: true, category: e.category ? categories[e.category] : undefined })),
      ...Object.values(parts).map((of) => ({ date: of[0].date, amount: of.reduce((n, e) => n + e.cents, 0), payee_name: of[0].payee, cleared: true, subtransactions: of.map((e) => ({ amount: e.cents, category: categories[e.category] })) })),
    ], { learnCategories: false });
    await api.addTransactions(accounts[a.name], TRANSFERS.filter((t) => t.from === a.name).map((t) => ({ date: t.date, amount: -t.cents, payee: transferPayee[accounts[t.to]], notes: t.notes, cleared: true })), { runTransfers: true, learnCategories: false });
  }
  await api.batchBudgetUpdates(async () => { for (const month of MONTHS) for (const [name, cents] of Object.entries(PLANNED)) await api.setBudgetAmount(month, categories[name], cents); });
  const payees = Object.fromEntries((await api.getPayees()).map((p) => [p.name, p.id]));
  for (const s of SCHEDULES) await api.createSchedule({ name: s.name, account: accounts[s.account], payee: payees[s.payee] ?? (await api.createPayee({ name: s.payee })), amount: s.amount, amountOp: "is", posts_transaction: false, date: { frequency: s.frequency, start: s.start, interval: 1, endMode: "never" } });
  for (const a of ACCOUNTS) {
    const held = await api.getAccountBalance(accounts[a.name]);
    if (held !== balanceOf(a.name)) throw new Error(`${a.name} holds ${held} in Actual, and ${balanceOf(a.name)} was written`);
  }
  return { runtime: { ...api, send }, accounts, payees: Object.fromEntries((await api.getPayees()).map((p) => [p.name, p.id])) };
}
