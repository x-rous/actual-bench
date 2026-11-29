import { money } from "@/features/financial-insights/format";
import type { Computed } from "@/lib/cashflow-planning/engine";
import { addMonths, monthLabel } from "@/lib/cashflow-planning/months";
import type { Month, PlanDocument } from "@/lib/cashflow-planning/types";

/**
 * The milestones the timeline marks: changes the plan already knows about (a loan paid off, a repeating amount that ends).
 * Pure; derived from the plan as calculated.
 */

export type Milestone = { month: Month; index: number; label: string; detail: string; rowId: string };

/**
 * Changes the plan already knows will happen, from the current month on: a loan whose repayments stop (paid off), and a
 * repeating amount with an end. Each names the row and what it frees up or stops bringing in.
 */
export function milestones(doc: PlanDocument, computed: Computed): Milestone[] {
  const out: Milestone[] = [];
  const from = Math.max(0, computed.currentIndex);
  const index = new Map(computed.months.map((m, i) => [m, i]));
  const last = computed.months.length - 1;
  for (const row of doc.rows) {
    const result = computed.rows.get(row.id);
    if (!result) continue;
    if (row.basis.kind === "loan") {
      // The month after the last repayment, when it falls inside the plan.
      let end = -1;
      for (let i = last; i >= 0; i--) if (result.values[i] !== 0) { end = i; break; }
      // Only a loan whose schedule is forecast can be paid off: a row with no forecast (a loan not tracked in Loans, or one whose
      // schedule could not be worked out) just stops after what was recorded, which says nothing about the loan.
      if (!result.problem && (computed.kinds[end] === "forecast" || computed.kinds[end] === "current") && end >= from && end < last) {
        out.push({ month: computed.months[end + 1], index: end + 1, rowId: row.id, label: `${row.name} paid off`, detail: `The last repayment, ${money(result.values[end])}, is in ${monthLabel(computed.months[end])}.` });
      }
    }
    if (row.basis.kind === "manual") {
      for (const rule of row.rules) {
        if (!rule.end) continue;
        const after = index.get(addMonths(rule.end, 1));
        if (after === undefined || after < from) continue;
        const every = rule.every === 1 ? "a month" : rule.every === 12 ? "a year" : `every ${rule.every} months`;
        out.push({ month: computed.months[after], index: after, rowId: row.id, label: `${row.name} ends`, detail: `${money(Math.abs(rule.amount))} ${every} stops after ${monthLabel(rule.end)}.` });
      }
    }
  }
  return out.sort((a, b) => a.index - b.index);
}
