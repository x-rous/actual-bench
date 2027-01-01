import { emptyFilterState } from "@/components/transactions/transactionPickerQuery";
import type { LoadedCategory } from "@/features/budget-management/types";
import { DEFAULT_SETTINGS } from "@/lib/period-close/model";
import type { Schedule } from "@/types/entities";
import { balanceRows, checkBalances, checkBudget, checkLoans, checkQuality, checkSchedules, checkUnreconciled, couldNotCheck, entriesIn, factOf, fingerprintOf, recordedBy, reviewSign, withReview } from "./checks";
import { spanOf, type AccountsRead, type BudgetRead, type CloseAccount, type ScheduleEntry } from "./reads";
import { statementBalance } from "./statementProof";

const span = spanOf("2026-12", "2027-01-05");
const account = (id: string, more: Partial<CloseAccount> = {}): CloseAccount => ({ id, name: id, closed: false, accountClass: "bank", ...more });
const read = (more: Partial<AccountsRead> = {}): AccountsRead => ({ accounts: [account("a")], balances: new Map([["a", 100]]), cleared: new Map([["a", 60]]), active: new Set(["a"]), statements: new Map(), ...more });
const typed = (accountId: string, amountMinor: number) => ({ accountId, amountMinor, actualMinor: 0, checkedAt: "" });

it("looks at a month up to its last day, and up to today while it is running", () => {
  expect(spanOf("2028-02", "2028-06-01")).toMatchObject({ start: "2028-02-01", end: "2028-02-29", cutoff: "2028-02-29" });
  expect(spanOf("2027-01", "2027-01-05").cutoff).toBe("2027-01-05");
});

it("says in a few words how a check stands, and never counts what could not be read", () => {
  const of = (amounts: ReturnType<typeof typed>[]) => factOf("balances", checkBalances(balanceRows(read(), DEFAULT_SETTINGS, amounts)));
  expect(of([])).toBe("1 left"); expect(of([typed("a", 100)])).toBe("Passed");
  expect(factOf("schedules", couldNotCheck(new Error("No answer")))).toBe("Couldn't check");
});

describe("account balances", () => {
  it("takes open bank accounts in use, never guesses an account without a type, and follows the user's choice", () => {
    const accounts = [account("a"), account("old", { closed: true }), account("dormant"), account("cash", { accountClass: "cash" }), account("My bank account", { accountClass: null }), account("s", { accountClass: "savings" })];
    const r = read({ accounts, balances: new Map([["a", 1], ["old", 5], ["cash", 3], ["My bank account", 9], ["s", 2]]), active: new Set() });
    expect(balanceRows(r, DEFAULT_SETTINGS, []).map((x) => x.account.id)).toEqual(["a", "s"]);
    expect(balanceRows(r, { ...DEFAULT_SETTINGS, include: ["cash"], exclude: ["s"] }, []).map((x) => x.account.id)).toEqual(["a", "cash"]);
    expect(checkBalances([]).status).toBe("not-applicable");
  });
  it("passes only when every balance is equal to the last hundredth, and compares with what Actual has now", () => {
    const status = (r: AccountsRead, amount?: number) => checkBalances(balanceRows(r, DEFAULT_SETTINGS, amount === undefined ? [] : [typed("a", amount)])).status;
    expect(status(read())).toBe("review");
    expect(status(read(), 100)).toBe("passed");
    expect(status(read(), 101)).toBe("review");
    expect(status(read({ balances: new Map([["a", 250]]) }), 100)).toBe("review");
    expect(status(read({ statements: new Map([["a", { amountMinor: 100, statement: "Dec" }]]) }))).toBe("passed");
  });
  it("takes a statement only as far as it establishes the balance of that day", async () => {
    const session = (asOf: string, statementStart: string | null, statementEnd: string | null) => ({ statementName: "S", statementStart, statementEnd, totals: { closingBalance: { amount: 1_000, asOf, source: "closing-line", polarity: "deposit" } } });
    const rows = async () => [{ postedDate: "2026-12-20", amount: 7 }, { postedDate: "2027-01-03", amount: 300 }, { postedDate: "2027-01-10", amount: -50 }];
    expect((await statementBalance(session("2026-12-31", null, null), "2026-12-31", rows))?.amountMinor).toBe(1_000);
    expect((await statementBalance(session("2027-01-15", "2026-12-16", "2027-01-15"), "2026-12-31", rows))?.amountMinor).toBe(750);
    expect(await statementBalance(session("2027-01-31", "2027-01-03", "2027-01-31"), "2026-12-31", rows)).toBeNull();
    expect(await statementBalance(session("2026-12-28", "2026-12-01", "2026-12-28"), "2026-12-31", rows)).toBeNull();
    expect(await statementBalance({ ...session("2026-12-31", null, null), totals: { net: 1 } }, "2026-12-31", rows)).toBeNull();
  });
});

it("counts unreconciled entries of the chosen accounts only, and says so when there are none chosen", () => {
  const none = { count: 0, inMinor: 0, outMinor: 0 }, found = new Map([["a", { month: { count: 2, inMinor: 500, outMinor: -700 }, earlier: { count: 1, inMinor: 0, outMinor: -5 } }], ["b", { month: none, earlier: { count: 9, inMinor: 0, outMinor: -1 } }]]), accounts = [account("a"), account("b")];
  expect(checkUnreconciled(found, accounts, { reconcile: [] }, span).status).toBe("not-applicable");
  const result = checkUnreconciled(found, accounts, { reconcile: ["a"] }, span);
  expect(result).toMatchObject({ status: "review", summary: "2 entries in the month · 1 entry from before it", evidence: { unreconciled: [{ id: "a", month: { count: 2 }, earlier: { count: 1 } }] } });
  // Each part leads to its own days.
  expect(entriesIn(["a"], "month", span).base.date).toMatchObject({ from: "2026-12-01", to: "2026-12-31" }); expect(entriesIn(["a"], "all", span).base).toEqual(emptyFilterState({ date: { preset: "custom", to: "2026-12-31" }, accounts: { ids: ["a"], not: false } }));
  expect(entriesIn(["a"], "earlier", span, "unreconciled")).toMatchObject({ bank: "unreconciled", base: { date: { to: "2026-11-30" } } });
  // An account where nothing is open is shown as well.
  expect(checkUnreconciled(new Map(), accounts, { reconcile: ["a"] }, span)).toMatchObject({ status: "passed", evidence: { unreconciled: [{ id: "a", month: none, earlier: none }] } });
});

it("lists the kinds of transaction findings apart", () => {
  expect(checkQuality({ uncategorized: 3, duplicates: [{ key: "duplicate:x+y", ids: ["x", "y"] }], transfers: [], inReview: true }, span)).toMatchObject({ status: "review", summary: "3 uncategorized entries · 1 possible duplicate" });
  // Review looks back a year; for an older month the entries themselves are shown.
  const pair = { uncategorized: 0, duplicates: [], transfers: [{ key: "transfer:x+y", ids: ["x", "y"] }] };
  expect(checkQuality({ ...pair, inReview: true }, span).findings[0].fix).toEqual({ label: "Review", to: "review", keys: ["transfer:x+y"] });
  expect(checkQuality({ ...pair, inReview: false }, span).findings[0].fix).toMatchObject({ to: "entries", ids: ["x", "y"] });
  expect(checkQuality({ uncategorized: 0, duplicates: [], transfers: [], inReview: true }, span)).toMatchObject({ status: "passed", evidence: { quality: { uncategorized: 0, duplicates: 0, transfers: 0 } } });
});

describe("schedules", () => {
  const monthly = (more: Partial<Schedule> = {}): Schedule => ({ id: "s", name: "Rent", completed: false, postsTransaction: false, nextDate: "2027-01-05", payeeId: "p", accountId: "a", amount: -900, date: { frequency: "monthly", start: "2026-01-05", endMode: "never" }, ...more });
  const entry = (date: string, more: Partial<ScheduleEntry> = {}): ScheduleEntry => ({ id: date, date, schedule: "s", payee: "p", account: "a", amount: -900, ...more });
  const check = (s: Schedule, linked: ScheduleEntry[] = [], loose: ScheduleEntry[] = []) => checkSchedules({ schedules: [s], linked, loose, payees: new Map() }, span);
  it("passes one that was recorded, early or late", () => {
    for (const day of ["2026-11-28", "2026-12-05", "2026-12-15"]) expect(check(monthly(), [entry("2026-11-05"), entry(day)]).status).toBe("passed");
  });
  it("reports one that is still due, and ignores what is due later", () => {
    expect(check(monthly({ nextDate: "2026-12-05" }), [entry("2026-11-05")])).toMatchObject({ status: "review", findings: [{ text: "Rent" }] });
    expect(check(monthly({ date: { frequency: "monthly", start: "2027-01-05", endMode: "never" } })).status).toBe("passed");
  });
  it("does not say a date was missed when Actual moved on without an entry: it can have been skipped", () => {
    expect(check(monthly(), [entry("2026-11-05")]).status).toBe("unavailable");
    expect(check(monthly({ nextDate: undefined })).status).toBe("unavailable");
  });
  it("keeps a schedule that was completed since, up to its last date", () => {
    const done = monthly({ completed: true, nextDate: "2026-12-05" });
    expect(check(done, [entry("2026-12-05")]).status).toBe("passed");
    expect(check(done)).toMatchObject({ status: "unavailable", findings: [{ detail: expect.stringContaining("completed without one") }] });
    expect(check(monthly({ completed: true, nextDate: "2026-11-05" })).findings).toEqual([]);
  });
  it("is another result when only the amount changed", () => {
    const of = (amount: number) => fingerprintOf({ schedules: check(monthly({ nextDate: "2026-12-05", amount })) });
    expect(of(-900)).not.toBe(of(-90_000));
  });
  it("points at an entry of the same payee that is not linked", () => {
    const [found] = check(monthly({ nextDate: "2026-12-05" }), [], [entry("2026-12-06", { id: "loose", schedule: null })]).findings;
    expect(found).toMatchObject({ detail: expect.stringContaining("may be it"), fix: { to: "entries", ids: ["loose"] } });
  });
  it("keeps the entry that stands for each date, and never takes a similar one for it", () => {
    expect(check(monthly(), [entry("2026-11-05"), entry("2026-12-04", { id: "e", amount: -950 })]).evidence!.schedules).toEqual([{ key: "s:2026-12-05", name: "Rent", due: "2026-12-05", expectedMinor: -900, upToMinor: null, entry: { id: "e", date: "2026-12-04", amountMinor: -950 }, similar: null, state: "recorded", note: null }]);
    expect(check(monthly({ nextDate: "2026-12-05", amount: { num1: -900, num2: -800 } }), [], [entry("2026-12-06", { id: "loose", schedule: null })]).evidence!.schedules).toMatchObject([{ state: "missing", entry: null, similar: { id: "loose" }, expectedMinor: -900, upToMinor: -800 }]);
    expect(check(monthly()).evidence!.schedules).toMatchObject([{ state: "uncertain", note: expect.stringMatching(/^Skipped, or changed since/) }]);
  });
  it("takes one entry for one occurrence", () => {
    const by = (dates: string[], entries: string[]) => recordedBy(dates, entries.map((date) => ({ date }))).map((e) => e?.date ?? null);
    expect(by(["2026-12-01", "2026-12-08", "2026-12-15"], ["2026-12-01", "2026-12-14"])).toEqual(["2026-12-01", null, "2026-12-14"]);
    expect(by(["2026-12-01", "2026-12-02"], ["2026-12-02"])).toEqual([null, "2026-12-02"]);
  });
});

it("reads overspending by the kind of budget", () => {
  const category = (id: string, more: Partial<LoadedCategory>): LoadedCategory => ({ id, name: id, groupId: "g", groupName: "g", isIncome: false, hidden: false, budgeted: 0, actuals: 0, balance: 0, carryover: false, ...more });
  const summary = { totalIncome: 500, totalBudgeted: -200, totalSpent: -250, totalBalance: -40, toBudget: 7, fromLastMonth: 0, incomeAvailable: 500, lastMonthOverspent: 0, forNextMonth: 0 };
  const state = (list: LoadedCategory[]) => ({ summary, groupsById: { g: { id: "g", name: "g", isIncome: true, hidden: false, categoryIds: list.filter((c) => c.isIncome).map((c) => c.id) } }, groupOrder: ["g"], categoriesById: Object.fromEntries(list.map((c) => [c.id, c])) }) as unknown as BudgetRead["state"];
  const envelope = state([category("covered", { budgeted: 100, actuals: -150, balance: 20 }), category("carried", { actuals: -10, balance: -10, carryover: true }), category("short", { actuals: -30, balance: -30 })]);
  expect(checkBudget({ mode: "envelope", state: envelope }, span).findings).toMatchObject([{ text: "short", amountMinor: 30 }]);
  const tracking = state([category("under", { budgeted: 100, actuals: -90 }), category("over", { budgeted: 100, actuals: -140 }), category("unplanned", { actuals: -20 }), category("salary", { isIncome: true, actuals: 5 })]);
  expect(checkBudget({ mode: "tracking", state: tracking }, span)).toMatchObject({ status: "review", findings: [{ text: "over", amountMinor: 40 }, { text: "unplanned", amountMinor: 20 }] });
  // The totals are the budget's own, and not added up from the categories that are over.
  expect(checkBudget({ mode: "envelope", state: envelope }, span).evidence!.budget).toMatchObject({ plan: [], amounts: [{ name: "income", minor: 500 }, { name: "assigned", minor: 200 }, { name: "spent", minor: 250 }, { name: "available", minor: -40 }, { name: "to-budget", minor: 7 }], rows: [{ state: "covered" }, { state: "carried" }, { state: "uncovered" }] });
  expect(checkBudget({ mode: "tracking", state: tracking }, span).evidence!.budget).toMatchObject({ amounts: [], plan: [{ name: "income", actualMinor: 500 }, { name: "spending", plannedMinor: 200, actualMinor: 250, differenceMinor: -50 }, { name: "net", actualMinor: 250 }], rows: [{ id: "under", state: "under" }, { id: "over" }, { id: "unplanned" }] });
});

it("reports missed and short installments, and a loan that could not be read as not checked", () => {
  const days = { from: "2026-12-01", through: "2026-12-31" }, i = (no: number, dueDate: string, status: "recorded" | "missing" | "check", checkKind?: "short" | "drift") => ({ no, dueDate, status, scheduledMinor: 10, note: null, checkKind, payment: status === "missing" ? null : ({ id: `p${no}`, date: dueDate, amountMinor: status === "check" ? 4 : 10 } as never) });
  expect(checkLoans([], days).status).toBe("not-applicable");
  expect(checkLoans([{ id: "l", name: "Car", installments: [i(0, "2026-11-01", "recorded"), i(1, "2026-12-01", "recorded")] }], days)).toMatchObject({ status: "passed", evidence: { loans: [{ no: 1, state: "paid", earlier: false, expectedMinor: 10, leftMinor: 0, payment: { id: "p1", date: "2026-12-01", amountMinor: 10 } }] } });
  expect(checkLoans([{ id: "l", name: "Car", installments: [i(0, "2026-11-01", "recorded")] }], days)).toMatchObject({ status: "not-applicable", summary: "No repayment was due in these days" });
  expect(checkLoans([{ id: "l", name: "Car", installments: [i(1, "2026-10-01", "missing"), i(2, "2026-11-01", "check", "drift"), i(3, "2026-11-15", "check", "short")] }], days).findings.map((f) => f.key.split(":")[2])).toEqual(["1", "3"]);
  expect(checkLoans([{ id: "l", name: "Car", installments: [i(1, "2026-10-01", "missing"), i(3, "2026-11-15", "check", "short")] }], days).evidence!.loans).toMatchObject([{ state: "missing", earlier: true, leftMinor: 10, payment: null }, { state: "short", earlier: true, leftMinor: null, payment: { amountMinor: 4 } }]);
  expect(checkLoans([{ id: "l", name: "Car", installments: [i(1, "2026-10-01", "missing")] }], days)).toMatchObject({ status: "overdue", summary: "1 installment missed" });
  expect(checkLoans([{ id: "l", name: "Car", installments: [{ ...i(1, "2026-12-30", "missing"), status: "upcoming" }] }], days)).toMatchObject({ status: "awaiting", summary: "1 installment to be paid" });
  expect(checkLoans([{ id: "l", name: "Car", problem: "No terms" }], days).status).toBe("unavailable");
});

it("is reviewed only while it says what it said then, and never where that is no matter of opinion", () => {
  const found = (n: number) => checkQuality({ uncategorized: n, duplicates: [], transfers: [], inReview: true }, span), reviews = { quality: { sign: reviewSign(found(3)), at: "" } };
  expect(withReview("quality", found(3), reviews)).toEqual({ ...found(3), status: "reviewed" });
  expect(withReview("quality", found(4), reviews).status).toBe("review"); expect(withReview("quality", found(0), reviews).status).toBe("passed");
  const failed = couldNotCheck(new Error("offline")); expect(withReview("quality", failed, { quality: { sign: reviewSign(failed), at: "" } }).status).toBe("unavailable");
  const off = checkBalances(balanceRows(read(), DEFAULT_SETTINGS, [])); expect(withReview("balances", off, { balances: { sign: reviewSign(off), at: "" } } as never).status).toBe("review");
});

it("never passes what could not be read, and notices when a finding changed", () => {
  expect(couldNotCheck(new Error("offline"))).toMatchObject({ status: "unavailable", summary: "offline" });
  const one = checkQuality({ uncategorized: 1, duplicates: [], transfers: [], inReview: true }, span), two = checkQuality({ uncategorized: 2, duplicates: [], transfers: [], inReview: true }, span);
  expect(fingerprintOf({ quality: one })).not.toBe(fingerprintOf({ quality: two }));
  expect(fingerprintOf({ quality: one })).toBe(fingerprintOf({ quality: { ...one } }));
});

it("keeps the payment of another installment as what paid one that has none of its own", () => {
  const one = { no: 5, dueDate: "2026-12-10", status: "recorded", scheduledMinor: 1_000, note: "Paid with installment 6.", payment: null, settledBy: { id: "p6", date: "2026-12-27", amountMinor: 2_000 } };
  const { evidence } = checkLoans([{ id: "l", name: "Car", installments: [one] }] as never, { from: "2026-12-08", through: "2027-01-07" });
  expect(evidence!.loans).toMatchObject([{ state: "paid", leftMinor: 0, payment: { id: "p6", date: "2026-12-27", amountMinor: 2_000 } }]);
});
