import type { ReconciliationSessionRecord, ReconciliationStatementRowRecord } from "@/lib/app-db/reconciliationRepository";
import { storedClosingBalance } from "@/lib/reconciliation/session/closingBalance";

export type StatementProof = { amountMinor: number; statement: string; /** The statement closes on another day, and its own rows gave the difference. */ derived?: true };
type Row = Pick<ReconciliationStatementRowRecord, "postedDate" | "amount">;
const nextDay = (day: string) => new Date(Date.parse(`${day}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);

/**
 * What a reconciled statement says the account held at the end of `day`, or null when it does not establish that. A statement that closes on
 * another day counts only when it covers every day in between, so its own rows give the difference; a finished reconciliation alone is no proof.
 */
export async function statementBalance(session: Pick<ReconciliationSessionRecord, "totals" | "statementStart" | "statementEnd" | "statementName">, day: string, rows: () => Promise<readonly Row[]>): Promise<StatementProof | null> {
  const closing = storedClosingBalance(session.totals);
  if (!closing) return null;
  const statement = session.statementName?.trim() || "Bank statement";
  if (closing.asOf === day) return { amountMinor: closing.amount, statement };
  const { statementStart: start, statementEnd: end } = session, later = closing.asOf > day;
  if (!start || !end || (later ? start > nextDay(day) : end < day)) return null;
  const all = await rows();
  // One row without a date or an amount could belong to either side.
  if (!all.length || all.some((r) => !r.postedDate || !Number.isSafeInteger(r.amount))) return null;
  const sum = (from: string, to: string) => all.reduce((s, r) => (r.postedDate! > from && r.postedDate! <= to ? s + (r.amount as number) : s), 0);
  return { amountMinor: later ? closing.amount - sum(day, closing.asOf) : closing.amount + sum(closing.asOf, day), statement, derived: true };
}
