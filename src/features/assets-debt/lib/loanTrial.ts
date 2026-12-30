import { addDays } from "@/lib/financial-models/calendar/dates";
import { explainBlocks } from "@/lib/financial-models/loan/blockMessages";
import type { OffsetStatePoint } from "@/lib/financial-models/loan/model";
import type { DebtProjectionEvent } from "@/lib/financial-models/loan/projection";
import type { OffsetHistorySnapshot } from "@/lib/assets-debt/services/offsetHistoryService";
import type { ConnectionInstance } from "@/store/connection";
import { getDebt } from "./debtsApi";
import { projectWithOffsetSeed } from "./offsetSeed";
import { countsFrom, inputFor } from "./projectionInput";
import { detailToStates, type SimulationState } from "./simulatorModel";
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

export async function readLoanTrial(connection: ConnectionInstance, debtId: string, today: string): Promise<LoanTrial> {
  const detail = await getDebt(debtId), later = (...days: string[]) => addDays(days.reduce((a, b) => (b > a ? b : a)), 1);
  let unread: string | undefined;
  if (detail.debt.trackingStartDueDate && detail.debt.status === "active") {
    const read = await readTrackedLoan(connection, detail, today);
    if (read.state === "ready") return { simulation: read.loan.simulation, tracked: true, changesFrom: later(today, read.loan.plan.anchor.date), countsFrom: (date) => countsFrom(date, read.loan.plan.anchor), run: (simulation) => trackedLoanEvents({ ...read.loan, simulation }, today) };
    if (read.state === "unavailable") unread = read.reason;
  }
  const states = detailToStates(detail);
  if (!states) throw new Error("The loan's terms are incomplete");
  const histories = await offsetHistoriesOf(connection, detail, today);
  return { simulation: states.simulation, tracked: false, ...(unread === undefined ? {} : { unread }), changesFrom: later(today, states.simulation.startDate), run: (simulation) => runTerms(simulation, histories) };
}
