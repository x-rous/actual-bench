import { money } from "@/features/financial-insights/format";
import { accountClassLabel } from "@/lib/account-class";
import { loanEntries, type CategoryInfo } from "@/lib/financial-insights/breakdowns";
import type { Ledger } from "@/lib/financial-insights/measures";
import type { ResolvedPeriod } from "@/lib/financial-insights/period";
import type { ToolCell } from "./definitions";
import { listNames, sum } from "./shared";

/**
 * What a household pays out, beside what it spends. Spending leaves out everything moved between the user's own accounts, and so the
 * part of a loan payment that lowers the debt; for a household that money is gone all the same. Money out = spent + debts repaid,
 * in the way Financial Insights counts both ("money out, not spending"): interest is already in spending, and a card payment is left
 * out because the purchases are counted. Saving and investing are in neither, and are told apart by the account the money went to.
 */
export type MoneyOut = {
  /** Repaid on each loan and other debt, less what the lender charged; by month of the period. */
  debts: { name: string; byMonth: number[]; totalMinor: number }[];
  debtMinor: number;
  /** "loan principal", or wider when another kind of debt was repaid too. */
  label: "loan principal" | "debts repaid";
  investedMinor: number;
  savedMinor: number;
  notes: string[];
};

const EVERYDAY = new Set(["bank", "cash", "credit-card"]);

/**
 * Debts that took over a card balance, such as a card's instalment plan kept in an account of its own. Their repayments are not new
 * money out: the purchases were counted when they were made.
 */
function heldForCards(ledger: Ledger): Set<string> {
  const out = new Map<string, { all: number; cards: number }>();
  for (const r of ledger.facts.transfersIn) {
    const from = ledger.role.get(r.transferAccountId);
    if (from !== "loan" && from !== "liability") continue;
    const seen = out.get(r.transferAccountId) ?? { all: 0, cards: 0 };
    out.set(r.transferAccountId, { all: seen.all + r.amountMinor, cards: seen.cards + (ledger.role.get(r.accountId) === "card" ? r.amountMinor : 0) });
  }
  return new Set([...out].filter(([, v]) => v.cards * 2 > v.all).map(([id]) => id));
}

export function moneyOut(ledger: Ledger, period: ResolvedPeriod, categories: ReadonlyMap<string, CategoryInfo>, /** All the months, where `ledger` holds only some days: what an account is for shows over time. */ whole: Ledger = ledger): MoneyOut {
  const monthAt = new Map(period.months.map((m, i) => [m, i])), forCards = heldForCards(whole);
  const repaid = new Map<string, number[]>(), counted: Record<string, number> = {};
  const add = (accountId: string, month: string, amount: number) => {
    const at = monthAt.get(month);
    if (at === undefined || !amount) return;
    if (forCards.has(accountId)) { counted[accountId] = (counted[accountId] ?? 0) + amount; return; }
    const months = repaid.get(accountId) ?? period.months.map(() => 0);
    months[at] += amount;
    repaid.set(accountId, months);
  };
  for (const e of loanEntries(ledger)) {
    if (e.field === "paidIn") add(e.accountId, e.month, e.amountMinor);
    else if (e.field === "chargedInterest" || e.field === "chargedFees") add(e.accountId, e.month, -e.amountMinor);
  }
  for (const r of ledger.facts.transfersIn) {
    const from = ledger.role.get(r.transferAccountId);
    if (ledger.role.get(r.accountId) === "liability" && from && from !== "loan" && from !== "card" && from !== "liability") add(r.accountId, r.month, r.amountMinor);
  }
  const nameOf = (id: string) => ledger.account.get(id)?.name ?? "Unknown account";
  const debts = [...repaid].map(([id, byMonth]) => ({ id, name: nameOf(id), byMonth, totalMinor: sum(byMonth) })).filter((d) => d.byMonth.some((v) => v !== 0)).sort((a, b) => b.totalMinor - a.totalMinor);

  // Everything else that left the everyday accounts for another account of the user's own.
  let investedMinor = 0, savedMinor = 0;
  const elsewhere = new Map<string, { name: string; minor: number; categories: Set<string> }>();
  for (const r of ledger.facts.movement) {
    if (!r.transferAccountId || !monthAt.has(r.month) || !EVERYDAY.has(ledger.account.get(r.accountId)?.accountClass ?? "")) continue;
    const to = ledger.account.get(r.transferAccountId), out = -r.amountMinor;
    if (to?.accountClass === "investment" || to?.accountClass === "retirement") investedMinor += out;
    else if (to?.accountClass === "savings" || to?.accountClass === "fixed-deposit") savedMinor += out;
    else if (!to || ledger.role.get(to.id) === "asset") {
      const seen = elsewhere.get(r.transferAccountId) ?? { name: to ? `${to.name} (${accountClassLabel(to.accountClass)})` : "accounts left out of Financial Insights", minor: 0, categories: new Set<string>() };
      seen.minor += out;
      const category = r.categoryId && categories.get(r.categoryId)?.name;
      if (category) seen.categories.add(category);
      elsewhere.set(r.transferAccountId, seen);
    }
  }
  const others = [...elsewhere.values()].filter((e) => e.minor > 0).sort((a, b) => b.minor - a.minor);
  const debtMinor = sum(debts.map((d) => d.totalMinor));
  const onlyLoans = debts.every((d) => ledger.role.get(d.id) === "loan");
  const label = onlyLoans ? "loan principal" : "debts repaid";
  const notes: string[] = [];
  if (debts.length) notes.push(`Money out is what was spent plus ${onlyLoans ? "the loan principal" : "the debt"} that was repaid. Loan interest is already in spent. Credit card payments are in neither, because the purchases are counted.`);
  const double = Object.entries(counted).filter(([, v]) => v > 0);
  if (double.length) notes.push(`Repayments of ${listNames(double.map(([id, v]) => `${nameOf(id)} ${money(v)}`))} are not added to money out: that account took over a card balance, and the purchases were counted when they were made.`);
  if (others.length) notes.push(`Moved to other accounts of yours, and in neither spent nor money out: ${others.slice(0, 5).map((e) => `${money(e.minor)} to ${e.name}${e.categories.size ? `, with the category ${listNames([...e.categories], 3)}` : ""}`).join("; ")}${others.length > 5 ? `; and ${others.length - 5} more` : ""}.`);
  return { debts, debtMinor, label, investedMinor, savedMinor, notes };
}

/** How to say both totals: a small model gives only one of them otherwise. */
export const bothTotals = (spentMinor: number, out: MoneyOut): string =>
  `Word the two totals like this: "You spent ${money(spentMinor)}. With ${money(out.debtMinor)} of ${out.label}, ${money(spentMinor + out.debtMinor)} went out in total." Or money out first: "${money(spentMinor + out.debtMinor)} went out in total: ${money(spentMinor)} spent and ${money(out.debtMinor)} of ${out.label}." Never call money out "spending".`;

/** What was put away, or taken back. */
export const putAwayTotals = (out: MoneyOut): Record<string, ToolCell> => ({
  ...(out.investedMinor ? { [out.investedMinor > 0 ? "moved_to_investments" : "taken_from_investments"]: money(Math.abs(out.investedMinor)) } : {}),
  ...(out.savedMinor ? { [out.savedMinor > 0 ? "moved_to_savings" : "taken_from_savings"]: money(Math.abs(out.savedMinor)) } : {}),
});

/** Spent, what was repaid, and both together; then what was put away, which is in neither. Only what there is. */
export function moneyOutTotals(spentMinor: number, out: MoneyOut): Record<string, ToolCell> {
  return {
    ...(out.debtMinor ? { spent: money(spentMinor), [out.label.replace(" ", "_")]: money(out.debtMinor), money_out: money(spentMinor + out.debtMinor) } : { total: money(spentMinor) }),
    ...putAwayTotals(out),
  };
}
