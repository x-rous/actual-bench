import { getTransport } from "@/lib/actual";
import { actualUnitsToMinor, toDebtMagnitude } from "@/lib/assets-debt/actual/ledgerPort";
import type { DebtSummary } from "@/lib/assets-debt/services/debtConfigService";
import { loanRows, type LoanRow, type LoanSummary } from "@/lib/assets-debt/services/loanSummaryEvents";
import { readOffsetHistories } from "@/lib/assets-debt/services/offsetHistoryService";
import type { ConnectionInstance } from "@/store/connection";
import { getDebt, getLoanSummary, listDebts } from "./debtsApi";
import { withLoanOverviewRead } from "./overviewReads";
import { readTrackedLoan, trackedLoanEvents, trackedLoanSummary } from "./trackedLoan";

/** The figures of the Loans list, read the same way for the list and for the AI Assistant. Reads only. */

/** Where one loan stands: what really happened when it is tracked in Actual, its stored schedule otherwise. */
export async function readLoanStanding(connection: ConnectionInstance | null | undefined, debt: DebtSummary, today: string): Promise<{ ok: true; summary: LoanSummary; /** Read from its payments in Actual, not worked out from its terms. */ tracked: boolean }> {
  return withLoanOverviewRead(connection?.id ?? debt.budgetSyncId ?? "stored-summary", async () => {
    // A loan tracked in Actual is summed up from what really happened, so a payment made early is not still to come.
    if (connection && debt.trackingStartDueDate && (!debt.budgetSyncId || connection.budgetSyncId === debt.budgetSyncId)) {
      const tracked = await trackedLoanSummary(connection, debt, today).catch(() => null);
      if (tracked) return { ...tracked, tracked: true };
    }
    return { ...(await getLoanSummary(debt.id, { today, offsetHistories: await offsetsOf(connection, debt, today) })), tracked: false };
  });
}

async function offsetsOf(connection: ConnectionInstance | null | undefined, debt: DebtSummary, today: string) {
  const accounts = (debt.offsetAccountLinks ?? []).filter((offset) => offset.useActualBalance).map((offset) => offset.actualAccountId);
  if (!accounts.length) return undefined;
  if (!connection || (debt.budgetSyncId && connection.budgetSyncId !== debt.budgetSyncId)) throw new Error("Connect to this loan’s budget to read offsets.");
  const offsets = await readOffsetHistories(getTransport(connection), { accountIds: accounts, asOfDate: today });
  if (!offsets.ok) throw new Error(offsets.failures.map((failure) => failure.message).join("; "));
  return offsets.snapshots;
}

/** Every payment and charge of one loan, from the same place as its figures in `readLoanStanding`: they add up to the same interest. */
export async function readLoanRows(connection: ConnectionInstance, debtId: string, today: string): Promise<{ rows: LoanRow[]; digits: number; tracked: boolean; openedOn: string }> {
  const debt = (await listDebts(connection.budgetSyncId)).find((d) => d.id === debtId);
  if (!debt || debt.blocked || debt.openingPrincipalMinor === null || !debt.openingDate) throw new Error("This loan has no schedule");
  const digits = debt.currencyMinorDigits, openedOn = debt.openingDate;
  if (debt.trackingStartDueDate && debt.status === "active") {
    const read = await getDebt(debt.id).then((full) => readTrackedLoan(connection, full, today)).catch(() => null), events = read?.state === "ready" ? trackedLoanEvents(read.loan, today) : null;
    if (read?.state === "ready" && events?.ok) return { rows: loanRows(events.events, { today, paidOffOn: debt.paidOffOn ?? read.loan.plan.figures.paidOffOn ?? null }), digits, tracked: true, openedOn };
  }
  return { rows: (await getLoanSummary(debt.id, { today, offsetHistories: await offsetsOf(connection, debt, today), rows: true })).rows ?? [], digits, tracked: false, openedOn };
}

/** The loan account's balance in Actual as a debt magnitude, from the one read of all balances. */
export function owedInActual(balances: ReadonlyMap<string, number>, debt: Pick<DebtSummary, "liabilityAccountId" | "signConvention">): number {
  const whole = balances.get(debt.liabilityAccountId!);
  if (typeof whole !== "number") return toDebtMagnitude(0, "negative-is-debt");
  return toDebtMagnitude(actualUnitsToMinor(whole), debt.signConvention === "positive-is-debt" ? "positive-is-debt" : "negative-is-debt");
}

export type LoanOverview = { debt: DebtSummary; /** Hundredths, from Actual, or from the schedule for a loan with no account there. */ owedMinor: number | null; /** In the loan's own `currencyMinorDigits`. */ summary: LoanSummary | null; /** Whether the summary follows its payments in Actual. */ tracked: boolean; problem: string | null };

/** Every loan of the open budget that is not archived, one after another. */
export async function readLoansOverview(connection: ConnectionInstance, today: string): Promise<LoanOverview[]> {
  const debts = await listDebts(connection.budgetSyncId);
  if (debts.length === 0) return [];
  const balances = await getTransport(connection).getAccountBalances();
  const loans: LoanOverview[] = [];
  for (const debt of debts) {
    let summary: LoanSummary | null = null, tracked = !!debt.trackingStartDueDate, problem: string | null = debt.blocked ? "its saved settings cannot be used" : null;
    if (!debt.blocked && debt.openingPrincipalMinor !== null && debt.openingDate) {
      try { ({ summary, tracked } = await readLoanStanding(connection, debt, today)); } catch { problem = "its schedule could not be worked out"; }
    } else if (!problem) problem = "its amount or start date is not set";
    const owedMinor = debt.liabilityAccountId ? owedInActual(balances, debt) : summary ? Math.round(summary.calculatedBalanceMinor * 10 ** (2 - debt.currencyMinorDigits)) : null;
    loans.push({ debt, owedMinor, summary, tracked, problem });
  }
  return loans;
}
