import { addMonths } from "@/lib/financial-models/calendar/dates";
import type { DebtProjectionEvent } from "@/lib/financial-models/loan/projection";

/**
 * What the Loans list shows for one loan, worked out from its dated events. Pure: the server builds the events from the
 * stored schedule, and a loan tracked in Actual builds them from what really happened plus the projection after it, so one
 * set of rules answers "how many payments are left" either way.
 */
export type LoanSummary = {
  forecastFrom: string;
  paymentsMade: number;
  totalPayments: number;
  next: { date: string; amountMinor: number } | null;
  /** Interest through today: calculated from the schedule, or recorded where the loan is tracked in Actual. Minor units. */
  interestToDateMinor: number;
  /** Projected interest after today through the next 12 calendar months. Minor units. */
  interestNext12MonthsMinor: number;
  totalInterestMinor: number;
  calculatedBalanceMinor: number;
  payoffDate: string | null;
  regularRepaymentMinor: number | null;
  dueSoonMinor: number;
  dueSoonCount: number;
  /** A loan tracked in Actual: installments due by today with no payment (minor units), or absent. */
  overdue?: { count: number; amountMinor: number } | null;
};

/** The date the balance last reached zero, only when it ends at zero: a loan drawn on again after reaching zero is not paid off. */
function lastPayoff(events: readonly DebtProjectionEvent[]): string | null {
  if (events.length === 0 || events[events.length - 1].balanceAfterMinor !== 0) return null;
  for (let i = events.length - 1; i >= 0; i--) {
    const event = events[i];
    if (event.balanceBeforeMinor > 0 && event.balanceAfterMinor === 0 && event.eventType !== "interest-charge") return event.date;
  }
  return null;
}

const isRepayment = (event: DebtProjectionEvent) => event.eventType === "repayment" || event.eventType === "final-payment";
/** An assumed payment of overdue installments (a tracked loan's projection): still to come, even when dated today. */
const isOverdueCollection = (event: DebtProjectionEvent) => event.diagnostics?.overdueCollection === true;

/** One dated line of a loan, in the loan's own minor units: what was paid and what it did. */
export type LoanRow = { date: string; paidMinor: number; interestMinor: number; feesMinor: number; /** How much less is owed; negative when more was borrowed or charged. */ principalMinor: number; balanceMinor: number; /** Still to come: a plan, not something that happened. */ ahead: boolean };

/** The events as lines, split into what happened and what is to come by the same rule as `summarizeLoanEvents`, so they add up to its interest. */
export function loanRows(events: readonly DebtProjectionEvent[], input: { today: string; paidOffOn: string | null }): LoanRow[] {
  const { today } = input, paidOff = !!input.paidOffOn && input.paidOffOn <= today;
  return events.flatMap((e): LoanRow[] => {
    const ahead = e.date > today || isOverdueCollection(e);
    if ((ahead && paidOff) || (!e.cashMovementMinor && !e.interestMinor && !e.feesMinor && !e.principalMovementMinor)) return [];
    // Money lent out by the lender is no payment.
    return [{ date: e.date, paidMinor: Math.max(0, -e.cashMovementMinor), interestMinor: e.interestMinor, feesMinor: e.feesMinor, principalMinor: 0 - e.principalMovementMinor, balanceMinor: e.balanceAfterMinor, ahead }];
  });
}

export function summarizeLoanEvents(
  events: readonly DebtProjectionEvent[],
  input: { today: string; forecastFrom: string; paidOffOn: string | null; startingPrincipalMinor: number; overdueCount?: number }
): LoanSummary {
  const { today } = input;
  const paidOff = input.paidOffOn && input.paidOffOn <= today ? input.paidOffOn : null;
  const remaining = paidOff ? [] : events.filter((event) => event.date > today || isOverdueCollection(event));
  const payments = remaining.filter(isRepayment);
  // Only what has happened by today: a paid-off loan's events all fall on or before its payoff, so nothing scheduled is counted as made.
  const past = events.filter((event) => event.date <= today && !isOverdueCollection(event));
  const made = past.filter(isRepayment).length;
  const interest = past.reduce((sum, event) => sum + event.interestMinor, 0);
  const soon = new Date(Date.parse(`${today}T00:00:00Z`) + 30 * 86_400_000).toISOString().slice(0, 10);
  const next12Months = addMonths(today, 12);
  const due = payments.filter((payment) => payment.date <= soon);
  const forecastInterest = remaining.reduce((sum, event) => sum + event.interestMinor, 0);
  const interestNext12Months = remaining.filter((event) => event.date <= next12Months).reduce((sum, event) => sum + event.interestMinor, 0);
  // An assumed overdue payment can pay several installments at once, so the overdue installments are counted, not it.
  const installmentsLeft = payments.filter((p) => !isOverdueCollection(p)).length + (paidOff ? 0 : input.overdueCount ?? 0);
  // The balance today, before an assumed overdue payment dated by today (still to come, like the payment itself), even
  // when a later event that day already reflects it.
  const lastToday = events.filter((event) => event.date <= today).at(-1);
  const assumedByToday = events.filter((event) => event.date <= today && isOverdueCollection(event)).reduce((sum, event) => sum - event.principalMovementMinor, 0);
  return {
    forecastFrom: input.forecastFrom,
    paymentsMade: made,
    totalPayments: made + installmentsLeft,
    // Overdue installments collected with the next one make that one payment, as the lender bills it.
    next: payments[0] ? { date: payments[0].date, amountMinor: payments.filter((p) => p.date === payments[0].date).reduce((sum, p) => sum - p.cashMovementMinor, 0) } : null,
    interestToDateMinor: interest,
    interestNext12MonthsMinor: interestNext12Months,
    totalInterestMinor: interest + forecastInterest,
    calculatedBalanceMinor: paidOff ? 0 : lastToday ? lastToday.balanceAfterMinor + assumedByToday : input.startingPrincipalMinor,
    payoffDate: paidOff ?? lastPayoff(events),
    regularRepaymentMinor: (() => { const regular = payments.find((p) => !isOverdueCollection(p)); return regular ? -regular.cashMovementMinor : null; })(),
    dueSoonMinor: due.reduce((sum, event) => sum - event.cashMovementMinor, 0),
    dueSoonCount: due.length,
  };
}
