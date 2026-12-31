import { chosenMonths, filterOf, monthOf, periodLabel, stepped, wholeMonths } from "./datePeriods";
import { resolveDateRange } from "./transactionPickerQuery";

const TODAY = "2026-01-15", ISO = "yyyy-MM-dd";
it("knows this month and the last one, over a new year too", () => {
  expect(resolveDateRange({ preset: "this-month" }, TODAY)).toEqual({ from: "2026-01-01", to: "2026-01-31" });
  expect(resolveDateRange({ preset: "last-month" }, TODAY)).toEqual({ from: "2025-12-01", to: "2025-12-31" });
});
it("steps by as much time as is chosen, and uses the name a period has", () => {
  expect(stepped({ preset: "this-month" }, -1, TODAY)).toEqual({ preset: "last-month" });
  expect(stepped({ preset: "last-month" }, -1, TODAY)).toEqual({ preset: "custom", from: "2025-11-01", to: "2025-11-30" });
  expect(stepped({ preset: "last-year" }, 1, TODAY)).toEqual({ preset: "custom", from: "2026-01-01", to: "2026-12-31" });
  expect(stepped({ preset: "custom", from: "2024-01-01", to: "2024-03-31" }, -1, TODAY)).toEqual({ preset: "custom", from: "2023-10-01", to: "2023-12-31" });
  expect(stepped({ preset: "30d" }, -1, TODAY)).toBeNull(); expect(stepped({ preset: "custom", from: "2024-01-02", to: "2024-01-31" }, 1, TODAY)).toBeNull();
});
it("takes only whole months as months, also in a leap year", () => {
  expect(wholeMonths({ preset: "custom", from: "2024-02-01", to: "2024-02-29" }, TODAY)).toEqual({ first: monthOf("2024-02-01"), count: 1 });
  expect(wholeMonths({ preset: "custom", from: "2024-02-01", to: "2024-02-28" }, TODAY)).toBeNull(); expect(wholeMonths({ preset: "custom", from: "2024-02-01" }, TODAY)).toBeNull();
});
it("says a period in words, and other dates in the format of the budget", () => {
  const months = (day: string, count: number) => periodLabel(filterOf(monthOf(day), count, TODAY), TODAY, ISO);
  expect(months("2024-03-01", 1)).toBe("Mar 2024"); expect(months("2024-03-01", 3)).toBe("Mar - May 2024"); expect(months("2024-11-01", 3)).toBe("Nov 2024 - Jan 2025"); expect(months("2024-01-01", 12)).toBe("2024");
  expect(periodLabel({ preset: "custom", from: "2024-03-05", to: "2024-03-09" }, TODAY, "dd/MM/yyyy")).toBe("05/03/2024 - 09/03/2024");
  expect(periodLabel({ preset: "custom", from: "2024-03-05" }, TODAY, "dd/MM/yyyy")).toBe("from 05/03/2024"); expect(periodLabel({ preset: "custom" }, TODAY, ISO)).toBeNull(); expect(periodLabel({ preset: "all" }, TODAY, ISO)).toBeNull();
});
it("has an end of the calendar", () => {
  const all = { preset: "custom", from: "2026-01-01", to: "9999-12-31" } as const; expect(wholeMonths(all, TODAY)?.count).toBe((9999 - 2026 + 1) * 12); expect(stepped(all, 1, TODAY)).toBeNull(); expect(periodLabel(all, TODAY, ISO)).toBe("Jan 2026 - Dec 9999");
});
it("marks only what this year asks for, and still steps by whole years", () => {
  expect(chosenMonths({ preset: "this-year" }, "2026-03-15")).toEqual({ first: monthOf("2026-01-01"), count: 3 }); expect(stepped({ preset: "this-year" }, -1, "2026-03-15")).toEqual({ preset: "last-year" });
});
