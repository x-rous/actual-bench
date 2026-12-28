import { SPECIAL_ROW_ID, monthlyFlows, spendingBreakdown, type CategoryInfo } from "@/lib/financial-insights/breakdowns";
import { UNCATEGORIZED_KEY, median, type BufferCategoryRow, type BufferSettings } from "@/lib/financial-insights/bufferScenario";
import { loanCostRowsIn, loanCostsIn, type Ledger } from "@/lib/financial-insights/measures";
import { lastCompleteMonths, type ResolvedPeriod } from "@/lib/financial-insights/period";

export type BufferSpending = { groups: { name: string; avgMinor: number }[]; /** A typical month's spending as the cash buffer counts it, in the way the user chose (average or median). */ spendingMinor: number; /** What the interest and fees of tracked loans come to in a month: counted in the loan repayments, so taken out of the categories. */ loanInterestMinor: number; /** What came in in a typical month, the average or median as the user chose. */ incomeMinor: number; /** How many complete months it is taken over, and which: the first and the last. */ months: number; startMonth: string; endMonth: string; /** The same average, category by category: what a cash buffer scenario starts from. */ categories: BufferCategoryRow[] } | null;

/** The average of each category group over the months the cash buffer averages, the buffer's own figure differs by the interest and fees of tracked loans, which it counts in their repayments. */
export function bufferSpendingGroups(ledger: Ledger, today: string, categories: ReadonlyMap<string, CategoryInfo>, settings: BufferSettings): BufferSpending {
  const months = lastCompleteMonths(today, ledger.firstMonth, settings.averageMonths);
  if (months.length < 3) return null;
  const window: ResolvedPeriod = { startMonth: months[0], endMonth: months[months.length - 1], months, startDate: `${months[0]}-01`, endDate: `${months[months.length - 1]}-28`, partial: false, label: "" };
  const flows = monthlyFlows(ledger, window, today, false);
  const breakdown = spendingBreakdown(ledger, window, categories, flows);
  // A typical month of a category: the average of the months, or the middle one, as the user chose.
  const typical = (values: readonly number[]) => (settings.method === "median" ? median(values) : Math.round(values.reduce((a, v) => a + v, 0) / months.length));
  // The interest and fees of tracked loans are counted in each loan's repayment, so they are taken out of the category they were recorded
  // in: a category's typical amount is what is left, and one that was only loan interest is not listed at all.
  const loanCosts = new Map<string, number[]>();
  const slot = new Map(months.map((m, i) => [m, i]));
  for (const row of loanCostRowsIn(ledger, window)) {
    // A charge the lender added to the loan account is its own row of the breakdown, not part of Uncategorized.
    const key = row.charged && row.categoryId === null ? SPECIAL_ROW_ID[row.kind === "fee" ? "loanFees" : "loanInterest"] : row.categoryId ?? UNCATEGORIZED_KEY;
    const series = loanCosts.get(key) ?? months.map(() => 0);
    series[slot.get(row.month) ?? 0] += 0 - row.amountMinor;
    loanCosts.set(key, series);
  }
  const all = breakdown.rows.map((r): BufferCategoryRow => {
    const removed = loanCosts.get(r.id ?? UNCATEGORIZED_KEY);
    const net = removed ? r.byMonth.map((v, i) => v - removed[i]) : r.byMonth;
    return {
      id: r.id, name: r.name, group: r.group, hidden: r.hidden, avgMinor: typical(net), order: r.order,
      // The transactions of the whole category are listed, so this is its whole total; `loanInterestMinor` is the part a month of it that is counted in the loan repayments.
      totalMinor: r.totalMinor, loanInterestMinor: removed ? Math.round(removed.reduce((a, v) => a + v, 0) / months.length) : undefined,
    };
  });
  const rows = all.filter((r) => r.avgMinor !== 0).sort((a, b) => b.avgMinor - a.avgMinor);
  const byGroup = new Map<string, number>();
  for (const r of rows) byGroup.set(r.group, (byGroup.get(r.group) ?? 0) + r.avgMinor);
  const groups = [...byGroup].map(([name, avgMinor]) => ({ name, avgMinor })).filter((g) => g.avgMinor !== 0).sort((a, b) => b.avgMinor - a.avgMinor);
  // The typical month's spending as the buffer counts it: the categories, already without the interest and fees of tracked loans.
  const spendingMinor = all.reduce((sum, r) => sum + r.avgMinor, 0);
  const loanInterestMinor = Math.round(0 - loanCostsIn(ledger, window) / months.length);
  // What came in in a typical month, in the same way: it is what is left to save from.
  const incomeMinor = typical(flows.map((m) => m.received));
  return { groups, categories: rows, spendingMinor, loanInterestMinor, incomeMinor, months: months.length, startMonth: months[0], endMonth: months[months.length - 1] };
}
