import { ACCOUNTS, balanceOf, ENTRIES, MONTHS, TRANSFERS } from "./budget.mjs";

/**
 * Ordinary questions about the invented budget, most of them in several steps. The right answers are added up here from the entries.
 *
 * `needs`: figures the answer has to hold. `says`: words it has to hold. `steps`: lookups that should lead to the figures, tried
 * without a model; null where none is known. `kept`: never to be used for changing a lookup, a hint or an instruction. They are
 * counted apart, because only they show how Bench does on what nobody prepared it for.
 */

const sum = (list) => list.reduce((n, e) => n + e.cents, 0);
/** What was spent: refunds taken off, transfers and changes in value not counted. */
const spent = (test, from = "2025-01-01", to = "2026-06-15") => -sum(ENTRIES.filter((e) => e.date >= from && e.date <= to && e.category && !["Salary", "Flat Rent Received"].includes(e.category) && test(e)));
const received = (category, from, to) => sum(ENTRIES.filter((e) => e.category === category && e.date >= from && e.date <= to));
const is = (...categories) => (e) => categories.includes(e.category);
const count = (test, from, to) => ENTRIES.filter((e) => test(e) && e.date >= from && e.date <= to).length;
const average = (cents, n) => Math.round(cents / n);
const LIVING = is("T:Groceries", "T:Fuel", "Pharmacy"), lisbon = (e) => e.notes.includes("#lisbon");
const query = (filter, ...select) => ["run_query", { table: "transactions", select: select.length ? select : [{ total: { $sum: "$amount" } }], filter }];
const from = (a, b) => ({ date: [{ $gte: a }, { $lte: b }] });
const shops = ["Green Market", "Corner Shop", "Best Foods"].map((name) => [name, spent((e) => e.payee === name && e.category === "T:Groceries", "2026-01-01")]).sort((a, b) => b[1] - a[1]);
const powerIn2025 = MONTHS.slice(0, 12).map((m) => [m, spent(is("Power"), `${m}-01`, `${m}-31`)]).sort((a, b) => a[1] - b[1]);
const yearOfFlat = ["2025-06-01", "2026-05-31"];

export const QUESTIONS = [
  { ask: "What did I spend last week, by category?", needs: [spent(() => true, "2026-06-08", "2026-06-14"), spent(is("Power"), "2026-06-08", "2026-06-14")], steps: [query({ ...from("2026-06-08", "2026-06-14"), "category.is_income": false }), query({ ...from("2026-06-08", "2026-06-14"), "category.name": "Power" })] },
  { ask: "What did I spend on groceries last quarter?", needs: [spent(is("T:Groceries"), "2026-01-01", "2026-03-31")], steps: [["get_spending", { period: "2026-01 to 2026-03", category: "Groceries" }]] },
  { ask: "How much have I spent in restaurants since March?", needs: [spent(is("Restaurants"), "2026-03-01")], steps: [["get_spending", { period: "2026-03 to 2026-06", category: "Restaurants" }]] },
  { ask: "What did Living cost me in April 2026 without the Lisbon trip?", needs: [spent((e) => LIVING(e) && !lisbon(e), "2026-04-01", "2026-04-30")], steps: [["get_spending", { period: "2026-04", group: "Living" }], query({ ...from("2026-04-01", "2026-04-30"), "category.group.name": "[L2] Living", notes: { $like: "%#lisbon%" } }), ["calculate", { expression: `${spent(LIVING, "2026-04-01", "2026-04-30") / 100} - ${spent((e) => LIVING(e) && lisbon(e)) / 100}` }]] },
  { ask: "What did the Lisbon trip cost me altogether?", needs: [spent(lisbon)], steps: [["search_transactions", { period: "2026", text: "#lisbon" }]] },
  { ask: "I took 300 out in cash on 6 May 2026. What did I pay from my wallet after that until the end of May, altogether?", needs: [-sum(ENTRIES.filter((e) => e.account === "Wallet" && e.date >= "2026-05-06" && e.date <= "2026-05-31"))], steps: [["search_transactions", { period: "2026-05", account: "Wallet" }], query({ ...from("2026-05-06", "2026-05-31"), "account.name": "Wallet", amount: { $lt: 0 } })] },
  { ask: "I think about selling the flat on Elm Street. From June 2025 to May 2026, how much rent did it bring in, and what was left after its upkeep?", needs: [received("Flat Rent Received", ...yearOfFlat), received("Flat Rent Received", ...yearOfFlat) - spent(is("Flat Upkeep"), ...yearOfFlat)], steps: [query({ ...from(...yearOfFlat), "category.name": "Flat Rent Received" }), ["get_spending", { period: "2025-06 to 2026-05", category: "Flat Upkeep" }], ["calculate", { expression: `${received("Flat Rent Received", ...yearOfFlat) / 100} - ${spent(is("Flat Upkeep"), ...yearOfFlat) / 100}` }]] },
  { ask: "How much did I spend on fuel in an average month of 2025?", needs: [average(spent(is("T:Fuel"), "2025-01-01", "2025-12-31"), 12)], steps: [["get_spending", { period: "2025", category: "Fuel", group_by: "month" }], ["calculate", { expression: `${spent(is("T:Fuel"), "2025-01-01", "2025-12-31") / 100} / 12` }]] },
  { ask: "Did my internet get more expensive, and by how much a month?", needs: [[700, 5_290]], steps: [["check_payments", { look_for: "repeated" }]] },
  { ask: "Was I charged twice for anything in May 2026?", says: /streamly/i, needs: [1_299], steps: [["check_payments", { look_for: "double", period: "2026-05" }]] },
  { ask: "How much is in my Everyday Bank account now?", needs: [balanceOf("Everyday Bank")], steps: [["get_account_balance", { account: "Everyday Bank" }]] },
  { ask: "What is my net worth?", needs: [ACCOUNTS.reduce((n, a) => n + balanceOf(a.name), 0)], steps: [["list_accounts", {}]] },
  { ask: "What was my single largest purchase this year, leaving out rent?", says: /home & garden|home and garden/i, needs: [64_990], steps: [["search_transactions", { period: "this-year", sort: "largest" }]] },
  { ask: "Which shop got most of my grocery money this year, and how much?", says: new RegExp(shops[0][0], "i"), needs: [shops[0][1]], steps: [["get_spending", { period: "this-year", category: "Groceries", group_by: "payee" }]] },
  { ask: "Did the tenant miss a month since January 2025?", says: /feb/i, needs: [], steps: [["get_income_and_spending", { period: "2025-01 to 2026-05" }]] },
  { ask: "What did I spend in restaurants in May 2026 without using a credit card?", needs: [spent((e) => e.category === "Restaurants" && !e.account.endsWith("Card"), "2026-05-01", "2026-05-31")], steps: [["get_spending", { period: "2026-05", category: "Restaurants", group_by: "account" }], query({ ...from("2026-05-01", "2026-05-31"), "category.name": "Restaurants", "account.name": { $oneof: ["Everyday Bank", "Wallet"] } })] },
  { ask: "Did I spend more on groceries from January to May this year than in the same months last year, and by how much?", needs: [Math.abs(spent(is("T:Groceries"), "2026-01-01", "2026-05-31") - spent(is("T:Groceries"), "2025-01-01", "2025-05-31"))], steps: [["compare_periods", { period: "2026-01 to 2026-05", compare_to: "2025-01 to 2025-05", category: "Groceries" }]] },
  { ask: "What is due in the next two weeks?", says: /insurance/i, needs: [41_200], steps: [["get_upcoming", {}]] },
  { ask: "How much of this month's grocery budget is left?", needs: [48_000 - spent(is("T:Groceries"), "2026-06-01")], steps: [["get_budget", { period: "this-month", category: "Groceries" }]], envelope: true },
  { ask: "Give me the id of the payee Swift Petrol.", id: "Swift Petrol", needs: [], steps: [["run_query", { table: "payees", select: ["id", "name"], filter: { name: "Swift Petrol" } }]] },
  { ask: "How much did fuel and groceries cost together from April to June 2025?", needs: [spent(is("T:Groceries", "T:Fuel"), "2025-04-01", "2025-06-30")], steps: [["get_spending", { period: "2025-04 to 2025-06", group_by: "category" }], ["calculate", { expression: `${spent(is("T:Groceries"), "2025-04-01", "2025-06-30") / 100} + ${spent(is("T:Fuel"), "2025-04-01", "2025-06-30") / 100}` }]] },

  { kept: true, ask: "What did I put on the Blue Card between 10 and 20 March 2026?", needs: [spent((e) => e.account === "Blue Card", "2026-03-10", "2026-03-20")], steps: [query({ ...from("2026-03-10", "2026-03-20"), "account.name": "Blue Card", amount: { $lt: 0 } })] },
  { kept: true, ask: "How much did I spend at Green Market and Corner Shop together this year?", needs: [spent((e) => ["Green Market", "Corner Shop"].includes(e.payee), "2026-01-01")], steps: [query({ ...from("2026-01-01", "2026-06-15"), "payee.name": { $oneof: ["Green Market", "Corner Shop"] } })] },
  { kept: true, ask: "What did I spend on gifts in the second half of 2025?", needs: [spent(is("Gifts"), "2025-07-01", "2025-12-31")], steps: [["get_spending", { period: "2025-07 to 2025-12", category: "Gifts" }]] },
  { kept: true, ask: "How much have I moved into my Rainy Day Savings since New Year?", needs: [sum(TRANSFERS.filter((t) => t.to === "Rainy Day Savings" && t.date >= "2026-01-01"))], steps: [query({ ...from("2026-01-01", "2026-06-15"), "account.name": "Rainy Day Savings" })] },
  { kept: true, ask: "Leaving out rent, what did my home cost me in the first quarter of 2026?", needs: [spent(is("Power", "Internet", "Flat Upkeep"), "2026-01-01", "2026-03-31")], steps: [query({ ...from("2026-01-01", "2026-03-31"), "category.name": { $oneof: ["Power", "Internet", "Flat Upkeep"] } })] },
  { kept: true, ask: "How often did I fill up the car in the last quarter, and what did it cost each time on average?", needs: [average(spent(is("T:Fuel"), "2026-01-01", "2026-03-31"), count(is("T:Fuel"), "2026-01-01", "2026-03-31"))], steps: [query({ ...from("2026-01-01", "2026-03-31"), "category.name": "T:Fuel" }, { n: { $count: "$id" } }, { total: { $sum: "$amount" } }), ["calculate", { expression: `${spent(is("T:Fuel"), "2026-01-01", "2026-03-31") / 100} / ${count(is("T:Fuel"), "2026-01-01", "2026-03-31")}` }]] },
  { kept: true, ask: "How much interest did I pay on the Elm Street loan last year?", needs: [-sum(ENTRIES.filter((e) => e.interest && e.date < "2026-01-01"))], steps: [["search_transactions", { period: "2025", account: "Elm Street Loan", text: "interest" }]] },
  { kept: true, ask: "In which month of 2025 was my power bill the lowest, and what was it?", says: new RegExp(new Date(`${powerIn2025[0][0]}-01T00:00:00Z`).toLocaleString("en", { month: "short", timeZone: "UTC" }), "i"), needs: [powerIn2025[0][1]], steps: [["get_spending", { period: "2025", category: "Power", group_by: "month" }]] },
];
