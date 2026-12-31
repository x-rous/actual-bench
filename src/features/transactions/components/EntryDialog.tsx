"use client";
import { useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Plus, Trash2 } from "lucide-react";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { CategoryPicker } from "@/components/ui/entity-picker";
import { Input } from "@/components/ui/input";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { formatAmount } from "@/features/assets-debt/lib/money";
import { useBudgetDateFormat } from "@/hooks/useBudgetDateFormat";
import { formatTypedDate } from "@/lib/dates/typedDate";
import { generateId } from "@/lib/uuid";
import type { LedgerEntry, LedgerRow } from "@/lib/transactions/ledger";
import { hasSign, payeeLabel, typedAmount } from "@/lib/transactions/planEdit";
import type { ConnectionInstance } from "@/store/connection";
import type { Budget } from "../hooks/useLedger";
import { splitItems, type DraftLine } from "../lib/jobs";
import { reasonsOf, writeItems, type UndoRecord } from "../lib/write";
import { Button } from "./controls";
import { NotesInput } from "./Notes";

const show = (minor: number) => formatAmount(minor, 2), typed = (minor: number) => (minor / 100).toFixed(2);

/** A line while it is typed: the amount is text until it is one. */
export type TypedLine = { key: string; id?: string; payeeId?: string | null; amount: string; categoryId: string | null; notes: string };
export const emptyLine = (): TypedLine => ({ key: generateId(), amount: "", categoryId: null, notes: "" });
/** Money that comes back in an entry of money out needs its sign, because one without takes that of the entry. */
const typedLine = (minor: number, total: number) => `${total < 0 && minor > 0 ? "+" : ""}${typed(minor)}`;
export const typedLines = (lines: readonly LedgerRow[], total: number): TypedLine[] => lines.map((l) => ({ key: l.id, id: l.id, payeeId: l.payeeId, amount: typedLine(l.amountMinor, total), categoryId: l.categoryId, notes: l.notes ?? "" }));
/** A line without a sign has that of the entry, so 30 of an entry of -100 is -30. */
export function lineAmount(text: string, total: number): number | null { const amount = typedAmount(text); return amount === null ? null : hasSign(text) || total >= 0 ? amount : 0 - amount; }
export function allocated(lines: readonly TypedLine[], total: number): { sum: number; rest: number; complete: boolean } {
  const amounts = lines.map((l) => lineAmount(l.amount, total)), sum = amounts.reduce<number>((s, a) => s + (a ?? 0), 0);
  return { sum, rest: total - sum, complete: amounts.every((a) => a !== null && a !== 0) };
}
/** Shares what is left over the lines without an amount, or puts it all in the last line when each has one. */
export function shareRest(lines: readonly TypedLine[], total: number): TypedLine[] {
  const { rest } = allocated(lines, total), open = lines.filter((l) => !l.amount.trim());
  if (!open.length) return lines.map((l, i) => (i === lines.length - 1 ? { ...l, amount: typedLine((lineAmount(l.amount, total) ?? 0) + rest, total) } : l));
  const share = Math.trunc(rest / open.length); let left = rest - share * open.length;
  return lines.map((l) => { if (l.amount.trim()) return l; const extra = left ? Math.sign(left) : 0; left -= extra; return { ...l, amount: typedLine(share + extra, total) }; });
}
/** What was typed, without the keys, to see whether anything was. */
const content = (lines: readonly TypedLine[] | null) => lines && lines.map(({ id, payeeId, amount, categoryId, notes }) => [id, payeeId, amount, categoryId, notes]);
export const drafted = (lines: readonly TypedLine[], total: number): DraftLine[] => lines.map((l) => ({ ...(l.id ? { id: l.id } : {}), amount: lineAmount(l.amount, total) ?? 0, categoryId: l.categoryId, notes: l.notes.trim() || null, ...(l.payeeId !== undefined ? { payeeId: l.payeeId } : {}) }));

export function SplitLines({ lines, onChange, total, budget, offBudget }: { lines: TypedLine[]; onChange: (lines: TypedLine[]) => void; total: number; budget: Budget; offBudget: boolean }) {
  const { sum, rest } = allocated(lines, total), set = (key: string, patch: Partial<TypedLine>) => onChange(lines.map((l) => (l.key === key ? { ...l, ...patch } : l)));
  const transferOf = (l: TypedLine) => (l.payeeId ? budget.names.payees.get(l.payeeId)?.transferAccountId : null);
  return <fieldset className="grid gap-1.5"><legend className="sr-only">Lines of the split</legend>
    <div className="grid grid-cols-[minmax(0,1.3fr)_minmax(0,1.3fr)_110px_28px] gap-2 text-[11px] text-muted-foreground"><span>Category</span><span>Notes</span><span className="text-right">Amount</span><span /></div>
    {lines.map((l, i) => <div key={l.key} className="grid grid-cols-[minmax(0,1.3fr)_minmax(0,1.3fr)_110px_28px] items-center gap-2">
      {transferOf(l) ? <span className="truncate text-muted-foreground" title="This line is a transfer">{payeeLabel(budget.names, l.payeeId!)}</span>
        : offBudget ? <span className="text-muted-foreground">-</span>
          : <CategoryPicker ariaLabel={`Category of line ${i + 1}`} categories={budget.categories} groups={budget.groups} hidden="exclude" value={l.categoryId ?? ""} allowNone noneLabel="No category" placeholder="No category" onChange={(id) => set(l.key, { categoryId: id || null })} />}
      <NotesInput budget={budget} aria-label={`Notes of line ${i + 1}`} value={l.notes} onValueChange={(notes) => set(l.key, { notes })} />
      <Input aria-label={`Amount of line ${i + 1}`} inputMode="decimal" className="text-right tabular-nums" value={l.amount} aria-invalid={(!!l.amount.trim() && lineAmount(l.amount, total) === null) || undefined} onChange={(e) => set(l.key, { amount: e.target.value })} />
      <Button size="icon-sm" variant="ghost" aria-label={`Remove line ${i + 1}`} disabled={lines.length <= 2} onClick={() => onChange(lines.filter((x) => x.key !== l.key))}><Trash2 className="size-3.5" aria-hidden /></Button>
    </div>)}
    <div className="flex flex-wrap items-center gap-2 pt-1">
      <Button size="sm" variant="outline" onClick={() => onChange([...lines, emptyLine()])}><Plus aria-hidden />Line</Button>
      <Button size="sm" variant="outline" disabled={!rest} onClick={() => onChange(shareRest(lines, total))}>Fill in what is left</Button>
      <span role="status" className="ml-auto tabular-nums">{show(sum)} of {show(total)}{rest ? <span className="ml-2 font-medium text-destructive">{show(rest)} left</span> : <span className="ml-2 text-muted-foreground">Adds up</span>}</span>
    </div>
  </fieldset>;
}

type Common = { connection: ConnectionInstance; budget: Budget; onSaved: (record: UndoRecord | null, what: string) => void; onClose: () => void };
const messageOf = (error: unknown) => (error instanceof Error ? error.message : "It could not be saved.");

/** Splits an entry over categories, changes a split, or puts one together again. */
export function SplitDialog({ connection, budget, entry, onSaved, onClose }: Common & { entry: LedgerEntry }) {
  const client = useQueryClient(), format = useBudgetDateFormat(), [start] = useState<TypedLine[]>(() => (entry.isParent ? typedLines(entry.lines, entry.amountMinor) : [{ ...emptyLine(), categoryId: entry.categoryId }, emptyLine()])), [lines, setLines] = useState(start), [busy, setBusy] = useState(false), [error, setError] = useState<string | null>(null), [joining, setJoining] = useState(false), [leaving, setLeaving] = useState(false), writing = useRef(false);
  const kept = [...new Set(entry.lines.flatMap((l) => (l.categoryId ? [l.categoryId] : [])))], [category, setCategory] = useState(kept[0] ?? ""), sums = allocated(lines, entry.amountMinor), dirty = JSON.stringify(content(lines)) !== JSON.stringify(content(start));
  const save = async (wanted: DraftLine[] | { categoryId: string | null }, title: string) => {
    if (writing.current) return;
    writing.current = true; setBusy(true); setError(null);
    try {
      const items = await splitItems({ connection, client, names: budget.names, today: entry.date }, entry, wanted);
      if (!items.length) { onClose(); return; }
      const { outcome, record } = await writeItems(connection, client, title, items);
      if (!outcome.items.every((i) => i.ok)) { /* What was written before it failed can still be taken back. */ if (record?.undo.length) onSaved(record, `${title}, a part of it`); setError(reasonsOf(outcome).join(" ")); return; }
      onSaved(record, title); onClose();
    } catch (e) { setError(messageOf(e)); } finally { writing.current = false; setBusy(false); }
  };
  return <><Dialog open onOpenChange={(o) => { if (o || busy) return; if (dirty) setLeaving(true); else onClose(); }}>
    <DialogContent className="sm:max-w-3xl">
      <DialogHeader><DialogTitle>{entry.isParent ? "Change this split" : "Split this entry"}</DialogTitle><DialogDescription className="text-xs">{payeeLabel(budget.names, entry.payeeId)}, {formatTypedDate(entry.date, format)}, {show(entry.amountMinor)} in {entry.accountName}. The amount of the entry itself does not change.</DialogDescription></DialogHeader>
      <div className="grid gap-3 text-xs">
        <div inert={busy} className="grid gap-3">
        <SplitLines lines={lines} onChange={setLines} total={entry.amountMinor} budget={budget} offBudget={!!budget.names.accounts.get(entry.accountId)?.offBudget} />
        {joining && <div className="grid gap-2 rounded-md border border-border p-3"><p>The lines and their notes go, and the entry gets one category. You can undo this.</p><div className="flex flex-wrap items-center gap-2"><div className="w-64"><CategoryPicker ariaLabel="Category of the whole entry" categories={budget.categories} groups={budget.groups} hidden="exclude" value={category} allowNone noneLabel="No category" placeholder="No category" onChange={setCategory} /></div><Button disabled={busy} onClick={() => void save({ categoryId: category || null }, "Put a split together")}>Put it together</Button><Button variant="ghost" onClick={() => setJoining(false)}>Keep the split</Button></div></div>}
        </div>
        {error && <p role="alert" className="text-destructive">{error}</p>}
      </div>
      <DialogFooter>{entry.isParent && !joining && <Button variant="ghost" className="mr-auto" disabled={busy} onClick={() => setJoining(true)}>Make it one entry again</Button>}<Button variant="outline" disabled={busy} onClick={() => (dirty ? setLeaving(true) : onClose())}>Cancel</Button><Button disabled={busy || !sums.complete || !!sums.rest} title={sums.rest ? `${show(sums.rest)} is not in any line yet` : undefined} onClick={() => void save(drafted(lines, entry.amountMinor), entry.isParent ? "Change a split" : "Split an entry")}>{busy ? "Saving…" : "Save the split"}</Button></DialogFooter>
    </DialogContent>
  </Dialog><ConfirmDialog open={leaving} onOpenChange={setLeaving} state={{ title: "Leave this split?", message: "It is not saved yet, and what you typed is lost.", destructiveLabel: "Leave it", cancelLabel: "Go on typing", onConfirm: onClose }} /></>;
}
