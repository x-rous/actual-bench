import { summaryOf } from "./summary";

const row = (id: string, spentMinor: number, more: object = {}) => ({ id, name: id, group: "G", plannedMinor: 0, spentMinor, balanceMinor: 0, state: "within", hidden: false, ...more }) as never;
const of = (more: object = {}) => summaryOf({ month: "2026-12", today: "2027-01-05", before: { receivedMinor: 10, spentMinor: 5, netMinor: 5, netNote: null }, rows: [], rowsBefore: [], schedules: [], ...more });

it("compares the categories with the month before, the largest change first", () => {
  expect(of({ rows: [row("Food", 500), row("Same", 100), row("New", 80)], rowsBefore: [row("Food", 200), row("Same", 100), row("Trip", 900)] })).toMatchObject({
    before: { month: "2026-11", receivedMinor: 10 }, moved: [{ name: "Trip", spentMinor: 0, beforeMinor: 900 }, { name: "Food", spentMinor: 500, beforeMinor: 200 }, { name: "New", spentMinor: 80, beforeMinor: 0 }],
  });
  // A budget that could not be read is not one without spending.
  expect(of({ rows: null, rowsBefore: [row("Food", 800)] })).toMatchObject({ moved: [], over: [] });
  // Nothing is compared with a month that could not be read.
  expect(of({ before: null, rows: [row("Food", 500)], rowsBefore: null })).toMatchObject({ before: null, moved: [] });
});

it("lists what went over, and counts the schedules of a month that is not over", () => {
  const schedules = [{ nextDate: "2027-01-10" }, { nextDate: "2027-02-01" }, { nextDate: "2027-01-20", completed: true }] as never;
  expect(of({ rows: [row("Fun", 150, { state: "over", plannedMinor: 100 }), row("Gift", 90, { state: "unplanned" }), row("Gap", 10, { state: "uncovered", balanceMinor: -70 })], schedules })).toMatchObject({ over: [{ name: "Gift", minor: 90 }, { name: "Gap", minor: 70 }, { name: "Fun", minor: 50 }], due: 1 });
  expect(of({ today: "2027-03-01", schedules }).due).toBeNull();
});
