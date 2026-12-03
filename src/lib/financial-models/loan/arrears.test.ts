import type { Anchor, LoanModelSnapshot } from "./model";
import { simulate } from "./projection";
import { simulateDailyV9 } from "./daily-engine";
import { arrearsState, arrearsWithinBalance, splitCollection, validateArrears } from "./arrears";
import type { CalculationProfile } from "./profile";

/**
 * Overdue instalments at a tracked restart (loan-daily@10, loan-periodic@4): held beside the unchanged schedule,
 * collected interest first, with no interest on the overdue interest and interest still running on the overdue principal.
 */

/** Daily simple interest charged with each repayment, level payment (the simulator's default loan). */
const PROFILE: CalculationProfile = {
  amortization: "level-payment", rateQuote: "nominal-simple-periodic", dayCount: "actual-365-fixed", accrual: "daily-simple", chargeFrequency: "at-repayment",
  chargeDay: null, capitalization: "at-charge", repaymentFrequency: "monthly", repaymentDerivation: "annuity-at-payment-frequency", recast: "on-rate-change",
  rateEffectiveTiming: "on-accrual-effective-date", repaymentEffectiveTiming: "transaction-date",
  rounding: { paymentRounding: "half-up", interestPostingRounding: "half-up", intermediateScale: { mode: "full" }, intermediateRounding: "half-even", balancePrecision: "round-each-posting" },
  eventOrder: { timing: "end-of-day" }, finalPayment: "true-up-to-zero", shortMonth: "clamp-to-last-calendar-day", negativeAmortizationAllowed: false,
  interestOnlyRepayment: "charged-interest-outstanding", presetId: null,
};

/** SIB-style mortgage: 1,500,000 at 4.49%, Actual/360, daily simple interest charged with each repayment, 300 monthly instalments. */
function daily(over: Partial<LoanModelSnapshot["profile"]> = {}): LoanModelSnapshot {
  return {
    debtId: "d", revision: 1, currency: { code: "AED", minorDigits: 2 }, behaviorClass: "term-loan", lenderPattern: "embedded-interest",
    terms: { openingDate: "2026-07-03", openingPrincipalMinor: 1_500_000_00, maturityDate: null, contractualTermMonths: 300, amortizationTermMonths: 300, contractualPaymentMinor: null, creditLimitMinor: null, firstPaymentDate: "2026-07-27", firstInterestChargeDate: null },
    profile: { ...PROFILE, dayCount: "actual-360", ...over },
    rates: [{ accrualEffectiveFrom: "2026-07-03", annualRateDecimal: "0.0449" }],
    phases: [], offsets: [], components: [], paymentRecasts: [], assumptions: [], revolving: null,
  } as unknown as LoanModelSnapshot;
}

/** After instalment 4 (27 Oct) the loan owes 1,488,111.93; instalment 5 (27 Nov, 8,378.91) was not paid. */
const restart = (arrears: Anchor["arrears"]): Anchor => ({ date: "2026-11-27", principalMinor: 1_488_111_93, accruedInterestMinor: 0, scheduledPaymentMinor: 8_378_91, arrears, source: "tracked" });
const missed = (collect: { date: string; amountMinor: number }[]) => ({ interestMinor: 5_753_62, principalMinor: 2_625_29, sinceDate: "2026-11-27", instalments: 1, collect });

const payments = (r: ReturnType<typeof simulate>) => {
  if (!r.ok) throw new Error(r.blocked.map((b) => `${b.code}: ${b.message}`).join("; "));
  return r.events.filter((e) => e.type === "repayment" || e.type === "final-payment");
};

describe("overdue instalments at the anchor", () => {
  it("changes nothing for a loan with no arrears, apart from the version", () => {
    const req = { model: daily(), anchor: restart(null), events: [], to: "2027-12-31" };
    const now = simulate(req);
    const before = simulateDailyV9(req);
    if (!now.ok || !before.ok) throw new Error("blocked");
    expect(now.versions.engine).toBe("loan-daily@10");
    expect(now.events).toEqual(before.events);
    expect(now.closing).toEqual(before.closing);
  });

  it("collects the overdue instalment with the next one: its own split, then the next instalment's month of interest", () => {
    const [catchUp, next] = payments(simulate({ model: daily(), anchor: restart(missed([{ date: "2026-12-27", amountMinor: 8_378_91 }])), events: [], to: "2027-02-01" }));
    expect(catchUp).toMatchObject({ date: "2026-12-27", certainty: "assumed", interestMinor: 5_753_62, principalMovementMinor: -2_625_29, cashMovementMinor: -8_378_91 });
    expect(catchUp.diagnostics).toMatchObject({ overdueCollection: true, overdueSince: "2026-11-27", overdueLeftMinor: 0 });
    // 30 days on 1,488,111.93: the overdue principal kept earning interest until it was paid.
    expect(next).toMatchObject({ date: "2026-12-27", certainty: "scheduled", interestMinor: 5_568_02, principalMovementMinor: -2_810_89 });
    expect(next.balanceAfterMinor).toBe(1_482_675_75);
  });

  it("no longer blocks the next instalment with a false negative-amortization error", () => {
    // Without arrears the same restart owes 61 days of interest with one instalment, which the contract forbids.
    const blocked = simulate({ model: daily(), anchor: { ...restart(null), accruedInterestMinor: 5_753_62 }, events: [], to: "2027-02-01" });
    expect(blocked.ok).toBe(false);
    if (!blocked.ok) expect(blocked.blocked[0].code).toBe("negative-amortization");
    expect(payments(simulate({ model: daily(), anchor: restart(missed([{ date: "2026-12-27", amountMinor: 8_378_91 }])), events: [], to: "2027-02-01" }))).toHaveLength(3);
  });

  it("collects right away: the next instalment then pays slightly more interest for the days the principal was late", () => {
    const [catchUp, next] = payments(simulate({ model: daily(), anchor: restart(missed([{ date: "2026-11-30", amountMinor: 8_378_91 }])), events: [], to: "2027-01-01" }));
    expect(catchUp).toMatchObject({ date: "2026-11-30", interestMinor: 5_753_62, principalMovementMinor: -2_625_29 });
    // 3 days on 1,488,111.93 and 27 days on 1,485,486.64.
    expect(next.date).toBe("2026-12-27");
    expect(next.interestMinor).toBe(5_559_18);
  });

  it("collects several overdue instalments oldest first, interest before principal", () => {
    const arrears = { interestMinor: 11_321_64, principalMinor: 5_436_18, sinceDate: "2026-11-27", instalments: 2, collect: [{ date: "2027-01-10", amountMinor: 8_000_00 }, { date: "2027-01-27", amountMinor: 8_757_82 }] };
    const rows = payments(simulate({ model: daily(), anchor: { ...restart(arrears), date: "2026-12-27", principalMinor: 1_488_111_93 }, events: [], to: "2027-02-01" }));
    const collections = rows.filter((e) => e.diagnostics.overdueCollection === true);
    expect(collections.map((e) => [e.interestMinor, Math.abs(e.principalMovementMinor)])).toEqual([[8_000_00, 0], [3_321_64, 5_436_18]]);
    expect(collections.at(-1)!.diagnostics.overdueLeftMinor).toBe(0);
  });

  it("is refused by loan-daily@9 and validated before simulating", () => {
    const old = simulateDailyV9({ model: daily(), anchor: restart(missed([{ date: "2026-12-27", amountMinor: 8_378_91 }])), events: [], to: "2027-02-01" });
    expect(old.ok).toBe(false);
    if (!old.ok) expect(old.blocked[0]).toMatchObject({ code: "unsupported-profile" });
    const tooMuch = simulate({ model: daily(), anchor: restart(missed([{ date: "2026-12-27", amountMinor: 9_000_00 }])), events: [], to: "2027-02-01" });
    expect(tooMuch.ok).toBe(false);
    if (!tooMuch.ok) expect(tooMuch.blocked[0].message).toMatch(/more than is overdue/);
  });

  it("ignores a collection on or before the anchor when checking the total", () => {
    const r = simulate({ model: daily(), anchor: restart(missed([{ date: "2026-11-27", amountMinor: 8_378_91 }, { date: "2026-12-27", amountMinor: 8_378_91 }])), events: [], to: "2027-02-01" });
    expect(payments(r).filter((e) => e.diagnostics.overdueCollection === true)).toHaveLength(1);
  });

  it("still collects the overdue interest after an extra repayment pays the loan off", () => {
    // Paid off on 10 Dec (the overdue principal is in the balance); the overdue interest is still owed on 27 Dec.
    const payoff = { kind: "extra-repayment" as const, date: "2026-12-10", amountMinor: 1_488_111_93, certainty: "observed" as const, ref: { source: "actual" as const, id: "x" } };
    const daily10 = simulate({ model: daily(), anchor: restart(missed([{ date: "2026-12-27", amountMinor: 8_378_91 }])), events: [payoff], to: "2027-02-01" });
    if (!daily10.ok) throw new Error("blocked");
    const collected = daily10.events.find((e) => e.diagnostics.overdueCollection === true);
    expect(collected).toMatchObject({ date: "2026-12-27", interestMinor: 5_753_62, principalMovementMinor: 0 });

    const model = daily({ accrual: "per-period", dayCount: "actual-365-fixed", rateEffectiveTiming: "from-next-charge-period", recast: "never" });
    const arrears = { interestMinor: 5_568_02, principalMinor: 2_810_89, sinceDate: "2026-11-27", instalments: 1, collect: [{ date: "2027-01-27", amountMinor: 8_378_91 }] };
    // An extra repayment on the 27 Dec due date that clears what that instalment leaves.
    const plain = simulate({ model, anchor: restart(arrears), events: [], to: "2027-01-01" });
    if (!plain.ok) throw new Error("blocked");
    const left = plain.events.find((e) => e.date === "2026-12-27" && e.type === "repayment" && e.certainty === "scheduled")!.balanceAfterMinor;
    const onDue = { ...payoff, date: "2026-12-27", amountMinor: left };
    const periodic = simulate({ model, anchor: restart(arrears), events: [onDue], to: "2027-03-01" });
    if (!periodic.ok) throw new Error(periodic.blocked.map((b) => b.message).join("; "));
    const last = periodic.events.filter((e) => e.diagnostics.overdueCollection === true).at(-1);
    // Paid off on 27 Dec: the overdue principal went with the payoff; only the overdue interest is left to collect.
    expect(periodic.closing.paidOff).toBe(true);
    expect(last).toMatchObject({ date: "2027-01-27", interestMinor: 5_568_02, principalMovementMinor: 0, balanceAfterMinor: 0 });
  });

  it("is not paid off while overdue interest is still to collect", () => {
    // Paid off on the 27 Dec due date, right after that day's interest is charged; the overdue interest is due 27 Jan.
    const anchor = restart(missed([{ date: "2027-01-27", amountMinor: 8_378_91 }]));
    const plain = simulate({ model: daily(), anchor, events: [], to: "2026-12-28" });
    if (!plain.ok) throw new Error("blocked");
    const left = plain.events.find((e) => e.date === "2026-12-27" && e.certainty === "scheduled")!.balanceAfterMinor;
    const payoff = { kind: "extra-repayment" as const, date: "2026-12-27", amountMinor: left, certainty: "observed" as const, ref: { source: "actual" as const, id: "x" } };
    const before = simulate({ model: daily(), anchor, events: [payoff], to: "2027-01-10" });
    if (!before.ok) throw new Error("blocked");
    expect(before.closing).toMatchObject({ principalMinor: 0, paidOff: false });
    const after = simulate({ model: daily(), anchor, events: [payoff], to: "2027-02-01" });
    if (!after.ok) throw new Error("blocked");
    expect(after.closing.paidOff).toBe(true);
  });

  it("per-period loans: a collection that clears a zero-rate loan between due dates pays it off", () => {
    const model = { ...daily({ accrual: "per-period", dayCount: "actual-365-fixed", rateEffectiveTiming: "from-next-charge-period", recast: "never" }), rates: [{ accrualEffectiveFrom: "2026-07-03", annualRateDecimal: "0" }] } as LoanModelSnapshot;
    const anchor = { date: "2026-11-27", principalMinor: 1_000_00, accruedInterestMinor: 0, scheduledPaymentMinor: 100_00, source: "tracked" as const, arrears: { interestMinor: 0, principalMinor: 1_000_00, sinceDate: "2026-11-27", instalments: 1, collect: [{ date: "2026-12-10", amountMinor: 1_000_00 }] } };
    const r = simulate({ model, anchor, events: [], to: "2026-12-11" });
    if (!r.ok) throw new Error(r.blocked.map((b) => b.message).join("; "));
    expect(r.closing).toMatchObject({ principalMinor: 0, paidOff: true });
    // With interest, the period the collection falls in still owes its interest on the next due date.
    const withRate = simulate({ model: daily({ accrual: "per-period", dayCount: "actual-365-fixed", rateEffectiveTiming: "from-next-charge-period", recast: "never" }), anchor, events: [], to: "2026-12-11" });
    if (!withRate.ok) throw new Error("blocked");
    expect(withRate.closing).toMatchObject({ principalMinor: 0, paidOff: false });
  });

  it("a missed final instalment is collected in full when assumed paid, then its days-late interest", () => {
    // Six instalments, the last due 27 Dec 2026 and not paid; with no next instalment it is assumed paid now (5 Jan).
    const short = { ...daily(), terms: { ...daily().terms, contractualTermMonths: 6, amortizationTermMonths: 6 } } as LoanModelSnapshot;
    const anchor = { date: "2026-12-27", principalMinor: 250_000_00, accruedInterestMinor: 0, scheduledPaymentMinor: 251_000_00, source: "tracked" as const,
      arrears: { interestMinor: 950_00, principalMinor: 250_000_00, sinceDate: "2026-12-27", instalments: 1, collect: [{ date: "2027-01-05", amountMinor: 250_950_00 }] } };
    const r = simulate({ model: short, anchor, events: [], to: "2027-02-01" });
    if (!r.ok) throw new Error(r.blocked.map((b) => b.message).join("; "));
    const paid = payments(r);
    expect(paid[0]).toMatchObject({ date: "2027-01-05", certainty: "assumed", interestMinor: 950_00, principalMovementMinor: -250_000_00, balanceAfterMinor: 0 });
    // The 9 days of interest on the late principal are charged on the next monthly date, and the loan is then paid off.
    expect(paid[1]).toMatchObject({ date: "2027-01-27", type: "final-payment", principalMovementMinor: 0 });
    expect(paid[1].interestMinor).toBeGreaterThan(0);
    expect(r.closing).toMatchObject({ principalMinor: 0, paidOff: true });
  });

  it("per-period loans pay collections and extra repayments in date order", () => {
    const model = daily({ accrual: "per-period", dayCount: "actual-365-fixed", rateEffectiveTiming: "from-next-charge-period", recast: "never" });
    const arrears = { interestMinor: 5_568_02, principalMinor: 2_810_89, sinceDate: "2026-11-27", instalments: 1, collect: [{ date: "2026-12-20", amountMinor: 8_378_91 }] };
    // An extra repayment on 10 Dec leaves less than the collection on 20 Dec: paid first, it must not be refused.
    const extra = { kind: "extra-repayment" as const, date: "2026-12-10", amountMinor: 1_488_111_93 - 1_000_00, certainty: "observed" as const, ref: { source: "actual" as const, id: "x" } };
    const r = simulate({ model, anchor: restart(arrears), events: [extra], to: "2027-01-01" });
    if (!r.ok) throw new Error(r.blocked.map((b) => b.message).join("; "));
    const moves = r.events.filter((e) => e.date <= "2026-12-20" && e.cashMovementMinor < 0).map((e) => [e.date, e.diagnostics.overdueCollection === true]);
    expect(moves).toEqual([["2026-12-10", false], ["2026-12-20", true]]);
  });

  it("per-period loans: the overdue instalment is collected before the next one, whose interest runs on the unpaid principal", () => {
    const model = daily({ accrual: "per-period", dayCount: "actual-365-fixed", rateEffectiveTiming: "from-next-charge-period", recast: "never" });
    const base = { model, events: [], to: "2027-02-01" };
    const noArrears = payments(simulate({ ...base, anchor: restart(null) }));
    const withArrears = payments(simulate({ ...base, anchor: restart({ interestMinor: 5_568_02, principalMinor: 2_810_89, sinceDate: "2026-11-27", instalments: 1, collect: [{ date: "2026-12-27", amountMinor: 8_378_91 }] }) }));
    const [catchUp, next] = withArrears;
    expect(catchUp).toMatchObject({ date: "2026-12-27", certainty: "assumed", interestMinor: 5_568_02, principalMovementMinor: -2_810_89 });
    // The next instalment's own period interest is unchanged (it runs on the balance at the start of its period).
    expect(next.interestMinor).toBe(noArrears[0].interestMinor);
    expect(next.balanceAfterMinor).toBe(noArrears[0].balanceAfterMinor - 2_810_89);
  });
});

describe("a draw after a collection clears the loan", () => {
  const ref = { source: "actual" as const, id: "x" };
  const draw = (date: string) => ({ kind: "draw" as const, date, amountMinor: 600_00, certainty: "observed" as const, ref });
  const zero = (over: Partial<LoanModelSnapshot["profile"]> = {}) => ({ ...daily(over), rates: [{ accrualEffectiveFrom: "2026-07-03", annualRateDecimal: "0" }] }) as LoanModelSnapshot;
  const anchor = (collectOn: string): Anchor => ({ date: "2026-11-27", principalMinor: 1_000_00, accruedInterestMinor: 0, scheduledPaymentMinor: 100_00, source: "tracked",
    arrears: { interestMinor: 0, principalMinor: 1_000_00, sinceDate: "2026-11-27", instalments: 1, collect: [{ date: collectOn, amountMinor: 1_000_00 }] } });

  it("daily loans: reopens it, and the scheduled repayments resume", () => {
    const r = simulate({ model: zero(), anchor: anchor("2026-12-10"), events: [draw("2026-12-11")], to: "2027-01-28" });
    if (!r.ok) throw new Error(r.blocked.map((b) => b.message).join("; "));
    expect(payments(r).filter((e) => e.certainty === "scheduled").map((e) => [e.date, e.balanceAfterMinor])).toEqual([["2026-12-27", 500_00], ["2027-01-27", 400_00]]);
    expect(r.closing).toMatchObject({ principalMinor: 400_00, paidOff: false });
  });

  it("per-period loans: a draw on the collection's due date stays owed; without it the loan is paid off", () => {
    const model = zero({ accrual: "per-period", dayCount: "actual-365-fixed", rateEffectiveTiming: "from-next-charge-period", recast: "never" });
    const withDraw = simulate({ model, anchor: anchor("2026-12-27"), events: [draw("2026-12-27")], to: "2026-12-28" });
    if (!withDraw.ok) throw new Error(withDraw.blocked.map((b) => b.message).join("; "));
    expect(withDraw.events.find((e) => e.type === "draw")).toMatchObject({ date: "2026-12-27", balanceAfterMinor: 600_00 });
    expect(withDraw.closing).toMatchObject({ principalMinor: 600_00, paidOff: false });
    const plain = simulate({ model, anchor: anchor("2026-12-27"), events: [], to: "2026-12-28" });
    if (!plain.ok) throw new Error("blocked");
    expect(plain.closing).toMatchObject({ principalMinor: 0, paidOff: true });
  });

  it("per-period loans: an upward balance correction on the collection's due date stays owed too", () => {
    const model = zero({ accrual: "per-period", dayCount: "actual-365-fixed", rateEffectiveTiming: "from-next-charge-period", recast: "never" });
    const r = simulate({ model, anchor: { ...anchor("2026-12-27"), corrections: [{ date: "2026-12-27", deltaMinor: 600_00 }] }, events: [], to: "2026-12-28" });
    if (!r.ok) throw new Error(r.blocked.map((b) => b.message).join("; "));
    expect(r.events.find((e) => e.diagnostics?.balanceCorrection)).toMatchObject({ date: "2026-12-27", balanceAfterMinor: 600_00 });
    expect(r.closing).toMatchObject({ principalMinor: 600_00, paidOff: false });
  });
});

describe("overdue cash fees", () => {
  it("are paid after the overdue interest and before the principal, and never touch the balance", () => {
    const state = arrearsState({ interestMinor: 100_00, feesMinor: 50_00, principalMinor: 900_00, sinceDate: "2026-11-27", instalments: 1, collect: [] });
    const first = splitCollection(state, 120_00, 10_000_00);
    expect(first).toMatchObject({ interestMinor: 100_00, feesMinor: 20_00, principalMinor: 0, left: { interestMinor: 0, feesMinor: 30_00, principalMinor: 900_00 } });
    expect(splitCollection(first.left, 930_00, 10_000_00)).toMatchObject({ interestMinor: 0, feesMinor: 30_00, principalMinor: 900_00 });
  });

  it("count towards what may be collected", () => {
    const arrears = { interestMinor: 100_00, feesMinor: 50_00, principalMinor: 900_00, sinceDate: "2026-11-27", instalments: 1, collect: [{ date: "2026-12-27", amountMinor: 1_050_00 }] };
    expect(validateArrears(arrears, { date: "2026-11-27", principalMinor: 10_000_00 })).toBeNull();
    expect(validateArrears({ ...arrears, feesMinor: 0 }, { date: "2026-11-27", principalMinor: 10_000_00 })).not.toBeNull();
  });
});

describe("overdue principal already paid by an extra repayment", () => {
  it("is not left overdue once the balance no longer holds it", () => {
    // 100 overdue principal; an extra repayment of 60 left a balance of 40: the catch-up pays 40 and nothing stays overdue.
    const split = splitCollection(arrearsState({ interestMinor: 0, principalMinor: 100_00, sinceDate: "2026-11-27", instalments: 1, collect: [] }), 100_00, 40_00);
    expect(split).toMatchObject({ principalMinor: 40_00, left: { interestMinor: 0, feesMinor: 0, principalMinor: 0 } });
  });

  it("is never collected beyond what is still overdue, so a later draw is not paid as overdue", () => {
    // 30 still overdue and a balance of 90 after a draw: a collection of 90 pays only the 30.
    const split = splitCollection({ interestMinor: 0, feesMinor: 0, principalMinor: 30_00 }, 90_00, 90_00);
    expect(split).toMatchObject({ principalMinor: 30_00, left: { principalMinor: 0 } });
    expect(arrearsWithinBalance({ interestMinor: 5_00, feesMinor: 0, principalMinor: 100_00 }, 40_00)).toEqual({ interestMinor: 5_00, feesMinor: 0, principalMinor: 40_00 });
  });

  it("stays paid when a draw raises the balance before the collection", () => {
    // Zero rate: 1,000 owed, 100 of it overdue. An extra repayment of 960 leaves 40 (so 40 overdue); a draw of 60 then
    // brings the balance back to 100. The collection pays the 40 still overdue and leaves the drawn 60 owed.
    const model = { ...daily(), rates: [{ accrualEffectiveFrom: "2026-07-03", annualRateDecimal: "0" }] } as LoanModelSnapshot;
    const anchor: Anchor = { date: "2026-11-27", principalMinor: 1_000_00, accruedInterestMinor: 0, scheduledPaymentMinor: 100_00, source: "tracked",
      arrears: { interestMinor: 0, principalMinor: 100_00, sinceDate: "2026-11-27", instalments: 1, collect: [{ date: "2026-12-20", amountMinor: 100_00 }] } };
    const ref = { source: "actual" as const, id: "x" };
    const events = [
      { kind: "extra-repayment" as const, date: "2026-12-05", amountMinor: 960_00, certainty: "observed" as const, ref },
      { kind: "draw" as const, date: "2026-12-10", amountMinor: 60_00, certainty: "observed" as const, ref },
    ];
    const r = simulate({ model, anchor, events, to: "2026-12-21" });
    if (!r.ok) throw new Error(r.blocked.map((b) => `${b.code}: ${b.message}`).join("; "));
    expect(r.events.find((e) => e.diagnostics.overdueCollection === true)).toMatchObject({ date: "2026-12-20", principalMovementMinor: -40_00, balanceAfterMinor: 60_00 });
  });
});

