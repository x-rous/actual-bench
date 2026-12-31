import type { QueryClient } from "@tanstack/react-query";
import type { EntryValues } from "@/lib/ai/changes/types";
import type { LedgerRow } from "@/lib/transactions/ledger";
import type { Patch } from "@/lib/transactions/planEdit";
import type { ConnectionInstance } from "@/store/connection";
import { editOne, type Context } from "./jobs";
import { reasonsOf, writeItems, type UndoRecord } from "./write";

/** `row` is the entry as it is after the change, so that a change made straight after it starts from there. */
export type Saved = { row: LedgerRow; record: UndoRecord | null; title: string; changed: boolean };
const withValues = (row: LedgerRow, v: EntryValues): LedgerRow => ({ ...row, date: v.date, amountMinor: v.amount, payeeId: v.payeeId, categoryId: v.categoryId, notes: v.notes, cleared: v.cleared });
const TITLE: [keyof Patch, string][] = [["newPayee", "Change a payee"], ["payeeId", "Change a payee"], ["categoryId", "Change a category"], ["notes", "Change notes"], ["amount", "Change an amount"], ["date", "Change a date"]];
export const titleOf = (patch: Patch) => patch.cleared !== undefined ? (patch.cleared ? "Mark as cleared" : "Mark as not cleared") : TITLE.find(([key]) => patch[key] !== undefined)?.[1] ?? "Change an entry";

/** Not all of it was saved. `record` takes back what was. */
export class PartlySaved extends Error { constructor(reason: string, readonly record: UndoRecord | null) { super(reason); } }

/** Saves one cell. Throws with the reason when it cannot. */
export async function saveCell(context: Context, client: QueryClient, connection: ConnectionInstance, row: LedgerRow, patch: Patch): Promise<Saved> {
  const { items, blocked } = await editOne(context, row, patch), title = titleOf(patch);
  if (blocked.length) throw new Error(blocked[0].why);
  if (!items.length) return { row, record: null, title, changed: false };
  const { outcome, record } = await writeItems(connection, client, title, items);
  if (!outcome.items.every((i) => i.ok)) throw new PartlySaved(reasonsOf(outcome).join(" ") || "Actual did not take it.", record);
  // The way back starts from what Actual has now.
  const now = outcome.undo.flatMap((i) => i.steps).find((s) => s.do === "editEntry" && s.id === row.id);
  return { row: now?.do === "editEntry" ? withValues(row, now.before) : row, record, title, changed: true };
}
