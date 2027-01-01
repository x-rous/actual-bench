import { addDays, dateInMonth, toDayNumber } from "@/lib/financial-models/calendar/dates";
import { addMonths, lastDayOf } from "@/lib/financial-insights/period";
import type { ClosingPreference } from "./model";

/** Days that belong to a month without being in it, for the server and the page alike. All of them are dates, never moments. */
export const dayOf = (month: string, day: number | "last") => (day === "last" ? lastDayOf(month) : dateInMonth(Number(month.slice(0, 4)), Number(month.slice(5, 7)), day));

/** The day the user means to be done with a month, in the month after it. A weekday is the first one strictly after its day. */
export function targetOf(closing: ClosingPreference, month: string): string | null {
  if (closing.kind === "manual") return null;
  const next = addMonths(month, 1);
  if (closing.kind === "day") return dayOf(next, closing.day);
  const from = addDays(dayOf(next, closing.after), 1);
  // 1 January 1970 was a Thursday, the fourth day after Sunday.
  const weekday = (((toDayNumber(from) + 4) % 7) + 7) % 7;
  return addDays(from, (closing.weekday - weekday + 7) % 7);
}

/** Days after the end of a month in which its card bills still count, where no target is set. */
const GRACE = 7;
/** The due days of the card bills that belong to a month. Empty when `from` is after `through`. */
export type BillDays = { from: string; through: string };
/**
 * Every bill belongs to one month: from the day after the last day of the month before, until the target. `recorded` are the days kept with the
 * closes, also of a month that was reopened. They stay as they are whatever the target says later, and the open months fit in between them.
 */
export function billDays(month: string, closing: ClosingPreference, recorded: readonly (BillDays & { month: string })[]): BillDays {
  const of = (m: string) => recorded.find((r) => r.month === m);
  const until = (m: string): string => {
    const own = of(m), next = of(addMonths(m, 1));
    if (own) return own.through;
    if (next) return addDays(next.from, -1);
    const sorted = [...recorded].sort((a, b) => a.month.localeCompare(b.month)), before = sorted.filter((r) => r.month < m).at(-1), after = sorted.find((r) => r.month > m);
    const wanted = targetOf(closing, m) ?? addDays(lastDayOf(m), GRACE), latest = after && addDays(after.from, -1), day = latest && wanted > latest ? latest : wanted;
    return before && day < before.through ? before.through : day;
  };
  const own = of(month);
  return own ? { from: own.from, through: own.through } : { from: addDays(until(addMonths(month, -1)), 1), through: until(month) };
}
