import { addMonths } from "@/lib/financial-insights/period";
import type { Evidence, MonthSummary } from "@/lib/period-close/model";
import type { Figures, SchedulesRead } from "./reads";

type Row = NonNullable<Evidence["budget"]>["rows"][number];
const LISTED = 5;
/** What the month came to beside the one before it, and what to have in mind in the next one. All of it was read for the checks already, except the month before. */
export function summaryOf({ month, today, before, rows, rowsBefore, schedules }: { month: string; today: string; before: Figures | null; /** Null where the budget could not be read, which is not the same as nothing spent. */ rows: readonly Row[] | null; rowsBefore: readonly Row[] | null; schedules: SchedulesRead["schedules"] | undefined }): MonthSummary {
  const mine = rows ?? [], next = addMonths(month, 1), name = (r: Row) => r.name.slice(0, 300), was = new Map((rowsBefore ?? []).map((r) => [r.id, r])), seen = new Set(mine.map((r) => r.id));
  const all = rows && rowsBefore ? [...mine.map((r) => ({ name: name(r), spentMinor: r.spentMinor, beforeMinor: was.get(r.id)?.spentMinor ?? 0 })), ...rowsBefore.filter((r) => !seen.has(r.id)).map((r) => ({ name: name(r), spentMinor: 0, beforeMinor: r.spentMinor }))] : [], by = (m: (typeof all)[number]) => Math.abs(m.spentMinor - m.beforeMinor);
  const over = mine.flatMap((r) => (r.state === "uncovered" ? [{ name: name(r), minor: 0 - r.balanceMinor }] : r.state === "over" || r.state === "unplanned" ? [{ name: name(r), minor: r.spentMinor - r.plannedMinor }] : [])).sort((a, b) => b.minor - a.minor);
  return {
    before: before && { month: addMonths(month, -1), receivedMinor: before.receivedMinor, spentMinor: before.spentMinor, netMinor: before.netMinor },
    moved: all.filter((m) => by(m) > 0).sort((a, b) => by(b) - by(a) || a.name.localeCompare(b.name)).slice(0, LISTED), over: over.slice(0, LISTED),
    // Actual knows only the next date of a schedule, so nothing is said about a month that is over.
    due: !schedules || next < today.slice(0, 7) ? null : schedules.filter((s) => !s.completed && s.nextDate?.slice(0, 7) === next).length,
  };
}
