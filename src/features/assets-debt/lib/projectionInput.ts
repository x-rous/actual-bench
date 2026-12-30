import { mergeOffsetHistories, type OffsetHistorySnapshot } from "@/lib/assets-debt/services/offsetHistoryService";
import { addDays } from "@/lib/financial-models/calendar/dates";
import type { AnchorArrears, LedgerEvent } from "@/lib/financial-models/loan/model";
import type { ProjectionInput } from "./offsetSeed";
import { isOffsetAssumptionKind, projectionWindow, simulationToModel, type SimulationState } from "./simulatorModel";

/** A loan tracked in Actual: its calculation restarts from what really happened (design spec 06 §5.7). */
export type TrackedProjection = {
  startDate: string;
  /** `restartDate` (default `date`) is where the engine restarts when an early payment already covers the next due date; `accruedInterestMinor` is the interest accrued up to it. */
  anchor: { date: string; principalMinor: number; scheduledPaymentMinor: number; restartDate?: string; accruedInterestMinor?: number; events?: readonly LedgerEvent[]; progressiveBasis?: { startNo: number; firstPrincipalExact: string }; unpaidInterestMinor?: number; corrections?: readonly { date: string; deltaMinor: number }[]; arrears?: AnchorArrears };
};

/** The engine ignores anything dated up to its restart: what is dated between the last real event and that day counts from the next one. */
export function countsFrom(date: string, anchor: Pick<TrackedProjection["anchor"], "date" | "restartDate">): string {
  const restart = anchor.restartDate ?? anchor.date;
  return date > anchor.date && date <= restart ? addDays(restart, 1) : date;
}

/**
 * One projection's input. A tracked loan's projection starts at its anchor (the last thing that really happened) with
 * only the events after it; its contract runs from the opening with only the events before the tracking start.
 */
export function inputFor(sim: SimulationState, histories?: readonly OffsetHistorySnapshot[], tracked?: { mode: "projection" | "contract"; at: TrackedProjection } | null): ProjectionInput | null {
  // Offset deposits and withdrawals are not the loan's own events, so tracking never replaces them: a projection keeps
  // them on their own dates, and the engine starts each offset from those up to the restart.
  const offsetKept = (a: SimulationState["assumptions"][number]) => tracked?.mode === "projection" && isOffsetAssumptionKind(a.kind);
  const scoped = !tracked ? sim : { ...sim, assumptions: sim.assumptions
    .filter((a) => offsetKept(a) || (tracked.mode === "contract" ? a.effectiveFrom < tracked.at.startDate : a.effectiveFrom > tracked.at.anchor.date))
    // A what-if in the gap before the restart counts from the day after it instead of vanishing.
    .map((a) => (tracked.mode === "projection" && !offsetKept(a) ? { ...a, effectiveFrom: countsFrom(a.effectiveFrom, tracked.at.anchor) } : a)) };
  const built = simulationToModel(scoped);
  if (!built.ok) return null;
  const merged = histories ? mergeOffsetHistories(built.model, histories) : { model: built.model, events: [] };
  const { model } = merged;
  const window = projectionWindow(sim);
  if (tracked?.mode === "projection") {
    const { anchor } = tracked.at;
    const restart = anchor.restartDate ?? anchor.date;
    // An overdue installment assumed paid after the window (the loan's last one, paid today) still needs its payment.
    const lastCollection = anchor.arrears?.collect.reduce((last, c) => (c.date > last ? c.date : last), "") ?? "";
    // Actual's offset balances are all kept, those up to the restart too: the engine starts each offset from the last
    // one on or before it, so a balance already held at the restart keeps reducing the interest.
    const to = lastCollection > window.to ? lastCollection : window.to;
    // A simulated offset that funds the repayments starts with its balance at the restart in the calculation over the
    // whole loan, which takes off the repayments it paid (worked out where the projection runs: `projectWithOffsetSeed`).
    const funding = model.offsets.filter((link) => link.useActualBalance !== true && link.fundScheduledRepayments === true).map((link) => link.accountId);
    const whole = funding.length ? inputFor(sim, histories) : null;
    return { ...(whole ? { offsetSeed: { input: whole, accounts: funding } } : {}), model, anchor: { date: restart, principalMinor: anchor.principalMinor, accruedInterestMinor: anchor.accruedInterestMinor ?? 0, scheduledPaymentMinor: anchor.scheduledPaymentMinor, progressiveBasis: anchor.progressiveBasis ?? null, unpaidInterestMinor: anchor.unpaidInterestMinor ?? null, corrections: anchor.corrections ?? null, arrears: anchor.arrears ?? null, source: "tracked" }, events: [...merged.events, ...(anchor.events ?? []).filter((e) => e.date > restart)], from: restart, to };
  }
  return { model, anchor: { date: model.terms.openingDate, principalMinor: model.terms.openingPrincipalMinor, accruedInterestMinor: 0, source: "opening" }, events: merged.events, from: window.from, to: window.to };
}
