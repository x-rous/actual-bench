import type { TrackingResult } from "@/lib/assets-debt/tracking/plan";
import { formatAmount } from "./money";

/** A tracked loan's overdue installments, as the plan reports them (`figures.overdue`). */
export type OverdueFigures = NonNullable<Extract<TrackingResult, { ok: true }>["figures"]["overdue"]>;

const day = (iso: string) => new Date(`${iso}T00:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });

/**
 * One sentence for an overdue installment on a tracked loan: what is owed, since when, and when the schedule assumes it
 * is paid. Shown where the schedule is (Terms & Schedule, Repayments), never behind a click.
 */
export function overdueNote(overdue: OverdueFigures, minorDigits: number, today: string): string {
  const amount = formatAmount(overdue.amountMinor, minorDigits);
  const what = overdue.count === 1
    ? `Installment ${overdue.firstNo} (${day(overdue.sinceDate)})`
    : `${overdue.count} installments, from installment ${overdue.firstNo} (${day(overdue.sinceDate)}),`;
  const when = overdue.with === "next-installment" && overdue.nextInstallmentNo !== null && overdue.assumedPaidOn
    ? `with installment ${overdue.nextInstallmentNo} on ${day(overdue.assumedPaidOn)}`
    : overdue.assumedPaidOn && overdue.assumedPaidOn > today ? `on ${day(overdue.assumedPaidOn)}` : "today";
  if (overdue.missing === 0) {
    return `${what} ${overdue.count === 1 ? "isn't" : "aren't"} in Actual yet (${amount}). The schedule assumes ${overdue.count === 1 ? "it is" : "they are"} paid ${when}.`;
  }
  const late = overdue.daysOverdue === 1 ? "1 day" : `${overdue.daysOverdue} days`;
  // Some still within the grace days (assumed paid today), the Missing ones with the next installment.
  const paidToday = overdue.amountMinor - overdue.withNextMinor;
  if (overdue.with === "next-installment" && overdue.withNextMinor > 0 && paidToday > 0) {
    const restOn = overdue.restAssumedPaidOn && overdue.restAssumedPaidOn > today ? `on ${day(overdue.restAssumedPaidOn)}` : "today";
    return `${what} are overdue by ${late}: ${amount}. The schedule assumes you pay ${formatAmount(paidToday, minorDigits)} ${restOn} and ${formatAmount(overdue.withNextMinor, minorDigits)} ${when}.`;
  }
  return `${what} ${overdue.count === 1 ? "is" : "are"} overdue by ${late}: ${amount}. The schedule assumes you pay ${overdue.count === 1 ? "it" : "them"} ${when}.`;
}
