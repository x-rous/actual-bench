import { loanRows, summarizeLoanEvents } from "./loanSummaryEvents";

const event = (date: string, before: number, after: number, eventType = "repayment") => ({ date, eventType, balanceBeforeMinor: before, balanceAfterMinor: after, cashMovementMinor: before > after ? after - before : 0, interestMinor: 0, principalMovementMinor: after - before, feesMinor: 0 }) as never;
const run = (events: never[]) => summarizeLoanEvents(events, { today: "2026-06-15", forecastFrom: "2026-01-01", paidOffOn: null, startingPrincipalMinor: 100_000 });

describe("a loan's payoff date", () => {
  it("is the date the balance reached zero, when it stays there", () => {
    expect(run([event("2026-01-01", 100_000, 50_000), event("2026-07-01", 50_000, 0, "final-payment")]).payoffDate).toBe("2026-07-01");
  });

  it("is the last time the balance reached zero, not the first", () => {
    const events = [event("2026-01-01", 100_000, 0, "final-payment"), event("2026-02-01", 0, 80_000, "draw"), event("2026-09-01", 80_000, 0, "final-payment")];
    expect(run(events).payoffDate).toBe("2026-09-01");
  });

  it("is none when the loan is drawn on again after reaching zero and is still owed", () => {
    const events = [event("2026-01-01", 100_000, 0, "final-payment"), event("2026-02-01", 0, 80_000, "draw")];
    expect(run(events).payoffDate).toBeNull();
  });
});

describe("the lines of a loan", () => {
  it("keep an assumed payment of what is overdue as still to come, and nothing planned after the payoff", () => {
    const paid = { ...(event("2026-05-01", 100_000, 90_000) as object), principalMovementMinor: -10_000, interestMinor: 500, cashMovementMinor: -10_500, feesMinor: 0 };
    const assumed = { ...paid, date: "2026-06-15", diagnostics: { overdueCollection: true } }, later = { ...paid, date: "2026-07-01" }, marker = { ...paid, cashMovementMinor: 0, principalMovementMinor: 0, interestMinor: 0 };
    const rows = (paidOffOn: string | null) => loanRows([paid, marker, assumed, later] as never, { today: "2026-06-15", paidOffOn }).map((r) => [r.date, r.paidMinor, r.principalMinor, r.ahead]);
    expect(rows(null)).toEqual([["2026-05-01", 10_500, 10_000, false], ["2026-06-15", 10_500, 10_000, true], ["2026-07-01", 10_500, 10_000, true]]);
    expect(rows("2026-05-01")).toHaveLength(1);
  });
});

describe("a paid-off loan's past figures", () => {
  it("count only what has happened by today, never an event scheduled after it", () => {
    const events = [event("2026-01-01", 100_000, 50_000), event("2026-05-01", 50_000, 0, "final-payment"), event("2026-08-01", 0, 0, "repayment")];
    const summary = summarizeLoanEvents(events, { today: "2026-06-15", forecastFrom: "2026-01-01", paidOffOn: "2026-05-01", startingPrincipalMinor: 100_000 });
    expect(summary.paymentsMade).toBe(2);
  });
});

describe("a tracked loan with overdue installments", () => {
  const collection = (date: string, before: number, after: number) => ({ ...(event(date, before, after) as object), diagnostics: { overdueCollection: true } }) as never;
  const summarize = (events: never[], overdueCount: number) => summarizeLoanEvents(events, { today: "2026-06-15", forecastFrom: "2026-06-01", paidOffOn: null, startingPrincipalMinor: 100_000, overdueCount });

  it("counts the overdue installments left, not the assumed payment that collects them", () => {
    // One assumed payment collects two overdue installments with the next one; one more installment follows.
    const events = [event("2026-05-01", 100_000, 90_000), collection("2026-07-01", 90_000, 70_000), event("2026-07-01", 70_000, 60_000), event("2026-08-01", 60_000, 50_000)];
    const summary = summarize(events, 2);
    expect(summary.totalPayments - summary.paymentsMade).toBe(4);
    expect(summary.next).toEqual({ date: "2026-07-01", amountMinor: 30_000 });
  });

  it("shows today's balance before an assumed payment dated today, even when a later event that day reflects it", () => {
    const events = [event("2026-05-01", 100_000, 90_000), collection("2026-06-15", 90_000, 80_000), event("2026-06-15", 80_000, 70_000)];
    expect(summarize(events, 1).calculatedBalanceMinor).toBe(80_000);
    expect(summarize(events.slice(0, 2), 1).calculatedBalanceMinor).toBe(90_000);
  });
});
