import type { ColumnKey, Density } from "@/lib/transactions/views";
import type { LedgerEntry, LedgerRow } from "@/lib/transactions/ledger";

/** What the register shows, one row each: entries, and under an open split its lines. */
export type GridRow = { row: LedgerRow; entry: LedgerEntry; line: boolean; /** For a split. */ open: boolean };

export const partly = (e: LedgerEntry) => e.isParent && e.lines.some((l) => l.matched) && e.lines.some((l) => !l.matched);
/** A split only some lines of which match is open, so that what matched can be seen. `turned` holds those a person opened or closed. */
export const isOpen = (e: LedgerEntry, turned: ReadonlySet<string>) => e.isParent && partly(e) !== turned.has(e.id);
export function gridRows(entries: readonly LedgerEntry[], turned: ReadonlySet<string>): GridRow[] {
  return entries.flatMap((entry) => {
    const open = isOpen(entry, turned);
    return [{ row: entry, entry, line: false, open }, ...(open ? entry.lines.map((row) => ({ row, entry, line: true, open: false })) : [])];
  });
}
/** What "all" stands for: whole entries, and of a split that matches in part the lines that do. */
export const selectable = (entries: readonly LedgerEntry[]): LedgerRow[] => entries.flatMap((e) => (partly(e) ? e.lines.filter((l) => l.matched) : [e]));

export const COLUMN_LABEL: Record<ColumnKey, string> = { date: "Date", account: "Account", payee: "Payee", category: "Category", notes: "Notes", amount: "Amount", cleared: "Cleared" };
const COLUMN_WIDTH: Record<ColumnKey, string> = { date: "120px", account: "minmax(120px,1fr)", payee: "minmax(150px,1.5fr)", category: "minmax(140px,1.2fr)", notes: "minmax(150px,2fr)", amount: "116px", cleared: "44px" };
const COLUMN_LEAST: Record<ColumnKey, number> = { date: 120, account: 120, payee: 150, category: 140, notes: 150, amount: 116, cleared: 44 };
const SELECT = 36, DETAILS = 32;
export const gridTemplate = (columns: readonly ColumnKey[]) => ({ gridTemplateColumns: `${SELECT}px ${columns.map((c) => COLUMN_WIDTH[c]).join(" ")} ${DETAILS}px`, minWidth: SELECT + DETAILS + columns.reduce((n, c) => n + COLUMN_LEAST[c], 0) });
export const ROW_HEIGHT: Record<Density, number> = { compact: 30, comfortable: 38 };

/** The selection with rows put in or taken out, never more than `most`. `full`: some did not fit. */
export function withPicked(selection: ReadonlyMap<string, LedgerRow>, picked: readonly LedgerRow[], on: boolean, most: number): { selection: Map<string, LedgerRow>; full: boolean } {
  const next = new Map(selection);
  let full = false;
  for (const row of picked) if (!on) next.delete(row.id); else if (next.has(row.id) || next.size < most) next.set(row.id, row); else full = true;
  return { selection: next, full };
}
