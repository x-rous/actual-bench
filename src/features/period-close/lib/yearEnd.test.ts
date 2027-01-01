import { newTask, taskSchema } from "@/lib/period-close/model";
import { appliesTo } from "./occurrences";
import { yearEnds, yearEndTasks } from "./yearEnd";

let n = 0;
const idOf = () => `id${(n += 1)}`;

it("adds yearly tasks for the last month of the year, and only those that are missing", () => {
  const tasks = yearEndTasks([newTask("x", "take a backup to keep", null)], "2026-12", idOf);
  expect(tasks.map((t) => t.name)).toEqual(["Run Rule Diagnostics", "Review Payee Cleanup", "Review unused categories and schedules"]);
  for (const t of tasks) { expect(taskSchema.safeParse(t).success).toBe(true); expect(["2025-12", "2026-11", "2026-12", "2027-01", "2027-12"].filter((m) => appliesTo(t.schedule, m))).toEqual(["2026-12", "2027-12"]); }
  expect(yearEndTasks(yearEndTasks([], "2026-12", idOf), "2027-03", idOf)).toEqual([]);
});
it("offers the December that was just over in January, and no month from before the one on the page", () => {
  expect(yearEnds("2027-01", "2027-01-05")).toMatchObject({ december: "2026-12" }); expect(yearEnds("2026-12", "2027-01-05").months).toHaveLength(12);
  expect(yearEnds("2026-03", "2027-01-05")).toMatchObject({ december: "2026-12", months: expect.arrayContaining(["2026-03", "2027-02"]) }); expect(yearEnds("2027-02", "2027-02-05").december).toBe("2027-12");
});
