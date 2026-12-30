import { addDays } from "@/lib/financial-models/calendar/dates";
import { DATED_REPAYMENT_REFUSED, explainBlocks } from "@/lib/financial-models/loan/blockMessages";
import type { OffsetStatePoint } from "@/lib/financial-models/loan/model";
import type { DebtProjectionEvent } from "@/lib/financial-models/loan/projection";
import type { OffsetHistorySnapshot } from "@/lib/assets-debt/services/offsetHistoryService";
import type { ConnectionInstance } from "@/store/connection";
import { getDebt } from "./debtsApi";
import { projectWithOffsetSeed } from "./offsetSeed";
import { countsFrom, inputFor } from "./projectionInput";
import { detailToStates, isOffsetAssumptionKind, type SimAssumption, type SimulationState } from "./simulatorModel";
import { offsetHistoriesOf, readTrackedLoan, trackedLoanEvents } from "./trackedLoan";

/** A loan to try changes on: its terms, and the calculation the Loans page makes of them. Reads only, nothing is saved. */
export type LoanTrial = {
  simulation: SimulationState;
  /** Goes on from what really happened in Actual; otherwise everything is calculated from the terms. */
  tracked: boolean;
  /** It follows its payments in Actual, but they could not be read now: why. */
  unread?: string;
  /** The first day on which something can still be changed. */
  changesFrom: string;
  /** The day a change dated so really counts from, where a payment made early covers some days ahead. */
  countsFrom?(date: string): string;
  run(simulation: SimulationState): TrialResult;
};
export type TrialResult = { ok: true; events: readonly DebtProjectionEvent[]; offsetStates: readonly OffsetStatePoint[] } | { ok: false; reason: string };

/** A loan from its terms alone, as the simulator calculates it. */
export function runTerms(simulation: SimulationState, histories?: readonly OffsetHistorySnapshot[]): TrialResult {
  const input = inputFor(simulation, histories);
  if (!input) return { ok: false, reason: "The loan's terms are incomplete" };
  const result = projectWithOffsetSeed(input);
  return result.ok ? { ok: true, events: result.events, offsetStates: result.offsetStates } : { ok: false, reason: explainBlocks(result.blocked).texts.join(" ") };
}

/**
 * An offset tried on a loan whose level repayment is worked out over its exact dates. That repayment cannot be worked out with an
 * offset, and it does not have to be: the lender fixed it without one. So it is worked out without the offset first and then kept,
 * and the offset lowers only the interest. Refused where the repayment is worked out again once the offset is there.
 */
export function runWithOffset(simulation: SimulationState, agreed: SimulationState, histories?: readonly OffsetHistorySnapshot[]): TrialResult {
  const added = simulation.assumptions.filter((a) => isOffsetAssumptionKind(a.kind));
  if (simulation.profile.repaymentDerivation !== "dated-cashflow-annuity" || agreed.offsets.length || agreed.phases.length || !added.length) return runTerms(simulation, histories);
  const without = runTerms({ ...simulation, offsets: [], assumptions: simulation.assumptions.filter((a) => !added.includes(a)) }, histories);
  if (!without.ok) return without;
  const first = without.events.find((e) => e.eventType === "repayment"), recasts = without.events.filter((e) => e.eventType === "recast");
  // A new offset starts with a balance of nothing on the first day of the loan: what counts is when there is money in it.
  const from = added.filter((a) => a.amountMinor > 0).reduce((day, a) => (a.effectiveFrom < day ? a.effectiveFrom : day), "9999-12-31");
  // The calculation says on which day it cannot go on.
  if (!first) return runTerms(simulation, histories);
  const again = recasts.find((e) => e.date >= from);
  if (again) return { ok: false, reason: explainBlocks([{ code: "unsupported-profile", date: again.date, message: DATED_REPAYMENT_REFUSED }]).texts.join(" ") };
  const days = new Set(recasts.map((e) => e.date));
  const kept = recasts.map((e): SimAssumption => ({ key: `kept-${e.date}`, kind: "payment-change", effectiveFrom: e.date, recurrence: null, amountMinor: Number(e.diagnostics?.paymentMinor), feeTreatment: null, offsetAccountId: null, note: null }));
  // A limit on what a new rate does to the repayment is in the kept ones already.
  const run = runTerms({
    ...simulation, rates: simulation.rates.map((r) => ({ ...r, paymentCap: null })), contractualPaymentMinor: Number(first.diagnostics?.levelPaymentMinor), profile: { ...simulation.profile, repaymentDerivation: "contractual-fixed", presetId: null },
    assumptions: [...simulation.assumptions.filter((a) => a.kind !== "payment-change" || !days.has(a.effectiveFrom)), ...kept],
  }, histories);
  // Up to the offset it is the loan as it was, with how its repayments came about.
  return run.ok ? { ...run, events: [...without.events.filter((e) => e.date < from), ...run.events.filter((e) => e.date >= from)] } : run;
}

export async function readLoanTrial(connection: ConnectionInstance, debtId: string, today: string): Promise<LoanTrial> {
  const detail = await getDebt(debtId), later = (...days: string[]) => addDays(days.reduce((a, b) => (b > a ? b : a)), 1);
  let unread: string | undefined;
  if (detail.debt.trackingStartDueDate && detail.debt.status === "active") {
    const read = await readTrackedLoan(connection, detail, today);
    if (read.state === "ready") return { simulation: read.loan.simulation, tracked: true, changesFrom: later(today, read.loan.plan.anchor.date), countsFrom: (date) => countsFrom(date, read.loan.plan.anchor), run: (simulation) => trackedLoanEvents({ ...read.loan, simulation }, today, read.loan.simulation) };
    if (read.state === "unavailable") unread = read.reason;
  }
  const states = detailToStates(detail);
  if (!states) throw new Error("The loan's terms are incomplete");
  const histories = await offsetHistoriesOf(connection, detail, today);
  return { simulation: states.simulation, tracked: false, ...(unread === undefined ? {} : { unread }), changesFrom: later(today, states.simulation.startDate), run: (simulation) => runWithOffset(simulation, states.simulation, histories) };
}
