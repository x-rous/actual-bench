import type { Schedule } from "@/types/entities";

/**
 * The upcoming dates of an Actual schedule, following Actual's own recurrence rules (interval, monthly patterns, end
 * conditions, weekend shift). Calendar arithmetic in UTC, so a date never shifts with the time zone. The schedule's saved
 * next date is the lower bound: it already carries skips and postponements. Actual does not expose skips of later
 * occurrences, so those cannot be known here. As in Actual since 27.1.0, a day a month does not have (29 to 31) falls on
 * its last day, and 29 February on the 28th in other years.
 */

const DAY = 86_400_000;
const iso = (value: number) => new Date(value).toISOString().slice(0, 10);
const stamp = (value: string) => Date.parse(`${value}T00:00:00Z`);
const isDate = (value: unknown): value is string => typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(stamp(value)) && iso(stamp(value)) === value;
const WEEKDAYS = ["SU", "MO", "TU", "WE", "TH", "FR", "SA"];

export type ScheduleDates = { ok: true; dates: string[] } | { ok: false; problem: string };

const problem = (text: string): ScheduleDates => ({ ok: false, problem: text });

/** Dates from the schedule's next date up to `to` (inclusive), in order. */
export function scheduleDates(schedule: Pick<Schedule, "completed" | "nextDate" | "date">, to: string): ScheduleDates {
  if (schedule.completed) return { ok: true, dates: [] };
  const next = schedule.nextDate;
  if (!isDate(next)) return problem("Actual gives no next date for it");
  if (typeof schedule.date === "string") return { ok: true, dates: next <= to ? [next] : [] };
  const config = schedule.date;
  if (!config || !isDate(config.start)) return problem("its recurrence could not be read");
  const interval = config.interval ?? 1;
  if (!Number.isInteger(interval) || interval < 1 || interval > 10_000 || !["daily", "weekly", "monthly", "yearly"].includes(config.frequency)) return problem("its recurrence is not supported");
  const endMode = config.endMode ?? "never";
  if (endMode === "on_date" && !isDate(config.endDate)) return problem("its end date could not be read");
  if (endMode === "after_n_occurrences" && (!Number.isSafeInteger(config.endOccurrences) || (config.endOccurrences ?? 0) < 1)) return problem("its end could not be read");
  const patterns = config.frequency === "monthly" ? config.patterns ?? [] : [];
  for (const p of patterns) {
    const fine = Number.isInteger(p.value) && p.value !== 0 && (p.type === "day" ? p.value >= -31 && p.value <= 31 : WEEKDAYS.includes(p.type) && p.value >= -5 && p.value <= 5);
    if (!fine) return problem("its monthly pattern is not supported");
  }

  const start = stamp(config.start), startDate = new Date(start), last = stamp(to) + 3 * DAY;
  if ((last - start) / DAY > 40_000) return problem("it started too long ago to work out");
  let count = 0;
  const dates = new Set<string>();
  if (next <= to) dates.add(next);
  for (const value of occurrences(config, start, startDate, last, patterns)) {
    if ((endMode === "on_date" && iso(value) > config.endDate!) || (endMode === "after_n_occurrences" && ++count > config.endOccurrences!)) break;
    let shifted = value;
    const weekday = new Date(value).getUTCDay();
    if (config.skipWeekend && (weekday === 0 || weekday === 6)) {
      shifted += config.weekendSolveMode === "before" ? -(weekday === 6 ? 1 : 2) * DAY : (weekday === 6 ? 2 : 1) * DAY;
    }
    const actual = iso(shifted);
    if (actual > next && actual <= to) dates.add(actual);
  }
  return { ok: true, dates: [...dates].sort() };
}

type Config = NonNullable<Exclude<Schedule["date"], string>>;
type Pattern = NonNullable<Config["patterns"]>[number];

/**
 * Every date the recurrence falls on from its start to `last`, in order. A date that several patterns give comes once. Jumps from one
 * occurrence to the next instead of walking every day.
 */
function* occurrences(config: Config, start: number, startDate: Date, last: number, patterns: readonly Pattern[]): Generator<number> {
  const interval = config.interval ?? 1;
  if (config.frequency === "daily" || config.frequency === "weekly") {
    const step = (config.frequency === "daily" ? 1 : 7) * interval * DAY;
    for (let value = start; value <= last; value += step) yield value;
    return;
  }
  const startYear = startDate.getUTCFullYear(), startMonth = startDate.getUTCMonth(), startDay = startDate.getUTCDate();
  if (config.frequency === "yearly") {
    for (let year = startYear; ; year += interval) {
      const value = Date.UTC(year, startMonth, Math.min(startDay, new Date(Date.UTC(year, startMonth + 1, 0)).getUTCDate()));
      if (value > last) return;
      yield value;
    }
  }
  for (let k = 0; ; k += interval) {
    const first = Date.UTC(startYear, startMonth + k, 1);
    if (first > last) return;
    const date = new Date(first), year = date.getUTCFullYear(), month = date.getUTCMonth();
    const monthDays = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
    const days = new Set<number>();
    const mark = (day: number) => { if (day >= 1 && day <= monthDays) days.add(day); };
    if (!patterns.length) mark(Math.min(startDay, monthDays));
    for (const p of patterns) if (p.type === "day") mark(p.value < 0 ? monthDays + p.value + 1 : Math.min(p.value, monthDays));
    const firstWeekday = date.getUTCDay();
    for (const p of patterns) {
      if (p.type === "day") continue;
      const firstOf = ((WEEKDAYS.indexOf(p.type) - firstWeekday + 7) % 7) + 1;
      const lastOf = firstOf + 7 * Math.floor((monthDays - firstOf) / 7);
      mark(p.value > 0 ? firstOf + (p.value - 1) * 7 : lastOf + (p.value + 1) * 7);
    }
    for (const day of [...days].sort((a, b) => a - b)) {
      const value = Date.UTC(year, month, day);
      if (value < start || value > last) continue;
      yield value;
    }
  }
}
