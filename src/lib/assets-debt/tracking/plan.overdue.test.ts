import type { SyncSourceTransaction } from "@/lib/actual/transport";
import type { LoanModelSnapshot } from "@/lib/financial-models/loan/model";
import { simulate } from "@/lib/financial-models/loan/projection";
import { SIMULATOR_DEFAULT_PROFILE } from "@/features/assets-debt/lib/simulatorModel";
import { clearedSpans, paidOffDate, planTracking, type OverdueCatchUp, type TrackingInput } from "./plan";

/**
 * Overdue instalments on a tracked loan: held beside the unchanged schedule and collected by the projection, never
 * dropped (the final payment absorbing them) and never treated as paid on their own past due date.
 */

/** SIB-style mortgage: 1,500,000 at 4.49%, Actual/360, daily simple interest, 300 instalments of 8,378.91 from 27 Jul 2026. */
function model(profile: Partial<LoanModelSnapshot["profile"]> = {}): LoanModelSnapshot {
  return {
    debtId: "d", revision: 1, currency: { code: "AED", minorDigits: 2 }, behaviorClass: "term-loan", lenderPattern: "embedded-interest",
    terms: { openingDate: "2026-07-03", openingPrincipalMinor: 1_500_000_00, maturityDate: null, contractualTermMonths: 300, amortizationTermMonths: 300, contractualPaymentMinor: 8_378_91, creditLimitMinor: null, firstPaymentDate: "2026-07-27", firstInterestChargeDate: null },
    profile: { ...SIMULATOR_DEFAULT_PROFILE, dayCount: "actual-360", repaymentDerivation: "contractual-fixed", ...profile },
    rates: [{ accrualEffectiveFrom: "2026-07-03", annualRateDecimal: "0.0449" }],
    phases: [], offsets: [], components: [], paymentRecasts: [], assumptions: [], revolving: null,
  } as unknown as LoanModelSnapshot;
}

let seq = 0;
const tx = (t: Partial<SyncSourceTransaction> & Pick<SyncSourceTransaction, "accountId" | "date" | "amount">): SyncSourceTransaction => ({ id: `o${++seq}`, payeeId: null, payeeName: null, categoryId: null, categoryName: null, notes: null, cleared: true, reconciled: false, importedId: null, importedPayee: null, transferId: null, isParent: false, isChild: false, parentId: null, splitLines: [], ...t });
function transfer(date: string, amount: number) {
  const bank = tx({ accountId: "checking", date, amount: -amount, payeeId: "pl" });
  const loan = tx({ accountId: "loan", date, amount, payeeId: "pc", transferId: bank.id });
  bank.transferId = loan.id;
  return { bank, loan };
}

const PAID = ["2026-07-27", "2026-08-27", "2026-09-27", "2026-10-27"];

function plan(today: string, opts: { paid?: string[]; amounts?: number[]; extra?: ReturnType<typeof transfer>[]; catchUp?: OverdueCatchUp; m?: LoanModelSnapshot; lenderCharged?: boolean; extraPrincipal?: string[]; pinned?: { id: string; due: string }[]; feeCategoryId?: string } = {}) {
  const m = opts.m ?? model();
  const rows = [transfer(m.terms.openingDate, -1_500_000_00), ...(opts.paid ?? PAID).map((d, i) => transfer(d, opts.amounts?.[i] ?? 8_378_91)), ...(opts.extra ?? [])];
  const input: TrackingInput = {
    debt: { id: "d", budgetSyncId: "b", liabilityAccountId: "loan", trackingStartDueDate: "2026-07-27", representation: opts.lenderCharged ? "lender-charged" : "split", loanPaymentCategoryId: "c", interestCategoryId: "ci", feeCategoryId: opts.feeCategoryId ?? null, principalNoteSuffix: "", interestNoteSuffix: "#i", toleranceMinor: 100, missingGraceDays: 5, ...(opts.catchUp ? { overdueCatchUp: opts.catchUp } : {}) },
    model: m, today, accounts: [{ id: "loan", name: "L", offBudget: true, closed: false }, { id: "checking", name: "C", offBudget: false, closed: false }],
    transferPayeeByAccount: { loan: "pl", checking: "pc" }, loanRows: rows.map((r) => r.loan), bankRows: rows.map((r) => r.bank), entries: [...(opts.extraPrincipal ?? []).map((id) => ({ actualTransactionId: id, actualAccountId: "loan", entryType: "extra-principal" as const, installmentDueDate: null, revision: 1, updatedAt: "t" })), ...(opts.pinned ?? []).map((p) => ({ actualTransactionId: p.id, actualAccountId: "loan", entryType: "principal-repayment" as const, installmentDueDate: p.due, revision: 1, updatedAt: "t" }))], rules: [],
  };
  const result = planTracking(input);
  if (!result.ok) throw new Error(result.message);
  return { result, m };
}

/** The projection Terms & Schedule runs from the plan's restart. */
function project({ result, m }: ReturnType<typeof plan>, to = "2027-03-01") {
  const a = result.anchor;
  const r = simulate({ model: m, anchor: { date: a.restartDate, principalMinor: a.principalMinor, accruedInterestMinor: a.accruedInterestMinor, unpaidInterestMinor: a.unpaidInterestMinor ?? null, corrections: a.corrections ?? null, progressiveBasis: a.progressiveBasis ?? null, scheduledPaymentMinor: a.scheduledPaymentMinor, arrears: a.arrears ?? null, source: "tracked" }, events: [...a.events], to });
  if (!r.ok) throw new Error(r.blocked.map((b) => `${b.code} ${b.date}: ${b.message}`).join("; "));
  return r.events.filter((e) => e.type === "repayment" || e.type === "final-payment");
}

describe("overdue instalments on a tracked loan", () => {
  it("waiting (within the grace days): assumed paid today, and the projection calculates", () => {
    const tracked = plan("2026-11-30");
    expect(tracked.result.installments[4]).toMatchObject({ no: 5, status: "upcoming", note: "Due; waiting for the payment." });
    expect(tracked.result.anchor).toMatchObject({ date: "2026-10-27", restartDate: "2026-11-27", accruedInterestMinor: 0 });
    expect(tracked.result.anchor.arrears).toEqual({ interestMinor: 5_753_62, principalMinor: 2_625_29, sinceDate: "2026-11-27", instalments: 1, collect: [{ date: "2026-11-30", amountMinor: 8_378_91 }] });
    expect(tracked.result.figures.overdue).toMatchObject({ count: 1, missing: 0, amountMinor: 8_378_91, with: "today", assumedPaidOn: "2026-11-30", daysOverdue: 3 });
    const [catchUp, sixth] = project(tracked);
    expect(catchUp).toMatchObject({ date: "2026-11-30", certainty: "assumed", interestMinor: 5_753_62, principalMovementMinor: -2_625_29 });
    expect(sixth).toMatchObject({ date: "2026-12-27", certainty: "scheduled", interestMinor: 5_559_18 });
  });

  it("missing: collected with the next instalment by default; the Repayments row for it shows its own split", () => {
    const tracked = plan("2026-12-05");
    expect(tracked.result.installments[4].status).toBe("missing");
    expect(tracked.result.anchor.arrears!.collect).toEqual([{ date: "2026-12-27", amountMinor: 8_378_91 }]);
    expect(tracked.result.figures.overdue).toMatchObject({ missing: 1, with: "next-installment", nextInstallmentNo: 6, assumedPaidOn: "2026-12-27" });
    expect(tracked.result.installments[5]).toMatchObject({ no: 6, status: "upcoming", interestMinor: 5_568_02, principalMinor: 2_810_89 });
    const [catchUp, sixth, seventh] = project(tracked);
    expect(catchUp).toMatchObject({ date: "2026-12-27", interestMinor: 5_753_62, principalMovementMinor: -2_625_29 });
    expect(sixth).toMatchObject({ date: "2026-12-27", interestMinor: 5_568_02, principalMovementMinor: -2_810_89, balanceAfterMinor: 1_482_675_75 });
    expect(seventh.date).toBe("2027-01-27");
    // Bench still expects what Actual holds: the assumed payment is not counted as made.
    expect(tracked.result.figures.calculatedMinor).toBe(1_488_111_93);
  });

  it("missing with \"right away\": collected today", () => {
    const tracked = plan("2026-12-05", { catchUp: "right-away" });
    expect(tracked.result.anchor.arrears!.collect).toEqual([{ date: "2026-12-05", amountMinor: 8_378_91 }]);
    expect(tracked.result.figures.overdue).toMatchObject({ with: "right-away", nextInstallmentNo: null });
    expect(project(tracked)[0]).toMatchObject({ date: "2026-12-05", interestMinor: 5_753_62 });
  });

  it("a double payment on the next due date covers the missed instalment: nothing is overdue", () => {
    const tracked = plan("2027-01-02", { extra: [transfer("2026-12-27", 16_757_82)] });
    expect(tracked.result.figures.overdue).toBeNull();
    expect(tracked.result.anchor.arrears).toBeUndefined();
    expect(project(tracked)[0].date).toBe("2027-01-27");
    // The double payment's interest holds the missed one's: counted once.
    const paidInterest = tracked.result.installments.filter((i) => i.payment).reduce((sum, i) => sum + i.interestMinor, 0);
    expect(tracked.result.figures.interestPaidMinor).toBe(paidInterest);
  });

  it("per-period loans: the missed installment's interest still counts, since the double payment's holds only its own period's", () => {
    const base = model({ accrual: "per-period", dayCount: "actual-365-fixed", rateEffectiveTiming: "from-next-charge-period", recast: "never" });
    const m = { ...base, terms: { ...base.terms, openingDate: "2026-06-27" }, rates: [{ accrualEffectiveFrom: "2026-06-27", annualRateDecimal: "0.0449" }] } as LoanModelSnapshot;
    const { result } = plan("2027-01-02", { m, extra: [transfer("2026-12-27", 16_757_82)] });
    const [november, december] = [result.installments[4], result.installments[5]];
    expect(november.note).toBe("Paid with installment 6."); expect(november.settledBy).toMatchObject({ date: "2026-12-27", amountMinor: 16_757_82 });
    const counted = result.installments.filter((i) => i.status !== "upcoming").reduce((sum, i) => sum + i.interestMinor, 0);
    expect(december.interestMinor).toBeLessThan(november.interestMinor * 1.1);
    expect(result.figures.interestPaidMinor).toBe(counted);
  });

  it("per-period loans: a missed installment's interest counts in the year of the payment that covered it", () => {
    const base = model({ accrual: "per-period", dayCount: "actual-365-fixed", rateEffectiveTiming: "from-next-charge-period", recast: "never" });
    const m = { ...base, terms: { ...base.terms, openingDate: "2026-06-27" }, rates: [{ accrualEffectiveFrom: "2026-06-27", annualRateDecimal: "0.0449" }] } as LoanModelSnapshot;
    // 27 Dec missed; the 27 Jan double payment covers it.
    const { result } = plan("2027-02-02", { m, paid: [...PAID, "2026-11-27"], extra: [transfer("2027-01-27", 16_757_82)] });
    const [december, january] = [result.installments[5], result.installments[6]];
    expect(december.note).toBe("Paid with installment 7.");
    expect(result.figures.interestThisYearMinor).toBe(december.interestMinor + january.interestMinor);
  });

  it("a triple payment pinned to an installment covers both missed installments before it: nothing is overdue", () => {
    const triple = transfer("2027-01-27", 25_136_73);
    const tracked = plan("2027-02-02", { extra: [triple], pinned: [{ id: triple.loan.id, due: "2027-01-27" }] });
    expect(tracked.result.figures.overdue).toBeNull();
    expect(tracked.result.anchor.arrears).toBeUndefined();
    expect(tracked.result.installments.filter((i) => i.no === 5 || i.no === 6).map((i) => i.note)).toEqual(["Paid with installment 7.", "Paid with installment 7."]);
  });

  it("no overdue instalment: the restart is exactly as before", () => {
    const tracked = plan("2026-11-30", { paid: [...PAID, "2026-11-27"] });
    expect(tracked.result.anchor).toMatchObject({ date: "2026-11-27", restartDate: "2026-11-27", accruedInterestMinor: 0 });
    expect(tracked.result.anchor.arrears).toBeUndefined();
    expect(tracked.result.figures.overdue).toBeNull();
  });

  it("one Missing and one waiting: two collections, each taking its principal on its own date", () => {
    // 27 Nov is Missing, 27 Dec still within the grace days on 30 Dec.
    const tracked = plan("2026-12-30");
    const a = tracked.result.anchor.arrears!;
    expect(a.instalments).toBe(2);
    expect(a.collect).toEqual([{ date: "2026-12-30", amountMinor: 8_378_91 }, { date: "2027-01-27", amountMinor: 8_378_91 }]);
    // Next payment adds only the part paid with installment 7, not the one assumed paid today.
    expect(tracked.result.figures.overdue).toMatchObject({ count: 2, amountMinor: 16_757_82, with: "next-installment", nextInstallmentNo: 7, withNextMinor: 8_378_91 });
    const rows = project(tracked);
    const seventh = rows.find((e) => e.date === "2027-01-27" && e.certainty === "scheduled")!;
    // The planned split of installment 7 is the projection's: the overdue principal left the balance on each collection's date.
    expect(tracked.result.installments[6]).toMatchObject({ no: 7, interestMinor: seventh.interestMinor, principalMinor: -seventh.principalMovementMinor });
  });

  it("principal-based loans: the next installment's expected amount holds only its own interest", () => {
    const cp = model({ amortization: "constant-principal", repaymentDerivation: "contractual-fixed" });
    const contract = simulate({ model: cp, anchor: { date: cp.terms.openingDate, principalMinor: cp.terms.openingPrincipalMinor, accruedInterestMinor: 0, source: "opening" }, events: [], to: "2027-01-01" });
    if (!contract.ok) throw new Error(contract.blocked.map((b) => b.message).join("; "));
    const contractRows = contract.events.filter((e) => e.type === "repayment");
    const tracked = plan("2026-12-05", { m: cp, amounts: contractRows.slice(0, 4).map((e) => -e.cashMovementMinor) });
    expect(tracked.result.figures.overdue).toMatchObject({ count: 1, missing: 1 });
    // Installment 6 pays its scheduled principal plus 30 days of interest on the unpaid balance. The overdue interest
    // goes with the arrears; counted again in the expected amount, it would have been taken as extra principal.
    const sixth = tracked.result.installments[5];
    expect(sixth).toMatchObject({ no: 6, interestMinor: 5_568_02, principalMinor: -contractRows[5].principalMovementMinor });
    expect(sixth.scheduledMinor).toBe(sixth.principalMinor + sixth.interestMinor);
  });

  /** The constant-principal contract and its repayments, for paying installments 1–4 as the contract does. */
  function constantPrincipal() {
    const m = model({ amortization: "constant-principal", repaymentDerivation: "contractual-fixed" });
    const contract = simulate({ model: m, anchor: { date: m.terms.openingDate, principalMinor: m.terms.openingPrincipalMinor, accruedInterestMinor: 0, source: "opening" }, events: [], to: "2027-02-01" });
    if (!contract.ok) throw new Error(contract.blocked.map((b) => b.message).join("; "));
    return { m, rows: contract.events.filter((e) => e.type === "repayment") };
  }

  it("principal-based loans, two installments missed: the overdue principal is theirs, the interest counted once", () => {
    const { m, rows } = constantPrincipal();
    const tracked = plan("2027-01-05", { m, amounts: rows.slice(0, 4).map((e) => -e.cashMovementMinor) });
    const a = tracked.result.anchor.arrears!;
    expect(a.instalments).toBe(2);
    // 61 days of interest on the unpaid balance from 27 Oct, and installments 5 and 6's own principal.
    expect(a.principalMinor).toBe(-rows[4].principalMovementMinor - rows[5].principalMovementMinor);
    expect(a.interestMinor).toBe(11_321_64);
    expect(tracked.result.figures.overdue!.amountMinor).toBe(a.principalMinor + a.interestMinor);
  });

  it("principal-based loans, two Missing and one waiting: each part pays its own principal and interest, counted once", () => {
    const { m, rows } = constantPrincipal();
    // 27 Nov and 27 Dec are Missing on 30 Jan; 27 Jan is still within the grace days.
    const tracked = plan("2027-01-30", { m, amounts: rows.slice(0, 4).map((e) => -e.cashMovementMinor) });
    const a = tracked.result.anchor.arrears!;
    const p = (i: number) => -rows[i].principalMovementMinor;
    expect(a.instalments).toBe(3);
    // Paid with installment 8: installments 5 and 6's principal and the 61 days of interest to 27 Dec.
    expect(a.collect).toEqual([{ date: "2027-01-30", amountMinor: p(6) + a.interestMinor - 11_321_64 }, { date: "2027-02-27", amountMinor: p(4) + p(5) + 11_321_64 }]);
  });

  it("lender-charged principal-based loans: the next installment's expected amount leaves out the overdue interest", () => {
    const { m, rows } = constantPrincipal();
    // The lender's own interest row in the loan account on each repayment date it was paid.
    const charges = rows.slice(0, 4).map((e) => ({ bank: tx({ accountId: "elsewhere", date: e.date, amount: 0 }), loan: tx({ accountId: "loan", date: e.date, amount: -e.interestMinor, payeeName: "Interest" }) }));
    const tracked = plan("2026-12-05", { m, amounts: rows.slice(0, 4).map((e) => -e.cashMovementMinor), lenderCharged: true, extra: charges });
    expect(tracked.result.figures.overdue).toMatchObject({ count: 1, missing: 1 });
    const sixth = tracked.result.installments[5];
    // Its scheduled principal plus 30 days on the unpaid balance; the 27 Nov interest is paid with the arrears.
    expect(sixth.scheduledMinor).toBe(-rows[5].principalMovementMinor + 5_568_02);
    // The planned split pays that interest (the lender charges it with the payment), not principal in its place.
    const a = tracked.result.anchor;
    expect(sixth).toMatchObject({ interestMinor: 5_568_02, principalMinor: -rows[5].principalMovementMinor, balanceAfterMinor: a.principalMinor - a.arrears!.principalMinor + rows[5].principalMovementMinor });
  });

  it("lender-charged loans with nothing overdue: the next installment pays the interest the lender will charge with it", () => {
    const { m, rows } = constantPrincipal();
    const charges = rows.slice(0, 5).map((e) => ({ bank: tx({ accountId: "elsewhere", date: e.date, amount: 0 }), loan: tx({ accountId: "loan", date: e.date, amount: -e.interestMinor, payeeName: "Interest" }) }));
    const tracked = plan("2026-11-30", { m, paid: [...PAID, "2026-11-27"], amounts: rows.slice(0, 5).map((e) => -e.cashMovementMinor), lenderCharged: true, extra: charges });
    expect(tracked.result.figures.overdue).toBeNull();
    expect(tracked.result.installments[5]).toMatchObject({ no: 6, status: "upcoming", interestMinor: rows[5].interestMinor, principalMinor: -rows[5].principalMovementMinor });
  });

  it("principal-based loans: interest a later payment settled is not counted again for a Missing installment", () => {
    const { m, rows } = constantPrincipal();
    // 27 Nov is Missing; 27 Dec was paid (8,378.91, all of it interest); 27 Jan is still within the grace days on 30 Jan.
    const tracked = plan("2027-01-30", { m, paid: [...PAID, "2026-12-27"], amounts: [...rows.slice(0, 4), rows[5]].map((e) => -e.cashMovementMinor) });
    const a = tracked.result.anchor.arrears!;
    expect(a.instalments).toBe(2);
    // The 27 Dec payment paid 8,378.91 of the 11,321.64 accrued since 27 Oct, the oldest first: all of installment 5's
    // interest. It still owes its principal, collected with installment 8; the rest (installment 7 and the 2,942.73 of
    // interest left) is assumed paid today.
    const missingPart = -rows[4].principalMovementMinor;
    expect(a.collect).toEqual([{ date: "2027-01-30", amountMinor: a.interestMinor + a.principalMinor - missingPart }, { date: "2027-02-27", amountMinor: missingPart }]);
  });

  it("per-period loans restart at the missed due date and collect it with the next instalment", () => {
    // Per-period interest needs a regular first period: the loan starts one month before its first instalment.
    const base = model({ accrual: "per-period", dayCount: "actual-365-fixed", rateEffectiveTiming: "from-next-charge-period", recast: "never" });
    const m = { ...base, terms: { ...base.terms, openingDate: "2026-06-27" }, rates: [{ accrualEffectiveFrom: "2026-06-27", annualRateDecimal: "0.0449" }] } as LoanModelSnapshot;
    const tracked = plan("2026-12-05", { m });
    const a = tracked.result.anchor;
    expect(a.restartDate).toBe("2026-11-27");
    expect(a.arrears!.collect).toEqual([{ date: "2026-12-27", amountMinor: 8_378_91 }]);
    expect(a.arrears!.interestMinor + a.arrears!.principalMinor).toBe(8_378_91);
    const [catchUp, sixth] = project(tracked);
    expect(catchUp).toMatchObject({ date: "2026-12-27", certainty: "assumed", interestMinor: a.arrears!.interestMinor });
    expect(sixth).toMatchObject({ date: "2026-12-27", certainty: "scheduled" });
    expect(tracked.result.installments[5].interestMinor).toBe(sixth.interestMinor);
  });
  it("daily loans: interest a later payment left unpaid is overdue, interest after it is not, even when the restart moves on", () => {
    const { m, rows } = constantPrincipal();
    // 27 Nov is Missing; 27 Dec was paid (all of it interest, which clears installment 5's first); extra principal on 30 Dec.
    const extra = transfer("2026-12-30", 10_000_00);
    const tracked = plan("2027-01-03", { m, paid: [...PAID, "2026-12-27"], amounts: [...rows.slice(0, 4), rows[5]].map((e) => -e.cashMovementMinor), extra: [extra], extraPrincipal: [extra.loan.id] });
    const a = tracked.result.anchor;
    expect(a.restartDate).toBe("2026-12-30");
    // The 2,942.73 the 27 Dec payment left unpaid travels with installment 5's principal, all of it Missing, so all with
    // installment 7; the 556.80 accrued from 27 to 30 Dec stays with installment 7 itself.
    const owed = -rows[4].principalMovementMinor + 2_942_73;
    expect(a.arrears).toEqual({ interestMinor: 2_942_73, principalMinor: -rows[4].principalMovementMinor, sinceDate: "2026-11-27", instalments: 1, collect: [{ date: "2027-01-27", amountMinor: owed }] });
    expect(a.accruedInterestMinor).toBe(556_80);
  });

  it("daily level payments: a later installment paid while an earlier one is Missing still projects, one installment behind", () => {
    // Installment 5 is Missing; the 27 Dec payment is installment 6's, and pays the oldest interest first.
    const tracked = plan("2027-01-05", { extra: [transfer("2026-12-27", 8_378_91)] });
    expect(tracked.result.installments[5]).toMatchObject({ no: 6, interestMinor: 8_378_91, principalMinor: 0 });
    // What it left unpaid (2,942.73) is overdue interest, not principal: the arrears are still one installment.
    expect(tracked.result.anchor.arrears).toEqual({ interestMinor: 2_942_73, principalMinor: 5_436_18, sinceDate: "2026-11-27", instalments: 1, collect: [{ date: "2027-01-27", amountMinor: 8_378_91 }] });
    const [catchUp, seventh] = project(tracked);
    expect(catchUp).toMatchObject({ date: "2027-01-27", certainty: "assumed", interestMinor: 2_942_73, principalMovementMinor: -5_436_18 });
    // Installment 7 pays its own interest; the balance after it is the contract's plus the interest of paying late.
    expect(seventh).toMatchObject({ date: "2027-01-27", certainty: "scheduled", interestMinor: 5_753_62, balanceAfterMinor: 1_480_050_46 });
  });
  function withFee(): LoanModelSnapshot {
    const base = model();
    return { ...base, components: [{ economicKind: "fee", label: "Fee", destination: "category", categoryId: "cf", amountRule: "fixed", fixedAmountMinor: 50_00, treatment: "cash", order: 0 }] } as unknown as LoanModelSnapshot;
  }

  it("daily loans: interest a later fee-only payment left unpaid is overdue too", () => {
    const m = withFee();
    // Installment 5 is Missing; the 27 Dec payment, pinned to installment 6, pays only its fee.
    const fee = transfer("2026-12-27", 50_00);
    const tracked = plan("2027-01-05", { m, amounts: PAID.map(() => 8_428_91), extra: [fee], pinned: [{ id: fee.loan.id, due: "2026-12-27" }], feeCategoryId: "cf" });
    expect(tracked.result.installments[5]).toMatchObject({ no: 6, checkKind: "short" });
    // All 11,321.64 accrued to 27 Dec is overdue: one installment of it travels as the arrears (its fee kept apart), the
    // rest with installment 7.
    expect(tracked.result.anchor.arrears).toMatchObject({ interestMinor: 8_378_91, feesMinor: 50_00, principalMinor: 0, instalments: 1, collect: [{ date: "2027-01-27", amountMinor: 8_428_91 }] });
    expect(tracked.result.anchor.accruedInterestMinor).toBe(11_321_64 - 8_378_91);
  });

  it("a missed installment's cash fee is collected as a fee, never taken off the balance", () => {
    const tracked = plan("2026-12-05", { m: withFee(), amounts: PAID.map(() => 8_428_91), feeCategoryId: "cf" });
    const a = tracked.result.anchor.arrears!;
    expect(a).toMatchObject({ interestMinor: 5_753_62, feesMinor: 50_00, principalMinor: 2_625_29, collect: [{ date: "2026-12-27", amountMinor: 8_428_91 }] });
    expect(tracked.result.figures.overdue).toMatchObject({ amountMinor: 8_428_91 });
    const [catchUp] = project(tracked);
    expect(catchUp).toMatchObject({ date: "2026-12-27", certainty: "assumed", interestMinor: 5_753_62, feesMinor: 50_00, principalMovementMinor: -2_625_29, cashMovementMinor: -8_428_91 });
    expect(catchUp.balanceAfterMinor).toBe(catchUp.balanceBeforeMinor - 2_625_29);
  });
});

describe("a tracked loan paid off in Actual", () => {
  // Four installments paid, then the rest of the loan account's balance paid on 10 Nov.
  const left = 1_500_000_00 - 4 * 8_378_91;

  it("expects nothing after the payoff: no Missing or waiting installment, no next payment, no overdue", () => {
    const payout = transfer("2026-11-10", left);
    const { result } = plan("2026-12-05", { extra: [payout], extraPrincipal: [payout.loan.id] });
    expect(result.figures).toMatchObject({ paidOffOn: "2026-11-10", nextPayment: null, overdue: null, counts: { missing: 0, upcoming: 0 } });
    expect(result.installments.map((i) => i.no)).toEqual([1, 2, 3, 4]);
    expect(result.anchor).toMatchObject({ date: "2026-11-10", restartDate: "2026-11-10" });
    expect(result.anchor.arrears).toBeUndefined();
  });

  it("does the same when the payout is not marked as extra principal", () => {
    const { result } = plan("2026-12-05", { extra: [transfer("2026-11-10", left)] });
    expect(result.figures).toMatchObject({ paidOffOn: "2026-11-10", nextPayment: null, overdue: null, counts: { missing: 0 } });
  });

  it("an installment missed before the payoff is paid by it, and is not overdue", () => {
    const payout = transfer("2026-11-10", left + 8_378_91);
    const { result } = plan("2026-12-05", { paid: PAID.slice(0, 3), extra: [payout], extraPrincipal: [payout.loan.id] });
    expect(result.installments[3]).toMatchObject({ no: 4, status: "recorded", payment: null, settledBy: { date: "2026-11-10", amountMinor: left + 8_378_91 }, note: "Paid when the loan was paid off on 2026-11-10." });
    expect(result.figures).toMatchObject({ overdue: null, nextPayment: null, counts: { missing: 0 } });
  });

  it("a draw after the payoff reopens the loan, and the installments are expected again", () => {
    const payout = transfer("2026-11-10", left);
    const { result } = plan("2026-12-05", { extra: [payout, transfer("2026-11-15", -10_000_00)], extraPrincipal: [payout.loan.id] });
    expect(result.figures.paidOffOn).toBeNull();
    expect(result.figures.nextPayment).not.toBeNull();
  });

  it("after a later draw, an installment the payoff paid stays paid; only the ones due after the draw are expected", () => {
    const payout = transfer("2026-11-10", left + 8_378_91);
    const { result } = plan("2026-12-05", { paid: PAID.slice(0, 3), extra: [payout, transfer("2026-11-15", -10_000_00)], extraPrincipal: [payout.loan.id] });
    expect(result.installments[3]).toMatchObject({ no: 4, status: "recorded", note: "Paid when the loan was paid off on 2026-11-10." });
    expect(result.installments[4]).toMatchObject({ no: 5, dueDate: "2026-11-27", status: "missing" });
    expect(result.figures.overdue).toMatchObject({ count: 1, firstNo: 5 });
  });

  it("names the payoff for an installment it paid, not another payment of the same day", () => {
    const late = transfer("2026-11-10", 8_378_91), payout = transfer("2026-11-10", left + 8_378_91);
    for (const extra of [[late, payout], [payout, late]]) {
      const { result } = plan("2026-12-05", { paid: PAID.slice(0, 2), extra, extraPrincipal: [payout.loan.id], pinned: [{ id: late.loan.id, due: "2026-09-27" }] });
      expect(result.installments[2]).toMatchObject({ no: 3, payment: { date: "2026-11-10", amountMinor: 8_378_91 } });
      expect(result.installments[3]).toMatchObject({ no: 4, status: "recorded", payment: null, settledBy: { date: "2026-11-10", amountMinor: left + 8_378_91 } });
    }
  });

  it("names a payoff that is smaller than another payment of the same day", () => {
    // All but 5,000.00 of the loan is paid before, and the September installment late, on the day of the payoff.
    const before = transfer("2026-09-15", 1_500_000_00 - 3 * 8_378_91 - 5_000_00), late = transfer("2026-11-10", 8_378_91), payout = transfer("2026-11-10", 5_000_00);
    const { result } = plan("2026-12-05", { paid: PAID.slice(0, 2), extra: [before, late, payout], extraPrincipal: [before.loan.id, payout.loan.id], pinned: [{ id: late.loan.id, due: "2026-09-27" }] });
    expect(result.figures.paidOffOn).toBe("2026-11-10"); expect(result.installments.find((i) => i.dueDate === "2026-10-27")).toMatchObject({ status: "recorded", payment: null, settledBy: { date: "2026-11-10", amountMinor: 5_000_00 } });
  });

  it("names no payoff when two payments of the day can be it", () => {
    const half = Math.floor((left + 8_378_91) / 2), one = transfer("2026-11-10", half), two = transfer("2026-11-10", left + 8_378_91 - half);
    const { result } = plan("2026-12-05", { paid: PAID.slice(0, 3), extra: [one, two], extraPrincipal: [one.loan.id, two.loan.id] });
    expect(result.installments[3]).toMatchObject({ no: 4, status: "recorded", payment: null, note: "Paid when the loan was paid off on 2026-11-10." }); expect(result.installments[3].settledBy).toBeUndefined();
  });

  it("keeps a payment matched by hand to an installment after the payoff", () => {
    const early = transfer("2026-09-20", 8_378_91);
    const payout = transfer("2026-09-22", 1_500_000_00 - 3 * 8_378_91);
    const { result } = plan("2026-12-05", { paid: PAID.slice(0, 2), extra: [early, payout], extraPrincipal: [payout.loan.id], pinned: [{ id: early.loan.id, due: "2026-10-27" }] });
    expect(result.figures.paidOffOn).toBe("2026-09-22");
    expect(result.installments.find((i) => i.dueDate === "2026-10-27")?.payment).toMatchObject({ date: "2026-09-20" });
  });

  it("keeps payments matched by hand to installments not yet due, however far ahead", () => {
    const [a, b, c] = [transfer("2026-07-10", 8_378_91), transfer("2026-07-11", 8_378_91), transfer("2026-07-12", 8_378_91)];
    const { result } = plan("2026-07-15", { paid: [], extra: [a, b, c], pinned: [{ id: a.loan.id, due: "2026-07-27" }, { id: b.loan.id, due: "2026-08-27" }, { id: c.loan.id, due: "2026-09-27" }] });
    expect(result.installments.map((i) => [i.dueDate, i.payment?.date])).toEqual([["2026-07-27", "2026-07-10"], ["2026-08-27", "2026-07-11"], ["2026-09-27", "2026-07-12"]]);
    expect(result.anchor.restartDate).toBe("2026-09-27");
    expect(result.figures.nextPayment?.dueDate).toBe("2026-10-27");
  });

  it("a payment matched by hand past an unpaid upcoming installment pays that one, so it is never left unscheduled", () => {
    const early = transfer("2026-07-10", 8_378_91);
    const { result } = plan("2026-07-15", { paid: [], extra: [early], pinned: [{ id: early.loan.id, due: "2026-08-27" }] });
    expect(result.installments.map((i) => [i.dueDate, i.payment?.date ?? null])).toEqual([["2026-07-27", "2026-07-10"], ["2026-08-27", null]]);
    expect(result.anchor.restartDate).toBe("2026-07-27");
    expect(result.figures.nextPayment?.dueDate).toBe("2026-08-27");
  });

  it("a match past an unpaid installment further ahead than those shown pays that one", () => {
    const [a, b, c] = [transfer("2026-07-10", 8_378_91), transfer("2026-07-11", 8_378_91), transfer("2026-07-12", 8_378_91)];
    const { result } = plan("2026-07-15", { paid: [], extra: [a, b, c], pinned: [{ id: a.loan.id, due: "2026-07-27" }, { id: b.loan.id, due: "2026-08-27" }, { id: c.loan.id, due: "2026-10-27" }] });
    expect(result.installments.map((i) => [i.dueDate, i.payment?.date ?? null])).toEqual([["2026-07-27", "2026-07-10"], ["2026-08-27", "2026-07-11"], ["2026-09-27", "2026-07-12"]]);
    expect(result.anchor.restartDate).toBe("2026-09-27");
    expect(result.figures.nextPayment?.dueDate).toBe("2026-10-27");
  });

  it("a match recorded twice for one installment does not push a later match past an unpaid one", () => {
    const [a, c] = [transfer("2026-07-10", 8_378_91), transfer("2026-07-12", 8_378_91)];
    const { result } = plan("2026-07-15", { paid: [], extra: [a, c], pinned: [{ id: a.loan.id, due: "2026-07-27" }, { id: a.bank.id, due: "2026-07-27" }, { id: c.loan.id, due: "2026-10-27" }] });
    expect(result.installments.map((i) => [i.dueDate, i.payment?.date ?? null])).toEqual([["2026-07-27", "2026-07-10"], ["2026-08-27", "2026-07-12"]]);
    expect(result.figures.nextPayment?.dueDate).toBe("2026-09-27");
  });

  it("a match left on a payment's other row by an earlier choice pays nothing: each payment pays one installment", () => {
    const a = transfer("2026-07-10", 8_378_91);
    const { result } = plan("2026-07-15", { paid: [], extra: [a], pinned: [{ id: a.loan.id, due: "2026-07-27" }, { id: a.bank.id, due: "2026-09-27" }] });
    expect(result.installments.filter((i) => i.payment).map((i) => i.dueDate)).toEqual(["2026-07-27"]);
    expect(result.installments.some((i) => i.dueDate === "2026-09-27")).toBe(false);
    expect(result.figures.nextPayment?.dueDate).toBe("2026-08-27");
  });

  it("gives each installment one payoff paid its own interest, so each day's interest counts once", () => {
    const payout = transfer("2026-11-10", 1_500_000_00 - 2 * 8_378_91);
    const { result } = plan("2026-12-05", { paid: PAID.slice(0, 2), extra: [payout], extraPrincipal: [payout.loan.id] });
    const [september, october] = [result.installments[2], result.installments[3]];
    expect([september.status, october.status]).toEqual(["recorded", "recorded"]);
    // About a month each (31 and 30 days), not October holding September's too.
    expect(october.interestMinor).toBeGreaterThan(september.interestMinor * 0.9);
    expect(october.interestMinor).toBeLessThan(september.interestMinor * 1.1);
  });

  it("counts the interest once when the payoff is an installment's payment: the lender's charges it paid", () => {
    // The lender charges interest on each due date; 27 Nov is missed and the payoff, matched to 27 Dec, pays both charges.
    const charges = [["2026-07-27", 4_500_00], ["2026-08-27", 5_700_00], ["2026-09-27", 5_700_00], ["2026-10-27", 5_500_00], ["2026-11-27", 5_600_00], ["2026-12-27", 5_550_00]] as const;
    const extra = charges.map(([date, amount]) => ({ bank: tx({ accountId: "elsewhere", date, amount: 0 }), loan: tx({ accountId: "loan", date, amount: -amount, payeeName: "Interest" }) }));
    const charged = charges.reduce((sum, [, amount]) => sum + amount, 0);
    const payout = transfer("2026-12-27", 1_500_000_00 + charged - 4 * 8_378_91);
    const { result } = plan("2026-12-31", { lenderCharged: true, extra: [...extra, payout], pinned: [{ id: payout.loan.id, due: "2026-12-27" }] });
    expect(result.installments[4]).toMatchObject({ no: 5, status: "recorded", note: "Paid when the loan was paid off on 2026-12-27." });
    expect(result.installments[5]).toMatchObject({ no: 6, interestMinor: 11_150_00 });
    expect(result.figures.interestPaidMinor).toBe(charged);
    expect(result.figures.interestThisYearMinor).toBe(charged);
  });

  it("counts the interest once when the payoff is matched to an earlier installment than one it paid", () => {
    // 27 Nov and 27 Dec unpaid; the payoff on 5 Jan is matched by hand to 27 Nov and pays the lender's charges to then.
    const charges = [["2026-07-27", 4_500_00], ["2026-08-27", 5_700_00], ["2026-09-27", 5_700_00], ["2026-10-27", 5_500_00], ["2026-11-27", 5_600_00], ["2026-12-27", 5_550_00], ["2027-01-05", 1_600_00]] as const;
    const extra = charges.map(([date, amount]) => ({ bank: tx({ accountId: "elsewhere", date, amount: 0 }), loan: tx({ accountId: "loan", date, amount: -amount, payeeName: "Interest" }) }));
    const charged = charges.reduce((sum, [, amount]) => sum + amount, 0);
    const payout = transfer("2027-01-05", 1_500_000_00 + charged - 4 * 8_378_91);
    const { result } = plan("2027-01-20", { lenderCharged: true, extra: [...extra, payout], pinned: [{ id: payout.loan.id, due: "2026-11-27" }] });
    expect(result.installments.find((i) => i.dueDate === "2026-11-27")?.payment).toMatchObject({ date: "2027-01-05" });
    expect(result.installments.find((i) => i.dueDate === "2026-12-27")).toMatchObject({ status: "recorded", note: "Paid when the loan was paid off on 2027-01-05." });
    expect(result.figures.interestPaidMinor).toBe(charged);
  });

  it("counts the interest of an installment the payoff paid in the year of the payoff", () => {
    const payout = transfer("2027-01-05", 1_500_000_00 - 5 * 8_378_91);
    const { result } = plan("2027-01-20", { paid: [...PAID, "2026-11-27"], extra: [payout], extraPrincipal: [payout.loan.id] });
    const december = result.installments[5];
    expect(december).toMatchObject({ dueDate: "2026-12-27", status: "recorded", note: "Paid when the loan was paid off on 2027-01-05." });
    expect(december.interestMinor).toBeGreaterThan(0);
    expect(result.figures.interestThisYearMinor).toBe(december.interestMinor);
  });
});

describe("clearedSpans and paidOffDate", () => {
  const row = (date: string, amount: number) => tx({ accountId: "loan", date, amount });
  it("is the day the account was cleared to within the tolerance, while it stays cleared", () => {
    expect(paidOffDate([row("2026-01-01", -1_000_00), row("2026-02-01", 600_00), row("2026-03-01", 399_50)], "2026-04-01", 100)).toBe("2026-03-01");
    expect(paidOffDate([row("2026-01-01", -1_000_00), row("2026-02-01", 600_00)], "2026-04-01", 100)).toBeNull();
    // Cleared, drawn again, cleared again: the last clearing.
    expect(paidOffDate([row("2026-01-01", -1_000_00), row("2026-02-01", 1_000_00), row("2026-02-10", -500_00), row("2026-03-01", 500_00)], "2026-04-01", 100)).toBe("2026-03-01");
    // Only what happened by today counts.
    expect(paidOffDate([row("2026-01-01", -1_000_00), row("2026-05-01", 1_000_00)], "2026-04-01", 100)).toBeNull();
    expect(clearedSpans([row("2026-01-01", -1_000_00), row("2026-02-01", 1_000_00), row("2026-02-10", -500_00)], "2026-04-01", 100)).toEqual([{ clearedOn: "2026-02-01", reopenedOn: "2026-02-10" }]);
  });
});
