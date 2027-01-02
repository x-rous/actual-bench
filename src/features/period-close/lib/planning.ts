import { statementTags } from "@/features/credit-cards/lib/statements";
import type { Evidence } from "@/lib/period-close/model";
import type { LedgerEntry } from "@/lib/transactions/ledger";
import type { Span } from "./reads";

/**
 * The month an entry is meant for, when the user writes it in the notes (`#2026-11`). It is a way of looking at entries only: their dates,
 * and every balance, budget and total, stay as Actual has them, and the statements of the Credit Cards page keep their own use of the same tags.
 */
export type Meant = { month: string; /** Two different months are named, so the date decides. */ conflict: boolean; tagged: boolean };
export function meantFor(date: string, notes: string | null, /** Of the split it is a line of. */ splitNotes: string | null = null): Meant {
  const own = statementTags(notes), tags = own.length ? own : statementTags(splitNotes);
  return { month: tags.length === 1 ? tags[0] : date.slice(0, 7), conflict: tags.length > 1, tagged: tags.length === 1 };
}

/** An entry, or one line of a split: the smallest thing that is counted, so a split is never counted with its lines as well. */
export type Unit = {
  /** One for both sides of a transfer. */ id: string; rowId: string; parentId: string | null; transferId: string | null; date: string; amountMinor: number; cleared: boolean;
  accountId: string; accountName: string; payeeId: string | null; payeeName: string | null; categoryId: string | null; categoryName: string | null; notes: string | null; meant: Meant; /** A split as a whole. */ whole: boolean;
};
export const pairId = (id: string, transferId: string | null) => (transferId ? [id, transferId].sort()[0] : id);
/** On these accounts the tags are not read: every entry stays in the month of its date. */
export type Untagged = ReadonlySet<string>;
const unit = (row: LedgerEntry | LedgerEntry["lines"][number], split: LedgerEntry | null, untagged?: Untagged): Unit => ({
  id: pairId(row.id, row.transferId), rowId: row.id, parentId: split?.id ?? null, transferId: row.transferId, date: row.date, amountMinor: row.amountMinor, cleared: row.cleared, accountId: row.accountId, accountName: row.accountName,
  payeeId: row.payeeId ?? split?.payeeId ?? null, payeeName: row.payeeName ?? split?.payeeName ?? null, categoryId: row.categoryId, categoryName: row.categoryName, notes: row.notes ?? split?.notes ?? null, meant: untagged?.has(row.accountId) ? meantFor(row.date, null) : meantFor(row.date, row.notes, split?.notes), whole: row.isParent,
});
export const unitsOf = (entries: readonly LedgerEntry[], untagged?: Untagged): Unit[] => entries.flatMap((e) => (e.isParent ? e.lines.map((l) => unit(l, e, untagged)) : [unit(e, null, untagged)]));
export const wholeOf = (entry: LedgerEntry, untagged?: Untagged): Unit => unit(entry, null, untagged);
/** One side of each transfer: the one the money left. */
export function oneSide<T extends Pick<Unit, "id" | "amountMinor">>(units: readonly T[]): T[] {
  const kept = new Map<string, T>();
  for (const u of units) { const was = kept.get(u.id); if (!was || (was.amountMinor > 0 && u.amountMinor < 0)) kept.set(u.id, u); }
  return [...kept.values()];
}

export type Planning = { /** Dated in another month and meant for this one. */ in: Unit[]; /** Dated in this month and meant for another. */ out: Unit[]; conflicts: Unit[] };
export function planningOf(entries: readonly LedgerEntry[], { month, cutoff, today }: Pick<Span, "month" | "cutoff" | "today">, untagged?: Untagged): Planning {
  const units = oneSide(unitsOf(entries, untagged).filter((u) => u.date <= today)).sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id)), here = (u: Unit) => u.date.slice(0, 7) === month && u.date <= cutoff;
  return { in: units.filter((u) => !here(u) && u.meant.tagged && u.meant.month === month), out: units.filter((u) => here(u) && u.meant.tagged && u.meant.month !== month), conflicts: units.filter((u) => u.meant.conflict) };
}
/** The same as rows: what the page shows, and the record keeps. */
export const planningRows = (p: Planning): NonNullable<Evidence["planning"]> => (["in", "out", "conflict"] as const).flatMap((kind) => (kind === "conflict" ? p.conflicts : p[kind]).map((u) => ({ id: u.parentId ?? u.rowId, kind, date: u.date, month: u.meant.conflict ? null : u.meant.month, text: wordsOf(u).slice(0, 600), amountMinor: u.amountMinor, account: u.accountName.slice(0, 300), ...(u.payeeName && { payee: u.payeeName.slice(0, 300) }), ...(u.categoryName && { category: u.categoryName.slice(0, 300) }), ...(u.notes && { notes: u.notes.slice(0, 300) }) })));
export const wordsOf = (u: Pick<Unit, "payeeName" | "categoryName" | "accountName">) => [u.payeeName, u.categoryName].filter(Boolean).join(" · ") || u.accountName;
