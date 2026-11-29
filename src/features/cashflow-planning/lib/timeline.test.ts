import { createPlanDocument, createRow } from "@/lib/cashflow-planning/document";
import { computePlan } from "@/lib/cashflow-planning/engine";
import { buildColumns, columnLayout, visibleColumns } from "./view";
import { milestones } from "./timeline";

/** A worksheet plan of 2026: 1,000 opening cash, rent of 300 a month, and a loan-like row that stops after June. */
function worksheet(minimumCash: number | null) {
  const rent = createRow({ name: "Rent", section: "expenses" });
  const car = createRow({ name: "Car", section: "debt" });
  const doc = {
    ...createPlanDocument({ name: "T", startMonth: "2026-01", years: 1, useActuals: false }), openingBalance: 100_000, minimumCash,
    rows: [{ ...rent, rules: [{ id: "r", amount: 30_000, start: "2026-01", every: 1 }] }, { ...car, rules: [{ id: "c", amount: 5_000, start: "2026-01", end: "2026-06", every: 1 }] }],
  };
  return { doc, computed: computePlan(doc, null, null) };
}

describe("milestones", () => {
  it("marks the month after a repeating amount ends", () => {
    const { doc, computed } = worksheet(null);
    expect(milestones(doc, computed)).toEqual([expect.objectContaining({ month: "2026-07", label: "Car ends" })]);
  });
});

describe("loan milestones", () => {
  it("are only marked for a loan whose repayments are forecast, never for one that just has no forecast", () => {
    const loan = createRow({ name: "Car Loan", section: "debt", basis: { kind: "loan" }, links: { accounts: [{ id: "car" }] } });
    const doc = { ...createPlanDocument({ name: "T", startMonth: "2026-01", years: 1, useActuals: false }), rows: [loan] };
    const computed = computePlan(doc, null, null);
    // Without Actual the row cannot read its loan: it has a problem and no repayments, so nothing is "paid off".
    expect(computed.rows.get(loan.id)!.problem).toBeTruthy();
    expect(milestones(doc, computed)).toEqual([]);
    // With repayments forecast to June and nothing after, it is paid off in July.
    const values = computed.rows.get(loan.id)!;
    values.problem = undefined;
    values.values = values.values.map((_, i) => (i < 6 ? 30_000 : 0));
    expect(milestones(doc, computed)).toEqual([expect.objectContaining({ month: "2026-07", label: "Car Loan paid off" })]);
    // When the last repayment falls in the month in progress, the payoff next month is still marked.
    computed.kinds = computed.kinds.map((_, i) => (i < 5 ? "actual" : i === 5 ? "current" : "forecast"));
    computed.currentIndex = 5;
    expect(milestones(doc, computed)).toEqual([expect.objectContaining({ month: "2026-07", label: "Car Loan paid off" })]);
  });
});

describe("the continuous timeline", () => {
  it("lays out every month with its year totals and finds the columns on screen", () => {
    const { computed } = worksheet(null);
    const columns = buildColumns(computed.months, { mode: "months" });
    expect(columns).toHaveLength(13);
    const layout = columnLayout(columns, { month: 100, year: 120 });
    expect(layout.total).toBe(12 * 100 + 120);
    expect(visibleColumns(layout, 250, 460)).toEqual({ lo: 2, hi: 4 });
    // Nothing measured: every column.
    expect(visibleColumns(layout, 0, 0)).toEqual({ lo: 0, hi: 12 });
  });
});
