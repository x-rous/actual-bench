import type { DebtDetail } from "@/lib/assets-debt/services/debtConfigService";
import type { TrackingDebt } from "@/lib/assets-debt/tracking/plan";

/** The categories the loan's split lines use, from its components. */
export function componentCategory(detail: DebtDetail, kind: "interest" | "fee"): string | null {
  if (!detail.config.ok) return null;
  return (detail.config.config.components as Array<{ economicKind: string; categoryId: string | null }>).find((c) => c.economicKind === kind)?.categoryId ?? null;
}

/** The tracking settings the core needs, or null while the loan isn't tracked in Actual. */
export function trackingDebtOf(detail: DebtDetail): TrackingDebt | null {
  const { debt } = detail;
  if (!debt.trackingStartDueDate || !debt.liabilityAccountId || debt.status !== "active") return null;
  return {
    id: debt.id, budgetSyncId: debt.budgetSyncId, liabilityAccountId: debt.liabilityAccountId, trackingStartDueDate: debt.trackingStartDueDate,
    representation: debt.lenderPattern === "separate-interest" ? "lender-charged" : "split",
    loanPaymentCategoryId: debt.loanPaymentCategoryId, interestCategoryId: componentCategory(detail, "interest"), feeCategoryId: componentCategory(detail, "fee"),
    principalNoteSuffix: debt.principalNoteSuffix, interestNoteSuffix: debt.interestNoteSuffix, toleranceMinor: debt.driftToleranceMinor, missingGraceDays: debt.missingGraceDays,
    overdueCatchUp: debt.overdueCatchUp ?? "next-installment",
  };
}

/**
 * The contract the tracking compares with: terms, rates and the events dated before the tracking start. Later events
 * are what-ifs (Terms & Schedule only); what happened since the tracking start comes from the Loan Ledger.
 */
export function trackingDetail(detail: DebtDetail, trackingStart: string): DebtDetail {
  return { ...detail, assumptions: detail.assumptions.filter((a) => a.enabled !== false && a.effectiveFrom < trackingStart) };
}

/** A month before the tracking start: the period of the first tracked installment starts after the one before it. */
export function readWindowStart(trackingStart: string): string {
  const d = new Date(`${trackingStart}T00:00:00Z`);
  d.setUTCMonth(d.getUTCMonth() - 2);
  return d.toISOString().slice(0, 10);
}
