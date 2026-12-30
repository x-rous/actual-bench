import type { LedgerEntry, LedgerRow } from "@/lib/transactions/ledger";
import { payeeLabel, type Names } from "@/lib/transactions/planEdit";

/** The entries as rows of a file: a split as those of its lines that are meant, so the amounts add up to the total on the page. */
export function exportRows(names: Names, rows: readonly { row: LedgerRow; split: boolean }[]): (string | number)[][] {
  return [["Date", "Account", "Payee", "Category", "Notes", "Amount", "Cleared", "Reconciled", "Line of a split"], ...rows.map(({ row: r, split }) => [r.date, r.accountName, r.payeeId ? payeeLabel(names, r.payeeId) : "", r.categoryId ? names.categories.get(r.categoryId)?.name ?? "" : "", r.notes ?? "", (r.amountMinor / 100).toFixed(2), r.cleared ? "yes" : "no", r.reconciled ? "yes" : "no", split ? "yes" : "no"])];
}
/** `all`: every line, for an entry that was selected as a whole. */
export const linesOf = (entries: readonly LedgerEntry[], all = false) => entries.flatMap((e) => (e.isParent ? e.lines.filter((l) => all || l.matched).map((row) => ({ row, split: true })) : [{ row: e as LedgerRow, split: false }]));
