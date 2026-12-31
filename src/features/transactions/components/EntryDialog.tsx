"use client";
import { useMemo, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Plus, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { DateInput } from "@/components/ui/date-input";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { AccountPicker, CategoryPicker, PayeePicker } from "@/components/ui/entity-picker";
import { Input } from "@/components/ui/input";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { formatAmount } from "@/features/assets-debt/lib/money";
import { useBudgetDateFormat } from "@/hooks/useBudgetDateFormat";
import { formatTypedDate } from "@/lib/dates/typedDate";
import { generateId } from "@/lib/uuid";
import type { LedgerEntry, LedgerRow } from "@/lib/transactions/ledger";
import { payeeLabel, takesCategory, typedAmount } from "@/lib/transactions/planEdit";
import type { HistoryRecord } from "@/lib/transactions/views";
import { cn } from "@/lib/utils";
import type { ConnectionInstance } from "@/store/connection";
import type { Budget } from "../hooks/useLedger";
import { withDates } from "../lib/dates";
import { addItems, madeOtherwise, namesNow, splitItems, type DraftLine } from "../lib/jobs";
import { reasonsOf, writeItems } from "../lib/write";
import { NewPayee } from "./CellEditor";

const show = (minor: number) => formatAmount(minor, 2), typed = (minor: number) => (minor / 100).toFixed(2);

/** A line while it is typed: the amount is text until it is one. */
export type TypedLine = { key: string; id?: string; payeeId?: string | null; amount: string; categoryId: string | null; notes: string };
export const emptyLine = (): TypedLine => ({ key: generateId(), amount: "", categoryId: null, notes: "" });
/** Money that comes back in an entry of money out needs its sign, because one without takes that of the entry. */
const typedLine = (minor: number, total: number) => `${total < 0 && minor > 0 ? "+" : ""}${typed(minor)}`;
export const typedLines = (lines: readonly LedgerRow[], total: number): TypedLine[] => lines.map((l) => ({ key: l.id, id: l.id, payeeId: l.payeeId, amount: typedLine(l.amountMinor, total), categoryId: l.categoryId, notes: l.notes ?? "" }));
/** A line without a sign has that of the entry, so 30 of an entry of -100 is -30. */
export function lineAmount(text: string, total: number): number | null { const amount = typedAmount(text); return amount === null ? null : /^\s*[-+(]/.test(text) || total >= 0 ? amount : 0 - amount; }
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
const drafted = (lines: readonly TypedLine[], total: number): DraftLine[] => lines.map((l) => ({ ...(l.id ? { id: l.id } : {}), amount: lineAmount(l.amount, total) ?? 0, categoryId: l.categoryId, notes: l.notes.trim() || null, ...(l.payeeId !== undefined ? { payeeId: l.payeeId } : {}) }));

function SplitLines({ lines, onChange, total, budget, offBudget }: { lines: TypedLine[]; onChange: (lines: TypedLine[]) => void; total: number; budget: Budget; offBudget: boolean }) {
  const { sum, rest } = allocated(lines, total), set = (key: string, patch: Partial<TypedLine>) => onChange(lines.map((l) => (l.key === key ? { ...l, ...patch } : l)));
  const transferOf = (l: TypedLine) => (l.payeeId ? budget.names.payees.get(l.payeeId)?.transferAccountId : null);
  return <fieldset className="grid gap-1.5"><legend className="sr-only">Lines of the split</legend>
    <div className="grid grid-cols-[minmax(0,1.3fr)_minmax(0,1.3fr)_110px_28px] gap-2 text-[11px] text-muted-foreground"><span>Category</span><span>Notes</span><span className="text-right">Amount</span><span /></div>
    {lines.map((l, i) => <div key={l.key} className="grid grid-cols-[minmax(0,1.3fr)_minmax(0,1.3fr)_110px_28px] items-center gap-2">
      {transferOf(l) ? <span className="truncate text-muted-foreground" title="This line is a transfer">{payeeLabel(budget.names, l.payeeId!)}</span>
        : offBudget ? <span className="text-muted-foreground">-</span>
          : <CategoryPicker ariaLabel={`Category of line ${i + 1}`} categories={budget.categories} groups={budget.groups} hidden="exclude" value={l.categoryId ?? ""} allowNone noneLabel="No category" placeholder="No category" onChange={(id) => set(l.key, { categoryId: id || null })} />}
      <Input aria-label={`Notes of line ${i + 1}`} value={l.notes} onChange={(e) => set(l.key, { notes: e.target.value })} />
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

type Common = { connection: ConnectionInstance; budget: Budget; onSaved: (record: HistoryRecord | null, what: string) => void; onClose: () => void };
const Field = ({ label, children, className }: { label: string; children: React.ReactNode; className?: string }) => <div className={cn("grid min-w-0 gap-1", className)}><span className="text-[11px] text-muted-foreground">{label}</span>{children}</div>;
const messageOf = (error: unknown) => (error instanceof Error ? error.message : "It could not be saved.");

/** What an entry starts from: an account and a day, or another entry. Nothing of what the bank sent goes with a copy. */
export type EntryStart = { accountId: string | null; date: string; copy?: LedgerEntry };
/** Adds entries, one after another. */
export function AddDialog({ connection, budget, start, onSaved, onClose }: Common & { start: EntryStart }) {
  const client = useQueryClient(), format = useBudgetDateFormat(), { copy } = start, open = useMemo(() => budget.accounts.filter((a) => !a.closed), [budget.accounts]);
  const first = () => ({ payeeId: copy?.payeeId ?? null, newPayee: undefined as string | undefined, categoryId: copy?.categoryId ?? null, notes: copy?.notes ?? "", amount: copy ? typed(Math.abs(copy.amountMinor)) : "", out: copy ? copy.amountMinor <= 0 : true, cleared: false });
  const [accountId, setAccount] = useState(open.some((a) => a.id === start.accountId) ? start.accountId! : open.length === 1 ? open[0].id : ""), [date, setDate] = useState(start.date), [form, setForm] = useState(first), [lines, setLines] = useState<TypedLine[] | null>(copy?.isParent ? typedLines(copy.lines, copy.amountMinor).map((l) => ({ ...l, id: undefined, key: generateId() })) : null);
  const [busy, setBusy] = useState(false), [error, setError] = useState<string | null>(null), [note, setNote] = useState<string | null>(null), [leaving, setLeaving] = useState(false), writing = useRef(false), [round, setRound] = useState(0), [began, setBegan] = useState(() => JSON.stringify([first(), accountId, date, content(lines)]));
  const set = (patch: Partial<ReturnType<typeof first>>) => setForm((f) => ({ ...f, ...patch }));
  const plain = typedAmount(form.amount), signed = plain === null ? null : /^\s*[-+(]/.test(form.amount) ? plain : form.out ? 0 - plain : plain, account = budget.names.accounts.get(accountId);
  const none = accountId ? takesCategory(budget.names, { accountId, payeeId: form.payeeId, isParent: false }) : null, transfer = form.payeeId ? budget.names.payees.get(form.payeeId)?.transferAccountId : null, split = transfer ? null : lines, total = signed ?? 0, sums = split && allocated(split, total);
  const missing = !accountId ? "Choose an account." : !date ? "Give it a date." : signed === null ? "Type an amount, such as 12.50." : transfer === accountId ? "A transfer needs another account than its own." : sums && (!sums.complete || sums.rest) ? "Each line needs an amount, and together they have to be the amount of the entry." : null;
  const dirty = JSON.stringify([form, accountId, date, content(lines)]) !== began;
  const save = async (more: boolean) => {
    // A second press while the first is on its way would add the entry twice.
    if (writing.current) return;
    if (missing || signed === null) { setError(missing); return; }
    writing.current = true; setBusy(true); setError(null); setNote(null);
    try {
      const items = addItems(await namesNow(connection, budget.names, form.newPayee), { accountId, values: { date, amount: signed, payeeId: form.payeeId, categoryId: form.categoryId, notes: form.notes.trim() || null, cleared: form.cleared }, newPayee: form.newPayee, ...(split ? { lines: drafted(split, total) } : {}) });
      const { outcome, record } = await writeItems(connection, client, "Add an entry", items);
      if (!outcome.items.every((i) => i.ok)) { setError(reasonsOf(outcome).join(" ")); return; }
      const other = madeOtherwise(budget.names, items[0], outcome.undo), what = `Added ${items[0].what}${other.length ? `. Actual's rules changed it: ${other.join(", ")}` : ""}`;
      onSaved(record, what);
      if (!more) { onClose(); return; }
      const next = { payeeId: null, newPayee: undefined, categoryId: null, notes: "", amount: "", out: form.out, cleared: false };
      setBegan(JSON.stringify([next, accountId, date, null])); setForm(next); setLines(null); setNote(what); setRound((r) => r + 1);
    } catch (e) { setError(messageOf(e)); } finally { writing.current = false; setBusy(false); }
  };
  const close = () => { if (busy) return; if (dirty) setLeaving(true); else onClose(); };
  return <><Dialog open onOpenChange={(o) => { if (!o) close(); }}>
    <DialogContent className="sm:max-w-2xl">
      <DialogHeader><DialogTitle>{copy && !round ? "Duplicate this entry" : "Add an entry"}</DialogTitle><DialogDescription>Actual&apos;s rules run on what you add, as they do in Actual.</DialogDescription></DialogHeader>
      <form className="grid gap-3 text-xs" onSubmit={(e) => { e.preventDefault(); void save(false); }} onKeyDown={(e) => { if (e.key === "Enter" && (e.ctrlKey || e.metaKey) && !e.nativeEvent.isComposing) { e.preventDefault(); void save(true); } }}>
        <div inert={busy} className="grid gap-3">
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-[1.4fr_1fr_1fr]">
          <Field label="Account" className="col-span-2 sm:col-span-1"><AccountPicker ariaLabel="Account" accounts={open} value={accountId} onChange={setAccount} /></Field>
          <Field label="Date"><DateInput aria-label="Date" value={date} onValueChange={setDate} /></Field>
          <Field label="Amount"><div className="flex gap-1"><Button type="button" variant="outline" className="shrink-0" aria-label={form.out ? "Money out. Change to money in" : "Money in. Change to money out"} onClick={() => set({ out: !form.out })}>{form.out ? "Out" : "In"}</Button><Input key={round} autoFocus aria-label="Amount" inputMode="decimal" className="text-right tabular-nums" value={form.amount} onChange={(e) => set({ amount: e.target.value })} /></div></Field>
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Payee"><PayeePicker ariaLabel="Payee" payees={budget.payees} filter={(p) => p.transferAccountId !== accountId || !accountId} value={form.payeeId ?? ""} allowNone noneLabel="No payee" placeholder={form.newPayee ? `${form.newPayee} (new)` : "No payee"} onChange={(id) => set({ payeeId: id || null, newPayee: undefined })} footer={(search) => <NewPayee search={search} budget={budget} onNew={(newPayee) => set({ newPayee, payeeId: null })} />} /></Field>
          <Field label="Category">{split ? <span className="flex h-8 items-center text-muted-foreground">In the lines below</span> : none ? <span className="flex h-8 items-center truncate text-muted-foreground" title={none}>{none}</span> : <CategoryPicker ariaLabel="Category" categories={budget.categories} groups={budget.groups} hidden="exclude" value={form.categoryId ?? ""} allowNone noneLabel="No category" placeholder="No category" onChange={(id) => set({ categoryId: id || null })} />}</Field>
        </div>
        <Field label="Notes"><Input aria-label="Notes" value={form.notes} onChange={(e) => set({ notes: e.target.value })} /></Field>
        <div className="flex flex-wrap items-center gap-4"><label className="flex items-center gap-1.5"><Checkbox checked={form.cleared} onCheckedChange={(cleared) => set({ cleared })} />Cleared</label>
          {!transfer && <label className="flex items-center gap-1.5"><Checkbox checked={!!lines} onCheckedChange={(on) => setLines(on ? [emptyLine(), emptyLine()] : null)} />Split into several categories</label>}</div>
        {split && <SplitLines lines={split} onChange={setLines} total={total} budget={budget} offBudget={!!account?.offBudget} />}
        </div>
        {error && <p role="alert" className="text-destructive">{error}</p>}{note && !error && <p role="status" className="text-muted-foreground">{withDates(note, format)}</p>}
        <DialogFooter><Button type="button" variant="outline" onClick={close} disabled={busy}>{round && !dirty ? "Done" : "Cancel"}</Button><Button type="button" variant="outline" disabled={busy} title="Ctrl+Enter" onClick={() => void save(true)}>Add and start another</Button><Button type="submit" disabled={busy}>{busy ? "Adding…" : "Add"}</Button></DialogFooter>
      </form>
    </DialogContent>
  </Dialog><ConfirmDialog open={leaving} onOpenChange={setLeaving} state={{ title: "Leave this entry?", message: "It is not added yet, and what you typed is lost.", destructiveLabel: "Leave it", cancelLabel: "Go on typing", onConfirm: onClose }} /></>;
}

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
      if (!outcome.items.every((i) => i.ok)) { setError(reasonsOf(outcome).join(" ")); return; }
      onSaved(record, title); onClose();
    } catch (e) { setError(messageOf(e)); } finally { writing.current = false; setBusy(false); }
  };
  return <><Dialog open onOpenChange={(o) => { if (o || busy) return; if (dirty) setLeaving(true); else onClose(); }}>
    <DialogContent className="sm:max-w-3xl">
      <DialogHeader><DialogTitle>{entry.isParent ? "Change this split" : "Split this entry"}</DialogTitle><DialogDescription>{payeeLabel(budget.names, entry.payeeId)}, {formatTypedDate(entry.date, format)}, {show(entry.amountMinor)} in {entry.accountName}. The amount of the entry itself does not change.</DialogDescription></DialogHeader>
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
