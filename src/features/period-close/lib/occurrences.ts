import { addDays, dateInMonth, toDayNumber } from "@/lib/financial-models/calendar/dates";
import { addMonths, formatDay, lastDayOf } from "@/lib/financial-insights/period";
import type { CloseTask, ClosingPreference, TaskSchedule } from "@/lib/period-close/model";

/** Days that belong to a month without being in it: when to be done with it, and when its tasks are due. All of them are dates, never moments. */
const dayOf = (month: string, day: number | "last") => (day === "last" ? lastDayOf(month) : dateInMonth(Number(month.slice(0, 4)), Number(month.slice(5, 7)), day));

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

/** The target as the page says it. A day that has passed is no failure: a month can always be closed. */
export function targetWords(closing: ClosingPreference, month: string, today: string): string | null {
  const target = targetOf(closing, month);
  return target && (target === today ? "Target today" : target > today ? `Target ${formatDay(target)}` : `Target was ${formatDay(target)}`);
}

const STEP = { once: 0, monthly: 1, quarterly: 3, yearly: 12 } as const;
const index = (month: string) => Number(month.slice(0, 4)) * 12 + Number(month.slice(5, 7)) - 1;
/** Whether a task belongs to a month. It is never owed for a month before the one it began with. */
export function appliesTo({ frequency, first }: TaskSchedule, month: string): boolean {
  if (!first) return frequency === "monthly";
  const months = index(month) - index(first), step = STEP[frequency];
  return step ? months >= 0 && months % step === 0 : months === 0;
}
export const dueIn = ({ due }: TaskSchedule, month: string): string | null => due && dayOf(addMonths(month, due.offset), due.day);

/** A task in one month: the month it is for, whatever month its due day is in. */
export type Occurrence = { task: CloseTask; month: string; due: string | null; /** Where an entry for it is looked for; null for a task that is ticked, or one that goes by month tags. */ window: { from: string; to: string } | null };
export function occurrenceOf(task: CloseTask, month: string): Occurrence {
  const due = dueIn(task.schedule, month), scope = task.completion.kind === "manual" ? null : task.completion.scope;
  return { task, month, due, window: scope?.kind === "month" ? { from: `${month}-01`, to: lastDayOf(month) } : scope?.kind === "due" && due ? { from: addDays(due, 0 - scope.before), to: addDays(due, scope.after) } : null };
}
export const occurrencesIn = (tasks: readonly CloseTask[], month: string): Occurrence[] => tasks.filter((t) => t.enabled && appliesTo(t.schedule, month)).map((t) => occurrenceOf(t, month));
/** The same task in the months on either side whose dates reach into this one's. */
export function neighbours({ task, month, window }: Occurrence): Occurrence[] {
  const step = STEP[task.schedule.frequency];
  if (!step || !window) return [];
  return [-2, -1, 1, 2].map((n) => addMonths(month, n * step)).filter((m) => appliesTo(task.schedule, m)).map((m) => occurrenceOf(task, m)).filter((o) => o.window && o.window.from <= window.to && o.window.to >= window.from);
}
