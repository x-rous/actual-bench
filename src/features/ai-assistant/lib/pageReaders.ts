import type { QueryClient } from "@tanstack/react-query";
import { readLoanRows, readLoansOverview } from "@/features/assets-debt/lib/loanOverview";
import { DEBT_TYPE_OPTIONS, labelOf } from "@/features/assets-debt/lib/vocabulary";
import { listPlans } from "@/features/cashflow-planning/api";
import { readBudget, readLedger, readLoanForecasts, readShifts, scheduleSnapshots, snapAccounts } from "@/features/cashflow-planning/lib/reads";
import { minimumEstimate } from "@/features/credit-cards/lib/cycles";
import { planStatus, planTermsRemaining } from "@/features/credit-cards/lib/plans";
import { formatAmount } from "@/features/assets-debt/lib/money";
import type { Card, Workspace } from "@/features/credit-cards/lib/models";
import type { CardEntry } from "@/features/credit-cards/components/cardEntry";
import type { readCards } from "@/features/credit-cards/lib/readCards";
import { billingWords } from "@/features/credit-cards/lib/billingWords";
import { discoverPlans } from "@/features/credit-cards/lib/derive/planDiscovery";
import { capacityOf } from "@/features/credit-cards/lib/derive/limits";
import { planAccountIds } from "@/features/credit-cards/lib/derive/planAccounts";
import { statementReview } from "@/features/credit-cards/lib/statements";
import type { CardFact, LoanFact, LoanRows, ToolSource } from "@/lib/ai/tools/source";
import type { AccountClassMaps } from "@/lib/account-class";
import type { AccountFlagMaps } from "@/lib/account-class/flags";
import { placeActualsCached, type OptionalRead, type Snapshot } from "@/lib/cashflow-planning/actuals";
import { paymentsPerYear } from "@/lib/financial-models/loan/recast";
import { planEndMonth } from "@/lib/cashflow-planning/document";
import { computePlan } from "@/lib/cashflow-planning/engine";
import type { PlanDocument } from "@/lib/cashflow-planning/types";
import { monthOf } from "@/lib/financial-insights/period";
import type { ConnectionInstance } from "@/store/connection";

/** What the feature pages work out, read for the AI Assistant through those pages' own readers and calculators. */

export async function loanFacts(connection: ConnectionInstance, today: string): Promise<LoanFact[]> {
  return (await readLoansOverview(connection, today)).map(({ debt, owedMinor, summary, tracked, problem }) => {
    // Schedules keep the precision saved with the loan; everything here is in hundredths.
    const cents = (minor: number) => Math.round(minor * 10 ** (2 - debt.currencyMinorDigits));
    const rate = [...(debt.ratePeriods ?? [])].filter((r) => r.accrualEffectiveFrom <= today).sort((a, b) => a.accrualEffectiveFrom.localeCompare(b.accrualEffectiveFrom)).at(-1)?.annualRateDecimal ?? debt.annualRateDecimal;
    return {
      id: debt.id, name: debt.name, type: typeof debt.debtType === "string" ? labelOf(DEBT_TYPE_OPTIONS, debt.debtType) : "Other", accountId: debt.liabilityAccountId, lent: debt.behaviorClass === "receivable-loan",
      state: debt.blocked ? "not usable" : debt.status === "draft" ? "draft" : debt.paidOffOn ? "paid off" : "active", tracked, trackingUnread: !!debt.trackingStartDueDate && !tracked,
      owedMinor: debt.status === "draft" ? null : owedMinor, originalMinor: debt.openingPrincipalMinor === null ? null : cents(debt.openingPrincipalMinor), ratePercent: rate === null ? null : Number(rate) * 100,
      schedule: summary && {
        next: summary.next && { date: summary.next.date, amountMinor: cents(summary.next.amountMinor) }, repaymentMinor: summary.regularRepaymentMinor === null ? null : cents(summary.regularRepaymentMinor), perYear: debt.repaymentFrequency ? paymentsPerYear(debt.repaymentFrequency) : 12,
        paymentsMade: summary.paymentsMade, totalPayments: summary.totalPayments, interestPaidMinor: cents(summary.interestToDateMinor), interestNext12Minor: cents(summary.interestNext12MonthsMinor),
        interestLeftMinor: cents(Math.max(0, summary.totalInterestMinor - summary.interestToDateMinor)), payoffDate: summary.payoffDate, overdue: summary.overdue?.count ? { count: summary.overdue.count, amountMinor: cents(summary.overdue.amountMinor) } : null,
      },
      calculatedMinor: summary && !tracked ? cents(summary.calculatedBalanceMinor) : null, digits: debt.currencyMinorDigits, problem,
    };
  });
}

/** The payments of one loan in hundredths, not rounded: a loan with three decimals has fractions of them, and only their sum may be rounded. */
export async function loanRowFacts(connection: ConnectionInstance, id: string, today: string): Promise<LoanRows> {
  const { rows, digits, tracked, openedOn } = await readLoanRows(connection, id, today), cents = (minor: number) => minor / 10 ** (digits - 2);
  return { tracked, openedOn, rows: rows.map((r) => ({ ...r, paidMinor: cents(r.paidMinor), interestMinor: cents(r.interestMinor), feesMinor: cents(r.feesMinor), principalMinor: cents(r.principalMinor), balanceMinor: cents(r.balanceMinor) })) };
}

/** A card's limit and billing days over time; the first of each held before any change. */
function historyOf(card: Card, workspace: Workspace): CardFact["history"] {
  const limits = workspace.limitChanges.filter((l) => l.cardId === card.id).sort((a, b) => a.effectiveDate.localeCompare(b.effectiveDate));
  return [
    { from: null, what: "limit", value: card.creditLimitMinor === null ? "not set" : formatAmount(card.creditLimitMinor, 2) }, ...limits.map((l) => ({ from: l.effectiveDate, what: "limit" as const, value: formatAmount(l.limitMinor, 2) })),
    { from: null, what: "billing days", value: billingWords(card) || "not set" }, ...card.billingChanges.map((b) => ({ from: b.effectiveDate, what: "billing days" as const, value: billingWords(b) })),
  ];
}

/** Every plan of a card, and what was found in its plan accounts that no plan owns yet. */
function planListOf({ card, snapshot, today }: CardEntry, workspace: Workspace): CardFact["planList"] {
  const account = (id: string | null) => snapshot?.accounts?.find((a) => a.id === id)?.name ?? "a plan account";
  const found = snapshot ? discoverPlans(card, workspace, snapshot).candidates : [];
  return [
    ...workspace.plans.filter((p) => p.cardId === card.id).map((p) => {
      const status = planStatus(p, card, workspace, snapshot, today);
      return {
        name: p.name, state: status.label, where: p.recordedAs === "plan-account" ? `${account(p.planAccountId)}${p.planAccountTag ? ` ${p.planAccountTag}` : ""}` : p.recordedAs === "card-balance" ? "card balance" : "billed on the card",
        originalMinor: p.originalAmountMinor, leftMinor: status.principalMinor, start: p.startDate, end: p.endedOn,
        terms: [p.scheduleKind ?? "no schedule", p.instalmentCount && `${p.instalmentCount} instalments`, p.instalmentMinor && `${formatAmount(p.instalmentMinor, 2)} each`, p.minimumPercentBps !== null && `minimum ${p.minimumPercentBps / 100}%${p.minimumFloorMinor === null ? "" : ` at least ${formatAmount(p.minimumFloorMinor, 2)}`}`, p.firstDueDate && `first due ${p.firstDueDate}`, p.aprBps && `${p.aprBps / 100}% a year`, p.upfrontFeeMinor && `fee ${formatAmount(p.upfrontFeeMinor, 2)}`, p.monthlyFeeMinor && `monthly fee ${formatAmount(p.monthlyFeeMinor, 2)}`, p.expiryDate && `until ${p.expiryDate}`].filter(Boolean).join(", "), problem: status.check ? status.detail || status.label : null,
      };
    }),
    ...found.map((c) => ({
      name: c.name, state: "found, not added yet", where: `${c.accountName}${c.tag ? ` ${c.tag}` : ""}`, originalMinor: c.originalMinor || null, leftMinor: c.remainingMinor, start: c.startDate, end: c.finished ? c.lastDate : null, terms: `${c.transfers} transfers`,
      problem: !c.bookings ? "no booking found" : c.excessMinor ? `${formatAmount(c.excessMinor, 2)} more came back than was booked` : null,
    })),
  ];
}

export async function cardFacts({ workspace, entries, unsupported }: Awaited<ReturnType<typeof readCards>>): Promise<Awaited<ReturnType<ToolSource["cards"]>>> {
  const cards = entries.map((entry): CardFact => {
    const { card, name, owed, balance, limitMinor, view, snapshot, today } = entry;
    // A plan kept in the balance of the card is repaid on its own terms, as on the payoff plan of Credit Cards.
    const inBalancePlansMinor = workspace.plans.filter((p) => p.cardId === card.id && p.status === "active" && p.recordedAs === "card-balance").reduce((sum, p) => sum + (planTermsRemaining(p, card, today) ?? 0), 0);
    const bill = view.rows.find((r) => r.statement.id === view.bank?.id), review = bill && snapshot ? statementReview(bill.statement, view.statementWorkspace, snapshot) : null;
    // Compared only when every entry is decided. One changed since it was checked is compared again, as it is now.
    const compared = review && review.coverage && !review.unresolved && !review.duplicate ? review.varianceMinor : null, capacity = capacityOf({ balance, owed });
    return {
      name, accountId: card.accountId, interestCategoryId: card.interestCategoryId, feeCategoryId: card.feeCategoryId, owedMinor: owed?.known ? owed.owedMinor : null, inPlansMinor: owed?.known ? owed.inPlanAccountsMinor : 0, inBalancePlansMinor, limitMinor, limitUsedMinor: capacity === null ? null : Math.max(0, -capacity), aprPercent: card.purchaseAprBps === null ? null : card.purchaseAprBps / 100, minimumMinor: owed?.known ? minimumEstimate(card, owed.owedMinor - owed.inPlanAccountsMinor - inBalancePlansMinor) : null,
      bill: bill ? {
        closingDate: bill.statement.closingDate, dueDate: bill.statement.dueDate, balanceMinor: bill.statement.balanceMinor, leftToPayMinor: bill.payment?.known ? bill.payment.leftToPayMinor : null,
        minimumLeftMinor: bill.payment?.known ? bill.payment.minimumLeftMinor : null, status: bill.status.label,
        match: { state: compared === null ? "open" : compared === 0 ? "matches" : "differs", calculatedMinor: review?.calculatedMinor ?? null, label: [bill.match.label, bill.match.line].filter(Boolean).join(", ") },
      } : null,
      statements: view.rows.map((r) => ({
        closingDate: r.statement.closingDate, dueDate: r.statement.dueDate, balanceMinor: r.statement.balanceMinor, paidMinor: r.payment?.known ? r.payment.paidMinor : null, leftToPayMinor: r.payment?.known ? r.payment.leftToPayMinor : null,
        status: r.status.label, estimate: !!r.statement.estimate,
        more: {
          periodStart: r.statement.periodStart, minimumMinor: r.statement.estimate ? null : r.statement.minimumDueMinor, amountDueMinor: r.statement.amountDueMinor, previousMinor: r.statement.previousBalanceMinor,
          calculatedMinor: snapshot && !r.statement.estimate ? statementReview(r.statement, view.statementWorkspace, snapshot).calculatedMinor : null, match: [r.match.label, r.match.line].filter(Boolean).join(", "),
        },
      })),
      noStatement: card.noStatementDates, history: historyOf(card, workspace), planList: planListOf(entry, workspace),
      plans: workspace.plans.filter((p) => p.cardId === card.id && p.status === "active").map((p) => { const status = planStatus(p, card, workspace, snapshot, today); return { name: p.name, status: status.label, leftMinor: status.principalMinor }; }),
      problem: owed?.known ? null : "What is owed on this card could not be worked out from Actual.",
    };
  });
  return { cards, unreadable: unsupported, planAccountIds: [...planAccountIds(workspace)] };
}

/** One plan as the Cashflow Planning page computes it now. The reads that page treats as optional are optional here too. */
async function computedPlan(connection: ConnectionInstance, queryClient: QueryClient, today: string, doc: PlanDocument, maps: () => Promise<{ classes: AccountClassMaps; flags: AccountFlagMaps }>): ReturnType<ToolSource["plan"]> {
  if (!doc.useActuals) return { doc, computed: computePlan(doc, null, null), failedReads: [] };
  const ledger = await readLedger(connection, today), { classes, flags } = await maps();
  const accounts = snapAccounts(ledger, classes, flags);
  const failedReads: OptionalRead[] = ledger.schedulesFailed ? ["schedules"] : [];
  const optional = async <T,>(name: OptionalRead, read: () => Promise<T>): Promise<T | null> => { try { return await read(); } catch { failedReads.push(name); return null; } };
  const loanIds = accounts.filter((a) => a.accountClass === "loan" && !a.closed).map((a) => a.id);
  const loans = loanIds.length ? await optional("loans", () => readLoanForecasts(connection, { budgetSyncId: connection.budgetSyncId, today, loanAccountIds: new Set(loanIds) })) : null;
  const shifts = await optional("shifts", () => readShifts(connection, today, Object.keys(doc.moves)));
  const budget = doc.rows.some((r) => r.basis.kind === "budget") ? await readBudget(connection, queryClient, monthOf(today)) : null;
  const snapshot: Snapshot = {
    failedReads, today, accounts, categories: ledger.categories, movement: ledger.movement, startingBalances: ledger.startingBalances, uncategorizedIn: ledger.uncategorizedIn, transfersIn: ledger.transfersIn,
    schedules: scheduleSnapshots(ledger.schedules, planEndMonth(doc)), loans: loans?.forecasts ?? {}, loanCosts: loans?.costs ?? [], shifts: shifts ?? [], budget,
  };
  return { doc, computed: computePlan(doc, snapshot, placeActualsCached(doc, snapshot)), failedReads: failedReads.map((r) => (r === "shifts" ? "transactions counted in another month" : r)) };
}

export function planReader(connection: ConnectionInstance, queryClient: QueryClient, today: string, maps: () => Promise<{ classes: AccountClassMaps; flags: AccountFlagMaps }>) {
  const read = async () => {
    const { plans, unreadable } = await listPlans(connection.budgetSyncId);
    const names = plans.map((p) => p.document.name);
    // Two plans with one name are told apart by when they were changed, or the older one could never be asked for.
    const dated = plans.map((p) => (names.filter((n) => n === p.document.name).length > 1 ? `${p.document.name} (changed ${p.updatedAt.slice(0, 19).replace("T", " ")})` : p.document.name));
    // Saved in the same second too: then they are numbered.
    const named = plans.map((p, i) => { const twins = dated.flatMap((d, j) => (d === dated[i] ? [plans[j].id] : [])).sort(); return { ...p, label: twins.length > 1 ? `${dated[i]} no. ${twins.indexOf(p.id) + 1}` : dated[i] }; });
    return { plans: named.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)), unreadable: unreadable.length };
  };
  return {
    read,
    names: async () => { const { plans, unreadable } = await read(); return { names: plans.map((p) => p.label), unreadable }; },
    compute: async (name: string) => {
      const plan = (await read()).plans.find((p) => p.label === name);
      if (!plan) throw new Error("The plan is gone");
      return computedPlan(connection, queryClient, today, plan.document, maps);
    },
  };
}
