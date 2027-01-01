import { addMonths } from "@/lib/financial-insights/period";
import { newTask, type CloseTask } from "@/lib/period-close/model";

/** What is worth a look once a year. They are tasks like any other once they are added. */
const YEAR_END = [
  ["Run Rule Diagnostics", "Under Rules: rules that are broken, do nothing or never fire."],
  ["Review Payee Cleanup", "Under Payees: duplicate and unused payees."],
  ["Review unused categories and schedules", "Hide or delete what you no longer need."],
  ["Take a backup to keep", "In Backups, back up now and pin the copy, so it is never deleted by itself."],
] as const;
/** The ones that are not in the list yet, for the last month of the user's year and every year after it. */
export const yearEndTasks = (tasks: readonly CloseTask[], first: string, idOf: () => string): CloseTask[] => {
  const there = new Set(tasks.map((t) => t.name.toLocaleLowerCase()));
  return YEAR_END.filter(([name]) => !there.has(name.toLocaleLowerCase())).map(([name, note]) => ({ ...newTask(idOf(), name, first), note, schedule: { frequency: "yearly", first, due: null } }));
};
/** The months a year can end in, from the one on the page or the last that is over, whichever is earlier, and the December among them. */
export function yearEnds(month: string, today: string): { months: string[]; december: string } {
  const over = addMonths(today.slice(0, 7), -1), from = month < over ? month : over, months = Array.from({ length: 12 }, (_, i) => addMonths(from, i));
  return { months, december: months.find((m) => m.endsWith("-12"))! };
}
