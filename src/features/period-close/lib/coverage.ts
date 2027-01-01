import type { CardEntry } from "@/features/credit-cards/components/cardEntry";
import { closingAfter, cycleDates, hasClosingRule, hasNoStatement, trackingStart } from "@/features/credit-cards/lib/cycles";
import { addDays, daysBetween } from "@/lib/financial-models/calendar/dates";
import type { Span } from "./reads";

/**
 * Which days of a month the statements of a card account for. A statement that closes on the 7th says little about its month, so the one
 * of the month after is needed as well. The days are the bank's own, as entered; only a cycle nobody has entered yet is worked out from the billing days.
 */
export type CoverageState = "matches" | /** Something in it is to be looked at. */ "review" | /** It could not be compared with Actual. */ "unknown" | /** Its cycle has not ended yet. */ "awaiting" | /** Its cycle is over, and it is not entered. */ "needed" | /** The bank issued none, as the user said. */ "none";
export type CoverageLine = { state: CoverageState; from: string; to: string; statementId: string | null; text: string };
export type Coverage = { /** The part of the month the card is followed in; null when it is not followed in it at all. */ days: { from: string; to: string } | null; lines: CoverageLine[]; /** The month begins before the card is followed, so its first days are not known. */ since: string | null; /** The last statement there is, when whole cycles after it, from before this month, have none. */ stopped: string | null };

/** A close this soon after another is the same cycle, closed a few days off its rule. */
const SAME_CYCLE = 15;
const nextClose = (card: CardEntry["card"], last: string) => { const next = closingAfter(card, last); return daysBetween(last, next) < SAME_CYCLE ? closingAfter(card, next) : next; };
const later = (a: string, b: string | null | undefined) => (b && b > a ? b : a);

export function coverageOf({ card, view, today }: Pick<CardEntry, "card" | "view" | "today">, span: Pick<Span, "start" | "end">): Coverage {
  const saved = view.statements.filter((s) => !s.estimate && s.closingDate <= today).sort((a, b) => a.closingDate.localeCompare(b.closingDate));
  const begun = trackingStart(card, saved), first = saved.find((s) => s.closingDate === begun);
  if (!begun) return { days: null, lines: [], since: null, stopped: null };
  const startsAt = first && view.rows.find((r) => r.statement.id === first.id)?.startingPoint;
  // An empty opening statement says only where the card begins to be followed.
  const known = later(startsAt ? addDays(begun, 1) : first?.periodStart ?? (hasClosingRule(card) ? cycleDates(card, begun).periodStart : begun), card.openedDate), from = later(span.start, known);
  if (from > span.end) return { days: null, lines: [], since: null, stopped: null };
  const lines: CoverageLine[] = [];
  let at = from, last = saved.filter((s) => s.closingDate < from).at(-1)?.closingDate ?? null, stopped: string | null = null;
  // Years can lie between the last statement and this month. Only the cycle the month begins in is asked for, not one long one since then.
  if (last && hasClosingRule(card) && nextClose(card, last) < from) { stopped = last; last = addDays(cycleDates(card, closingAfter(card, addDays(from, -1))).periodStart, -1); }
  /** The cycles up to a day that no statement was entered for. */
  const open = (until: string, /** A later one is there, so these are not still to come. */ passed: boolean) => {
    while (at <= until) {
      if (!hasClosingRule(card)) {
        lines.push({ state: passed || until < today ? "needed" : "awaiting", from: at, to: until, statementId: null, text: "The billing days of this card are not set, so its next statement is not known" });
        at = addDays(until, 1);
        return;
      }
      const close = last ? nextClose(card, last) : closingAfter(card, addDays(at, -1)), to = passed && close > until ? until : close < at ? until : close, waiting = !passed && to >= today;
      // A mark in these days counts also before the day the cycle was expected to close.
      if (hasNoStatement(card, close) && (!waiting || card.noStatementDates.some((date) => date >= at && date <= to))) lines.push({ state: "none", from: last && !passed ? addDays(last, 1) : at, to, statementId: null, text: "No statement issued" });
      else lines.push({ state: waiting ? "awaiting" : "needed", from: last && !passed ? addDays(last, 1) : at, to, statementId: null, text: waiting ? "Awaiting statement" : "Statement needed" });
      last = to; at = addDays(to, 1);
    }
  };
  for (const s of saved) {
    if (s.closingDate < at || s.periodStart > span.end) continue;
    if (s.periodStart > at) open(addDays(s.periodStart, -1), true);
    const match = view.rows.find((r) => r.statement.id === s.id)?.match, state: CoverageState = !match || match.key === "waiting" || match.key === "needs-previous-balance" ? "unknown" : match.attention ? "review" : "matches";
    lines.push({ state, from: s.periodStart, to: s.closingDate, statementId: s.id, text: match ? (match.key === "to-review" ? match.label : [match.label, match.line].filter(Boolean).join(", ")) : "It could not be compared with Actual" });
    last = s.closingDate; at = addDays(s.closingDate, 1);
  }
  open(span.end, false);
  return { days: { from, to: span.end }, lines, since: from > span.start && from !== card.openedDate ? from : null, stopped };
}
