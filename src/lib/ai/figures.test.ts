import { FigureCheck, type Lookup } from "./figures";

const spending: Lookup = { name: "get_spending", result: { title: "Spending", totals: { total: "1,260.25" }, columns: ["category", "amount", "share"], rows: [["Rent", "1,000.00", "79.3%"], ["Refund", "-50.00", null]] } };
const calc = (expression: string, result: string): Lookup => ({ name: "calculate", input: { expression }, result: { title: expression, totals: { result } } });
const check = (answer: string, lookups: Lookup[] = [spending], questions: string[] = []) => {
  const figures = new FigureCheck();
  questions.forEach((q) => figures.question(q)); lookups.forEach((l) => figures.lookup(l));
  return figures.unmatched(answer);
};

it("accepts figures the lookups returned, however they are written", () => {
  expect(check("You spent 1,260.25 in May 2026: **1,000.00** on rent (79.3%), with 50.00 back.")).toEqual([]);
  expect(check("Rund 1.260,25, davon 1000 Miete (79%). Zeitraum 2026-05-01 bis 2026-05-31, 12 Monate.")).toEqual([]);
});
it("reports a figure no lookup returned", () => {
  expect(check("You spent 1,260.25, about 1,315.00 more than usual, up 12.5%, and 450 on fuel.")).toEqual(["1,315.00", "12.5%", "450"]);
  expect(check("You spent 260.25", [])).toEqual(["260.25"]);
});
it("checks an amount with a currency sign, however small", () => {
  const check = new FigureCheck();
  expect(check.unmatched("You spent $75 in 12 months, and 20 € more")).toEqual(["75", "20"]);
});

it("accepts a figure from the question", () => {
  expect(check("Yes, 1,260.25 is over your 1,200 limit.", [spending], ["Did I go over 1200?"])).toEqual([]);
});
it("trusts a calculation only when its inputs are known", () => {
  expect(check("That is 630.13 a month.", [spending, calc("1260.25 / 2", "630.13")])).toEqual([]);
  expect(check("That is 700.00 a month.", [spending, calc("1400.00 / 2", "700.00")])).toEqual(["700.00"]);
});
it("trusts a calculation with a percentage written as a part of one", () => {
  const check = (expression: string) => { const c = new FigureCheck(); c.question("What is 17.5% of my groceries?"); c.lookup({ name: "get_spending", result: { title: "Groceries", totals: { total: "464.98" } } }); c.lookup(calc(expression, "81.37")); return c.unmatched("It is 81.37."); };
  expect(check("464.98 * 0.175")).toEqual([]);
  expect(check("464.98 * 1.175")).toEqual([]);
  expect(check("464.98 * 0.1849")).toEqual(["81.37"]);
});

it("accepts how much more a prepared change gives", () => {
  const change: Lookup = { name: "change_budget", result: { title: "Budget", columns: ["what", "now", "will be"], rows: [["Groceries", "450.00", "500.00"]] } };
  expect(check("That is 50.00 more, not 75.00.", [change])).toEqual(["75.00"]);
  const below: Lookup = { name: "change_budget", result: { title: "Budget", columns: ["what", "now", "will be"], rows: [["Coffee", "-450.00", "500.00"]] } };
  expect(check("That is 950.00 more, not 50.00.", [below])).toEqual(["50.00"]);
});

it("reports a day no lookup returned, however it is written", () => {
  const bought: Lookup = { name: "search_transactions", result: { title: "Purchases", period: { from: "2026-01-01", to: "2026-06-15" }, rows: [["2026-02-02", "Shop", "-50.00"], ["2026-06-06", "Shop", "-60.00"]] } };
  expect(check("50.00 on February 2, June 1 and 6 June 2026, up to June 15, 2026. In May 2026 nothing.", [bought])).toEqual(["June 1"]);
  expect(check("The 3rd of March is not in it.", [bought], ["What about 3 March?"])).toEqual([]);
  expect(check("Due on 3 March.", [spending])).toEqual([]);
});
