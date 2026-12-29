import { addMonths, dayBefore, formatDay, lastDayOf, monthLabel, monthOf, monthsBetween, PERIOD_PRESETS, resolvePeriod, type PeriodPresetId, type ResolvedPeriod } from "@/lib/financial-insights/period";
import { ToolError } from "./source";

/**
 * Reads the periods a model writes. Every tool takes one text, in any of the ways people write a period, because a small model that
 * is told "Use YYYY-MM" sends full dates anyway. What cannot be read is refused with examples, never guessed.
 */

export const PERIOD_HELP = "this-month, last-month, last-week, last-quarter, last-6 or last-12 (complete months), this-year, last-year, all, 2026, 2026-03, since 2026-03, or a range such as 2026-01 to 2026-06 or 2026-03-05 to 2026-03-20";

type Asked = { kind: "preset"; id: PeriodPresetId } | { kind: "days"; from: string; to: string; /** Asked for as days or weeks, so never read as a month, whatever day they begin on. */ exact?: boolean };

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const PRESETS = new Set<string>(PERIOD_PRESETS.map((p) => p.id));
const ALIASES: Record<string, PeriodPresetId> = { "year-to-date": "this-year", ytd: "this-year", "current-year": "this-year", "current-month": "this-month", "previous-month": "last-month", "previous-year": "last-year", "all-time": "all", everything: "all" };

const pad = (value: string | number) => String(value).padStart(2, "0");
const shiftDay = (date: string, days: number) => new Date(Date.parse(`${date}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);

/** One date, month or year as the days it covers; null when it is none of them. */
function point(text: string): { from: string; to: string } | null {
  let m = /^(\d{4})$/.exec(text);
  if (m) return { from: `${m[1]}-01-01`, to: `${m[1]}-12-31` };
  m = /^([a-z]{3,9})\.? (\d{4})$/.exec(text);
  if (m) { const month = MONTHS.indexOf(m[1].slice(0, 3)); return month < 0 ? null : monthDays(`${m[2]}-${pad(month + 1)}`); }
  m = /^(\d{4})-(\d{1,2})$/.exec(text);
  if (m) return Number(m[2]) >= 1 && Number(m[2]) <= 12 ? monthDays(`${m[1]}-${pad(m[2])}`) : null;
  m = /^(\d{1,2}) ([a-z]{3,9})\.? (\d{4})$/.exec(text);
  const day = m && MONTHS.includes(m[2].slice(0, 3)) ? `${m[3]}-${pad(MONTHS.indexOf(m[2].slice(0, 3)) + 1)}-${pad(m[1])}` : /^\d{4}-\d{2}-\d{2}$/.test(text) ? text : null;
  if (!day) return null;
  // A day that is not on the calendar is refused rather than moved to the next month.
  const read = new Date(`${day}T00:00:00Z`);
  return Number.isNaN(read.getTime()) || read.toISOString().slice(0, 10) !== day ? null : { from: day, to: day };
}
const monthDays = (month: string) => ({ from: `${month}-01`, to: lastDayOf(month) });

/** Weeks and quarters. The present one ends today, `last-3-weeks` are complete ones, as `last-3` is for months. */
function weekOrQuarter(name: string, today: string, firstDayOfWeek: number): { from: string; to: string } | null {
  let m = /^(?:q([1-4])-(\d{4})|(\d{4})-q([1-4]))$/.exec(name);
  if (m) { const start = `${m[2] ?? m[3]}-${pad(Number(m[1] ?? m[4]) * 3 - 2)}`; return { from: `${start}-01`, to: lastDayOf(addMonths(start, 2)) }; }
  m = /^(this|current|last|past|previous|next)-(?:(\d{1,3})-)?(week|quarter)s?$/.exec(name);
  if (!m || m[2] === "0" || (m[2] && !["last", "past", "previous"].includes(m[1]))) return null;
  const [, which, count, unit] = m, back = which === "this" || which === "current" ? 0 : which === "next" ? -1 : Number(count ?? 1);
  if (unit === "week") {
    const start = shiftDay(today, -((new Date(`${today}T00:00:00Z`).getUTCDay() - firstDayOfWeek + 7) % 7));
    return back === 0 ? { from: start, to: today } : { from: shiftDay(start, -7 * back), to: shiftDay(start, back < 0 ? 13 : -1) };
  }
  const start = addMonths(monthOf(today), -((Number(today.slice(5, 7)) - 1) % 3));
  return back === 0 ? { from: `${start}-01`, to: today } : { from: `${addMonths(start, -3 * back)}-01`, to: lastDayOf(addMonths(start, back < 0 ? 5 : -1)) };
}

/** From when on: a point in time, or a month without its year, which is then the last one that has begun. */
function since(text: string, today: string, firstDayOfWeek: number): string | null {
  const month = MONTHS.indexOf(text.slice(0, 3)), year = Number(today.slice(0, 4));
  if (month >= 0 && /^[a-z]{3,9}\.?$/.test(text)) { const at = `${year}-${pad(month + 1)}`; return `${at > monthOf(today) ? addMonths(at, -12) : at}-01`; }
  return /^(?:this|last|past|yesterday)\b/.test(text) ? daysPeriod(text, today, firstDayOfWeek)?.from ?? null : point(text)?.from ?? null;
}

function read(text: string, today: string, firstDayOfWeek = 0): Asked {
  const plain = text.trim().toLowerCase().replace(/[_\s]+/g, " ");
  const name = plain.replace(/ /g, "-").replace(/^(?:the-)?(?:last|past)-(\d+)-months?$/, "last-$1");
  if (PRESETS.has(name)) return { kind: "preset", id: name as PeriodPresetId };
  if (ALIASES[name]) return { kind: "preset", id: ALIASES[name] };
  const current = monthOf(today);
  let m = /^last-(\d{1,3})$/.exec(name);
  if (m && Number(m[1]) > 0) return { kind: "days", from: `${addMonths(current, -Number(m[1]))}-01`, to: lastDayOf(addMonths(current, -1)) };
  m = /^(?:last|past)-(\d{1,4})-days?$/.exec(name);
  if (m && Number(m[1]) > 0) return { kind: "days", from: shiftDay(today, 1 - Number(m[1])), to: today, exact: true };
  if (name === "today") return { kind: "days", from: today, to: today, exact: true };
  if (name === "yesterday") return { kind: "days", from: dayBefore(today), to: dayBefore(today), exact: true };
  if (name === "next-month") return { kind: "days", ...monthDays(addMonths(current, 1)) };
  const span = weekOrQuarter(name, today, firstDayOfWeek);
  if (span) return { kind: "days", ...span, exact: /week/.test(name) };
  m = /^(?:since|from) (.+?)(?: (?:on|onwards?))?$/.exec(plain);
  const start = m && since(m[1], today, firstDayOfWeek);
  if (start && start > today) throw new ToolError(`The period "${text}" starts in the future; today is ${today}.`);
  if (start) return { kind: "days", from: start, to: today };
  const one = point(plain);
  if (one) return { kind: "days", ...one, exact: one.from === one.to };
  const parts = plain.replace(/^(?:from|between) /, "").split(/\s*(?:\.\.+|–|—|\/)\s*|\s+(?:to|until|through|-)\s+/);
  if (parts.length === 2) {
    const start = point(parts[0]), end = parts[1] === "today" || parts[1] === "now" ? { from: today, to: today } : point(parts[1]);
    if (start && end) {
      if (start.from > end.to) throw new ToolError(`The period "${text}" ends before it starts.`);
      return { kind: "days", from: start.from, to: end.to };
    }
  }
  throw new ToolError(`The period "${text.slice(0, 60)}" could not be read. Use ${PERIOD_HELP}.`);
}

const inFuture = (today: string) => new ToolError(`That period is in the future; today is ${today}. For what is planned use get_upcoming, get_budget or get_cashflow_plan.`);

/** Exact days up to today, as a period whose first and last month may be cut. */
function exactDays(from: string, to: string, today: string): ResolvedPeriod {
  const startMonth = monthOf(from), endMonth = monthOf(to);
  return { startMonth, endMonth, months: monthsBetween(startMonth, endMonth), startDate: from, endDate: to, partial: to === today, label: "", days: true };
}

/** A period up to today, for spending and income: whole months where it is that, and exact days otherwise. */
export function anyPeriod(text: string | undefined, today: string, firstMonth: string | null, fallback: PeriodPresetId = "last-12", firstDayOfWeek = 0): ResolvedPeriod {
  const asked: Asked = text?.trim() ? read(text, today, firstDayOfWeek) : { kind: "preset", id: fallback };
  if (asked.kind === "preset") return resolvePeriod(asked, today, firstMonth);
  const { from } = asked, to = asked.to > today ? today : asked.to;
  if (from > today) throw inFuture(today);
  if (asked.exact || !from.endsWith("-01") || (to < today && to !== lastDayOf(monthOf(to)))) return exactDays(from, to, today);
  return resolvePeriod({ kind: "custom", startMonth: monthOf(from), endMonth: monthOf(to) }, today, firstMonth);
}

/** The same for what is known at the end of each month only. */
export function monthsPeriod(text: string | undefined, today: string, firstMonth: string | null, fallback?: PeriodPresetId): ResolvedPeriod {
  const period = anyPeriod(text, today, firstMonth, fallback);
  if (period.days) throw new ToolError("These figures are kept at the end of each month. Use whole months here.");
  return period;
}

/** A period in days, for transactions. It may reach past today, because those can be dated ahead. */
export function daysPeriod(text: string, today: string, firstDayOfWeek = 0): { from: string; to: string } | null {
  const asked = read(text, today, firstDayOfWeek);
  if (asked.kind === "days") return { from: asked.from, to: asked.to };
  if (asked.id === "all") return null;
  const { startDate, endDate } = resolvePeriod(asked, today, null);
  return { from: startDate, to: endDate };
}

/** How many days a period has, both ends counted. */
export const daysIn = (p: Pick<ResolvedPeriod, "startDate" | "endDate">) => Math.round((Date.parse(p.endDate) - Date.parse(p.startDate)) / 86_400_000) + 1;
const yearBefore = (date: string) => { const month = addMonths(monthOf(date), -12), last = lastDayOf(month), same = `${month}-${date.slice(8)}`; return same > last ? last : same; };

/** In January, this year and this month are the same month, but not the same question. */
function isThisYear(text: string | undefined, today: string): boolean {
  if (!text?.trim()) return false;
  const asked = read(text, today);
  return asked.kind === "preset" ? asked.id === "this-year" : asked.from === `${today.slice(0, 4)}-01-01` && asked.to === `${today.slice(0, 4)}-12-31`;
}

const isWord = (text: string | undefined, ...words: string[]) => words.includes((text ?? "previous").trim().toLowerCase().replace(/[_\s]+/g, "-"));

/**
 * The two periods of a comparison, made comparable. A month that is not over says little beside a whole one, so when the later period
 * has more months than that, both sides stop at the last complete month and `leftOut` names the one left out. "previous" for a year
 * is the same months a year before; for anything else, the same number of months just before.
 */
export function comparedPeriods(compareTo: string | undefined, asked: ResolvedPeriod, today: string, firstMonth: string | null, /** The words the period was asked with. */ text?: string, firstDayOfWeek = 0): { later: ResolvedPeriod; earlier: ResolvedPeriod; leftOut: string | null } {
  const other = isWord(compareTo, "previous", "year-ago", "same-period-last-year") ? null : anyPeriod(compareTo, today, firstMonth, undefined, firstDayOfWeek);
  if (asked.days || other?.days) {
    if (other) return { later: asked, earlier: other, leftOut: null };
    if (!isWord(compareTo, "previous")) return { later: asked, earlier: exactDays(yearBefore(asked.startDate), yearBefore(asked.endDate), today), leftOut: null };
    // A week stands beside the week before it, also when it is not over: the same days of the week on both sides.
    const length = daysIn(asked), back = /week/i.test(text ?? "") ? Math.ceil(length / 7) * 7 : length;
    return { later: asked, earlier: exactDays(shiftDay(asked.startDate, -back), shiftDay(asked.endDate, -back), today), leftOut: null };
  }
  const custom = (startMonth: string, endMonth: string) => resolvePeriod({ kind: "custom", startMonth, endMonth }, today, firstMonth);
  const trimmed = asked.partial && asked.months.length > 1;
  const later = trimmed ? custom(asked.startMonth, addMonths(asked.endMonth, -1)) : asked;
  const count = later.months.length;
  const isYear = asked.startMonth.endsWith("-01") && (asked.months.length === 12 || trimmed || isThisYear(text, today));
  let earlier: ResolvedPeriod;
  if (isWord(compareTo, "year-ago", "same-period-last-year") || (isWord(compareTo, "previous") && isYear)) earlier = custom(addMonths(later.startMonth, -12), addMonths(later.endMonth, -12));
  else if (isWord(compareTo, "previous")) earlier = custom(addMonths(later.startMonth, -count), addMonths(later.startMonth, -1));
  else {
    earlier = other!;
    // "This year with last year": the same months of both.
    if (earlier.months.length > count && earlier.startMonth.slice(5) === later.startMonth.slice(5) && (trimmed || later.partial)) earlier = custom(earlier.startMonth, addMonths(earlier.startMonth, count - 1));
  }
  return { later, earlier, leftOut: trimmed ? asked.endMonth : null };
}

export function oneMonth(text: string | undefined, today: string): string {
  if (!text?.trim()) return monthOf(today);
  const asked = read(text, today);
  if (asked.kind === "preset" && (asked.id === "this-month" || asked.id === "last-month")) return resolvePeriod(asked, today, null).startMonth;
  if (asked.kind === "days" && monthOf(asked.from) === monthOf(asked.to)) return monthOf(asked.from);
  throw new ToolError("Ask for one month, such as 2026-03, this-month or next-month.");
}

export const periodLabel = (p: ResolvedPeriod) => (p.days ? (p.startDate === p.endDate ? formatDay(p.startDate) : `${formatDay(p.startDate)} – ${formatDay(p.endDate)}`) : p.startMonth === p.endMonth ? monthLabel(p.startMonth) : `${monthLabel(p.startMonth)} – ${monthLabel(p.endMonth)}`);
