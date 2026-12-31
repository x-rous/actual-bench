import type { InfiniteData, QueryClient } from "@tanstack/react-query";
import { ASSISTANT_KEYS } from "@/features/ai-assistant/api";
import { getTransport } from "@/lib/actual";
import { applyItems } from "@/lib/ai/changes/apply";
import type { ChangeItem, ChangeOutcome, ChangeProgress, Step } from "@/lib/ai/changes/types";
import { addDays, type PickerConstraints, type PickerFilterState } from "@/components/transactions/transactionPickerQuery";
import { localToday } from "@/features/assets-debt/lib/calendarDate";
import { fetchEntries, fetchLedgerPage, type LedgerEntry, type LedgerSort } from "@/lib/transactions/ledger";
import { CHECKED_DAYS } from "@/lib/transactions/findings";
import { generateId } from "@/lib/uuid";
import { selectActiveInstance, useConnectionStore, type ConnectionInstance } from "@/store/connection";
import { OWN_KEYS } from "./api";

/**
 * Every write of the Transactions page. Each entry is compared with what the page showed, written and read back, one after another, by
 * the same writer the AI Assistant's changes go through. What was done is kept with its way back.
 */

/** The way back from a change, kept until the page is loaded again. `settled`: steps that were taken back, or that may have been. */
export type UndoRecord = { id: string; title: string; undo: ChangeItem[]; settled: Set<number> };
export type WriteResult = { outcome: ChangeOutcome; /** Null when nothing was written. */ record: UndoRecord | null };
export type WriteOptions = { onProgress?: (done: number) => void; /** Lines not begun yet are left when it is aborted. */ signal?: AbortSignal };

const idsOf = (step: Step): string[] => ("id" in step && typeof step.id === "string" && (step.do === "editEntry" || step.do === "deleteEntry" || step.do === "split" || step.do === "unsplit" || step.do === "toTransfer" || step.do === "fromTransfer") ? [step.id, ...(step.do === "fromTransfer" ? [step.other.id] : [])] : step.do === "mergeEntries" ? step.ids.filter((id) => !id.startsWith("new:")) : []);
/** The entries a change is about, with those it made: the way back names them. */
export const entriesOf = (items: readonly ChangeItem[]): string[] => [...new Set(items.flatMap((i) => i.steps.flatMap(idsOf)))];

export const ledgerKey = (connection: Pick<ConnectionInstance, "id">, ...more: unknown[]) => ["ledger", connection.id, ...more];
export const findingsKey = (connection: Pick<ConnectionInstance, "id">) => ["ledgerFindings", connection.id];
/** Names, which an entry's change leaves as they are. They are read again only when a payee was made. */
const NAME_KEYS: readonly unknown[] = ["accounts", "payees", "categoryGroups", "rules", "schedules", "tags", "transactionPickerReference", "budgetPreferences"];

/** Lists carry what they were asked for, so that single entries of them can be asked for again. */
export type ListMeta = { base: PickerFilterState; constraints: PickerConstraints; sort: LedgerSort; today: string };
type Pages = InfiniteData<{ entries: LedgerEntry[]; fetched: number }>;
/** Up to so many entries are read on their own after a change; for more the lists are read again as a whole. */
const FEW = 50, LATER_MS = 600;
const valueOf = (e: LedgerEntry, { key }: LedgerSort) => ({ date: e.date, account: e.accountName, payee: e.payeeName, category: e.categoryName, /* Another category can be of another group. */ group: e.categoryId, notes: e.notes, amount: e.amountMinor })[key];

/** Puts what was written into the list that is open. `right`: nothing went or belongs elsewhere now; `added`: something of it is not in the list yet. */
async function patchList(connection: ConnectionInstance, client: QueryClient, ids: readonly string[]): Promise<{ right: boolean; added: boolean }> {
  let whole = true, added = false;
  for (const list of client.getQueryCache().findAll({ queryKey: ledgerKey(connection, "page"), type: "active" })) {
    const asked = list.meta as ListMeta | undefined, before = list.state.data as Pages | undefined;
    if (!asked || !before) { added = true; continue; }
    // What is being read right now may be from before the change.
    if (list.state.fetchStatus === "fetching") whole = false;
    const written = new Set(ids), there = new Map(before.pages.flatMap((p) => p.entries).filter((e) => written.has(e.id) || (e.transferId && written.has(e.transferId)) || e.lines.some((l) => written.has(l.id) || (l.transferId && written.has(l.transferId)))).map((e) => [e.id, e]));
    const lines = new Set([...there.values()].flatMap((e) => e.lines.map((l) => l.id))), wanted = [...new Set([...there.keys(), ...ids.filter((id) => !lines.has(id))])], own = { $or: [{ id: { $oneof: wanted } }, { parent_id: { $oneof: wanted } }] };
    const { entries } = await fetchLedgerPage(connection, asked.base, { ...asked.constraints, where: asked.constraints.where ? { $and: [asked.constraints.where, own] } : own }, asked.sort, asked.today, 0, wanted.length * 2 + 10), read = new Map(entries.map((e) => [e.id, e]));
    if (entries.some((e) => !there.has(e.id))) added = true;
    if ([...there.values()].some((e) => { const now = read.get(e.id); return !now || now.date !== e.date || valueOf(now, asked.sort) !== valueOf(e, asked.sort); })) whole = false;
    client.setQueryData<Pages>(list.queryKey, (kept) => kept && { ...kept, pages: kept.pages.map((p) => (p.entries.some((e) => there.has(e.id)) ? { ...p, entries: p.entries.flatMap((e) => (there.has(e.id) ? read.get(e.id) ?? [] : [e])) } : p)) });
  }
  return { right: whole && !added, added };
}

const waiting = new Map<string, { timer: ReturnType<typeof setTimeout>; names: boolean; lists: boolean }>();
/** Reads the rest again once nobody has written for a moment, so that quick edits do not wait for each other's totals. */
function soon(connection: ConnectionInstance, client: QueryClient, names: boolean, lists: boolean): void {
  const was = waiting.get(connection.id), all = { names: names || !!was?.names, lists: lists || !!was?.lists };
  if (was) clearTimeout(was.timer);
  waiting.set(connection.id, { ...all, timer: setTimeout(() => {
    waiting.delete(connection.id);
    void client.invalidateQueries({ predicate: ({ queryKey: [key] }) => key !== "ledger" && key !== "ledgerFindings" && !ASSISTANT_KEYS.includes(key) && !OWN_KEYS.includes(key) && (all.names || !NAME_KEYS.includes(key)) });
    // A list nobody looks at is read again when it is opened. The open one is right already, unless something moved in it.
    void client.invalidateQueries({ queryKey: ledgerKey(connection), predicate: (q) => all.lists || q.queryKey[2] !== "page" || !q.isActive() });
  }, LATER_MS) });
}
let findingsTurn: Promise<void> = Promise.resolve();
async function refresh(connection: ConnectionInstance, client: QueryClient, items: readonly ChangeItem[], undo: readonly ChangeItem[]): Promise<void> {
  const names = items.some((i) => i.steps.some((s) => s.do === "create")), ids = [...new Set([...entriesOf(items), ...entriesOf(undo)])];
  // One after another, or a slow answer from before the last change would come last.
  findingsTurn = findingsTurn.then(() => refreshFindings(connection, client, ids));
  // Lists that are not open are out of date from now on: one can be opened before the rest is read again.
  void client.invalidateQueries({ queryKey: ledgerKey(connection, "page"), type: "inactive", refetchType: "none" });
  // A payee that was just made has to have its name before the entry shows it.
  if (names) void client.invalidateQueries({ queryKey: ["payees"] });
  const { right, added } = ids.length && ids.length <= FEW ? await patchList(connection, client, ids).catch(() => ({ right: false, added: true })) : { right: false, added: true };
  if (added) await client.invalidateQueries({ queryKey: ledgerKey(connection, "page") });
  soon(connection, client, names, !right && !added);
}
/** The checks look at a year of entries: only those that were written are read again. */
async function refreshFindings(connection: ConnectionInstance, client: QueryClient, ids: string[]): Promise<void> {
  const before = client.getQueryData<{ entries: LedgerEntry[] }>(findingsKey(connection));
  if (!before) return;
  try {
    // The other sides there were count too: one can be gone, or be an ordinary entry now.
    const written = new Set(ids), now = await fetchEntries(connection, ids), were = before.entries.filter((e) => written.has(e.id) || e.lines.some((l) => written.has(l.id)));
    const others = [...new Set([...now, ...were].flatMap((e) => [e, ...e.lines]).flatMap((e) => (e.transferId && !written.has(e.transferId) ? [e.transferId] : [])))], from = addDays(localToday(), -CHECKED_DAYS), sides = others.length ? await fetchEntries(connection, others) : [];
    client.setQueryData<{ entries: LedgerEntry[]; more: boolean }>(findingsKey(connection), (kept) => {
      if (!kept) return kept;
      const read = new Map([...now, ...sides].map((e) => [e.id, e])), gone = new Set([...ids, ...others, ...read.keys()]);
      return { ...kept, entries: [...kept.entries.filter((e) => !gone.has(e.id)), ...[...read.values()].filter((e) => e.date >= from)].sort((a, b) => b.date.localeCompare(a.date)) };
    });
  } catch { void client.invalidateQueries({ queryKey: findingsKey(connection) }); }
}

let last: Promise<unknown> = Promise.resolve();
/** Writes wait for each other: two at once could be about the same entry. */
function inTurn<T>(work: () => Promise<T>): Promise<T> {
  const next = last.then(work, work);
  last = next.catch(() => undefined);
  return next;
}

async function carry(connection: ConnectionInstance, items: readonly ChangeItem[], { onProgress, signal }: WriteOptions, begins?: () => void, after?: (p: ChangeProgress) => void): Promise<ChangeOutcome> {
  const mayWrite = () => {
    if (signal?.aborted) throw new Error("you stopped it.");
    if (selectActiveInstance(useConnectionStore.getState())?.id !== connection.id) throw new Error("another budget was opened.");
  };
  // Nothing is begun, and nothing is fetched, for a budget that is not open any more.
  mayWrite();
  return applyItems(getTransport(connection), items, { mayWrite: () => { mayWrite(); begins?.(); }, onProgress: (p) => { onProgress?.(p.items.length); after?.(p); } });
}

export function writeItems(connection: ConnectionInstance, client: QueryClient, title: string, items: readonly ChangeItem[], options: WriteOptions = {}): Promise<WriteResult> {
  return inTurn(async () => {
    const outcome = await carry(connection, items, options);
    if (!outcome.wrote) return { outcome, record: null };
    const record: UndoRecord = { id: generateId(), title, undo: outcome.undo, settled: new Set() };
    await refresh(connection, client, items, outcome.undo);
    return { outcome, record };
  });
}

const undoing = new Map<string, Promise<ChangeOutcome>>();
/** The steps of a change that can still be taken back. */
export const leftToUndo = ({ undo, settled }: Pick<UndoRecord, "undo" | "settled">) => undo.flatMap((item, at) => (settled.has(at) ? [] : [{ at, item }]));
/**
 * Takes a change back, or what is left of it. Each entry has to be as the change left it, or it is left alone and reported. A step that was
 * written, or may have been, is never written again: a deleted entry would be added twice.
 */
export function undoChange(connection: ConnectionInstance, client: QueryClient, record: UndoRecord): Promise<ChangeOutcome> {
  const running = undoing.get(record.id);
  if (running) return running;
  const work = inTurn(async () => {
    const left = leftToUndo(record), items = left.map((l) => l.item);
    if (!left.length) throw new Error("this was taken back already, or it is not known whether it was. Look at the entries in Actual.");
    let seen = 0;
    const outcome = await carry(connection, items, {}, () => { record.settled.add(left[seen].at); }, (p) => {
      if (p.items.length === seen) return;
      const last = p.items[p.items.length - 1], { at } = left[seen];
      seen = p.items.length;
      // Nothing of it is in Actual, so it can be tried again.
      if (!last.ok && last.unchanged) record.settled.delete(at);
    });
    if (outcome.wrote) await refresh(connection, client, items, outcome.undo);
    return outcome;
  }).finally(() => undoing.delete(record.id));
  undoing.set(record.id, work);
  return work;
}
export const reasonsOf = (outcome: ChangeOutcome): string[] => [...new Set(outcome.items.flatMap((i) => (i.ok ? [] : [i.reason])))];
