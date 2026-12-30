import { runTerms, type LoanTrial, type TrialResult } from "@/features/assets-debt/lib/loanTrial";
import { percentToFraction } from "@/features/assets-debt/lib/money";
import { addOffset, dailyEngineReason, derivedFirstPaymentDate, newSimulation, openingRate, simKey, switchToDayByDay, type SimAssumption, type SimulationState } from "@/features/assets-debt/lib/simulatorModel";
import { money } from "@/features/financial-insights/format";
import { summarizeLoanEvents } from "@/lib/assets-debt/services/loanSummaryEvents";
import { formatDay } from "@/lib/financial-insights/period";
import { addDays, addMonths } from "@/lib/financial-models/calendar/dates";
import type { AiToolInput, ToolCell, ToolResult } from "./definitions";
import { toMinor } from "./narrow";
import { fold, pick, type Runner } from "./shared";
import { ToolError, type LoanFact } from "./source";

/** What a loan would cost, as it is and with something changed. Every figure comes from the calculation of the Loans page; here its inputs are put together and its results compared. */

type Input = AiToolInput<"simulate_loan">;
type Version = NonNullable<Input["versions"]>[number];
type Change = NonNullable<Version["changes"]>[number];
type Outcome = { label: string; interest: number; paid: number; fees: number; payoff: string | null; left: number; repayment: string | null; last: { date: string; amount: number } | null; /** What the loan makes of a repayment chosen here later on. */ held: string[]; run: Extract<TrialResult, { ok: true }> };

const EVERY = { week: "weekly", "two-weeks": "fortnightly", month: "monthly", quarter: "quarterly", year: "annual" } as const;
const AS_IS = "as it is", MONTH_DAYS = 30.4375, TRIED = "trial";

function fraction(percent: string): string {
  const parsed = percentToFraction(percent);
  if (!parsed.ok || parsed.value === null) throw new ToolError("Give a rate as a plain percentage, such as 5.4.");
  return parsed.value;
}

function newLoan(input: Input, today: string): LoanTrial {
  const { amount, rate_percent, term_months } = input, start = input.start_date ?? today;
  if (!amount || rate_percent === undefined || !term_months) throw new ToolError("Give loan for one on the Loans page, or amount, rate_percent and term_months for a new one.");
  if (input.first_payment && input.first_payment <= start) throw new ToolError(`first_payment has to be after ${start}, when the loan starts.`);
  const simulation: SimulationState = {
    ...newSimulation({ currency: "USD", minorDigits: 2, today: start }), principalMinor: toMinor(amount), termMonths: term_months, startDate: start, firstPaymentDate: input.first_payment ?? null,
    rates: [{ ...openingRate(start), annualRateDecimal: fraction(rate_percent) }],
  };
  return { simulation, tracked: false, changesFrom: addDays(start, 1), run: (sim) => runTerms(sim) };
}

/** The terms with one change more. Amounts are given in hundredths and kept in the loan's own digits. */
function withChange(sim: SimulationState, change: Change, trial: LoanTrial, earliest: string): SimulationState {
  if (change.date && change.date < earliest) throw new ToolError(`Changes count from ${earliest} on; ${change.date} is before that.`);
  // The first repayment is worked out on its day, from what is owed then: an extra one before it would lower the repayment instead of ending the loan sooner.
  const first = derivedFirstPaymentDate(sim), usual = change.do === "extra" && first >= trial.changesFrom ? addDays(first, 1) : trial.changesFrom;
  const date = !change.date ? usual : change.date > trial.changesFrom ? change.date : trial.changesFrom, own = (text: string) => Math.round(toMinor(text) * 10 ** (sim.minorDigits - 2));
  if (change.until && change.until < date) throw new ToolError("until has to be after the first date.");
  if (change.until && !change.every) throw new ToolError("until goes with every: without it a change is made once.");
  if (change.every && (change.do === "rate" || change.do === "repayment")) throw new ToolError(`every is for extra and offset. A new ${change.do} stays from its date on.`);
  if (change.do === "rate") {
    if (change.rate_percent === undefined) throw new ToolError("A rate change needs rate_percent.");
    const rates = [...sim.rates.filter((r, i) => i === 0 || r.accrualEffectiveFrom !== date), { ...openingRate(date), annualRateDecimal: fraction(change.rate_percent) }];
    return { ...sim, rates: [rates[0], ...rates.slice(1).sort((a, b) => a.accrualEffectiveFrom.localeCompare(b.accrualEffectiveFrom))] };
  }
  if (!change.amount || !toMinor(change.amount)) throw new ToolError(`${change.do} needs an amount above zero.`);
  const add = (to: SimulationState, kind: SimAssumption["kind"], offsetAccountId: string | null = null, effectiveFrom = date): SimulationState => ({
    ...to, assumptions: [...to.assumptions, {
      key: simKey(TRIED), kind, effectiveFrom, amountMinor: own(change.amount!), feeTreatment: null, offsetAccountId, note: null,
      // Far beyond the end of any loan: the calculation stops when it is paid off.
      recurrence: change.every ? { frequency: EVERY[change.every], until: change.until ?? addMonths(date, 1200) } : null,
    }],
  });
  if (change.do === "extra") return add(sim, "extra-repayment");
  if (change.do === "repayment") {
    // It takes the place of one that counts from the same day.
    const counts = (day: string) => trial.countsFrom?.(day) ?? day, from = counts(date);
    return add({ ...sim, assumptions: sim.assumptions.filter((a) => a.kind !== "payment-change" || counts(a.effectiveFrom) !== from) }, "payment-change", null, from);
  }
  const there = sim.offsets.find((o) => o.effectiveTo === null || o.effectiveTo > date);
  if (there) return add(sim, "offset-deposit", there.placeholderAccountId);
  const made = addOffset(sim);
  return add(made.sim, "offset-deposit", made.offset.placeholderAccountId);
}

/** By date, so that of two that come to count from the same day the later one stays. Without a date it is from the first day on. */
const inOrder = (changes: Change[]): Change[] => [...changes].sort((a, b) => (a.date ?? "").localeCompare(b.date ?? ""));

/** A new rate works out the repayment again. One that is chosen here for the same day is meant to be the one that is paid, so that rate leaves it alone. */
function chosenRepaymentStays(sim: SimulationState): SimulationState {
  const days = new Set(sim.assumptions.filter((a) => a.kind === "payment-change" && a.key.startsWith(TRIED)).map((a) => a.effectiveFrom));
  return { ...sim, rates: sim.rates.map((r, i) => (i && days.has(r.paymentEffectiveFrom ?? r.accrualEffectiveFrom) ? { ...r, paymentRecalcPolicy: "never" as const } : r)) };
}

/**
 * Refuses a chosen repayment that the loan works out again before it is ever paid: on a day its contract names, each year, or when an
 * interest-only time ends. The figures would be those of another repayment than the one asked about. One that is paid for a while and
 * then worked out again is told. Each counts only until the next repayment that is given, and what is paid while only interest is due
 * is not the chosen one.
 */
function mustBePaid(label: string, sim: SimulationState, events: Outcome["run"]["events"]): string[] {
  const held: string[] = [], given = sim.assumptions.filter((a) => a.kind === "payment-change" && a.enabled !== false).sort((a, b) => a.effectiveFrom.localeCompare(b.effectiveFrom));
  for (const [i, chosen] of given.entries()) {
    if (!chosen.key.startsWith(TRIED)) continue;
    const next = given[i + 1]?.effectiveFrom;
    const again = events.find((e) => e.eventType === "recast" && e.date >= chosen.effectiveFrom && (!next || e.date < next) && e.diagnostics?.previousPaymentMinor === chosen.amountMinor && e.diagnostics?.paymentMinor !== chosen.amountMinor);
    if (!again) continue;
    if (events.some((e) => e.eventType === "repayment" && e.date >= chosen.effectiveFrom && e.date < again.date && e.diagnostics?.overdueCollection !== true && e.diagnostics?.interestOnly !== true)) { held.push(`${label}: the loan's own terms work the repayment out again on ${formatDay(again.date)}, so the chosen one is paid only until then.`); continue; }
    throw new ToolError(`"${label}": the loan's own terms work the repayment out again on ${formatDay(again.date)}, before the chosen one is ever paid. Give the repayment a date after that.`);
  }
  return held;
}

/**
 * Whether a repayment given for the day of a new rate lets the refused offset be calculated. It is tried, not guessed: the contract can
 * have the repayment worked out again on the same day, which a given one does not stop.
 */
function ownRepaymentHelps(sim: SimulationState, trial: LoanTrial, reason: string): boolean {
  const date = sim.rates.slice(1).map((r) => r.paymentEffectiveFrom ?? r.accrualEffectiveFrom).find((day) => reason.includes(day)), usual = date ? trial.run(trial.simulation) : null;
  const paid = usual?.ok ? usual.events.find((e) => e.eventType === "repayment" && e.date >= trial.changesFrom) : undefined;
  if (!date || !paid) return false;
  const given: SimAssumption = { key: simKey(TRIED), kind: "payment-change", effectiveFrom: date, recurrence: null, amountMinor: -paid.cashMovementMinor, feeTreatment: null, offsetAccountId: null, note: null };
  return trial.run(chosenRepaymentStays({ ...sim, assumptions: [...sim.assumptions, given] })).ok;
}

/** Counted from `since` on: only what is still to come of a loan there is, all of a new one. */
function outcome(label: string, sim: SimulationState, trial: LoanTrial, since: string | null): Outcome {
  const run = trial.run(sim);
  const dated = sim.profile.repaymentDerivation === "dated-cashflow-annuity" && sim.offsets.length > 0;
  if (!run.ok) throw new ToolError(`${label === AS_IS ? "This loan" : `"${label}"`} cannot be calculated: ${run.reason.replace(/\.$/, "")}.${label !== AS_IS && dated ? ` An extra repayment can be tried instead${ownRepaymentHelps(sim, trial, run.reason) ? ", or the offset with a repayment of its own from that day on" : ""}.` : ""}`);
  const held = mustBePaid(label, sim, run.events);
  const cents = (minor: number) => Math.round(minor * 10 ** (2 - sim.minorDigits)), today = since ?? "0001-01-01";
  const summary = summarizeLoanEvents(run.events, { today, forecastFrom: sim.startDate, paidOffOn: null, startingPrincipalMinor: sim.principalMinor ?? 0 });
  // A payment assumed for what is overdue is still to come, whatever its date.
  const ahead = run.events.filter((e) => e.date > today || e.diagnostics?.overdueCollection === true), out = ahead.filter((e) => ["repayment", "final-payment", "extra-repayment", "balloon"].includes(e.eventType) || (e.eventType === "fee" && e.cashMovementMinor < 0));
  const regular = ahead.filter((e) => e.eventType === "repayment" && e.diagnostics?.overdueCollection !== true).map((e) => ({ date: e.date, amount: cents(-e.cashMovementMinor) }));
  const steps = regular.filter((r, i) => i === 0 || r.amount !== regular[i - 1].amount), end = out.filter((e) => e.eventType === "final-payment" || e.eventType === "balloon").at(-1), usual = regular.at(-1)?.amount ?? 0;
  const repayment = !steps.length ? null : steps.length > 4 ? `${money(steps[0].amount)} at first, ${money(usual)} at the end` : steps.map((s, i) => (i ? `${money(s.amount)} from ${formatDay(s.date)}` : money(s.amount))).join(", then ");
  return {
    label, run, held, repayment, interest: cents(summary.totalInterestMinor - summary.interestToDateMinor), paid: cents(out.reduce((s, e) => s - e.cashMovementMinor, 0)), fees: cents(ahead.reduce((s, e) => s + e.feesMinor, 0)),
    payoff: summary.payoffDate, left: cents(run.events.at(-1)?.balanceAfterMinor ?? 0), last: end && cents(-end.cashMovementMinor) > usual * 1.5 ? { date: end.date, amount: cents(-end.cashMovementMinor) } : null,
  };
}

function sooner(from: string | null, to: string | null): string | null {
  if (!from || !to || from === to) return null;
  const days = (Date.parse(from) - Date.parse(to)) / 86_400_000, months = Math.round(Math.abs(days) / MONTH_DAYS), years = Math.floor(months / 12), rest = months % 12, count = (n: number, what: string) => (n ? [`${n} ${what}${n === 1 ? "" : "s"}`] : []);
  return `${[...count(years, "year"), ...count(rest, "month")].join(" ") || "less than a month"} ${days > 0 ? "sooner" : "later"}`;
}

const pickLoan = (all: LoanFact[], name: string): LoanFact => {
  if (!all.length) throw new ToolError("There is no loan on the Loans page. For a new one give amount, rate_percent and term_months.");
  const loan = pick(all, name, (l) => l.name, "loan");
  if (loan.state === "paid off" || loan.state === "not usable") throw new ToolError(`${loan.name} is ${loan.state === "paid off" ? "paid off" : "not complete on the Loans page"}, so there is nothing to try.`);
  return loan;
};

export const simulateLoan: Runner<"simulate_loan"> = async (source, input): Promise<ToolResult> => {
  const terms = ["amount", "rate_percent", "term_months", "start_date", "first_payment"] as const, given = terms.filter((k) => input[k] !== undefined);
  if (input.loan && given.length) throw new ToolError(`${given.join(", ")} ${given.length === 1 ? "describes" : "describe"} a new loan. For ${input.loan} put what is different under versions, as changes.`);
  const fact = input.loan ? pickLoan(await source.loans(), input.loan) : null;
  if (fact && (!fact.id || !source.loanTrial)) throw new ToolError(`The terms of ${fact.name} cannot be read here.`);
  const trial = fact ? await source.loanTrial!(fact.id!) : newLoan(input, source.today);
  if (trial.simulation.shape === "revolving-credit") throw new ToolError(`${fact!.name} is a line of credit, which has no fixed plan to compare with. Its page on Loans can simulate it.`);
  // For a loan there is, today still counts, from the next day on. For a new one, everything after its start.
  const earliest = fact ? source.today : trial.simulation.startDate, since = fact ? source.today : null, versions = input.versions ?? [], used = new Set([AS_IS]);

  const asked = versions.map((v, i) => {
    const name = v.name?.trim() || (versions.length === 1 ? "with changes" : `version ${i + 1}`);
    let label = name;
    for (let n = i + 1; used.has(fold(label)); n++) label = `${name} (${n})`;
    used.add(fold(label));
    const { amount, rate_percent, term_months, changes = [] } = v, own = amount ?? rate_percent ?? term_months;
    if (fact && own !== undefined) throw new ToolError(`${fact.name} has its amount and term already. Use changes: a new rate, another repayment, an extra one or an offset.`);
    if (own === undefined && !changes.length) throw new ToolError(`"${label}" changes nothing. Give it changes${fact ? "" : ", or another amount, rate_percent or term_months"}.`);
    const start = own === undefined ? trial.simulation : newLoan({ ...input, amount: amount ?? input.amount, rate_percent: rate_percent ?? input.rate_percent, term_months: term_months ?? input.term_months }, source.today).simulation;
    return { label, sim: chosenRepaymentStays(inOrder(changes).reduce((sim, c) => withChange(sim, c, trial, earliest), start)), changes };
  });
  // Compared by one method: otherwise a part of the difference would come from how interest is counted.
  const daily = trial.simulation.profile.accrual === "per-period" && asked.some((a) => dailyEngineReason(a.sim) !== null), by = (sim: SimulationState) => (daily ? switchToDayByDay(sim) : sim);
  const base = outcome(AS_IS, by(trial.simulation), trial, since), tried = asked.map((a) => outcome(a.label, by(a.sim), trial, since)), all = [base, ...tried];
  const s = fact?.schedule, differs = !!s && !daily && (Math.abs(s.interestLeftMinor - base.interest) > Math.max(100, base.interest / 1000) || s.payoffDate !== base.payoff);

  const at = (o: Outcome, day: string): number | null => { const e = o.run.events.filter((x) => x.date <= day).at(-1); return e ? Math.round(e.balanceAfterMinor * 10 ** (2 - trial.simulation.minorDigits)) : null; };
  const offsetAt = (o: Outcome, day: string): number => Math.round((o.run.offsetStates.filter((x) => x.date <= day).at(-1)?.totalBalanceMinor ?? 0) * 10 ** (2 - trial.simulation.minorDigits));
  const first = Number((since ?? trial.simulation.startDate).slice(0, 4)), last = Math.max(first, ...all.map((o) => Number((o.payoff ?? o.run.events.at(-1)?.date ?? `${first}`).slice(0, 4))));
  const ends = Array.from({ length: last - first + 1 }, (_, i) => `${first + i}-12-31`), offsets = all.filter((o) => o.run.offsetStates.some((x) => x.totalBalanceMinor > 0));
  const totals: Record<string, ToolCell> = {}, single = !tried.length;
  for (const o of all) {
    const key = (what: string) => (single ? what : `${o.label}: ${what}`), saved = base.interest - o.interest;
    totals[key("repayment")] = o.repayment; totals[key(fact ? "interest still to come" : "total interest")] = money(o.interest); totals[key(fact ? "still to pay in all" : "paid in all")] = money(o.paid);
    if (o.fees) totals[key("fees in it")] = money(o.fees);
    totals[key("paid off on")] = o.payoff ?? `not within its term, ${money(o.left)} is left`;
    if (o !== base) { totals[key(saved < 0 ? "more interest" : "interest saved")] = money(Math.abs(saved)); const time = sooner(base.payoff, o.payoff); if (time) totals[key("paid off")] = time; }
  }
  const early = asked.filter((a) => { const first = derivedFirstPaymentDate(a.sim); return first >= trial.changesFrom && a.changes.some((c) => c.do === "extra" && c.date && c.date <= first); }).map((a) => a.label);
  const did = (kind: Change["do"]) => asked.some((a) => a.changes.some((c) => c.do === kind));
  return {
    title: fact ? `What if: ${fact.name}` : `A loan of ${money(toMinor(input.amount!))}`, period: { from: since ?? trial.simulation.startDate, to: ends[ends.length - 1] }, totals,
    columns: ["year end", ...all.map((o) => (single ? "balance" : `balance, ${o.label}`)), ...offsets.map((o) => (single ? "in offset" : `in offset, ${o.label}`))],
    rows: ends.map((day) => [day, ...all.map((o) => { const b = at(o, day); return b === null ? null : money(b); }), ...offsets.map((o) => money(offsetAt(o, day)))]),
    notes: [
      "Only worked out here, by the calculation of the Loans page; nothing is saved.",
      ...(fact ? [trial.tracked ? "It goes on from the payments recorded in Actual." : "What was paid so far is calculated from the terms, not from recorded payments."] : ["A level monthly repayment with interest counted by the day. A lender can round or count a little differently."]),
      ...(trial.unread !== undefined || fact?.trackingUnread ? ["This loan follows its payments in Actual, but they could not be read now."] : []), ...(fact?.lent ? ["This is money lent out: interest here is received, not paid."] : []),
      ...(daily ? ["Something falls inside a repayment period, so all versions count interest by the day. The Loans page counts this loan by whole periods, so its own figures can differ a little."] : []),
      ...(differs ? [`The list of loans shows ${money(s!.interestLeftMinor)} of interest still to come${s!.payoffDate ? ` and ${s!.payoffDate} as payoff date` : ""}, because it goes on from another starting point.`] : []),
      ...all.flatMap((o) => (o.last ? [`${single ? "The" : `${o.label}: the`} last payment is ${money(o.last.amount)} on ${formatDay(o.last.date)}, far above the usual one.`] : [])),
      ...all.flatMap((o) => o.held),
      ...(early.length ? [`${early.join(", ")}: an extra payment up to the day of the first repayment lowers the regular repayment instead of ending the loan sooner, as on the Loans page.`] : []),
      ...(did("offset") ? [...(asked.some((a) => a.sim.profile.repaymentDerivation === "dated-cashflow-annuity" && a.changes.some((c) => c.do === "offset")) ? ["The regular repayment stays as it is without the offset; the offset lowers only the interest."] : []), "Money in an offset lowers the interest and still belongs to the user; an extra repayment is gone from their cash."] : []), ...(did("extra") || did("repayment") ? ["Some lenders charge for paying early, which is not counted."] : []),
      ...(did("rate") ? ["A new rate changes the repayment as the loan's settings say. Costs of changing the loan or the lender are not counted."] : []),
    ],
  };
};
