import { newTask, taskSchema, type TaskSchedule } from "@/lib/period-close/model";
import { targetOf } from "@/lib/period-close/days";
import { appliesTo, dueIn, neighbours, occurrenceOf, targetWords } from "./occurrences";

const every = (frequency: TaskSchedule["frequency"], first: string | null): TaskSchedule => ({ frequency, first, due: null });

it("finds the day a month is meant to be done by", () => {
  expect(targetOf({ kind: "manual" }, "2026-12")).toBeNull();
  expect(targetOf({ kind: "day", day: 7 }, "2026-12")).toBe("2027-01-07");
  expect(targetOf({ kind: "day", day: 31 }, "2027-01")).toBe("2027-02-28");
  expect(targetOf({ kind: "day", day: 31 }, "2028-01")).toBe("2028-02-29");
});
it("takes the first weekday strictly after a day, also when the day is that weekday or the month ends first", () => {
  expect(targetOf({ kind: "weekday", after: 7, weekday: 0 }, "2026-12")).toBe("2027-01-10");
  // 7 February 2027 is a Sunday itself.
  expect(targetOf({ kind: "weekday", after: 7, weekday: 0 }, "2027-01")).toBe("2027-02-14");
  expect(targetOf({ kind: "weekday", after: 31, weekday: 1 }, "2027-01")).toBe("2027-03-01");
});
it("says the target without calling a late month a failure", () => {
  const closing = { kind: "day", day: 7 } as const;
  expect(["2027-01-05", "2027-01-07", "2027-01-09"].map((today) => targetWords(closing, "2026-12", today))).toEqual([expect.stringMatching(/^Target 07 Jan/), "Target today", expect.stringMatching(/^Target was 07 Jan/)]);
});
it("gives a task to its months, and to none before it began", () => {
  const months = ["2026-08", "2026-11", "2026-12", "2027-02", "2027-11"], of = (s: TaskSchedule) => months.filter((m) => appliesTo(s, m));
  expect(of(every("monthly", null))).toEqual(months);
  expect(of(every("monthly", "2026-11"))).toEqual(months.slice(1));
  expect(of(every("once", "2026-11"))).toEqual(["2026-11"]);
  expect(of(every("quarterly", "2026-11"))).toEqual(["2026-11", "2027-02", "2027-11"]);
  expect(of(every("yearly", "2026-11"))).toEqual(["2026-11", "2027-11"]);
});
it("keeps a due day of the next month with the month it is for", () => {
  expect(dueIn({ ...every("monthly", null), due: { offset: 1, day: 3 } }, "2026-11")).toBe("2026-12-03");
  expect(dueIn({ ...every("monthly", null), due: { offset: 0, day: "last" } }, "2028-02")).toBe("2028-02-29");
  expect(dueIn({ ...every("monthly", null), due: { offset: 0, day: 31 } }, "2026-11")).toBe("2026-11-30");
});
it("looks around the due day, and knows which months reach into each other", () => {
  const task = (around: number) => taskSchema.parse({ ...newTask("t", "Parents", "2026-01"), schedule: { frequency: "monthly", first: "2026-01", due: { offset: 0, day: 27 } }, completion: { kind: "transaction", match: "all", conditions: [{ field: "payee", operator: "equals", value: "p" }], other: null, direction: "out", amount: { kind: "any" }, evidence: "recorded", scope: { kind: "due", before: around, after: around } } });
  expect(occurrenceOf(task(7), "2026-11").window).toEqual({ from: "2026-11-20", to: "2026-12-04" });
  expect(neighbours(occurrenceOf(task(7), "2026-11"))).toEqual([]);
  expect(neighbours(occurrenceOf(task(21), "2026-11")).map((o) => o.month)).toEqual(["2026-10", "2026-12"]);
});
