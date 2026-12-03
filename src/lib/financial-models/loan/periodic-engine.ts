import { addDays, addMonths, compareDates, type IsoDate } from "../calendar/dates";
import { generateSchedule } from "../calendar/schedule";
import { add, dec, decInt, div, fromMinor, round, sub, toDecString, toMinor, toPlainString, DEC_ZERO, WORKING_SCALE, type Dec } from "../money/kernel";
import { allocate } from "./allocation";
import { arrearsCharges, arrearsState, arrearsWithinBalance, collectionEvent, collectionsByDate, splitCollection, validateArrears, type ArrearsState } from "./arrears";
import { engineVersions, monthlySummaries, rateTable, repaymentScheduleSpec, validateModel, wholeMonthsBetween } from "./engineCommon";
import { isOffsetStateEventKind, normalizeEvents, type EngineEvent } from "./events";
import { capitalizedComponents, cashComponents } from "./fees";
import { amortizationMonths, contractualEnd, finalDecision } from "./finalPayment";
import type { BlockReason, LoanModelSnapshot, ModelEvent, SimulationRequest, SimulationResult } from "./model";
import { interestOnlyPhaseOn } from "./phases";
import { initialProgressiveBasis, progressiveBasis, progressiveGrowth, progressivePrincipalFor } from "./progressive";
import { periodicRate, periodInterestAt } from "./rates";
import { annualRecastDates, applyPaymentCap, derivePaymentV1, paymentCount, paymentEffectiveDate, paymentsPerYear, recastPolicyFor } from "./recast";

/**
 * `bench-periodic`: deterministic period-by-period amortization (FR-028).
 *
 * A period runs from one scheduled payment date to the next. Its interest is
 * the balance at the start of the period times the periodic rate of the quote
 * (`nominal-simple-periodic` at 12 a year is r/12 whatever the month's
 * length); the day count is not used. An extra repayment dated between payment
 * dates lowers the balance on its own date; the interest it saves starts with
 * the next period (`loan-periodic@3`). Loans whose interest depends on days
 * (daily accrual, Actual/360 months, offsets) belong to `bench-daily`. Rather
 * than approximate them, this engine refuses with a reason:
 *
 * - a first period that is not one full period (irregular first period);
 * - a rate change inside a period when rates take effect on their accrual date;
 * - offsets; draws, fees and observed repayments dated between payment dates.
 *
 * Each payment's interest is charged with the payment (embedded interest), and
 * the payment is allocated with principal as the residual.
 */

export const PERIODIC_ENGINE_VERSION = "loan-periodic@4";

function periodBefore(date: IsoDate, frequency: string): IsoDate {
  switch (frequency) {
    case "weekly":
      return addDays(date, -7);
    case "fortnightly":
      return addDays(date, -14);
    case "quarterly":
      return addMonths(date, -3);
    case "annual":
      return addMonths(date, -12);
    default:
      return addMonths(date, -1);
  }
}

export function simulatePeriodic(req: SimulationRequest): SimulationResult {
  const { model, anchor } = req;
  const versions = engineVersions("loan-periodic", model, { repayment: "repayment@1", recast: "recast@1" });
  const fail = (reason: BlockReason): SimulationResult => ({ ok: false, blocked: [reason], versions });

  const invalid = validateModel(model);
  if (invalid) return fail(invalid);
  const { profile, currency, terms } = model;
  const digits = currency.minorDigits;
  const block = (code: BlockReason["code"], message: string, date: IsoDate | null = null) => fail({ code, classification: "blocked", date, message });

  if (profile.accrual !== "per-period") return block("unsupported-profile", "bench-periodic needs per-period accrual; daily accrual uses bench-daily.");
  if (model.offsets.length > 0) return block("offsets-need-daily-engine", "Offsets change interest day by day; use bench-daily.");
  if (!terms.firstPaymentDate) return block("missing-payment", "Scheduled repayments need a first payment date.");
  const ppy = paymentsPerYear(profile.repaymentFrequency);
  if (ppy === null || profile.repaymentFrequency === "semi-monthly") {
    return block("unsupported-profile", `bench-periodic needs a regular frequency it can generate; ${profile.repaymentFrequency} is not one in configuration version 1.`);
  }

  const end = contractualEnd(model);
  const horizon = end && compareDates(end, req.to) > 0 ? end : req.to;
  const spec = repaymentScheduleSpec(profile.repaymentFrequency, terms.firstPaymentDate, profile.shortMonth)!;
  const all = generateSchedule(spec, { from: terms.firstPaymentDate, to: horizon });
  const lastContractual = end ? [...all].reverse().find((d) => compareDates(d, end) <= 0) ?? null : null;
  const origination = periodBefore(terms.firstPaymentDate, profile.repaymentFrequency);
  if (anchor.arrears) {
    const invalidArrears = validateArrears(anchor.arrears, anchor);
    if (invalidArrears) return fail(invalidArrears);
  }
  if (anchor.date !== origination && !all.includes(anchor.date)) {
    return block("irregular-first-period", `The anchor ${anchor.date} is not a payment date or the start of the first period (${origination}); an irregular first period needs bench-daily.`, anchor.date);
  }
  const dates = all.filter((d) => compareDates(d, anchor.date) > 0 && compareDates(d, req.to) <= 0);

  const normalized = normalizeEvents(req.events, req.options?.applyAssumptions === false ? [] : model.assumptions, { after: anchor.date, to: req.to }, profile.eventOrder);
  if (!normalized.ok) return block("negative-repayment", normalized.message, normalized.date);
  const dateSet = new Set(dates);
  const byDate = new Map<IsoDate, EngineEvent[]>();
  /** Extra repayments between payment dates, in date order: the balance falls on their date, interest from the next period. */
  const between: EngineEvent[] = [];
  // Balance corrections a tracked restart replays (an accepted balance, an adjustment): like an extra repayment, they
  // change the balance on their own date and the interest from the next period.
  const corrections = (anchor.corrections ?? []).filter((c) => compareDates(c.date, anchor.date) > 0 && compareDates(c.date, req.to) <= 0 && c.deltaMinor !== 0).sort((a, b) => compareDates(a.date, b.date));
  for (const e of normalized.events) {
    if (compareDates(e.date, anchor.date) <= 0) continue;
    if (e.kind === "lender-interest-charge") continue; // evidence for reconciliation, not an input
    if (isOffsetStateEventKind(e.kind)) return block("offsets-need-daily-engine", "Offset balances change interest day by day; use bench-daily.", e.date);
    if (!dateSet.has(e.date)) {
      if (e.kind === "extra-repayment") { between.push(e); continue; }
      return block("irregular-event", `A ${e.kind} on ${e.date} falls between payment dates; use bench-daily.`, e.date);
    }
    byDate.set(e.date, [...(byDate.get(e.date) ?? []), e]);
  }

  const rates = rateTable(model.rates);
  if (profile.rateEffectiveTiming === "on-accrual-effective-date") {
    const periodStarts = [anchor.date, ...dates];
    for (const change of rates.changes) {
      const inside = dates.find((d, i) => compareDates(change.accrualEffectiveFrom, periodStarts[i]) > 0 && compareDates(change.accrualEffectiveFrom, d) < 0);
      if (inside) return block("mid-period-rate-change", `A rate takes effect on ${change.accrualEffectiveFrom}, inside a payment period; use bench-daily or rates effective from the next period.`, change.accrualEffectiveFrom);
    }
  }

  const amortMonths = amortizationMonths(model);
  const totalPayments = amortMonths !== null ? paymentCount(profile.repaymentFrequency, amortMonths) : null;
  let paymentsMade = all.filter((d) => compareDates(d, anchor.date) <= 0).length;
  const components = cashComponents(model.components);
  const componentCash = components.reduce((s, c) => s + c.amountMinor, 0);
  const capitalized = capitalizedComponents(model.components);

  let balance = anchor.principalMinor;
  let carry: Dec = anchor.carriedRemainder ? dec(anchor.carriedRemainder) : DEC_ZERO;
  let payment: number | null = anchor.scheduledPaymentMinor ?? null;
  let stopped = false;
  let paidOff = false;
  const events: ModelEvent[] = [];
  /** Overdue instalments at the anchor (./arrears.ts); every event keeps the overdue principal within its balance. */
  let arrears: ArrearsState = arrearsState(anchor.arrears);
  const emit = (e: Omit<ModelEvent, "diagnostics"> & { diagnostics?: ModelEvent["diagnostics"] }) => {
    arrears = arrearsWithinBalance(arrears, e.balanceAfterMinor);
    events.push({ diagnostics: {}, ...e });
  };
  const constantInstallment =
    profile.amortization === "constant-principal" && totalPayments
      ? toMinor(div(decInt(terms.openingPrincipalMinor), decInt(totalPayments), WORKING_SCALE, "half-even"), 0, profile.rounding.paymentRounding)
      : null;
  // Progressive principal: a contractual principal series by instalment number (design 06 §1.1).
  const growth = progressiveGrowth(model);
  if (profile.amortization === "progressive-principal" && (!growth || !totalPayments)) {
    return block("missing-payment", "Progressive principal needs its principal growth per repayment and a term.");
  }
  let basis = growth && totalPayments ? initialProgressiveBasis(model, growth, anchor, all, totalPayments) : null;

  let periodStart = anchor.date;
  /**
   * Per-period interest is the balance at the start of the period times the periodic rate. An extra repayment between
   * payment dates lowers the balance on its own date but not the interest of the period it falls in.
   */
  let periodOpening = balance;
  /**
   * Overdue instalments at the anchor (./arrears.ts): the interest is held apart and earns nothing; the principal is in
   * `balance`, so the next period's interest still runs on it. Collections dated up to a due date are paid just before
   * that date's scheduled payment, each on its own date: a principal change inside a period only counts from the next
   * period, so this is the same as paying it on the day. They are paid in date order with the extra repayments and
   * corrections (`applyBetween`), each before a balance change on the same day.
   */
  const pendingCollections = [...collectionsByDate(anchor.arrears, anchor.date, req.to)].flatMap(([date, amounts]) => amounts.map((amountMinor) => ({ date, amountMinor })));
  const collectArrears = (limit: IsoDate, inclusive = true) => {
    const due = (date: IsoDate) => { const order = compareDates(date, limit); return order < 0 || (order === 0 && inclusive); };
    while (pendingCollections.length && due(pendingCollections[0].date)) {
      const c = pendingCollections.shift()!;
      const split = splitCollection(arrears, c.amountMinor, balance);
      if (split.interestMinor + split.feesMinor + split.principalMinor === 0) continue;
      arrears = split.left;
      emit(collectionEvent(c.date, split, balance, anchor.arrears!));
      balance -= split.principalMinor;
    }
  };
  let nextBetween = 0;
  let nextCorrection = 0;
  /**
   * Apply the extra repayments and corrections dated before `limit` (or up to and including it when `inclusive`). One
   * that clears the principal never ends the loan by itself: the period it falls in still owes its interest, paid on
   * the next due date.
   */
  const applyBetween = (limit: IsoDate, inclusive: boolean): SimulationResult | null => {
    const due = (date: IsoDate) => { const order = compareDates(date, limit); return order < 0 || (order === 0 && inclusive); };
    while (!stopped) {
      const e = nextBetween < between.length && due(between[nextBetween].date) ? between[nextBetween] : null;
      const c = nextCorrection < corrections.length && due(corrections[nextCorrection].date) ? corrections[nextCorrection] : null;
      // Overdue collections dated up to the next balance change are paid first, so every change sees the balance of its day.
      const next = e && c ? (compareDates(e.date, c.date) <= 0 ? e.date : c.date) : e?.date ?? c?.date ?? null;
      if (next) collectArrears(next);
      else collectArrears(limit, inclusive);
      if (!e && !c) break;
      const b = balance;
      if (e && (!c || compareDates(e.date, c.date) <= 0)) {
        nextBetween++;
        if (e.amountMinor > balance) return fail({ code: "credit-balance", classification: "review", date: e.date, message: `An extra repayment of ${e.amountMinor} exceeds the ${balance} owed.` });
        balance -= e.amountMinor;
        emit({ date: e.date, type: "extra-repayment", certainty: e.certainty, ref: e.ref, cashMovementMinor: -e.amountMinor, principalMovementMinor: -e.amountMinor, interestMinor: 0, feesMinor: 0, balanceBeforeMinor: b, balanceAfterMinor: balance, lines: [{ kind: "principal", amountMinor: e.amountMinor }], diagnostics: { betweenPaymentDates: !dateSet.has(e.date) } });
      } else if (c) {
        nextCorrection++;
        if (-c.deltaMinor > balance) return fail({ code: "credit-balance", classification: "review", date: c.date, message: `A balance correction of ${c.deltaMinor} exceeds the ${balance} owed.` });
        balance += c.deltaMinor;
        emit({ date: c.date, type: c.deltaMinor < 0 ? "extra-repayment" : "draw", certainty: "observed", ref: null, cashMovementMinor: 0, principalMovementMinor: c.deltaMinor, interestMinor: 0, feesMinor: 0, balanceBeforeMinor: b, balanceAfterMinor: balance, lines: [], diagnostics: { balanceCorrection: true } });
      }
    }
    return null;
  };
  /** Observed or assumed events on a payment date, after its scheduled payment (if any). */
  const applyDueDayEvents = (date: IsoDate, dayEvents: readonly EngineEvent[]): SimulationResult | null => {
    for (const e of dayEvents) {
      const b = balance;
      if (e.kind === "extra-repayment" || e.kind === "repayment") {
        if (e.amountMinor > balance) return fail({ code: "credit-balance", classification: "review", date, message: `An extra repayment of ${e.amountMinor} exceeds the ${balance} owed.` });
        balance -= e.amountMinor;
        emit({ date, type: "extra-repayment", certainty: e.certainty, ref: e.ref, cashMovementMinor: -e.amountMinor, principalMovementMinor: -e.amountMinor, interestMinor: 0, feesMinor: 0, balanceBeforeMinor: b, balanceAfterMinor: balance, lines: [{ kind: "principal", amountMinor: e.amountMinor }], diagnostics: {} });
        if (balance === 0) { paidOff = true; stopped = true; }
      } else if (e.kind === "draw") {
        balance += e.amountMinor;
        emit({ date, type: "draw", certainty: e.certainty, ref: e.ref, cashMovementMinor: e.amountMinor, principalMovementMinor: e.amountMinor, interestMinor: 0, feesMinor: 0, balanceBeforeMinor: b, balanceAfterMinor: balance, lines: [{ kind: "draw", amountMinor: e.amountMinor }], diagnostics: {} });
      } else if (e.kind === "fee") {
        if (e.capitalized) balance += e.amountMinor;
        emit({ date, type: "fee", certainty: e.certainty, ref: e.ref, cashMovementMinor: e.capitalized ? 0 : -e.amountMinor, principalMovementMinor: e.capitalized ? e.amountMinor : 0, interestMinor: 0, feesMinor: e.amountMinor, balanceBeforeMinor: b, balanceAfterMinor: balance, lines: [{ kind: "fee", amountMinor: e.amountMinor }], diagnostics: { treatment: e.capitalized ? "capitalized" : "cash-paid", sameDayStep: "external-cash" } });
      }
    }
    return null;
  };
  const firedRateRecasts = new Set<(typeof rates.changes)[number]>();
  let unpaidInterest = Math.max(anchor.unpaidInterestMinor ?? 0, 0);
  for (const date of dates) {
    if (stopped) break;
    // A contract recast date, or the day after an interest-only phase ends, in this period: the new series (and a
    // recast level payment) starts from the balance at the start of that day, before anything paid on or after it.
    const contractDate = model.paymentRecasts.map((r) => r.date).filter((d) => compareDates(d, periodStart) > 0 && compareDates(d, date) <= 0).sort().at(-1) ?? null;
    const phaseEnd = model.phases.map((p) => p.to).filter((d) => compareDates(d, periodStart) >= 0 && compareDates(d, date) < 0).sort().at(-1) ?? null;
    // Both in one period: the later day wins, as the daily engine applies them in date order.
    const phaseDay = phaseEnd ? addDays(phaseEnd, 1) : null;
    const basisDay = contractDate && phaseDay ? (compareDates(contractDate, phaseDay) >= 0 ? contractDate : phaseDay) : contractDate ?? phaseDay;
    if (basisDay) {
      const early = applyBetween(basisDay, false);
      if (early) return early;
    }
    const balanceAtBasisDay = balance;
    const betweenProblem = applyBetween(date, false);
    if (betweenProblem) return betweenProblem;
    // Collections on the due date itself are paid just before its scheduled payment.
    collectArrears(date);
    const rate = rates.rateOn(periodStart);
    if (!rate) return fail({ code: "rate-gap", classification: "blocked", date: periodStart, message: `No rate applies on ${periodStart}.` });
    const r = periodicRate(profile.rateQuote, rate, ppy);

    // Payment changes due by this payment: lender-provided amounts, rate-change and annual recasts, end of interest-only.
    for (const e of byDate.get(date) ?? []) if (e.kind === "payment-change") payment = e.amountMinor;
    const recastReasons: string[] = [];
    // A rate change recasts at the first payment on or after its payment date whose period accrues
    // at the new rate. A payment date that falls on a boundary still accruing the old rate (the
    // default, when it equals the accrual date) waits for the next payment, never recasting at the old rate.
    const recastChange = rates.changes.slice(1).find((change) =>
      !firedRateRecasts.has(change) && recastPolicyFor(change, profile) === "on-rate-change" &&
      compareDates(paymentEffectiveDate(change), anchor.date) > 0 &&
      compareDates(change.accrualEffectiveFrom, periodStart) <= 0 && compareDates(paymentEffectiveDate(change), date) <= 0);
    if (recastChange) {
      firedRateRecasts.add(recastChange);
      recastReasons.push("rate-change");
    }
    if (profile.recast === "annual" && annualRecastDates(terms.firstPaymentDate, periodStart, date).length > 0) recastReasons.push("annual");
    if (model.phases.some((p) => compareDates(p.to, periodStart) >= 0 && compareDates(p.to, date) < 0)) recastReasons.push("interest-only-phase-end");
    // A dated contractual recast takes effect from the first payment on or after its date.
    if (model.paymentRecasts.some((r) => compareDates(r.date, periodStart) > 0 && compareDates(r.date, date) <= 0)) recastReasons.push("contract-date");

    const inPhase = interestOnlyPhaseOn(model.phases, date) !== null;
    if (growth && basis && !inPhase && (recastReasons.includes("contract-date") || recastReasons.includes("interest-only-phase-end"))) {
      // A new basis from the balance at the start of the day, over the instalments left; a rate change never starts one.
      const reason = basisDay === contractDate ? "contract-date" : "interest-only-phase-end";
      const previous = basis;
      basis = progressiveBasis(model, growth, all.indexOf(date) + 1, balanceAtBasisDay, totalPayments!, reason);
      emit({
        date, type: "recast", certainty: "contractual", ref: null, cashMovementMinor: 0, principalMovementMinor: 0, interestMinor: 0, feesMinor: 0,
        balanceBeforeMinor: balanceAtBasisDay, balanceAfterMinor: balanceAtBasisDay, lines: [],
        diagnostics: { reasons: reason, progressiveBasisStartNo: basis.startNo, previousFirstPrincipal: toDecString(previous.first), firstPrincipal: toDecString(basis.first) },
      });
    }
    if (!inPhase && (payment === null || recastReasons.length > 0) && profile.amortization !== "constant-principal" && !growth) {
      const previous = payment;
      // The first level payment comes from the period's opening balance (an extra repayment before the first due date
      // never resizes it); a dated recast from the balance at the start of its day; any other recast from the balance now.
      const recastBalance = recastReasons.length === 0 ? periodOpening : basisDay && (recastReasons.includes("contract-date") || recastReasons.includes("interest-only-phase-end")) ? balanceAtBasisDay : balance;
      const derived = derivePaymentV1({
        model, balanceMinor: recastBalance, annualRate: rate,
        remainingPayments: totalPayments === null ? 0 : Math.max(totalPayments - paymentsMade, 1),
        remainingMonths: amortMonths === null ? 0 : Math.max(amortMonths - wholeMonthsBetween(terms.openingDate, periodStart), 1),
        currentPaymentMinor: payment,
      });
      if (!derived.ok) return block("missing-payment", derived.reason, date);
      const cap = recastChange ? recastChange.paymentCap : null;
      const capped = applyPaymentCap(derived.minor, previous, cap, profile, digits);
      payment = capped.minor;
      if (previous !== null) {
        emit({
          date, type: "recast", certainty: "contractual", ref: null, cashMovementMinor: 0, principalMovementMinor: 0, interestMinor: 0, feesMinor: 0,
          balanceBeforeMinor: balance, balanceAfterMinor: balance, lines: [],
          diagnostics: { reasons: recastReasons.join(","), previousPaymentMinor: previous, recalculatedPaymentMinor: capped.uncappedMinor, paymentMinor: capped.minor, capped: capped.capped, capMaxMinor: capped.capMaxMinor, annualRate: toDecString(rate) },
        });
      }
    }

    // Interest for the period, rounded at posting; carried remainder only under carry-full-precision.
    // Formed exactly where the quote allows (periodInterestAt), so no pre-rounded rate leaks in.
    const exact = add(periodInterestAt(profile.rateQuote, rate, ppy, fromMinor(periodOpening, digits), WORKING_SCALE, "half-even"), carry);
    const posted = round(exact, digits, profile.rounding.interestPostingRounding);
    // Interest a short payment left unpaid before the anchor (a tracked restart) is owed with the first instalment.
    const interest = toMinor(posted, digits, "down") + unpaidInterest;
    unpaidInterest = 0;
    carry = profile.rounding.balancePrecision === "carry-full-precision" ? sub(exact, posted) : DEC_ZERO;

    if (balance === 0 && interest === 0) {
      // Cleared before this due date with nothing left to pay for the period. A draw, capitalized fee or upward
      // balance correction on the day reopens the loan: it stays owed, and the repayments go on from the next period.
      const dueDay = byDate.get(date) ?? [];
      const raisedOnDay = corrections.slice(nextCorrection).some((c) => c.date === date && c.deltaMinor > 0);
      if (!raisedOnDay && !dueDay.some((e) => e.kind === "draw" || (e.kind === "fee" && e.capitalized))) {
        paidOff = true;
        stopped = true;
        break;
      }
      const reopened = applyDueDayEvents(date, dueDay) ?? applyBetween(date, true);
      if (reopened) return reopened;
      periodStart = date;
      periodOpening = balance;
      continue;
    }
    const scheduledPrincipal = growth && basis && !inPhase ? Math.min(progressivePrincipalFor(model, growth, basis, all.indexOf(date) + 1), balance) : null;
    const level = inPhase ? interest : scheduledPrincipal !== null ? scheduledPrincipal + interest : profile.amortization === "constant-principal" ? (constantInstallment ?? 0) + interest : payment!;
    const contractualFinal = date === lastContractual;
    const owed = balance + interest;
    const decision = finalDecision({ policy: profile.finalPayment, owedMinor: owed, levelMinor: level, contractualFinal });
    const alloc = allocate({
      paymentMinor: decision.paymentMinor + componentCash,
      interestMinor: interest,
      components: components.map((c) => ({ kind: c.kind, amountMinor: c.amountMinor })),
      outstandingPrincipalMinor: balance,
      negativeAmortizationAllowed: profile.negativeAmortizationAllowed,
    });
    if (!alloc.ok) {
      return fail({ code: alloc.reason === "negative-amortization" ? "negative-amortization" : "credit-balance", classification: alloc.classification, date, message: `Payment on ${date}: ${alloc.reason}.` });
    }
    const before = balance;
    balance = balance - alloc.principalMinor + alloc.capitalizedInterestMinor;
    emit({
      date,
      type: decision.kind === "regular" || decision.kind === "continue" ? "repayment" : "final-payment",
      certainty: "scheduled",
      ref: null,
      cashMovementMinor: -(decision.paymentMinor + componentCash),
      principalMovementMinor: balance - before,
      interestMinor: interest,
      feesMinor: componentCash,
      balanceBeforeMinor: before,
      balanceAfterMinor: balance,
      lines: alloc.lines,
      diagnostics: {
        periodStart, annualRate: toDecString(rate), periodicRate: toDecString(round(r, 12, "half-even")), interestExact: toDecString(exact),
        // The exact annual rate this period's interest used (O2), for display; never a UI lookup.
        effectiveAnnualRateDecimal: toPlainString(rate),
        interestRatesDecimal: toPlainString(rate),
        carriedRemainder: toDecString(carry), decision: decision.kind, interestOnly: inPhase,
        negativeAmortizationMinor: alloc.capitalizedInterestMinor,
        ...(scheduledPrincipal !== null && basis ? { installmentNo: all.indexOf(date) + 1, scheduledPrincipalMinor: scheduledPrincipal, progressiveBasis: basis.source } : {}),
      },
    });
    if (alloc.capitalizedInterestMinor > 0) {
      // A marker, not a movement: the repayment event above already carries the balance change.
      emit({ date, type: "negative-amortization", certainty: "modelled", ref: null, cashMovementMinor: 0, principalMovementMinor: 0, interestMinor: 0, feesMinor: 0, balanceBeforeMinor: balance, balanceAfterMinor: balance, lines: [], diagnostics: { unpaidInterestCapitalizedMinor: alloc.capitalizedInterestMinor } });
    }
    paymentsMade++;
    if (decision.balloonMinor > 0) {
      emit({ date, type: "balloon", certainty: "contractual", ref: null, cashMovementMinor: -balance, principalMovementMinor: -balance, interestMinor: 0, feesMinor: 0, balanceBeforeMinor: balance, balanceAfterMinor: 0, lines: [{ kind: "principal", amountMinor: balance }], diagnostics: { policy: "contractual-balloon" } });
      balance = 0;
    }
    if (decision.residualMinor > 0) {
      emit({ date, type: "residual", certainty: "contractual", ref: null, cashMovementMinor: 0, principalMovementMinor: 0, interestMinor: 0, feesMinor: 0, balanceBeforeMinor: balance, balanceAfterMinor: balance, lines: [], diagnostics: { residualMinor: balance } });
    }
    if (decision.paidOff) paidOff = true;
    if (!decision.continues) stopped = true;

    // Recurring capitalized fees join the debt on each payment date, after the payment (so they bear
    // interest from the next period).
    if (!paidOff) {
      for (const fee of capitalized) {
        const b = balance;
        balance += fee.amountMinor;
        emit({ date, type: "fee", certainty: "contractual", ref: null, cashMovementMinor: 0, principalMovementMinor: fee.amountMinor, interestMinor: 0, feesMinor: fee.amountMinor, balanceBeforeMinor: b, balanceAfterMinor: balance, lines: [{ kind: "fee", amountMinor: fee.amountMinor }], diagnostics: { treatment: "capitalized", label: fee.label } });
      }
    }

    // Observed or assumed events on this payment date, after the scheduled payment.
    const dueDayProblem = applyDueDayEvents(date, byDate.get(date) ?? []);
    if (dueDayProblem) return dueDayProblem;
    // Corrections dated on the due date itself, after its payment: they count from the next period.
    if (!stopped) {
      const onDue = applyBetween(date, true);
      if (onDue) return onDue;
    }
    periodStart = date;
    periodOpening = balance;
  }
  if (!stopped) {
    const trailing = applyBetween(req.to, true);
    if (trailing) return trailing;
  }
  // Overdue amounts stay owed after a payoff: the overdue interest (and any principal left) is still collected.
  collectArrears(req.to);
  // An overdue collection that cleared the balance after the last due date pays the loan off once nothing is owed: no
  // overdue or carried interest, and no interest for the period it falls in (a zero-rate loan).
  const periodInterestOwed = () => {
    const rate = rates.rateOn(periodStart);
    if (!rate) return 1;
    const exact = add(periodInterestAt(profile.rateQuote, rate, ppy, fromMinor(periodOpening, digits), WORKING_SCALE, "half-even"), carry);
    return toMinor(round(exact, digits, profile.rounding.interestPostingRounding), digits, "down");
  };
  if (anchor.arrears && !paidOff && balance === 0 && arrearsCharges(arrears) === 0 && unpaidInterest === 0 && periodInterestOwed() === 0) paidOff = true;

  return {
    ok: true,
    events,
    offsetStates: [],
    periods: monthlySummaries(events, anchor.principalMinor),
    closing: { date: req.to, principalMinor: balance, accruedInterestMinor: 0, accruedInterestExact: "0", carriedRemainder: toDecString(carry), scheduledPaymentMinor: payment, paidOff: paidOff && arrearsCharges(arrears) === 0 },
    versions,
  };
}

/**
 * Why the per-period engine would refuse this loan's what-if draws or fees, or null (eligibility shares it, so the two
 * never disagree). Extra repayments may fall on any date; a draw or fee between repayment dates would bear interest for
 * part of a period, which per-period interest cannot charge.
 */
export function periodicAssumptionProblem(model: LoanModelSnapshot): string | null {
  const { terms, profile } = model;
  const candidates = model.assumptions.filter((a) => a.kind === "draw" || a.kind === "fee");
  if (candidates.length === 0 || !terms.firstPaymentDate) return null;
  const spec = repaymentScheduleSpec(profile.repaymentFrequency, terms.firstPaymentDate, profile.shortMonth);
  if (!spec) return null;
  const to = addMonths(terms.firstPaymentDate, (amortizationMonths(model) ?? 600) + 12);
  const normalized = normalizeEvents([], candidates, { after: terms.openingDate, to }, profile.eventOrder);
  if (!normalized.ok) return null;
  const dates = new Set(generateSchedule(spec, { from: terms.firstPaymentDate, to }));
  const between = normalized.events.find((e) => !dates.has(e.date));
  return between ? `A ${between.kind} on ${between.date} falls between repayment dates; interest worked out per repayment period can't charge it for part of a period.` : null;
}
