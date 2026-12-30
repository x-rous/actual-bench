import type { ToolResult } from "@/lib/ai/tools/definitions";
import { readInput } from "@/lib/ai/tools/definitions";
import { sharesName, transactionsOf } from "./rowTransactions";

const period = { from: "2026-05-01", to: "2026-06-15", partial: true };
const spending: ToolResult = { title: "Spending", period, columns: ["category", "amount", "share", "group"], rows: [] };
const of = (input: object, result: ToolResult, row: (string | number | null)[], tool = "get_spending") => transactionsOf(tool, input, result, row);

it("searches for the category of a row in its own group, with everything the question was narrowed to", () => {
  const found = of({ period: "last-2", account: "Visa", without: { payee: "Shop" } }, spending, ["Food", "120.00", "50%", "Daily"]);
  expect(found).toEqual({ label: "Daily > Food", search: { account: "Visa", without: { payee: "Shop" }, category: "Daily > Food" }, spans: [{ label: "", from: "2026-05-01", to: "2026-06-15", figure: "120.00" }] });
  expect(readInput("search_transactions", { ...found!.search, period: "2026-05-01 to 2026-06-15" }).ok).toBe(true);
});

it("takes what has no category or tag as such, and a whole group as a group", () => {
  expect(of({}, spending, ["Uncategorized", "5.00", "1%", "Uncategorized"])?.search).toEqual({ category: "Uncategorized", direction: "purchase" });
  expect(of({ group_by: "tag" }, { ...spending, columns: ["tag", "amount"] }, ["No tag", "5.00"])?.search).toEqual({ tag: "none", direction: "purchase" });
  expect(of({ group_by: "group" }, { ...spending, columns: ["group", "amount", "share"] }, ["Daily", "5.00", "1%"])?.search).toEqual({ category: "Daily >> all" });
  expect(of({ group_by: "account", kind: "income" }, { ...spending, columns: ["account", "amount"] }, ["Bank", "5.00"])?.search).toEqual({ account: "Bank", direction: "in" });
});

it("opens a month within the time that was asked about", () => {
  const months = { ...spending, columns: ["month", "spent", "loan principal", "money out"] };
  expect(of({ group_by: "month" }, months, ["2026-06", "70.00", "30.00", "100.00"])).toEqual({ label: "", search: { direction: "purchase" }, spans: [{ label: "2026-06", from: "2026-06-01", to: "2026-06-15", figure: "70.00" }] });
  expect(of({ group_by: "month" }, months, ["2026-05", "1.00", null, "1.00"])?.spans[0]).toMatchObject({ from: "2026-05-01", to: "2026-05-31" });
  expect(of({ group_by: "category", monthly: true }, { ...spending, columns: ["month", "Food", "Rent", "total"] }, ["2026-05", "1.00", "2.00", "3.00"])?.spans[0].figure).toBe("3.00");
  expect(of({ group_by: "category", monthly: true }, { ...spending, columns: ["month", "spent at shops", "Rent", "total"] }, ["2026-05", "1.00", "2.00", "3.00"])?.spans[0].figure).toBe("3.00");
});

it("gives both times of a comparison", () => {
  const compared = [{ label: "May", from: "2026-05-01", to: "2026-05-31" }, { label: "Apr", from: "2026-04-01", to: "2026-04-30" }];
  const found = of({}, { title: "C", columns: ["category", "May", "Apr", "change", "change %"], compared }, ["Daily > Food", "9.00", "7.00", "2.00", "28.6%"], "compare_periods");
  expect(found).toEqual({ label: "Daily > Food", search: { category: "Daily > Food" }, spans: [{ ...compared[0], figure: "9.00" }, { ...compared[1], figure: "7.00" }] });
  // Several payees asked about together stand under one name, which is no category.
  expect(of({ payee: "A; B" }, { title: "C", columns: ["category", "May", "Apr"], compared }, ["A and B", "9.00", "7.00"], "compare_periods")?.search).toHaveProperty("payee");
  expect(of({ payee: "A; B" }, { title: "C", columns: ["category", "May", "Apr"], compared }, ["A and B", "9.00", "7.00"], "compare_periods")?.search).not.toHaveProperty("category");
});

it("puts a month beside the matching one of the earlier period", () => {
  const compared = [{ label: "Later", from: "2026-01-01", to: "2026-02-10" }, { label: "Earlier", from: "2025-11-01", to: "2025-12-10" }];
  const found = of({ category: "Food" }, { title: "C", columns: ["month", "Later", "Earlier", "change", "change %"], compared }, ["2026-02", "9.00", "7.00", "2.00", "28.6%"], "compare_periods");
  expect(found?.spans).toEqual([{ label: "2026-02", from: "2026-02-01", to: "2026-02-10", figure: "9.00" }, { label: "2025-12", from: "2025-12-01", to: "2025-12-10", figure: "7.00" }]);
});

it("opens neither of two accounts with the same name, which a search cannot tell apart", () => {
  const two: ToolResult = { ...spending, columns: ["account", "amount"], rows: [["Bank", "1.00"], ["Bank", "2.00"], ["Visa", "3.00"]] };
  expect(of({ group_by: "account" }, two, ["Bank", "1.00"])).toBeNull();
  expect(of({ group_by: "account" }, two, ["Visa", "3.00"])).not.toBeNull();
});

it("notices a second account of the name that the answer does not list", async () => {
  const found = of({ group_by: "account", limit: 1 }, { ...spending, columns: ["account", "amount"], rows: [["Bank", "100.00"], ["All 2 others", "70.00"]] }, ["Bank", "100.00"])!;
  const source = (...names: string[]) => ({ accounts: async () => names.map((name, i) => ({ id: String(i), name })), payees: async () => [] }) as unknown as Parameters<typeof sharesName>[1];
  expect(await sharesName(found, source("Bank", "Visa", "bank"))).toBe(true);
  expect(await sharesName(found, source("Bank", "Visa", "Bank 2"))).toBe(false);
  expect(await sharesName(of({}, spending, ["Food", "1.00", "1%", "Daily"])!, source("Food", "Food"))).toBe(false);
});

it("does not open a whole group when only some of its categories were asked about", () => {
  const groups = (...names: string[]): ToolResult => ({ ...spending, columns: ["group", "amount", "share"], rows: names.map((n) => [n, "5.00", "1%"]) });
  const search = (category: string, ...names: string[]) => of({ category, group_by: "group" }, groups(...names), [names[0], "5.00", "1%"])?.search;
  expect(search("Daily > Food", "Daily")).toEqual({ category: "Daily > Food" });
  // Which of the names are in which group cannot be told, so nothing is opened rather than too much.
  expect(search("Food; Rent", "Daily", "Home")).toBeUndefined();
  expect(search("Daily > all; Rent", "Daily", "Home")).toEqual({ category: "Daily >> all" });
  expect(search("Food; Uncategorized", "Uncategorized", "Daily")).toEqual({ category: "Uncategorized", direction: "purchase" });
});

it("opens nothing for a row or a lookup that no single search stands for", () => {
  for (const name of ["All 4 others", "No payee", "Not tied to a payee", "Loan interest (charged by lender)", ""]) expect(of({}, spending, [name, "5.00", "1%", null])).toBeNull();
  expect(of({ count: "money-out" }, spending, ["Car loan", "5.00", "1%", "Loan principal"])).toBeNull();
  expect(of({}, { ...spending, period: undefined }, ["Food", "5.00", "1%", "Daily"])).toBeNull();
  expect(of({}, spending, ["Food", "5.00", "1%", "Daily"], "get_loans")).toBeNull();
  expect(of({ nonsense: 1 }, spending, ["Food", "5.00", "1%", "Daily"])).toBeNull();
  const budget = { ...spending, columns: ["month", "budgeted", "spent", "difference", "balance"] };
  expect(of({}, budget, ["2026-05", "9.00", "5.00", "4.00", "4.00"], "get_budget")).toBeNull();
  expect(of({ category: "Food" }, budget, ["2026-05", "9.00", "5.00", "4.00", "4.00"], "get_budget")?.spans[0].figure).toBe("5.00");
});
