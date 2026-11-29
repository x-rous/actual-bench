import type { Schedule } from "@/types/entities";

/**
 * The upcoming dates of an Actual schedule, following Actual's own recurrence rules (interval, monthly patterns, end
 * conditions, weekend shift). Calendar arithmetic in UTC, so a date never shifts with the time zone. The schedule's saved
 * next date is the lower bound: it already carries skips and postponements. Actual does not expose skips of later
 * occurrences, so those cannot be known here.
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
  const counts = [0, 0];
  const dates = new Set<string>();
  if (next <= to) dates.add(next);
  for (const { value, rules } of occurrences(config, start, startDate, last, patterns)) {
    if (endMode === "on_date" && iso(value) > config.endDate!) continue;
    const eligible = rules.map((rule) => { counts[rule]++; return endMode !== "after_n_occurrences" || counts[rule] <= config.endOccurrences!; }).some(Boolean);
    if (!eligible) continue;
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
 * Every date the recurrence falls on from its start to `last`, in order, with the rules it matches (0: the day of the month
 * or the start date, 1: a weekday pattern), counted apart for an end after N occurrences, as Actual does. Jumps from one
 * occurrence to the next instead of walking every day.
 */
function* occurrences(config: Config, start: number, startDate: Date, last: number, patterns: readonly Pattern[]): Generator<{ value: number; rules: number[] }> {
  const interval = config.interval ?? 1;
  if (config.frequency === "daily" || config.frequency === "weekly") {
    const step = (config.frequency === "daily" ? 1 : 7) * interval * DAY;
    for (let value = start; value <= last; value += step) yield { value, rules: [0] };
    return;
  }
  const startYear = startDate.getUTCFullYear(), startMonth = startDate.getUTCMonth(), startDay = startDate.getUTCDate();
  if (config.frequency === "yearly") {
    for (let year = startYear; ; year += interval) {
      const value = Date.UTC(year, startMonth, startDay);
      if (value > last) return;
      // A date the year does not have (29 February) is skipped that year.
      if (new Date(value).getUTCDate() === startDay) yield { value, rules: [0] };
    }
  }
  for (let k = 0; ; k += interval) {
    const first = Date.UTC(startYear, startMonth + k, 1);
    if (first > last) return;
    const date = new Date(first), year = date.getUTCFullYear(), month = date.getUTCMonth();
    const monthDays = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
    const byDay = new Map<number, number[]>();
    const mark = (day: number, rule: number) => {
      if (day < 1 || day > monthDays) return;
      const rules = byDay.get(day) ?? [];
      if (!rules.includes(rule)) rules.push(rule);
      byDay.set(day, rules);
    };
    if (!patterns.length) mark(startDay, 0);
    for (const p of patterns) if (p.type === "day") mark(p.value < 0 ? monthDays + p.value + 1 : p.value, 0);
    const firstWeekday = date.getUTCDay();
    for (const p of patterns) {
      if (p.type === "day") continue;
      const firstOf = ((WEEKDAYS.indexOf(p.type) - firstWeekday + 7) % 7) + 1;
      const lastOf = firstOf + 7 * Math.floor((monthDays - firstOf) / 7);
      mark(p.value > 0 ? firstOf + (p.value - 1) * 7 : lastOf + (p.value + 1) * 7, 1);
    }
    for (const day of [...byDay.keys()].sort((a, b) => a - b)) {
      const value = Date.UTC(year, month, day);
      if (value < start || value > last) continue;
      yield { value, rules: byDay.get(day)! };
    }
  }
}
