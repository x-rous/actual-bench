import { deriveCardView } from "@/features/credit-cards/lib/derive/cardView";
import type { ActivityRow } from "@/features/credit-cards/lib/activity";
import { BANK_ACCOUNT, facts, row, setup, snapshot, transfer } from "@/features/credit-cards/lib/fixtures/testKit";
import { checkCards } from "./checks";
import { spanOf, type CardsRead } from "./reads";

const TODAY = "2026-06-01", today = TODAY;
/** Bills closing on 10 February and 10 March, the second due on 3 April. */
function check(month: string, rows: ActivityRow[], statements = [facts("2026-02-10", 0, { periodStart: "2026-01-11", previousBalanceMinor: 0 }), facts("2026-03-10", 50_000, { minimumDueMinor: 2_500 })], input: Parameters<typeof setup>[0] = {}, today = TODAY, readable = true) {
  const context = setup(input, statements), source = readable ? snapshot(rows) : undefined, card = context.card(), workspace = context.workspace();
  const view = deriveCardView({ card, workspace, snapshot: source, rawSignedBalanceMinor: rows.reduce((s, r) => s + r.amountMinor, 0), today });
  return checkCards({ workspace, entries: [{ card, name: "Visa", today, snapshot: source, view }], unsupported: 0 } as unknown as CardsRead, spanOf(month, today));
}
const purchase = row({ id: "laptop", date: "2026-03-01", amount: -50_000, categoryId: "shopping" });
const bills = (r: ReturnType<typeof check>) => r.findings.filter((f) => f.key.startsWith("bill:"));

it("does not call a bill late in the month before it is due", () => {
  expect(bills(check("2026-03", [purchase]))).toEqual([]);
});
it("reports what was left to pay at the end of the month it was due in, and nothing once it was paid", () => {
  const pay = (day: string) => transfer("pay", day, 50_000, BANK_ACCOUNT).card;
  expect(bills(check("2026-04", [purchase]))).toMatchObject([{ text: "Visa", amountMinor: 50_000 }]);
  expect(bills(check("2026-04", [purchase, pay("2026-04-02")]))).toEqual([]);
  // Paid in May, and so still open at the end of April.
  expect(bills(check("2026-04", [purchase, pay("2026-05-05")]))).toHaveLength(1);
});
it("says when an open bill was paid after the month, without calling it paid in time", () => {
  const due = [facts("2026-02-10", 0, { periodStart: "2026-01-11", previousBalanceMinor: 0 }), facts("2026-03-10", 50_000, { minimumDueMinor: 2_500, dueDate: "2026-03-28" })];
  expect(bills(check("2026-03", [purchase, transfer("pay", "2026-04-02", 50_000, BANK_ACCOUNT).card], due))[0].detail).toMatch(/left to pay on 31 Mar.*Paid since, on 02 Apr/);
});
it("keeps statements and payments apart", () => {
  const [card] = check("2026-04", [purchase]).cards!;
  expect(card.payments).toMatchObject([{ text: expect.stringContaining("3 Apr"), tone: "look", amountMinor: 50_000 }]);
  expect(card.statements.every((s) => s.tone !== "good" || !s.detail.includes("pay"))).toBe(true);
});

describe("the statements that account for a month", () => {
  const first = facts("2026-02-10", 0, { periodStart: "2026-01-11", previousBalanceMinor: 0 }), second = facts("2026-03-10", 50_000), third = facts("2026-04-10", 50_000);
  const states = (r: ReturnType<typeof check>) => r.cards![0].statements.map((s) => [s.text, s.tone]);
  it("are not complete with the one that closes in the month", () => {
    const open = check("2026-03", [purchase], [first, second]);
    expect(open).toMatchObject({ status: "review", summary: "1 statement needed" });
    expect(states(open)).toEqual([[expect.stringMatching(/11 Feb.* to 10 Mar/), "good"], [expect.stringMatching(/11 Mar.* to 10 Apr/), "look"]]);
    expect(check("2026-03", [purchase], [first, second, third])).toMatchObject({ status: "passed", findings: [] });
  });
  it("are awaited while a cycle runs, and needed once it is over", () => {
    const at = (today: string) => check("2026-03", [purchase], [first, second], {}, today).cards![0].statements.at(-1)!;
    expect(at("2026-04-05")).toMatchObject({ tone: "quiet", detail: expect.stringMatching(/^Awaiting statement, expected on 10 Apr/) });
    expect(at("2026-04-10").tone).toBe("quiet");
    expect(at("2026-04-11")).toMatchObject({ tone: "look", detail: "Statement needed" });
    expect(check("2026-03", [purchase], [first, second], {}, "2026-04-05").status).toBe("review");
  });
  it("can be one statement when a cycle ends with the month", () => {
    const whole = [facts("2026-02-28", 0, { periodStart: "2026-02-01", previousBalanceMinor: 0 }), facts("2026-03-31", 50_000, { periodStart: "2026-03-01" })];
    expect(check("2026-03", [purchase], whole, { closingDay: 31 })).toMatchObject({ status: "passed", cards: [{ statements: [{}] }] });
  });
  it("go by the days the bank gave, and name the days no statement has", () => {
    const gap = check("2026-03", [purchase], [first, second, facts("2026-04-10", 50_000, { periodStart: "2026-03-16" })]);
    expect(states(gap)[1]).toEqual([expect.stringMatching(/11 Mar.* to 15 Mar/), "look"]);
    // Closed two days early once: the next one is a whole cycle later, not two days.
    expect(states(check("2026-03", [purchase], [first, facts("2026-03-08", 50_000)])).at(-1)![0]).toMatch(/9 Mar.* to 10 Apr/);
  });
  it("begin where the card is followed, and do not claim the days before", () => {
    const later = check("2026-02", [], [facts("2026-03-10", 50_000, { periodStart: "2026-02-15", previousBalanceMinor: 0 })]);
    expect(later.cards![0].note).toMatch(/^Followed from 15 Feb/);
    expect(check("2026-01", [], [facts("2026-03-10", 50_000, { periodStart: "2026-02-15" })]).status).toBe("not-applicable");
  });
  it("report one that differs from the bank", () => {
    expect(check("2026-03", [{ ...purchase, amountMinor: -49_000 }], [first, second, third]).findings.some((f) => f.key.startsWith("review:"))).toBe(true);
  });
  it("never pass without the transactions of the card", () => {
    const read = check("2026-03", [purchase], [first, second, third], {}, today, false);
    expect(read.status).toBe("unavailable");
    expect(read.cards![0].statements.every((s) => s.tone === "bad")).toBe(true);
  });
});
it("has nothing to say about a budget without cards", () => {
  expect(checkCards({ workspace: { cards: [] }, entries: [], unsupported: 0 } as unknown as CardsRead, spanOf("2026-03", today)).status).toBe("not-applicable");
});

it("reports a bill that was due on the last day of the month and not paid", () => {
  const due = (dueDate: string) => [facts("2026-02-10", 0, { periodStart: "2026-01-11", previousBalanceMinor: 0 }), facts("2026-03-10", 50_000, { minimumDueMinor: 2_500, dueDate })];
  expect(bills(check("2026-03", [purchase], due("2026-03-31")))).toHaveLength(1);
  expect(bills(check("2026-03", [purchase, transfer("pay", "2026-03-31", 50_000, BANK_ACCOUNT).card], due("2026-03-31")))).toEqual([]);
  // Not over yet: it can still be paid today.
  expect(bills(check("2026-03", [purchase], due("2026-03-31"), {}, "2026-03-31"))).toEqual([]);
});
it("does not pass a month for the opening statement alone", () => {
  expect(check("2026-02", [], [facts("2026-02-28", 0, { periodStart: "2026-02-01", previousBalanceMinor: 0 })], { closingDay: 28 })).toMatchObject({ status: "not-applicable", findings: [] });
});
