import { compareDates, type IsoDate } from "../calendar/dates";
import type { AnchorArrears, BlockReason, ModelEvent } from "./model";

/**
 * Arrears at a tracked restart: instalments that fell due and were not paid (loan-daily@10, loan-periodic@4).
 *
 * Lenders, regulators and servicing systems treat a missed instalment the same way: it stays owed in full beside the
 * unchanged schedule, interest keeps running on its unpaid principal, no interest is charged on its unpaid interest,
 * and money that arrives later pays the oldest overdue amount first, interest before principal. Both engines hold the
 * overdue interest here, outside every balance that earns interest, and pay it off with the anchor's collections.
 */

/** What is still overdue, in minor units. The principal part is also inside the engine's balance; the fees never are. */
export type ArrearsState = { interestMinor: number; feesMinor: number; principalMinor: number };

/** An anchor's arrears as the engine holds them. */
export function arrearsState(arrears: AnchorArrears | null | undefined): ArrearsState {
  return { interestMinor: arrears?.interestMinor ?? 0, feesMinor: arrears?.feesMinor ?? 0, principalMinor: arrears?.principalMinor ?? 0 };
}

export function validateArrears(arrears: AnchorArrears, anchor: { date: IsoDate; principalMinor: number }): BlockReason | null {
  const bad = (message: string): BlockReason => ({ code: "inconsistent-profile", classification: "blocked", date: anchor.date, message });
  const whole = (n: number) => Number.isSafeInteger(n) && n >= 0;
  if (!whole(arrears.interestMinor) || !whole(arrears.principalMinor) || !whole(arrears.feesMinor ?? 0)) return bad("Overdue amounts must be whole, non-negative minor units.");
  if (arrears.principalMinor > anchor.principalMinor) return bad("The overdue principal cannot exceed the principal owed at the restart.");
  if (!Number.isSafeInteger(arrears.instalments) || arrears.instalments < 1) return bad("Arrears need at least one overdue instalment.");
  if (compareDates(arrears.sinceDate, anchor.date) > 0) return bad("An overdue instalment cannot fall due after the restart.");
  let collected = 0;
  for (const c of arrears.collect) {
    if (!Number.isSafeInteger(c.amountMinor) || c.amountMinor <= 0) return bad("Each overdue payment must be a positive number of minor units.");
    // A collection on or before the anchor is ignored (collectionsByDate), so it does not count towards the total.
    if (compareDates(c.date, anchor.date) > 0) collected += c.amountMinor;
  }
  if (collected > arrears.interestMinor + (arrears.feesMinor ?? 0) + arrears.principalMinor) return bad("The overdue payments add up to more than is overdue.");
  return null;
}

/** The collections the projection makes, by date: only those after the anchor and up to `to`, oldest first. */
export function collectionsByDate(arrears: AnchorArrears | null | undefined, anchorDate: IsoDate, to: IsoDate): Map<IsoDate, number[]> {
  const byDate = new Map<IsoDate, number[]>();
  if (!arrears) return byDate;
  const inWindow = arrears.collect
    .filter((c) => compareDates(c.date, anchorDate) > 0 && compareDates(c.date, to) <= 0)
    .sort((a, b) => compareDates(a.date, b.date));
  for (const c of inWindow) byDate.set(c.date, [...(byDate.get(c.date) ?? []), c.amountMinor]);
  return byDate;
}

/**
 * The arrears after the balance changed to `balanceMinor`. The overdue principal is part of the balance, so a repayment
 * or correction that takes the balance below it has paid the difference; a later draw does not make it overdue again.
 * Both engines apply this on every event.
 */
export function arrearsWithinBalance(state: ArrearsState, balanceMinor: number): ArrearsState {
  return state.principalMinor > balanceMinor ? { ...state, principalMinor: Math.max(0, balanceMinor) } : state;
}

/**
 * One assumed payment of overdue amounts: the overdue interest first, then the overdue fees, then the overdue principal
 * still owed (never more than the balance: an extra repayment or a correction may already have paid part of it).
 * Returns the split and the arrears left.
 */
export function splitCollection(state: ArrearsState, amountMinor: number, balanceMinor: number): { interestMinor: number; feesMinor: number; principalMinor: number; left: ArrearsState } {
  const interestMinor = Math.min(amountMinor, state.interestMinor);
  const feesMinor = Math.min(amountMinor - interestMinor, state.feesMinor);
  const principalMinor = Math.max(0, Math.min(amountMinor - interestMinor - feesMinor, state.principalMinor, balanceMinor));
  return {
    interestMinor,
    feesMinor,
    principalMinor,
    left: { interestMinor: state.interestMinor - interestMinor, feesMinor: state.feesMinor - feesMinor, principalMinor: Math.max(0, Math.min(state.principalMinor, balanceMinor) - principalMinor) },
  };
}

/** Whether interest or fees are still overdue (they keep a loan owed after its balance reaches zero). */
export function arrearsCharges(state: ArrearsState): number {
  return state.interestMinor + state.feesMinor;
}

/** The repayment event of an assumed overdue payment, in the shape both engines emit. */
export function collectionEvent(
  date: IsoDate,
  split: { interestMinor: number; feesMinor: number; principalMinor: number; left: ArrearsState },
  balanceBeforeMinor: number,
  arrears: AnchorArrears
): Omit<ModelEvent, "diagnostics"> & { diagnostics: ModelEvent["diagnostics"] } {
  return {
    date,
    type: "repayment",
    certainty: "assumed",
    ref: null,
    cashMovementMinor: -(split.interestMinor + split.feesMinor + split.principalMinor),
    principalMovementMinor: split.principalMinor ? -split.principalMinor : 0,
    interestMinor: split.interestMinor,
    feesMinor: split.feesMinor,
    balanceBeforeMinor,
    balanceAfterMinor: balanceBeforeMinor - split.principalMinor,
    lines: [
      ...(split.principalMinor > 0 ? [{ kind: "principal" as const, amountMinor: split.principalMinor }] : []),
      ...(split.interestMinor > 0 ? [{ kind: "interest" as const, amountMinor: split.interestMinor }] : []),
      ...(split.feesMinor > 0 ? [{ kind: "fee" as const, amountMinor: split.feesMinor }] : []),
    ],
    diagnostics: {
      overdueCollection: true,
      overdueSince: arrears.sinceDate,
      overdueInstalments: arrears.instalments,
      overdueLeftMinor: split.left.interestMinor + split.left.feesMinor + split.left.principalMinor,
    },
  };
}
