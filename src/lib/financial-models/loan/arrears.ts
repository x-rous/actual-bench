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

/** What is still overdue, in minor units. The principal part is also inside the engine's balance. */
export type ArrearsState = { interestMinor: number; principalMinor: number };

export function validateArrears(arrears: AnchorArrears, anchor: { date: IsoDate; principalMinor: number }): BlockReason | null {
  const bad = (message: string): BlockReason => ({ code: "inconsistent-profile", classification: "blocked", date: anchor.date, message });
  const whole = (n: number) => Number.isSafeInteger(n) && n >= 0;
  if (!whole(arrears.interestMinor) || !whole(arrears.principalMinor)) return bad("Overdue amounts must be whole, non-negative minor units.");
  if (arrears.principalMinor > anchor.principalMinor) return bad("The overdue principal cannot exceed the principal owed at the restart.");
  if (!Number.isSafeInteger(arrears.instalments) || arrears.instalments < 1) return bad("Arrears need at least one overdue instalment.");
  if (compareDates(arrears.sinceDate, anchor.date) > 0) return bad("An overdue instalment cannot fall due after the restart.");
  let collected = 0;
  for (const c of arrears.collect) {
    if (!Number.isSafeInteger(c.amountMinor) || c.amountMinor <= 0) return bad("Each overdue payment must be a positive number of minor units.");
    // A collection on or before the anchor is ignored (collectionsByDate), so it does not count towards the total.
    if (compareDates(c.date, anchor.date) > 0) collected += c.amountMinor;
  }
  if (collected > arrears.interestMinor + arrears.principalMinor) return bad("The overdue payments add up to more than is overdue.");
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
 * One assumed payment of overdue amounts: the overdue interest first, then the overdue principal (capped at what the
 * balance still holds). Returns the split and the arrears left.
 */
export function splitCollection(state: ArrearsState, amountMinor: number, balanceMinor: number): { interestMinor: number; principalMinor: number; left: ArrearsState } {
  const interestMinor = Math.min(amountMinor, state.interestMinor);
  const principalMinor = Math.max(0, Math.min(amountMinor - interestMinor, balanceMinor));
  return {
    interestMinor,
    principalMinor,
    left: { interestMinor: state.interestMinor - interestMinor, principalMinor: Math.max(0, state.principalMinor - principalMinor) },
  };
}

/** The repayment event of an assumed overdue payment, in the shape both engines emit. */
export function collectionEvent(
  date: IsoDate,
  split: { interestMinor: number; principalMinor: number; left: ArrearsState },
  balanceBeforeMinor: number,
  arrears: AnchorArrears
): Omit<ModelEvent, "diagnostics"> & { diagnostics: ModelEvent["diagnostics"] } {
  return {
    date,
    type: "repayment",
    certainty: "assumed",
    ref: null,
    cashMovementMinor: -(split.interestMinor + split.principalMinor),
    principalMovementMinor: split.principalMinor ? -split.principalMinor : 0,
    interestMinor: split.interestMinor,
    feesMinor: 0,
    balanceBeforeMinor,
    balanceAfterMinor: balanceBeforeMinor - split.principalMinor,
    lines: [
      ...(split.principalMinor > 0 ? [{ kind: "principal" as const, amountMinor: split.principalMinor }] : []),
      ...(split.interestMinor > 0 ? [{ kind: "interest" as const, amountMinor: split.interestMinor }] : []),
    ],
    diagnostics: {
      overdueCollection: true,
      overdueSince: arrears.sinceDate,
      overdueInstalments: arrears.instalments,
      overdueLeftMinor: split.left.interestMinor + split.left.principalMinor,
    },
  };
}
