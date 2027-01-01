import { addDays } from "@/lib/financial-models/calendar/dates";
import { addMonths } from "@/lib/financial-insights/period";
import { billDays, type BillDays } from "./days";
import { completionSchema, settingsSchema, upgradeSettings, DEFAULT_SETTINGS, newTask, type ClosingPreference } from "./model";

const ready: ClosingPreference = { kind: "manual" }, day = (n: number): ClosingPreference => ({ kind: "day", day: n }), sunday: ClosingPreference = { kind: "weekday", after: 7, weekday: 0 };
/** Every day is in one month and in no other. */
const meet = (months: string[], closing: ClosingPreference, recorded: (BillDays & { month: string })[]) => { const all = months.map((m) => billDays(m, closing, recorded)); all.slice(1).forEach((d, i) => expect(d.from).toBe(addDays(all[i].through, 1))); return all; };
const from = (first: string, n: number) => Array.from({ length: n }, (_, i) => addMonths(first, i));

it("goes from the day after the month before until the target, or a week after the month", () => {
  expect(billDays("2026-12", ready, [])).toEqual({ from: "2026-12-08", through: "2027-01-07" });
  expect(billDays("2026-12", day(10), [])).toEqual({ from: "2026-12-11", through: "2027-01-10" });
  expect(billDays("2026-12", sunday, [])).toEqual({ from: "2026-12-14", through: "2027-01-10" });
});
it.each([["no target", ready], ["the last day", day(31)], ["a weekday", sunday]])("leaves no day out and counts none twice: %s", (_name, closing) => { meet(from("2026-01", 26), closing, []); });
it("begins after the last close, whatever the target says now", () => {
  const recorded = [{ month: "2026-11", from: "2026-11-08", through: "2026-12-07" }];
  for (const closing of [day(3), day(20), day(31)]) expect(meet(["2026-10", "2026-11", "2026-12", "2027-01"], closing, recorded)[2].from).toBe("2026-12-08");
  // A month that was reopened is in `recorded` too, and keeps its days.
  expect(billDays("2026-11", day(20), recorded)).toEqual({ from: "2026-11-08", through: "2026-12-07" });
});
it("gives an open month between two closed ones the days between them", () => {
  const recorded = [{ month: "2026-09", from: "2026-09-08", through: "2026-10-07" }, { month: "2026-11", from: "2026-11-21", through: "2026-12-20" }];
  expect(billDays("2026-10", ready, recorded)).toEqual({ from: "2026-10-08", through: "2026-11-20" });
  for (const closing of [ready, day(1), day(31)]) meet(from("2026-08", 6), closing, recorded);
  // Two open ones between them share the days.
  for (const closing of [ready, day(1), day(31)]) meet(from("2026-08", 7), closing, [recorded[0], { month: "2026-12", from: "2026-12-02", through: "2027-01-07" }]);
});

describe("a card task from before", () => {
  const old = { ...newTask("c", "Pay Visa", "2026-01"), schedule: { frequency: "monthly", first: "2026-01", due: { offset: 1, day: 5 } }, completion: { kind: "card", cardAccountId: "visa", funding: [] as string[], amount: { kind: "minimum", minor: 500 }, evidence: "cleared", scope: { kind: "due", before: 7, after: 3 } } };
  it("becomes a transfer to the card and keeps the rest", () => {
    const { tasks: [task] } = settingsSchema.parse(upgradeSettings({ ...DEFAULT_SETTINGS, tasks: [old] }));
    expect(task).toMatchObject({ id: "c", name: "Pay Visa", schedule: old.schedule, completion: { kind: "transaction", conditions: [], other: "visa", direction: "out", amount: { kind: "minimum", minor: 500 }, evidence: "cleared", scope: { kind: "due", before: 7, after: 3 } } });
    expect(completionSchema.safeParse(old.completion).success).toBe(false);
  });
  it("keeps the accounts it may be paid from", () => {
    const { tasks: [task] } = settingsSchema.parse(upgradeSettings({ ...DEFAULT_SETTINGS, tasks: [{ ...old, completion: { ...old.completion, funding: ["bank", "savings"] } }] }));
    expect(task.completion).toMatchObject({ match: "any", conditions: [{ field: "account", operator: "equals", value: "bank" }, { field: "account", operator: "equals", value: "savings" }], other: "visa" });
  });
  it("keeps every one of them, however many there are", () => {
    const funding = Array.from({ length: 25 }, (_, i) => `a${i}`), { tasks: [task] } = settingsSchema.parse(upgradeSettings({ ...DEFAULT_SETTINGS, tasks: [{ ...old, completion: { ...old.completion, funding } }] }));
    expect(task.completion).toMatchObject({ conditions: funding.map((value) => ({ value })) });
  });
  it("leaves every other task and unreadable settings alone", () => {
    const settings = { ...DEFAULT_SETTINGS, tasks: [newTask("t", "Tick", null)] };
    expect(upgradeSettings(settings)).toEqual(settings); expect(upgradeSettings(null)).toBeNull();
  });
});
