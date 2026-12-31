import type { QueryClient } from "@tanstack/react-query";
import { ASSISTANT_KEYS } from "@/features/ai-assistant/api";
import { getTransport } from "@/lib/actual";
import { applyItems } from "@/lib/ai/changes/apply";
import type { ChangeItem, ChangeOutcome, ChangeProgress, Step } from "@/lib/ai/changes/types";
import { addDays } from "@/components/transactions/transactionPickerQuery";
import { localToday } from "@/features/assets-debt/lib/calendarDate";
import { fetchEntries, type LedgerEntry } from "@/lib/transactions/ledger";
import { CHECKED_DAYS } from "@/lib/transactions/findings";
import type { HistoryRecord, UndoStepRequest } from "@/lib/transactions/views";
import { generateId } from "@/lib/uuid";
import { selectActiveInstance, useConnectionStore, type ConnectionInstance } from "@/store/connection";
import { historyApi, historyKey, OWN_KEYS } from "./api";

/**
 * Every write of the Transactions page. Each entry is compared with what the page showed, written and read back, one after another, by
 * the same writer the AI Assistant's changes go through. What was done is kept with its way back.
 */

export type WriteResult = { outcome: ChangeOutcome; /** Null when Bench could not keep it, so it cannot be undone later. */ record: HistoryRecord | null };
export type WriteOptions = { onProgress?: (done: number) => void; /** Lines not begun yet are left when it is aborted. */ signal?: AbortSignal };

const idsOf = (step: Step): string[] => ("id" in step && typeof step.id === "string" && (step.do === "editEntry" || step.do === "deleteEntry" || step.do === "split" || step.do === "unsplit" || step.do === "toTransfer" || step.do === "fromTransfer") ? [step.id, ...(step.do === "fromTransfer" ? [step.other.id] : [])] : step.do === "mergeEntries" ? step.ids.filter((id) => !id.startsWith("new:")) : []);
/** The entries a change is about, with those it made: the way back names them. */
export const entriesOf = (items: readonly ChangeItem[]): string[] => [...new Set(items.flatMap((i) => i.steps.flatMap(idsOf)))];

export const ledgerKey = (connection: Pick<ConnectionInstance, "id">, ...more: unknown[]) => ["ledger", connection.id, ...more];
export const findingsKey = (connection: Pick<ConnectionInstance, "id">) => ["ledgerFindings", connection.id];
/** Names, which an entry's change leaves as they are. They are read again only when a payee was made. */
const NAME_KEYS: readonly unknown[] = ["accounts", "payees", "categoryGroups", "rules", "schedules", "tags", "transactionPickerReference", "budgetPreferences"];

async function refresh(connection: ConnectionInstance, client: QueryClient, items: readonly ChangeItem[], undo: readonly ChangeItem[]): Promise<void> {
  const names = items.some((i) => i.steps.some((s) => s.do === "create"));
  void client.invalidateQueries({ predicate: ({ queryKey: [key] }) => key !== "ledger" && key !== "ledgerFindings" && !ASSISTANT_KEYS.includes(key) && !OWN_KEYS.includes(key) && (names || !NAME_KEYS.includes(key)) });
  await Promise.all([client.invalidateQueries({ queryKey: ledgerKey(connection) }), refreshFindings(connection, client, [...new Set([...entriesOf(items), ...entriesOf(undo)])])]);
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

async function carry(connection: ConnectionInstance, items: readonly ChangeItem[], { onProgress, signal }: WriteOptions, claim?: () => Promise<boolean>, kept?: (p: ChangeProgress) => Promise<void>): Promise<ChangeOutcome> {
  const mayWrite = () => {
    if (signal?.aborted) throw new Error("you stopped it.");
    if (selectActiveInstance(useConnectionStore.getState())?.id !== connection.id) throw new Error("another budget was opened.");
  };
  // Nothing is begun, and nothing is fetched, for a budget that is not open any more.
  mayWrite();
  return applyItems(getTransport(connection), items, { mayWrite: claim ? async () => { mayWrite(); return claim(); } : mayWrite, onProgress: async (p) => { onProgress?.(p.items.length); await kept?.(p); } });
}

export function writeItems(connection: ConnectionInstance, client: QueryClient, title: string, items: readonly ChangeItem[], options: WriteOptions = {}): Promise<WriteResult> {
  return inTurn(async () => {
    const outcome = await carry(connection, items, options);
    let record: HistoryRecord | null = null;
    if (outcome.wrote) {
      const lines = items.map(({ what, now, next }, i) => { const o = outcome.items[i]; return { what: what.slice(0, 1_000), now: now?.slice(0, 4_000) ?? null, next: next?.slice(0, 4_000) ?? null, ok: !!o?.ok, ...(o && !o.ok ? { reason: o.reason.slice(0, 1_000) } : {}) }; });
      record = await historyApi.add(connection.budgetSyncId, { title: title.slice(0, 300), lines, undo: outcome.undo, entryIds: [...new Set([...entriesOf(items), ...entriesOf(outcome.undo)])] }).catch(() => null);
      void client.invalidateQueries({ queryKey: historyKey(connection.budgetSyncId) });
      await refresh(connection, client, items, outcome.undo);
    }
    return { outcome, record };
  });
}

const undoing = new Map<string, Promise<ChangeOutcome>>();
/** This window, for what it claims; and the steps it claimed without anything being written. */
const token = generateId(), unwritten = new Set<string>();
const STEP_TRIES = 3;
/** Tells Bench about a step. An answer can get lost, and the same can be said twice. */
async function told(budget: string, id: string, at: number, what: UndoStepRequest["what"]): Promise<void> {
  for (let left = STEP_TRIES; ; left--) try { await historyApi.step(budget, id, { at, what, token }); return; } catch (error) { if (left <= 1) throw error; }
}
/** The steps of a change that can still be taken back. One that was begun and never confirmed is not among them: Actual may have it. */
export const leftToUndo = ({ id, undo }: Pick<HistoryRecord, "id" | "undo">) => undo.flatMap(({ done, claim, ...item }, at) => (done || (claim && !(claim === token && unwritten.has(`${id} ${at}`))) ? [] : [{ at, item }]));
/**
 * Takes a change back, or what is left of it. Each entry has to be as the change left it, or it is left alone and reported. Each step
 * is claimed in Bench before it is written, so none is ever done twice: a deleted entry would be added again.
 */
export function undoChange(connection: ConnectionInstance, client: QueryClient, { id }: Pick<HistoryRecord, "id">): Promise<ChangeOutcome> {
  const running = undoing.get(id);
  if (running) return running;
  const budget = connection.budgetSyncId, work = inTurn(async () => {
    try {
      const kept = await historyApi.one(budget, id), left = leftToUndo(kept), items = left.map((l) => l.item);
      if (!left.length) throw new Error(kept.undo.every((u) => u.done) ? "this was taken back already." : "it was begun before, and whether it arrived is not known. Look at the entries in Actual.");
      let seen = 0, claimed = false, writing = false;
      const outcome = await carry(connection, items, {}, async () => {
        // Asked again after everything was compared once more, and then it is written.
        const { at } = left[seen], key = `${id} ${at}`;
        if (claimed) { writing = true; unwritten.delete(key); return false; }
        // Until it is known otherwise the claim may have arrived, with nothing written for it.
        claimed = true; unwritten.add(key);
        await told(budget, id, at, "claim");
        return true;
      }, async (p) => {
        if (p.items.length === seen) return;
        const last = p.items[p.items.length - 1], at = left[seen].at, key = `${id} ${at}`, held = claimed, wrote = writing;
        seen = p.items.length; claimed = writing = false;
        if (!held) return;
        if (last.ok) { await told(budget, id, at, "done"); return; }
        // One that failed stays claimed, unless nothing was sent, or Actual was read again and shows none of it: a payment could be added twice.
        if (wrote && !last.unchanged) return;
        // It stays known here also once Bench let go of it: a claim sent before can still arrive after that.
        unwritten.add(key);
        await told(budget, id, at, "release").catch(() => undefined);
      });
      if (outcome.wrote) await refresh(connection, client, items, outcome.undo);
      return outcome;
    } finally { void client.invalidateQueries({ queryKey: historyKey(budget) }); }
  }).finally(() => undoing.delete(id));
  undoing.set(id, work);
  return work;
}
export const reasonsOf = (outcome: ChangeOutcome): string[] => [...new Set(outcome.items.flatMap((i) => (i.ok ? [] : [i.reason])))];
