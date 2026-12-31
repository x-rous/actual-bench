import type { LedgerRow } from "@/lib/transactions/ledger";
import type { Patch } from "@/lib/transactions/planEdit";

/** What was typed into an entry and is not in Actual yet. Cells of one entry are saved one after another, and one that failed is kept while others go on. */
export type Draft = { row: LedgerRow; patch: Patch; state: "saving" | "failed"; reason?: string; /** Cells that failed while another one is being saved. */ lost?: { patch: Patch; reason?: string } };

/** What is left of a patch when the cells of another one are taken out. A payee is one cell, whether it is there or new. */
function without(patch: Patch, other: Patch): Patch {
  const gone = new Set(Object.keys(other));
  if (gone.has("payeeId") || gone.has("newPayee")) { gone.add("payeeId"); gone.add("newPayee"); }
  return Object.fromEntries(Object.entries(patch).filter(([key, value]) => value !== undefined && !gone.has(key)));
}
const lostOf = (patch: Patch, reason?: string) => (Object.keys(patch).length ? { lost: { patch, reason } } : {});

export function begun(was: Draft | undefined, row: LedgerRow, patch: Patch): Draft {
  const before = was?.state === "failed" ? { patch: was.patch, reason: was.reason } : was?.lost;
  return { row, patch: was?.state === "saving" ? { ...was.patch, ...patch } : patch, state: "saving", ...(before ? lostOf(without(before.patch, patch), before.reason) : {}) };
}
/** Null when nothing is left to save. */
export function saved({ lost, ...was }: Draft, patch: Patch, isLast: boolean): Draft | null {
  const left = lost ? lostOf(without(lost.patch, patch), lost.reason).lost : undefined;
  if (!isLast) return { ...was, ...(left ? { lost: left } : {}) };
  return left ? { row: was.row, patch: left.patch, state: "failed", reason: left.reason } : null;
}
export function notSaved(was: Draft, row: LedgerRow, patch: Patch, reason: string, isLast: boolean): Draft {
  const all = { ...(was.lost ? without(was.lost.patch, patch) : {}), ...patch };
  return isLast ? { row, patch: all, state: "failed", reason } : { ...was, lost: { patch: all, reason } };
}
