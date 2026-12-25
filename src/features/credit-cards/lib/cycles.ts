import { addDays, addMonths, dateInMonth, daysBetween, isLastDayOfMonth, parseIsoDate } from "@/lib/financial-models/calendar/dates";
import { revolvingPayment } from "@/lib/financial-models/loan/revolving";
import type { Card, DueRule, Statement, StatementFacts } from "./models";

export type BillingDays = Pick<Card, "closingDay" | "dueRule" | "closingDaysBeforeDue">;

/** A fixed due day with the close a set number of days before it, so the closing day moves; else null. */
export function floatingClose(card: BillingDays) {
  return card.closingDaysBeforeDue !== null && card.dueRule?.kind === "day-of-month"
    ? { dueDay: card.dueRule.value, days: card.closingDaysBeforeDue }
    : null;
}

export function hasClosingRule(card: BillingDays) {
  return card.closingDay !== null || floatingClose(card) !== null;
}

/** Months since year 0, so a cycle can be counted by the month of its anchor day. */
function monthIndex(date: string) {
  const { year, month } = parseIsoDate(date);
  return year * 12 + month - 1;
}

function dayInMonth(index: number, day: number) {
  return dateInMonth(Math.floor(index / 12), (index % 12) + 1, day);
}

/** The predicted close of one cycle: the month of its due day when the close floats, else of its closing day. */
function closingIn(card: BillingDays, index: number) {
  const floating = floatingClose(card);
  return floating ? addDays(dayInMonth(index, floating.dueDay), -floating.days) : dayInMonth(index, card.closingDay!);
}

/** A floating cycle's due month, also for a bank closing date a few days off the rule: the nearest due day. */
function dueMonth(floating: { dueDay: number; days: number }, closingDate: string) {
  const target = addDays(closingDate, floating.days);
  const distance = (index: number) => Math.abs(daysBetween(dayInMonth(index, floating.dueDay), target));
  const month = monthIndex(target);
  return [month - 1, month, month + 1]
    .filter((index) => dayInMonth(index, floating.dueDay) >= closingDate)
    .sort((a, b) => distance(a) - distance(b))[0] ?? month + 1;
}

/** The predicted close `months` cycles after (or before) a closing date. */
export function shiftClosing(card: BillingDays, closingDate: string, months: number) {
  const floating = floatingClose(card);
  return floating
    ? closingIn(card, dueMonth(floating, closingDate) + months)
    : addMonths(closingDate, months, card.closingDay ?? parseIsoDate(closingDate).day);
}

/** The first predicted close after a date; the card needs a closing rule. */
export function closingAfter(card: BillingDays, date: string) {
  let index = monthIndex(date) - 1;
  while (closingIn(card, index) <= date) index += 1;
  return closingIn(card, index);
}

/** Calendar rules are predictions, with short months clamped by the shared calendar. */
export function cycleDates(card: BillingDays, closingDate: string) {
  const periodStart = addDays(shiftClosing(card, closingDate, -1), 1);
  const floating = floatingClose(card);
  const dueDate = floating
    ? dayInMonth(dueMonth(floating, closingDate), floating.dueDay)
    : dueDateFor(card.dueRule, closingDate);
  return { periodStart, closingDate, dueDate };
}

/** The due date a rule gives for one closing date; the closing date itself without a rule. */
export function dueDateFor(rule: DueRule | null, closingDate: string) {
  if (rule?.kind === "days-after-close") return addDays(closingDate, rule.value);
  if (rule?.kind === "day-of-month") {
    const { year, month } = parseIsoDate(closingDate);
    const due = dateInMonth(year, month, rule.value);
    return due <= closingDate ? addMonths(closingDate, 1, rule.value) : due;
  }
  return closingDate;
}

/**
 * Billing days that reproduce one bank statement (D18): a month-end close is day 31, and the
 * due rule is day-of-month when that reproduces the due date, otherwise days-after-close.
 */
export function billingDaysFrom(statement: Pick<StatementFacts, "closingDate" | "dueDate">) {
  const close = parseIsoDate(statement.closingDate);
  const closingDay = isLastDayOfMonth(statement.closingDate) ? 31 : close.day;
  const dueDay = parseIsoDate(statement.dueDate).day;
  const byDay: DueRule = { kind: "day-of-month", value: dueDay };
  const days = daysBetween(statement.closingDate, statement.dueDate);
  const dueRule: DueRule = dueDateFor(byDay, statement.closingDate) === statement.dueDate || days > 90
    ? byDay
    : { kind: "days-after-close", value: days };
  return { closingDay, dueRule };
}

export function bankToday(timeZone: string, now = new Date()) {
  const parts = new Intl.DateTimeFormat("en", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(now);
  const part = (type: string) => parts.find((value) => value.type === type)!.value;
  return `${part("year")}-${part("month")}-${part("day")}`;
}

export function recentClosings(card: Card, today: string, count: number) {
  if (!hasClosingRule(card)) return [];
  const latest = shiftClosing(card, closingAfter(card, today), -1);
  return Array.from({ length: Math.max(1, count) }, (_, index) => shiftClosing(card, latest, -index));
}

/** Generic percentage + floor estimate, using the existing revolving model's exact math. */
export function minimumEstimate(card: Card, balanceMinor: number): number | null {
  if (card.minimumPercentBps === null) return null;
  const result = revolvingPayment(
    { paymentModel: "percent-of-balance", percentOfBalanceBps: card.minimumPercentBps, minimumFloorMinor: card.minimumFloorMinor },
    { balanceMinor: Math.max(0, balanceMinor), lastChargeMinor: 0, contractualPaymentMinor: null, minorDigits: 2, mode: "half-up" },
  );
  return result.ok ? result.minor : null;
}

export type StatementDraft = StatementFacts & { minimumKnown: boolean };

/** The first tracked closing date: the card setting, else the earliest saved statement. */
export function trackingStart(card: Card, statements: readonly Statement[]) {
  return card.firstTrackedStatementDate ?? statements
    .filter((entry) => entry.cardId === card.id && !entry.estimate)
    .map((entry) => entry.closingDate)
    .sort()[0] ?? null;
}

/** The opening statement is the one at the tracking start (derived, never stored). */
export function isOpeningStatement(card: Card, statement: Statement, statements: readonly Statement[]) {
  return !statement.estimate && statement.closingDate === trackingStart(card, statements);
}

/** Load the entire tracked history, including the first cycle's posting-cutoff margin. */
export function cardActivityWindow(card: Card, today: string, statements: readonly Statement[] = []) {
  const start = trackingStart(card, statements);
  const first = statements.find((entry) => entry.cardId === card.id && entry.closingDate === start);
  // Until a tracking start is chosen, bootstrap recent activity without inventing earlier cycles.
  const from = start ? addDays(first?.periodStart ?? cycleDates(card, start).periodStart, -2) : addMonths(today, -6);
  return { from, to: today };
}
