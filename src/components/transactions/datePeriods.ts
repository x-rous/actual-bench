import { formatTypedDate } from "@/lib/dates/typedDate";
import type { DatePreset, PickerFilterState } from "./transactionPickerQuery";

/** The Date filter as whole months: which are chosen, how it is called, and the one before or after it. */
type DateFilter = PickerFilterState["date"];
export const DATE_PRESETS: { value: Exclude<DatePreset, "custom">; label: string }[] = [
  { value: "all", label: "All time" }, { value: "this-month", label: "This month" }, { value: "last-month", label: "Last month" }, { value: "30d", label: "Last 30 days" },
  { value: "90d", label: "Last 90 days" }, { value: "this-year", label: "This year" }, { value: "last-year", label: "Last year" },
];
export const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
/** Months are counted from the year 0, so that they can be compared and stepped through. */
export const monthOf = (day: string) => Number(day.slice(0, 4)) * 12 + Number(day.slice(5, 7)) - 1;
const firstDay = (month: number) => `${String(Math.floor(month / 12)).padStart(4, "0")}-${String((month % 12) + 1).padStart(2, "0")}-01`;
/** Leap years repeat every 400 years, and a date has room for the years 1 to 9999 only. */
const lastDay = (month: number) => `${firstDay(month).slice(0, 8)}${new Date(Date.UTC(2000 + (Math.floor(month / 12) % 400), (month % 12) + 1, 0)).getUTCDate()}`;
const inCalendar = (first: number, count: number) => first >= 12 && first + count <= 120_000;
export const monthDays = (month: number, count = 1) => ({ from: firstDay(month), to: lastDay(month + count - 1) });

/** The whole months a filter stands for; null when it starts or ends within one, or is open. */
export function wholeMonths(date: DateFilter, today: string): { first: number; count: number } | null {
  const now = monthOf(today), year = now - (now % 12);
  switch (date.preset) {
    case "this-month": return { first: now, count: 1 };
    case "last-month": return { first: now - 1, count: 1 };
    case "this-year": return { first: year, count: 12 };
    case "last-year": return { first: year - 12, count: 12 };
    case "custom": {
      if (!date.from || !date.to) return null;
      const first = monthOf(date.from), count = monthOf(date.to) - first + 1;
      return count > 0 && date.from === firstDay(first) && date.to === lastDay(first + count - 1) ? { first, count } : null;
    }
    default: return null;
  }
}
/** The months to mark as chosen: "This year" steps as a whole year, but asks only for what is over of it. */
export function chosenMonths(date: DateFilter, today: string): { first: number; count: number } | null {
  const months = wholeMonths(date, today);
  return months && date.preset === "this-year" ? { ...months, count: monthOf(today) - months.first + 1 } : months;
}
/** Months as a filter, under the name they have today when there is one. "This year" ends today, so it is not the name of a whole year. */
export function filterOf(first: number, count: number, today: string): DateFilter {
  const named = (["this-month", "last-month", "last-year"] as const).find((preset) => { const m = wholeMonths({ preset }, today)!; return m.first === first && m.count === count; });
  return named ? { preset: named } : { preset: "custom", ...monthDays(first, count) };
}
/** The same length of time before (-1) or after (1); null when the filter is not whole months. */
export function stepped(date: DateFilter, by: 1 | -1, today: string): DateFilter | null {
  const months = wholeMonths(date, today);
  return months && inCalendar(months.first + by * months.count, months.count) ? filterOf(months.first + by * months.count, months.count, today) : null;
}
export function periodLabel(date: DateFilter, today: string, format: string): string | null {
  if (date.preset === "all") return null;
  if (date.preset !== "custom") return DATE_PRESETS.find((p) => p.value === date.preset)!.label;
  const months = wholeMonths(date, today);
  if (months) {
    const { first, count } = months, last = first + count - 1, year = (m: number) => Math.floor(m / 12);
    if (count === 12 && first % 12 === 0) return String(year(first));
    if (count === 1) return `${MONTHS[first % 12]} ${year(first)}`;
    return `${MONTHS[first % 12]}${year(first) === year(last) ? "" : ` ${year(first)}`} - ${MONTHS[last % 12]} ${year(last)}`;
  }
  if (!date.from && !date.to) return null;
  return !date.to ? `from ${formatTypedDate(date.from!, format)}` : !date.from ? `until ${formatTypedDate(date.to, format)}` : `${formatTypedDate(date.from, format)} - ${formatTypedDate(date.to, format)}`;
}
