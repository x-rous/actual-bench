import { closedAgainst, shortDay, targetAway } from "./months";

it("says how far the target is, and how a close compares with it", () => {
  expect(["2026-12-12", "2026-12-13", "2026-12-20", "2026-12-11"].map((target) => targetAway(target, "2026-12-12"))).toEqual(["today", "in 1 day", "in 8 days", "1 day ago"]);
  expect(["2027-01-01", "2026-12-12", "2026-12-11"].map((closed) => closedAgainst(closed, "2026-12-12"))).toEqual(["20 days after the planned day", "on the planned day", "1 day before the planned day"]);
  expect(shortDay("2026-04-05")).toBe("5 Apr");
});
