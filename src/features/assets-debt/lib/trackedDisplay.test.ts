import type { DebtProjection, DebtProjectionEvent } from "@/lib/financial-models/loan/projection";
import { composeTracked, followsHistory, installmentProgress, type TrackedHistory } from "./trackedSchedule";
import { scheduleSource } from "../components/simulator/ScheduleTable";
import { chartSeries, withTracking, type ChartData } from "./results";
import { sim } from "./simulatorTestKit";

describe("the Source column of a tracked loan", () => {
  const tracked = { startDate: "2023-12-01", today: "2026-10-29", missingDueDates: [] as string[], anchorDate: "2026-09-25" };

  it("says From Actual only up to the last real event, so a projected payment this month is not", () => {
    expect(scheduleSource("2026-09", tracked)).toBe("From Actual");
    expect(scheduleSource("2026-10", tracked)).toBe("");
    expect(scheduleSource("2026-11", tracked)).toBe("");
    // Without an anchor it falls back to today.
    expect(scheduleSource("2026-10", { ...tracked, anchorDate: undefined })).toBe("From Actual");
  });

  it("follows the installment numbers when it has them: an installment paid early in the month before its due date is not before tracking", () => {
    // Tracked from installment 1 (due 2023-12-01), which was paid on 2023-11-25: the row for 2023-11 is tracked.
    expect(scheduleSource("2023-11", { ...tracked, installmentsBefore: 0 }, 1)).toBe("From Actual");
    expect(scheduleSource("2023-11", { ...tracked, installmentsBefore: 0 })).toBe("From Actual");
    // Tracked from installment 13: installments 1 to 12 are before tracking, 13 is not.
    expect(scheduleSource("2024-11", { ...tracked, startDate: "2025-01-01", installmentsBefore: 12 }, 12)).toBe("Before tracking");
    expect(scheduleSource("2024-12", { ...tracked, startDate: "2025-01-01", installmentsBefore: 12 }, 13)).toBe("From Actual");
  });

  it("still marks what came before tracking and a payment not found in Actual", () => {
    expect(scheduleSource("2023-11", tracked)).toBe("Before tracking");
    expect(scheduleSource("2026-10", { ...tracked, missingDueDates: ["2026-10-01"] })).toBe("Not found in Actual");
  });
});

describe("the Before tracking shading on the chart", () => {
  const data = { points: [{ period: "2023-10" }, { period: "2023-12" }], series: ["balance"], rateChanges: [], payoff: null } as unknown as ChartData;
  const tracked = { startDate: "2023-12-01", today: "2026-10-29", actual: [] };

  it("says Contract only for a loan with installments before the tracking start", () => {
    const early = { points: [{ period: "2023-11" }, { period: "2024-01" }], series: ["balance"], rateChanges: [], payoff: null } as unknown as ChartData;
    const base = { startDate: "2023-12-01", today: "2026-10-29", actual: [], anchor: { date: "2026-10-22" } };
    expect(withTracking(early, { ...base, installmentsBefore: 0 }, "month").points.map((p) => p.source)).toEqual(["actual", "actual"]);
    expect(withTracking(early, { ...base, installmentsBefore: 3 }, "month").points.map((p) => p.source)).toEqual(["contract", "actual"]);
  });

  it("labels a period by what it holds: an early payment before the start month is Actual's, even when installments precede tracking", () => {
    const data = { points: [{ period: "2024-10" }, { period: "2024-12", fromActual: true }, { period: "2025-02" }], series: ["balance"], rateChanges: [], payoff: null } as unknown as ChartData;
    // Tracked from installment 13, due 2025-01-01, which was paid in December.
    const points = withTracking(data, { startDate: "2025-01-01", today: "2025-03-10", actual: [], installmentsBefore: 12, anchor: { date: "2025-03-01" } }, "month").points;
    expect(points.map((p) => p.source)).toEqual(["contract", "actual", "actual"]);
  });

  it("is only drawn when installments come before the tracking start", () => {
    expect(withTracking(data, { ...tracked, installmentsBefore: 0 }, "month").tracking?.untrackedBefore).toBe(false);
    expect(withTracking(data, { ...tracked, installmentsBefore: 12 }, "month").tracking?.untrackedBefore).toBe(true);
  });
});

describe("installments paid on a tracked loan", () => {
  const ev = (date: string, overdueCollection = false) => ({ date, eventType: "repayment", diagnostics: overdueCollection ? { overdueCollection: true } : {} }) as unknown as DebtProjectionEvent;

  it("counts overdue installments, not the assumed payments that collect them", () => {
    // Installments 1-4 paid, 5 and 6 overdue and collected together with installment 7, then 8 to 10.
    const events = [...["2026-07-27", "2026-08-27", "2026-09-27", "2026-10-27"].map((d) => ev(d)), ev("2027-01-27", true), ...["2027-01-27", "2027-02-27", "2027-03-27", "2027-04-27"].map((d) => ev(d))];
    expect(installmentProgress(events, "2027-01-05", 2)).toEqual({ made: 4, total: 10 });
  });
});

describe("followsHistory", () => {
  const e = (date: string, overdueCollection = false) => ({ date, diagnostics: overdueCollection ? { overdueCollection: true } : {} }) as never;
  it("keeps projection events after the history, and an assumed overdue payment on its last day", () => {
    expect(followsHistory(e("2026-12-02"), "2026-12-01")).toBe(true);
    expect(followsHistory(e("2026-12-01"), "2026-12-01")).toBe(false);
    expect(followsHistory(e("2026-12-01", true), "2026-12-01")).toBe(true);
    expect(followsHistory(e("2026-11-30", true), "2026-12-01")).toBe(false);
  });
});

describe("composeTracked, for a loan paid off in Actual", () => {
  const state = (date: string, balanceMinor: number) => ({ date, accountId: "o", balanceMinor, clearedBalanceMinor: balanceMinor, totalBalanceMinor: balanceMinor });
  const run = (events: { date: string }[], offsetStates: ReturnType<typeof state>[]) => ({ ok: true, events, offsetStates }) as unknown as DebtProjection;
  // Paid off on 10 Nov by a payment that also covers the 27 Nov installment, so the restart is 27 Nov.
  const tracked = { startDate: "2026-07-27", paidOffOn: "2026-11-10", anchor: { date: "2026-11-10", restartDate: "2026-11-27" }, events: [] } as unknown as TrackedHistory;

  it("ends the offset line at the payoff, from the contract run and the projection alike, and projects nothing", () => {
    const contract = run([], [state("2026-10-01", 500), state("2026-11-15", 400)]);
    const projection = run([{ date: "2026-12-27" }], [state("2026-11-27", 400), state("2026-12-27", 300)]);
    const composed = composeTracked(projection, contract, tracked);
    if (!composed?.ok) throw new Error("not composed");
    expect(composed.offsetStates.map((o) => o.date)).toEqual(["2026-10-01"]);
    expect(composed.events).toEqual([]);
  });

  it("does not carry the offset line onto a chart point after the payoff, such as an overpayment's", () => {
    const s = sim();
    const ev = (date: string, eventType: string) => ({ date, eventType, cashMovementMinor: -100, interestMinor: 0, principalMovementMinor: -100, balanceAfterMinor: 0, feesMinor: 0, diagnostics: {} });
    const projection = { ok: true, events: [ev("2024-02-01", "repayment"), ev("2024-03-15", "extra-repayment")], offsetStates: [state("2024-02-01", 500)] } as unknown as DebtProjection;
    const points = chartSeries(projection, s, { view: "month", paidOffOn: "2024-02-01" }).points;
    expect(points.find((p) => p.period === "2024-02")?.offsetBalance).toBe(500);
    expect(points.find((p) => p.period === "2024-03")?.offsetBalance).toBeUndefined();
  });

  it("keeps the payoff month's offset when an overpayment falls in the same month, and carries it no further", () => {
    const s = sim();
    const ev = (date: string, eventType: string) => ({ date, eventType, cashMovementMinor: -100, interestMinor: 0, principalMovementMinor: -100, balanceAfterMinor: 0, feesMinor: 0, diagnostics: {} });
    const projection = { ok: true, events: [ev("2024-02-01", "repayment"), ev("2024-02-20", "extra-repayment"), ev("2024-04-10", "extra-repayment")], offsetStates: [state("2024-02-01", 500)] } as unknown as DebtProjection;
    const data = chartSeries(projection, s, { view: "month", paidOffOn: "2024-02-01" });
    const merged = withTracking(data, { startDate: "2024-01-01", today: "2024-05-01", actual: [{ date: "2024-02-20", owedMinor: 0 }, { date: "2024-04-10", owedMinor: 0 }] }, "month");
    for (const points of [data.points, merged.points]) {
      expect(points.find((p) => p.period === "2024-02")?.offsetBalance).toBe(500);
      expect(points.find((p) => p.period === "2024-04")?.offsetBalance).toBeUndefined();
    }
  });
});
