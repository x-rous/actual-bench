"use client";
import dynamic from "next/dynamic";
import { useState, type ReactNode } from "react";
import { BudgetDisplayProvider } from "@/features/budget-management/context/BudgetDisplayContext";
import { useMonthData } from "@/features/budget-management/hooks/useMonthData";
import { classifyMonthActualStatus } from "@/features/budget-management/lib/budgetDetailsModel";
import { buildBudgetTransactionBrowserOptions, type BudgetTransactionSide, type BudgetTransactionsDrilldown } from "@/features/budget-management/lib/budgetTransactionBrowser";

const BudgetTransactionsDialog = dynamic(() => import("@/features/budget-management/components/details/BudgetTransactionsDialog").then((m) => m.BudgetTransactionsDialog), { ssr: false });
const TopVarianceDriversDialog = dynamic(() => import("@/features/budget-management/components/details/TopVarianceDriversDialog").then((m) => m.TopVarianceDriversDialog), { ssr: false });

export type Open = { run: () => void; /** What the click shows, for a screen reader. */ shows: "transactions" | "variance" };

/** A figure that opens what is behind it: underlined, as Financial Insights has it. Plain text when there is nothing to open. */
export const Opens = ({ open, about, children }: { open: Open | undefined; about: string; children: ReactNode }) =>
  open ? <button type="button" className="rounded-xs tabular-nums underline decoration-muted-foreground/60 underline-offset-4 outline-none hover:text-primary hover:decoration-primary focus-visible:ring-2 focus-visible:ring-ring" aria-label={`${about}. Show the ${open.shows}`} onClick={open.run}>{children}</button> : <>{children}</>;

/**
 * What a figure is about: one category, one group, a set of categories, or a whole side of the budget.
 * `ids` left out means every category of the side.
 */
export type About = { title: string; side: BudgetTransactionSide } & ({ category: string } | { group: string; ids: string[] } | { set: string; ids: string[] } | { whole: true });

/** Budget Cockpit's two dialogs, on a month that can still be read from Actual. A closed month keeps its figures and opens nothing. */
export function useBudgetDrill(month: string, tracking: boolean, live: boolean) {
  const { data: state } = useMonthData(live ? month : null);
  const [transactions, setTransactions] = useState<BudgetTransactionsDrilldown | null>(null);
  const [variance, setVariance] = useState<BudgetTransactionsDrilldown | null>(null);
  // Transactions opened from the variance lie over it, and closing them goes back to it.
  const [over, setOver] = useState(false);

  const target = (about: About, forVariance: boolean): BudgetTransactionsDrilldown | null => {
    if (!state) return null;
    const base = { monthStart: month, monthEnd: month, title: about.title, side: about.side };
    if ("category" in about) return { ...base, id: about.category, entity: "category", categoryIds: [about.category] };
    if ("group" in about) {
      const id = state.categoriesById[about.ids[0]]?.groupId;
      return id ? { ...base, id, entity: "group", exactCategories: true, categoryIds: about.ids } : null;
    }
    // A set is no group of the budget, so the variance is told of its categories only.
    if ("set" in about) return about.ids.length ? { ...base, id: `close:${about.set}`, entity: forVariance ? "category" : "group", exactCategories: true, categoryIds: about.ids } : null;
    // Tracking leaves the hidden categories out of its totals, and Envelope counts them.
    const ids = Object.values(state.categoriesById).filter((c) => c.isIncome === (about.side === "income") && !(tracking && (c.hidden || state.groupsById[c.groupId]?.hidden))).map((c) => c.id);
    return { ...base, id: about.side === "income" ? "__month_income__" : "__month_expenses__", entity: "group", categoryIds: ids };
  };
  const spent = (about: About): Open | undefined => { const t = target(about, false); return t ? { shows: "transactions", run: () => setTransactions(t) } : undefined; };
  const differs = (about: About): Open | undefined => {
    const t = target(about, true);
    if (!t) return undefined;
    // Variance Drivers uses budget magnitudes. Monthly Close keeps negative Tracking plans signed.
    if (tracking && t.categoryIds.some((id) => (state?.categoriesById[id]?.budgeted ?? 0) < 0)) return undefined;
    return { shows: "variance", run: () => setVariance(t) };
  };

  const browserOptions = state && (transactions || variance) ? buildBudgetTransactionBrowserOptions({ months: [{ month, status: classifyMonthActualStatus(month), state }] }) : { categories: [] };
  const close = () => { setTransactions(null); setOver(false); };
  const dialogs = (transactions || variance) && (
    <BudgetDisplayProvider value={{ showDecimals: true }}>
      {variance && <TopVarianceDriversDialog key={`${variance.entity}:${variance.id}`} target={variance} browserOptions={browserOptions} budgetMode={tracking ? "tracking" : "envelope"} onClose={() => setVariance(null)} onOpenSpendingAnalysis={(next) => { setOver(true); setTransactions(next); }} />}
      {transactions && <BudgetTransactionsDialog key={`${transactions.entity}:${transactions.id}`} target={transactions} signedTrackingPlans={tracking} browserOptions={browserOptions} onClose={close}
        // Not from the variance, where the way back is to close it. Envelope has no balances to show for income.
        varianceLink={over || (!tracking && transactions.side !== "expense") ? undefined : { label: tracking ? "View variance →" : "View balance impact →", onOpen: (next) => { close(); setVariance(next); } }} />}
    </BudgetDisplayProvider>
  );
  return { spent, differs, dialogs };
}
