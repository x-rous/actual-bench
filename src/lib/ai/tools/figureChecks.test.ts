import { lastValuedOn } from "@/lib/asset-registry/valueBridge";
import { capacityOf } from "@/features/credit-cards/lib/derive/limits";
import type { AccountFact, FinancialFacts } from "@/lib/financial-insights/measures";
import { runAiTool } from "./run";
import type { CardFact, LoanFact, ToolSource } from "./source";

/** check_upkeep of figures: both figures of everything that disagrees, and nothing said to be fine that was not looked at. Made-up figures. */

const TODAY = "2026-06-15", DAY = 86_400_000, stamp = (daysAgo: number) => String(Date.parse(`${TODAY}T00:00:00Z`) - daysAgo * DAY);
const accounts: AccountFact[] = [
  { id: "bank", name: "Checking", accountClass: "bank", offBudget: false }, { id: "wallet", name: "Wallet", accountClass: "cash", offBudget: false }, { id: "card", name: "Visa", accountClass: "credit-card", offBudget: false },
  { id: "loan", name: "Car Loan", accountClass: "loan", offBudget: true }, { id: "plan", name: "Phone plan", accountClass: "loan", offBudget: true }, { id: "house", name: "House", accountClass: "property", offBudget: true },
];
const balances: Record<string, number> = { bank: 100_000, wallet: 5_000, card: -60_000, loan: -500_000, plan: -20_000, house: 9_000_000 };
const facts: FinancialFacts = { accounts, excluded: new Set(), incomeCategories: new Set(), movement: [], startingBalances: Object.entries(balances).map(([accountId, amountMinor]) => ({ month: "2026-01", accountId, amountMinor })), uncategorizedIn: [], transfersIn: [], reclassified: [], loanCosts: [] };
const card = (more: object = {}) => ({ name: "Visa", accountId: "card", owedMinor: 60_000, inPlansMinor: 0, limitMinor: 100_000, aprPercent: null, statements: [], plans: [], problem: null, bill: { closingDate: "2026-06-01", dueDate: "2026-06-25", balanceMinor: 50_000, leftToPayMinor: 0, minimumLeftMinor: 0, status: "Paid", match: { state: "matches", calculatedMinor: 50_000, label: "Matches bank" } }, ...more }) as CardFact;
const bill = (match: object) => ({ bill: { ...card().bill!, match } });
const loan = (more: object = {}) => ({ id: "l", name: "Car", type: "Car", state: "active", accountId: "loan", lent: false, tracked: false, owedMinor: 500_000, calculatedMinor: 500_000, digits: 2, originalMinor: null, ratePercent: null, schedule: null, problem: null, ...more }) as LoanFact;
const house = (more: object = {}) => ({ kind: "registered", assetId: "h", name: "House", accountId: "house", accountClass: "property", state: "ready", bridge: { closingMinor: 9_000_000 }, linked: false, loans: [], ...more });
const row = (id: string, more: object = {}) => ({ id, name: accounts.find((a) => a.id === id)!.name, offbudget: accounts.find((a) => a.id === id)!.offBudget, last_reconciled: stamp(3), last_sync: null, account_sync_source: null, account_id: null, ...more });
type Over = { cards?: CardFact[]; unreadable?: number; loans?: LoanFact[]; assets?: object[]; valuedOn?: Map<string, string>; rows?: object[]; more?: Partial<ToolSource> };
const check = async ({ cards = [card()], unreadable = 0, loans = [loan()], assets = [house()], valuedOn = new Map([["h", "2026-01-01"]]), rows = [row("bank"), row("card")], more = {} }: Over = {}) => {
  const source = {
    today: TODAY, budgetName: "Test", insights: async () => ({ facts, categories: new Map(), excluded: [], notes: [] }), cards: async () => ({ cards, unreadable, planAccountIds: ["plan"] }), loans: async () => loans,
    assets: async () => ({ rows: assets, equity: { state: "notLinked" }, valuedOn }), query: async () => rows, ...more,
  } as unknown as ToolSource;
  const a = await runAiTool(source, "check_upkeep", { of: "figures" });
  if (!a.ok) throw new Error(a.error);
  return { rows: a.result.rows!.map((r) => r.slice(0, 5)), said: a.result.notes!.join("\n"), where: a.result.rows!.map((r) => r[5]) };
};

it("finds nothing when everything agrees, also not the account of a card's plans", async () => {
  const r = await check(); expect(r.rows).toEqual([]); expect(r.said).toContain("Nothing was found.");
});

it("gives a card above its limit, and a statement that does not fit, with both figures", async () => {
  expect((await check({ cards: [card({ limitMinor: 55_000 })] })).rows).toEqual([["more owed than the credit limit", "Visa", "limit 550.00", "owed 600.00", "50.00"]]);
  expect((await check({ cards: [card({ limitMinor: 60_000 })] })).rows).toEqual([]);
  expect((await check({ cards: [card(bill({ state: "differs", calculatedMinor: 47_500, label: "Difference" }))] })).rows).toEqual([["the last statement does not fit the entries", "Visa, statement of 01 Jun 2026", "the bank 500.00", "Actual 475.00", "25.00"]]);
  // Entries still to decide: no difference is known, so none is given.
  const open = await check({ cards: [card(bill({ state: "open", calculatedMinor: 47_500, label: "To review 2" }))] }); expect(open.rows).toEqual([]); expect(open.said).toContain("could not be compared yet: Visa (To review 2)");
});

it("compares a loan with its account, by its terms or by its payments", async () => {
  expect((await check({ loans: [loan({ calculatedMinor: 499_900 })] })).rows).toEqual([]);
  expect((await check({ loans: [loan({ calculatedMinor: 480_000 })] })).rows).toEqual([["the loan differs from its account", "Car", "its terms say 4,800.00", "Actual 5,000.00", "200.00"]]);
  expect((await check({ loans: [loan({ state: "paid off", calculatedMinor: 0 })] })).rows[0].slice(2)).toEqual(["Bench has it as paid off", "Actual 5,000.00", "5,000.00"]);
  const tracked = (agrees: boolean) => ({ loans: [loan({ tracked: true, calculatedMinor: null, digits: 3 })], more: { trackedLoan: async () => ({ state: "ready", loan: { agrees, plan: { figures: { calculatedMinor: 4_900_000, owedInActualMinor: 5_000_000, differenceMinor: 100_000, counts: { unrecorded: 2, check: 0, missing: 1 } } } } }) as never } });
  // The loan keeps three decimals; the answer has two.
  const differs = await check(tracked(false)); expect(differs.rows).toEqual([["the loan differs from its account", "Car", "Bench expects 4,900.00", "Actual 5,000.00", "100.00"]]); expect(differs.where[0]).toContain("2 not recorded yet, 1 missing");
  expect((await check(tracked(true))).rows).toEqual([]);
  const unread = await check({ loans: [loan({ trackingUnread: true, calculatedMinor: 1 })] }); expect(unread.rows).toEqual([]); expect(unread.said).toContain("Could not be compared with Actual: Car");
});

it("names accounts that are missing from their page, but not when a record cannot be read", async () => {
  expect((await check({ cards: [], loans: [] })).rows.map((r) => r.slice(0, 4))).toEqual([["not added to the Credit Cards page", "Visa", "type Credit Card", "balance -600.00"], ["not added to the Loans page", "Car Loan", "type Loan", "balance -5,000.00"]]);
  const r = await check({ cards: [], unreadable: 1 }); expect(r.rows).toEqual([]); expect(r.said).toContain("were not looked for");
  expect((await check({ assets: [house({ kind: "unregistered" }), house({ kind: "unregistered", closingMinor: 9_000_000 })].slice(1) })).rows[0].slice(0, 2)).toEqual(["not added to the Assets page", "House"]);
});

it("finds an old value, accounts never reconciled and links that stopped", async () => {
  expect((await check({ valuedOn: new Map([["h", "2025-06-01"]]) })).rows).toEqual([["the value is old", "House", "last set 01 Jun 2025", "value 90,000.00", null]]);
  expect((await check({ valuedOn: new Map() })).rows[0][2]).toBe("never set"); expect((await check({ assets: [house({ bridge: { closingMinor: 0 } })], valuedOn: new Map() })).rows).toEqual([]);
  const linked = { account_sync_source: "bank", account_id: "x" };
  const r = await check({ rows: [row("bank", { ...linked, last_reconciled: null, last_sync: stamp(20) }), row("card", { ...linked, last_reconciled: null, last_sync: stamp(1) }), row("wallet", { last_reconciled: null }), row("house", { last_reconciled: null })] });
  expect(r.rows.map((x) => x.slice(0, 3))).toEqual([["never reconciled in Actual", "Checking, Visa", null], ["not synced for over a week", "Checking", "last bank sync 2026-05-26"]]);
});

it("says what was not checked instead of finding nothing", async () => {
  const fail = async () => { throw new Error("no"); }, r = await check({ more: { cards: fail, assets: fail } });
  expect(r.rows).toEqual([]); expect(r.said).toContain("Not checked, because they could not be read: credit cards, assets."); expect(r.said).not.toContain("Nothing was found"); expect(r.said).toContain("Loan accounts that are not added were not looked for");
});

it("takes the day an asset was bought, valued or written down, not the day capital was added", () => {
  const rows = [["2024-01-01", "acquisition"], ["2025-02-01", "revaluation"], ["2026-03-01", "added-capital"], ["2026-04-01", null], ["2027-01-01", "revaluation"]].map(([date, classification]) => ({ date: date!, classification }));
  expect(lastValuedOn(rows, "2026-06-30")).toBe("2025-02-01"); expect(lastValuedOn([], "2026-06-30")).toBeNull();
});

it("counts the limit used as the page does, and has none without a balance", () => {
  expect(capacityOf({})).toBeNull(); expect(capacityOf({ balance: { signedBalanceMinor: -5 } })).toBe(-5); expect(capacityOf({ balance: { signedBalanceMinor: -5 }, owed: { known: true, capacitySignedMinor: -9 } as never })).toBe(-9);
});
