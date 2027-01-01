import { deriveCardView } from "@/features/credit-cards/lib/derive/cardView";
import type { ActivityRow } from "@/features/credit-cards/lib/activity";
import { BANK_ACCOUNT, facts, row, setup, snapshot, transfer } from "@/features/credit-cards/lib/fixtures/testKit";
import { billDays, type BillDays } from "@/lib/period-close/days";
import { checkCards, fingerprintOf } from "./checks";
import { spanOf, type CardsRead } from "./reads";

const TODAY = "2026-06-01", today = TODAY;
/** Bills closing on 10 February and 10 March, the second due on 3 April. */
function check(month: string, rows: ActivityRow[], statements = [facts("2026-02-10", 0, { periodStart: "2026-01-11", previousBalanceMinor: 0 }), facts("2026-03-10", 50_000, { minimumDueMinor: 2_500 })], input: Parameters<typeof setup>[0] = {}, today = TODAY, readable = true, days: BillDays = billDays(month, { kind: "manual" }, [])) {
  const context = setup(input, statements), source = readable ? snapshot(rows) : undefined, card = context.card(), workspace = context.workspace();
  const view = deriveCardView({ card, workspace, snapshot: source, rawSignedBalanceMinor: rows.reduce((s, r) => s + r.amountMinor, 0), today });
  return checkCards({ workspace, entries: [{ card, name: "Visa", today, snapshot: source, view }], unsupported: 0 } as unknown as CardsRead, spanOf(month, today), days);
}
const purchase = row({ id: "laptop", date: "2026-03-01", amount: -50_000, categoryId: "shopping" });
const bills = (r: ReturnType<typeof check>) => r.findings.filter((f) => f.key.startsWith("bill:"));

const opening = facts("2026-02-10", 0, { periodStart: "2026-01-11", previousBalanceMinor: 0 }), march = (dueDate: string) => facts("2026-03-10", 50_000, { minimumDueMinor: 2_500, dueDate }), april = facts("2026-04-10", 50_000, { dueDate: "2026-05-05" });
const pay = (day: string, amount = 50_000) => transfer(`pay-${day}`, day, amount, BANK_ACCOUNT).card;
const billsOf = (r: ReturnType<typeof check>) => r.evidence!.cards![0].bills;

describe("the bills of a month", () => {
  it("are those due until the target, so one due just after the month is in it", () => {
    // Due on 3 April: it belongs to March, which goes until 7 April, and not to April once it is paid.
    expect(billsOf(check("2026-03", [purchase, pay("2026-04-02")]))).toMatchObject([{ dueDate: "2026-04-03", dueMinor: 50_000, paidMinor: 50_000, leftMinor: 0, label: "Paid in full", tone: "good", carried: false }]);
    expect(billsOf(check("2026-04", [purchase, pay("2026-04-02")])).filter((b) => b.dueMinor !== null)).toEqual([]);
    expect(billsOf(check("2026-02", [purchase]))).toEqual([]);
  });
  it("are awaited before their day, and overdue after it", () => {
    const at = (today: string, rows = [purchase]) => check("2026-03", rows, undefined, {}, today);
    expect(at("2026-04-03")).toMatchObject({ summary: expect.stringContaining("1 bill to be paid") }); expect(bills(at("2026-04-03"))).toMatchObject([{ state: "awaiting", amountMinor: 50_000 }]);
    expect(at("2026-04-04")).toMatchObject({ status: "overdue", summary: expect.stringContaining("1 bill overdue") }); expect(billsOf(at("2026-04-04"))[0]).toMatchObject({ label: "Overdue", tone: "late", leftMinor: 50_000 });
  });
  it("say the same from one day to the next while nothing was paid", () => {
    const at = (today: string) => fingerprintOf({ cards: check("2026-03", [purchase], undefined, {}, today) }).replace(/[0-9a-f]{8}-[0-9a-f-]{27}/g, "id");
    expect(at("2026-04-01")).toBe(at("2026-04-02")); expect(at("2026-04-02")).not.toBe(at("2026-04-04"));
  });
  it("have the words of the Credit Cards page for a minimum, which is no missed payment", () => {
    const read = check("2026-03", [purchase, pay("2026-04-01", 2_500)], undefined, {}, "2026-04-05");
    expect(billsOf(read)).toMatchObject([{ label: "Minimum paid", paidMinor: 2_500, leftMinor: 47_500 }]); expect(bills(read)).toEqual([]);
  });
  it("carry over while they are open, and not once they are paid, also when that was late", () => {
    expect(check("2026-04", [purchase], undefined, {}, "2026-05-01")).toMatchObject({ status: "overdue" });
    expect(billsOf(check("2026-04", [purchase], undefined, {}, "2026-05-01"))).toMatchObject([{ dueDate: "2026-04-03", carried: true }, { dueMinor: null }]);
    expect(billsOf(check("2026-04", [purchase, pay("2026-04-08")], undefined, {}, "2026-05-01")).filter((b) => b.dueMinor !== null)).toEqual([]);
  });
  it("say that the payment is not known where a statement is missing, and not that nothing is due", () => {
    // The cycle to 10 April is due on 3 May, and was never entered.
    expect(billsOf(check("2026-04", [purchase, pay("2026-04-02")]))).toMatchObject([{ dueDate: "2026-05-03", label: "Payment status unknown", tone: "look", dueMinor: null, leftMinor: null }]);
    // It closed before May began, so only its bill says that it is missing.
    const later = check("2026-05", [purchase, pay("2026-04-02")], undefined, {}, TODAY, true, { from: "2026-05-01", through: "2026-05-31" });
    expect(later.findings.map((f) => f.key.split(":")[0])).toContain("bill-unentered"); expect(later.summary).toContain("1 bill with unknown payment status");
    // One whose cycle has not ended is not missing.
    expect(billsOf(check("2026-03", [purchase, pay("2026-04-02")], undefined, {}, "2026-04-05")).every((b) => b.dueMinor !== null)).toBe(true);
  });
  it("show a debt once: with the later bill of the month that has taken it over", () => {
    expect(billsOf(check("2026-04", [purchase], [opening, march("2026-04-03"), april], {}, "2026-05-01")).map((b) => b.dueDate)).toEqual(["2026-05-05"]);
    // That one is not in this month yet, so the older one still is.
    const short = check("2026-04", [purchase], [opening, march("2026-04-03"), april], {}, "2026-04-20", true, { from: "2026-04-08", through: "2026-05-01" });
    expect(billsOf(short)).toMatchObject([{ dueDate: "2026-04-03", carried: true }]); expect(bills(short)).toMatchObject([{ state: "overdue" }]);
  });
  it("do not depend on the statements", () => {
    const paid = check("2026-03", [purchase, pay("2026-04-02")]);
    expect(billsOf(paid)[0].tone).toBe("good"); expect(paid).toMatchObject({ status: "review", summary: "1 statement needed" });
  });
});

describe("the statements that account for a month", () => {
  const first = facts("2026-02-10", 0, { periodStart: "2026-01-11", previousBalanceMinor: 0 }), second = facts("2026-03-10", 50_000), third = facts("2026-04-10", 50_000);
  const states = (r: ReturnType<typeof check>) => r.evidence!.cards![0].statements.map((s) => [s.text, s.tone]);
  it("are not complete with the one that closes in the month", () => {
    const open = check("2026-03", [purchase, pay("2026-04-02")], [first, second]);
    expect(open).toMatchObject({ status: "review", summary: "1 statement needed" });
    expect(states(open)).toEqual([[expect.stringMatching(/11 Feb.* to 10 Mar/), "good"], [expect.stringMatching(/11 Mar.* to 10 Apr/), "look"]]);
    expect(check("2026-03", [purchase, pay("2026-04-02")], [first, second, facts("2026-04-10", 0)])).toMatchObject({ status: "passed", findings: [] });
  });
  it("are awaited while a cycle runs, and needed once it is over", () => {
    const at = (today: string) => check("2026-03", [purchase], [first, second], {}, today).evidence!.cards![0].statements.at(-1)!;
    expect(at("2026-04-05")).toMatchObject({ tone: "quiet", detail: expect.stringMatching(/^Awaiting statement, expected on 10 Apr/) });
    expect(at("2026-04-10").tone).toBe("quiet");
    expect(at("2026-04-11")).toMatchObject({ tone: "look", detail: "Statement needed" });
    expect(check("2026-03", [purchase, pay("2026-04-02")], [first, second], {}, "2026-04-05").status).toBe("awaiting");
  });
  it("can be one statement when a cycle ends with the month", () => {
    const whole = [facts("2026-02-28", 0, { periodStart: "2026-02-01", previousBalanceMinor: 0 }), facts("2026-03-31", 50_000, { periodStart: "2026-03-01", dueDate: "2026-04-24" })];
    expect(check("2026-03", [purchase], whole, { closingDay: 31 })).toMatchObject({ status: "passed", evidence: { cards: [{ statements: [{}] }] } });
  });
  it("ask for the cycles of the month only, when nothing was entered for years", () => {
    const old = [facts("2022-07-07", 0, { periodStart: "2022-06-08", previousBalanceMinor: 0 })], read = check("2026-03", [], old, { closingDay: 7 });
    expect(states(read)).toEqual([[expect.stringMatching(/^0?8 Feb 2026 to 0?7 Mar 2026$/), "look"], [expect.stringMatching(/^0?8 Mar 2026 to 0?7 Apr 2026$/), "look"]]);
    expect(read.evidence!.cards![0].note).toMatch(/last statement before this month closed on 0?7 Jul 2022/);
    // Also when a later one is there, and the months between are not.
    expect(states(check("2026-03", [], [...old, facts("2026-04-07", 0, { periodStart: "2026-03-08" })], { closingDay: 7 })).map((s) => s[0])).toEqual([expect.stringMatching(/1 Mar 2026 to 0?7 Mar 2026$/), expect.stringMatching(/8 Mar 2026 to 0?7 Apr 2026$/)]);
  });
  it("go by the days the bank gave, and name the days no statement has", () => {
    const gap = check("2026-03", [purchase], [first, second, facts("2026-04-10", 50_000, { periodStart: "2026-03-16" })]);
    expect(states(gap)[1]).toEqual([expect.stringMatching(/11 Mar.* to 15 Mar/), "look"]);
    // Closed two days early once: the next one is a whole cycle later, not two days.
    expect(states(check("2026-03", [purchase], [first, facts("2026-03-08", 50_000)])).at(-1)![0]).toMatch(/9 Mar.* to 10 Apr/);
  });
  it("begin where the card is followed, and do not claim the days before", () => {
    const later = check("2026-02", [], [facts("2026-03-10", 50_000, { periodStart: "2026-02-15", previousBalanceMinor: 0 })]);
    expect(later.evidence!.cards![0].note).toMatch(/^Followed from 15 Feb/);
    expect(check("2026-01", [], [facts("2026-03-10", 50_000, { periodStart: "2026-02-15" })]).status).toBe("not-applicable");
  });
  it("report one that differs from the bank", () => {
    expect(check("2026-03", [{ ...purchase, amountMinor: -49_000 }], [first, second, third]).findings.some((f) => f.key.startsWith("review:"))).toBe(true);
  });
  it("never pass without the transactions of the card", () => {
    const read = check("2026-03", [purchase], [first, second, third], {}, today, false);
    expect(read.status).toBe("unavailable");
    expect(read.evidence!.cards![0].statements.every((s) => s.tone === "bad")).toBe(true);
  });
});
it("has nothing to say about a budget without cards", () => {
  expect(checkCards({ workspace: { cards: [] }, entries: [], unsupported: 0 } as unknown as CardsRead, spanOf("2026-03", today), { from: "2026-03-08", through: "2026-04-07" })).toMatchObject({ status: "not-applicable", notSetUp: true });
});

it("does not pass a month for the opening statement alone", () => {
  expect(check("2026-02", [], [facts("2026-02-28", 0, { periodStart: "2026-02-01", previousBalanceMinor: 0 })], { closingDay: 28 })).toMatchObject({ status: "not-applicable", findings: [] });
});
it("says that a bill could not be checked, also where no statement accounts for the month", () => {
  const unread = (month: string) => check(month, [], [facts("2026-04-02", 50_000, { periodStart: "2026-04-01", dueDate: "2026-04-05" })], { openedDate: "2026-04-01" }, TODAY, false);
  expect(unread("2026-03")).toMatchObject({ status: "unavailable", findings: [{ key: expect.stringMatching(/^bill-unknown:/), unknown: true }] }); expect(billsOf(unread("2026-03"))).toMatchObject([{ dueDate: "2026-04-05", leftMinor: null, label: "Payment history incomplete", tone: "bad" }]);
  // Where the card itself is said to be unread, it is not said once more for each bill.
  const april = unread("2026-04").findings.map((f) => f.key.split(":")[0]); expect(april).toContain("unread"); expect(april).not.toContain("bill-unknown");
});

describe("a cycle that was not entered", () => {
  it("is asked about when its bill falls due as late as a card allows", () => {
    // Closed on 10 March and due 90 days later, on 8 June. The statements after it account for the month.
    const entered = ["2026-02-10", "2026-04-10", "2026-05-10", "2026-06-10", "2026-07-10"].map((d) => facts(d, 0, { dueDate: "2026-09-30" }));
    const read = check("2026-06", [], entered, { dueRule: { kind: "days-after-close", value: 90 } }, "2026-07-20", true, { from: "2026-06-08", through: "2026-07-07" });
    expect(billsOf(read)).toContainEqual(expect.objectContaining({ key: "unknown:2026-03-10", dueDate: "2026-06-08", label: "Payment status unknown" }));
  });
  it("is asked about when it is the first one the card is followed from", () => {
    const read = check("2026-04", [], [], { firstTrackedStatementDate: "2026-04-10" }, "2026-06-01", true, { from: "2026-04-08", through: "2026-05-07" });
    expect(billsOf(read).map((b) => b.key)).toContain("unknown:2026-04-10");
  });
});
