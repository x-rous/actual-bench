import { FigureCheck } from "../figures";
import { resultText } from "./readable";
import { runAiTool } from "./run";
import type { ToolSource } from "./source";

/** The budget's currency, named once on a result with amounts. Made-up figures. */

const loan = { id: "l", name: "Car", type: "Car", state: "active", accountId: null, lent: false, tracked: false, owedMinor: 150_000, originalMinor: null, ratePercent: null, schedule: null, problem: null };
const facts = { accounts: [], excluded: new Set(), incomeCategories: new Set(), movement: [], startingBalances: [], uncategorizedIn: [], transfersIn: [], reclassified: [], loanCosts: [] };
const ask = async (name: string, input: object, currency?: () => Promise<string | null>) => {
  const a = await runAiTool({ today: "2026-06-15", insights: async () => ({ facts, categories: new Map(), excluded: [], notes: [] }), loans: async () => [loan], rules: async () => [], payees: async () => [], accounts: async () => [], categories: async () => ({ groups: [], categories: [] }), schedules: async () => [], query: async () => [], currency } as unknown as ToolSource, name, input, { place: "app" });
  if (!a.ok) throw new Error(a.error);
  return a.result;
};

it("names the currency once, and leaves the amounts as they are", async () => {
  const result = await ask("get_loans", {}, async () => "JPY"), text = resultText(result);
  expect(text.match(/JPY/g)).toHaveLength(1); expect(text).toContain("Currency: JPY"); expect(text).toContain("1,500.00");
});

it("gives plain figures without a currency, or when the setting cannot be read", async () => {
  for (const none of [undefined, async () => null, async () => { throw new Error("no"); }]) expect(resultText(await ask("get_loans", {}, none))).not.toContain("Currency");
});

it("does not name it where there is no amount of the budget", async () => {
  const currency = jest.fn(async () => "EUR");
  expect((await ask("calculate", { expression: "10.50 + 2" }, currency)).currency).toBeUndefined(); expect((await ask("list_rules", {}, currency)).currency).toBeUndefined();
  expect(currency).not.toHaveBeenCalled();
});

it("checks a small round amount written with the budget's currency", () => {
  const check = new FigureCheck();
  check.lookup({ name: "get_loans", result: { title: "Loans", currency: "EUR", totals: { owed: "80.00" } } });
  expect(check.unmatched("You owe 80 EUR over 12 months.")).toEqual([]); expect(check.unmatched("You owe 75 EUR.")).toEqual(["75"]); expect(check.unmatched("You owe EUR 75.")).toEqual(["75"]);
});
