"use client";
import { useEffect, useImperativeHandle, useMemo, useRef, useState, type KeyboardEvent, type Ref } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Plus, Split, X } from "lucide-react";
import { ClearedStatus } from "@/components/ui/cleared-status";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { DateInput } from "@/components/ui/date-input";
import { AccountPicker, CategoryPicker, PayeePicker } from "@/components/ui/entity-picker";
import { Input } from "@/components/ui/input";
import type { ChangeItem, Step } from "@/lib/ai/changes/types";
import type { LedgerEntry } from "@/lib/transactions/ledger";
import { hasSign, takesCategory, typedAmount } from "@/lib/transactions/planEdit";
import type { ColumnKey } from "@/lib/transactions/views";
import { cn } from "@/lib/utils";
import { generateId } from "@/lib/uuid";
import type { ConnectionInstance } from "@/store/connection";
import { transferLabel, type Budget } from "../hooks/useLedger";
import { addItems, count, madeOtherwise, namesNow } from "../lib/jobs";
import { gridTemplate } from "../lib/rows";
import { writeItems, type UndoRecord } from "../lib/write";
import { NewPayee } from "./CellEditor";
import { allocated, drafted, emptyLine, SplitLines, typedLines, type TypedLine } from "./EntryDialog";
import { Button } from "./controls";
import { NotesInput } from "./Notes";

/** What an entry starts from: an account and a day, or another entry. Nothing of what the bank sent goes with a copy. */
export type EntryStart = { accountId: string | null; date: string; copy?: LedgerEntry };
export type NewRow = { key: string; accountId: string; date: string; payeeId: string | null; newPayee?: string; categoryId: string | null; notes: string; amount: string; out: boolean; cleared: boolean; lines: TypedLine[] | null; /** What is typed as its date, when that is none. */ badDate?: string; /** Why it is not added. */ why?: string };
export type AddHandle = { add: (start: EntryStart) => void };

export function newRow({ accountId, date, copy }: EntryStart): NewRow {
  return { key: generateId(), accountId: accountId ?? "", date, payeeId: copy?.payeeId ?? null, categoryId: copy?.categoryId ?? null, notes: copy?.notes ?? "", amount: copy ? (Math.abs(copy.amountMinor) / 100).toFixed(2) : "", out: copy ? copy.amountMinor <= 0 : true, cleared: false,
    lines: copy?.isParent ? typedLines(copy.lines, copy.amountMinor).map((l) => ({ ...l, id: undefined, key: generateId() })) : null };
}
/** An amount with a sign says which way it goes; one without goes the way of the button beside it. */
export function rowAmount({ amount, out }: Pick<NewRow, "amount" | "out">): number | null { const plain = typedAmount(amount); return plain === null ? null : hasSign(amount) ? plain : out ? 0 - plain : plain; }
/** Only an account and a date: nothing that would be missed. */
export const isBlank = (r: NewRow) => !r.payeeId && !r.newPayee && !r.categoryId && !r.notes.trim() && !r.amount.trim() && !r.lines && !r.cleared && !r.badDate;
const transferOf = (r: NewRow, budget: Budget) => (r.payeeId ? budget.names.payees.get(r.payeeId)?.transferAccountId ?? null : null);
export function missingOf(r: NewRow, budget: Budget): string | null {
  const total = rowAmount(r), to = transferOf(r, budget), sums = !to && r.lines ? allocated(r.lines, total ?? 0) : null;
  return !r.accountId ? "Choose an account." : r.badDate ? "Its date cannot be read." : !r.date ? "Give it a date." : total === null ? "Type an amount, such as 12.50." : to === r.accountId ? "A transfer needs another account than its own." : sums && (!sums.complete || sums.rest) ? "Each line needs an amount, and together they have to be the amount of the entry." : null;
}
/** The rows as one change. A payee that is new in several of them is made once. */
export function itemsOf(rows: readonly NewRow[], names: Budget["names"]): ChangeItem[] {
  const made = new Map<string, string>();
  return rows.map((r, i) => {
    const total = rowAmount(r) ?? 0, to = r.payeeId ? names.payees.get(r.payeeId)?.transferAccountId : null;
    const [item] = addItems(names, { accountId: r.accountId, values: { date: r.date, amount: total, payeeId: r.payeeId, categoryId: r.categoryId, notes: r.notes.trim() || null, cleared: r.cleared }, newPayee: r.newPayee, ...(r.lines && !to ? { lines: drafted(r.lines, total) } : {}) });
    const name = r.newPayee?.trim().toLocaleLowerCase() ?? "", first = made.get(name), ref = first ?? `new:payee:${i}`;
    if (item.steps.some((s) => s.do === "create")) made.set(name, ref);
    return { ...item, steps: item.steps.flatMap((s): Step[] => s.do === "create" ? (first ? [] : [{ ...s, ref }]) : s.do === "addEntry" ? [{ ...s, ref: `new:entry:${i}`, values: { ...s.values, payeeId: s.values.payeeId === "new:payee" ? ref : s.values.payeeId } }] : [s]) };
  });
}

/** What is typed and not saved yet, for each budget, so that a look at another page or a list that cannot be read does not cost it. */
const typedBefore = new Map<string, NewRow[]>();
export const typedRows = (connectionId: string): NewRow[] | null => typedBefore.get(connectionId) ?? null;
const keepTyped = (connectionId: string, rows: readonly NewRow[]) => { const filled = rows.filter((r) => !isBlank(r)); if (filled.length) typedBefore.set(connectionId, filled); else typedBefore.delete(connectionId); };

/** The rows that are open now, for each budget: they take what a save from before came back with. */
const openRows = new Map<string, (rows: NewRow[]) => void>();
/** Rows whose save failed after the page was left. Nothing that was typed since is touched. */
function bringBack(connectionId: string, rows: NewRow[]): void {
  const take = openRows.get(connectionId);
  if (take) take(rows); else typedBefore.set(connectionId, [...(typedBefore.get(connectionId) ?? []), ...rows]);
}

/** New entries typed as rows, in the columns of the list. Enter goes on with the next one, and one Save adds them all. */
export function AddRows({ connection, budget, columns, start, ref, onSaved, onClose }: {
  connection: ConnectionInstance; budget: Budget; columns: readonly ColumnKey[]; start: NewRow[]; ref?: Ref<AddHandle>;
  onSaved: (record: UndoRecord | null, what: string) => void; onClose: () => void;
}) {
  const client = useQueryClient(), box = useRef<HTMLDivElement>(null), template = useMemo(() => gridTemplate(columns), [columns]), open = useMemo(() => budget.accounts.filter((a) => !a.closed), [budget.accounts]);
  const [rows, setRows] = useState(() => typedRows(connection.id) ?? start), [busy, setBusy] = useState(false), [error, setError] = useState<string | null>(null), [leaving, setLeaving] = useState(false), writing = useRef(false), focus = useRef<{ key: string; field: string } | null>({ key: rows[0].key, field: rows[0].amount ? "amount" : rows[0].accountId ? "payee" : "account" });
  /** The rows as they are after every key, also within the one that saves or goes on: a date is taken over by the same Enter. */
  const now = useRef(rows), put = (next: NewRow[]) => { now.current = next; keepTyped(connection.id, next); setRows(next); };
  const end = () => { typedBefore.delete(connection.id); onClose(); };
  /** Whether this is still what is on the page: a save can come back after it was left. */
  const alive = useRef(false);
  useEffect(() => {
    const take = (more: NewRow[]) => { const next = [...now.current.filter((r) => !isBlank(r)), ...more]; now.current = next; /* What is being saved right now is not kept, or it could be saved twice. */ keepTyped(connection.id, writing.current ? more : next); setRows(next); };
    alive.current = true; openRows.set(connection.id, take);
    return () => { alive.current = false; if (openRows.get(connection.id) === take) openRows.delete(connection.id); };
  }, [connection.id]);
  const filled = rows.filter((r) => !isBlank(r)), dirty = filled.length > 0;
  useEffect(() => { if (!dirty) return; const stay = (e: BeforeUnloadEvent) => { e.preventDefault(); }; window.addEventListener("beforeunload", stay); return () => window.removeEventListener("beforeunload", stay); }, [dirty]);
  // A row that was just made takes the keyboard.
  useEffect(() => { const to = focus.current; if (!to) return; focus.current = null; box.current?.querySelector<HTMLElement>(`[data-new="${to.key}"] [data-add=${to.field}] :is(input, button:last-of-type)`)?.focus(); }, [rows]);
  const append = (row: NewRow) => { focus.current = { key: row.key, field: row.amount ? "amount" : row.accountId ? "payee" : "account" }; put([...now.current.filter((r) => !isBlank(r)), row]); };
  useImperativeHandle(ref, () => ({ add: (from) => { if (!writing.current) append(newRow(from)); } }));
  const set = (key: string, patch: Partial<NewRow>) => put(now.current.map((r) => (r.key === key ? { ...r, ...patch, why: undefined } : r)));
  const setValid = (key: string, valid: boolean, text: string) => { const badDate = valid ? undefined : text; if (now.current.some((r) => r.key === key && r.badDate !== badDate)) set(key, { badDate }); };
  const next = (key: string) => {
    const at = now.current.findIndex((x) => x.key === key), r = now.current[at];
    if (!r) return;
    const why = missingOf(r, budget);
    if (why) { put(now.current.map((x) => (x.key === key ? { ...x, why } : x))); return; }
    const after = now.current[at + 1];
    if (after) { focus.current = { key: after.key, field: "payee" }; put([...now.current]); } else append(newRow({ accountId: r.accountId, date: r.date }));
  };
  const save = async () => {
    // A second press while the first is on its way would add everything twice.
    if (writing.current) return;
    const checked = now.current.filter((r) => !isBlank(r)).map((r) => ({ ...r, why: missingOf(r, budget) ?? undefined }));
    if (!checked.length) { setError("Type an amount first."); return; }
    if (checked.some((r) => r.why)) { setError(null); put(checked); return; }
    writing.current = true; setBusy(true); setError(null);
    // Whoever leaves the page meanwhile and comes back must not find them there to be saved a second time.
    typedBefore.delete(connection.id);
    const mine = new Set(checked.map((r) => r.key)), back = (failed: NewRow[]) => {
      if (!alive.current) { if (failed.length) bringBack(connection.id, failed); return; }
      const all = [...failed, ...now.current.filter((r) => !mine.has(r.key) && !isBlank(r))];
      if (all.length) put(all); else end();
    };
    try {
      const items = itemsOf(checked, await namesNow(connection, budget.names, checked.find((r) => r.newPayee)?.newPayee)), { outcome, record } = await writeItems(connection, client, checked.length === 1 ? "Add an entry" : `Add ${checked.length} entries`, items);
      const left = checked.flatMap((r, i) => { const o = outcome.items[i]; return o?.ok ? [] : [{ ...r, why: o?.reason ?? "It was not added." }]; }), added = items.filter((_, i) => outcome.items[i]?.ok);
      // The way back holds the entries as Actual made them, the last one first.
      const ways = outcome.undo.filter((u) => u.steps.some((s) => s.do === "deleteEntry")).reverse(), changed = ways.length === added.length ? added.flatMap((item, i) => { const other = madeOtherwise(budget.names, item, [ways[i]]); return other.length ? [`${item.what}: ${other.join(", ")}`] : []; }) : [];
      if (added.length) onSaved(record, `Added ${added.length === 1 ? added[0].what : count(added.length, "entry", "entries")}${changed.length ? `. Actual's rules changed ${changed.join("; ")}` : ""}`);
      back(left);
    } catch (e) { const why = e instanceof Error ? e.message : "They could not be added."; back(alive.current ? checked : checked.map((r) => ({ ...r, why }))); setError(why); } finally { writing.current = false; setBusy(false); }
  };
  const close = () => { if (busy) return; if (dirty) setLeaving(true); else end(); };
  const remove = (key: string) => { const left = now.current.filter((r) => r.key !== key); if (left.length) put(left); else end(); };
  /** The keys of the list below have no say here. */
  const keys = (event: KeyboardEvent) => {
    event.stopPropagation();
    // The date field takes Enter for itself, with Ctrl too, and has taken the date over by now.
    const inDate = event.target instanceof HTMLInputElement && !!event.target.closest("[data-add=date]");
    if (event.nativeEvent.isComposing || (event.defaultPrevented && !(inDate && event.key === "Enter"))) return;
    if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) { event.preventDefault(); void save(); }
    else if (event.key === "Escape" && box.current?.contains(event.target as Node)) { event.preventDefault(); close(); }
  };
  const enter = (event: KeyboardEvent, r: NewRow) => { if (event.key === "Enter" && !event.ctrlKey && !event.metaKey && !event.nativeEvent.isComposing && event.target instanceof HTMLInputElement) { event.preventDefault(); next(r.key); } };

  const field = (r: NewRow, c: ColumnKey, i: number) => {
    const of = `of new entry ${i + 1}`, to = transferOf(r, budget), split = to ? null : r.lines, none = r.accountId ? takesCategory(budget.names, { accountId: r.accountId, payeeId: r.payeeId, isParent: false }) : null;
    switch (c) {
      case "date": return <DateInput size="sm" openOnClick aria-label={`Date ${of}`} value={r.date} onValueChange={(date) => set(r.key, { date })} unreadText={r.badDate} onValidityChange={(valid, text) => setValid(r.key, valid, text)} />;
      case "account": return <div className="w-full"><AccountPicker size="sm" ariaLabel={`Account ${of}`} accounts={open} value={r.accountId} onChange={(accountId) => set(r.key, { accountId })} /></div>;
      case "payee": return <div className="w-full"><PayeePicker size="sm" ariaLabel={`Payee ${of}`} payees={budget.payees} filter={(p) => !r.accountId || p.transferAccountId !== r.accountId} value={r.payeeId ?? ""} allowNone noneLabel="No payee" placeholder={r.newPayee ? `${r.newPayee} (new)` : "Payee"} onChange={(id) => set(r.key, { payeeId: id || null, newPayee: undefined })} footer={(search) => <NewPayee search={search} budget={budget} onNew={(newPayee) => set(r.key, { newPayee, payeeId: null })} />} /></div>;
      case "category": return <div className="flex w-full min-w-0 items-center gap-1">
        {split ? <span className="min-w-0 flex-1 truncate px-1 text-muted-foreground">Split into {split.length}</span> : none ? <span className="min-w-0 flex-1 truncate px-1 text-muted-foreground" title={none}>{transferLabel(budget, { accountId: r.accountId, payeeId: r.payeeId, amountMinor: rowAmount(r) || -1 }) ?? "-"}</span>
          : <div className="min-w-0 flex-1"><CategoryPicker size="sm" ariaLabel={`Category ${of}`} categories={budget.categories} groups={budget.groups} hidden="exclude" value={r.categoryId ?? ""} allowNone noneLabel="No category" placeholder="Category" onChange={(id) => set(r.key, { categoryId: id || null })} /></div>}
        {!to && <Button size="icon-sm" variant={split ? "secondary" : "ghost"} aria-pressed={!!split} aria-label={`Split new entry ${i + 1}`} title={split ? "Make it one entry again" : "Split into several categories"} onClick={() => set(r.key, { lines: split ? null : [{ ...emptyLine(), categoryId: r.categoryId }, emptyLine()] })}><Split className="size-3.5" aria-hidden /></Button>}
      </div>;
      case "group": return <span className="truncate px-1.5 text-muted-foreground">{(r.categoryId && budget.groupNames.get(budget.names.categories.get(r.categoryId)?.groupId ?? "")) || "-"}</span>;
      case "notes": return <NotesInput size="sm" budget={budget} aria-label={`Notes ${of}`} placeholder="Notes" value={r.notes} onValueChange={(notes) => set(r.key, { notes })} />;
      case "amount": return <div className="flex w-full items-center gap-0.5"><button type="button" className="h-7 shrink-0 rounded border border-input px-1 text-[11px] hover:bg-muted" aria-label={r.out ? "Money out. Change to money in" : "Money in. Change to money out"} title={r.out ? "Money out" : "Money in"} onClick={() => set(r.key, { out: !r.out })}>{r.out ? "Out" : "In"}</button><Input size="sm" aria-label={`Amount ${of}`} inputMode="decimal" placeholder="0.00" className="min-w-0 px-1.5 text-right tabular-nums" aria-invalid={(!!r.amount.trim() && rowAmount(r) === null) || undefined} value={r.amount} onChange={(e) => set(r.key, { amount: e.target.value })} /></div>;
      case "cleared": return <button type="button" role="checkbox" aria-checked={r.cleared} aria-label={`Cleared, ${of.slice(3)}`} title={r.cleared ? "Mark as not cleared" : "Mark as cleared"} onClick={() => set(r.key, { cleared: !r.cleared })} className="mx-auto inline-flex size-6 items-center justify-center rounded hover:bg-muted"><ClearedStatus cleared={r.cleared} title="" /></button>;
    }
  };
  return <><div ref={box} role="group" aria-label="New entries" onKeyDown={keys} className="border-b-2 border-border bg-muted/30">
    <div inert={busy} className="max-h-[45vh] overflow-y-auto">
      {rows.map((r, i) => <div key={r.key} data-new={r.key} className="border-b border-border/50">
        <div style={template} className="grid min-h-9 items-center" onKeyDown={(e) => enter(e, r)}>
          <span />{columns.map((c) => <div key={c} data-add={c} className="flex min-w-0 items-center px-0.5 [&>*]:min-w-0">{field(r, c, i)}</div>)}
          <Button size="icon-sm" variant="ghost" aria-label={`Remove new entry ${i + 1}`} title="Remove this row" onClick={() => remove(r.key)}><X className="size-3.5" aria-hidden /></Button>
        </div>
        {r.lines && !transferOf(r, budget) && <div className="ml-14 max-w-4xl py-2 pr-9"><SplitLines lines={r.lines} onChange={(lines) => set(r.key, { lines })} total={rowAmount(r) ?? 0} budget={budget} offBudget={!!budget.names.accounts.get(r.accountId)?.offBudget} /></div>}
        {r.why && <p role="alert" className="ml-14 pb-1.5 text-destructive">{r.why}</p>}
      </div>)}
    </div>
    <div className="flex flex-wrap items-center gap-2 px-2 py-1.5">
      <Button size="sm" variant="ghost" disabled={busy} onClick={() => { const last = rows[rows.length - 1]; if (isBlank(last)) { focus.current = { key: last.key, field: "payee" }; put([...now.current]); } else append(newRow({ accountId: last.accountId, date: last.date })); }}><Plus aria-hidden />Another row</Button>
      <span className={cn("text-muted-foreground", error && "hidden")}>Enter starts another row, Ctrl+Enter saves. Actual&apos;s rules run on what you add.</span>{error && <span role="alert" className="text-destructive">{error}</span>}
      <Button size="sm" variant="outline" className="ml-auto" disabled={busy} onClick={close}>Cancel</Button><Button size="sm" disabled={busy || !dirty} onClick={() => void save()}>{busy ? "Saving…" : filled.length > 1 ? `Save ${filled.length} entries` : "Save"}</Button>
    </div>
  </div><ConfirmDialog open={leaving} onOpenChange={setLeaving} state={{ title: filled.length > 1 ? `Leave these ${filled.length} entries?` : "Leave this entry?", message: "Nothing here is added yet, and what you typed is lost.", destructiveLabel: "Leave", cancelLabel: "Go on typing", onConfirm: end }} /></>;
}
