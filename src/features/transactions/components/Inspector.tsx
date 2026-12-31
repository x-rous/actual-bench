"use client";
import { useMemo, useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { ArrowLeftRight, Copy, Split, Trash2, Unlink, X } from "lucide-react";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import { AccountPicker } from "@/components/ui/entity-picker";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { emptyFilterState } from "@/components/transactions/transactionPickerQuery";
import { RuleDrawer, type RuleSeed } from "@/features/rules/components/RuleDrawer";
import { formatAmount } from "@/features/assets-debt/lib/money";
import { useBudgetDateFormat } from "@/hooks/useBudgetDateFormat";
import { formatTypedDate } from "@/lib/dates/typedDate";
import { rulePreview } from "@/features/rules/utils/rulePreview";
import { fitsRule, inOrder, isScheduleRule, runRules, type RuleEntry } from "@/lib/rules/runRules";
import { fetchLedger, ledgerConstraints, type LedgerEntry, type LedgerRow } from "@/lib/transactions/ledger";
import { categoryLabel, payeeLabel, takesCategory } from "@/lib/transactions/planEdit";
import { MAX_HISTORY, type HistoryRecord } from "@/lib/transactions/views";
import type { ConnectionInstance } from "@/store/connection";
import { useStagedStore } from "@/store/staged";
import type { Budget } from "../hooks/useLedger";
import { useHistory } from "../lib/api";
import { otherSides } from "../lib/jobs";
import { emptyFilter } from "../lib/startingViews";
import { ledgerKey } from "../lib/write";
import { HistoryList } from "./HistoryPanel";

export type EntryActions = { duplicate: (e: LedgerEntry) => void; split: (e: LedgerEntry) => void; remove: (ids: string[]) => void; transfer: (ids: string[], accountId: string) => void; unlink: (id: string) => void; rules: (ids: string[]) => void; showPayee: (payeeId: string) => void; show: (ids: string[], title: string) => void; undo: (record: HistoryRecord) => void };
const show = (minor: number) => formatAmount(minor, 2);
const Fact = ({ label, children }: { label: string; children: ReactNode }) => <div className="grid grid-cols-[104px_minmax(0,1fr)] gap-2 py-1"><dt className="text-muted-foreground">{label}</dt><dd className="min-w-0 break-words">{children}</dd></div>;

/** Everything about one entry, and what can be done with it. Editing itself happens in the list. */
export function Inspector({ connection, budget, row, entry, actions, onClose }: { connection: ConnectionInstance; budget: Budget; row: LedgerRow; entry: LedgerEntry; actions: EntryActions; onClose?: () => void }) {
  const names = budget.names, format = useBudgetDateFormat(), [asking, setAsking] = useState(false), closed = !!names.accounts.get(row.accountId)?.closed, account = names.accounts.get(row.accountId);
  const others = useQuery({ queryKey: ledgerKey(connection, "otherSide", row.id, row.transferId), queryFn: () => otherSides(connection, [row]).then((m) => m.get(row.id) ?? null), enabled: !!row.transferId, gcTime: 60_000 });
  const other = others.data, none = takesCategory(names, row);
  const why = closed ? `${row.accountName} is closed.` : row.reconciled ? "It is reconciled." : null;
  return <aside aria-label="Details of the entry" className="flex h-full min-h-0 flex-col text-xs">
    <div className="flex items-start gap-2 border-b border-border px-3 py-2">
      <div className="min-w-0 flex-1"><h2 className="truncate text-sm font-semibold" title={payeeLabel(names, row.payeeId)}>{payeeLabel(names, row.payeeId)}</h2><p className="text-muted-foreground"><span className="font-medium text-foreground tabular-nums">{show(row.amountMinor)}</span> on {formatTypedDate(row.date, format)}{row.parentId ? ", line of a split" : ""}</p></div>
      {onClose && <Button size="icon-sm" variant="ghost" aria-label="Close the details" onClick={onClose}><X aria-hidden /></Button>}
    </div>
    <Tabs key={row.id} defaultValue="details" className="min-h-0 flex-1">
      <TabsList className="px-1"><TabsTrigger value="details">Details</TabsTrigger><TabsTrigger value="context">Context</TabsTrigger><TabsTrigger value="rules">Rules</TabsTrigger><TabsTrigger value="history">Changes</TabsTrigger></TabsList>
      <TabsContent value="details" className="overflow-y-auto p-3">
        <dl>
          <Fact label="Account">{row.accountName}{account?.offBudget ? " (off budget)" : ""}{closed ? " (closed)" : ""}</Fact>
          <Fact label="Category">{row.isParent ? `Split into ${entry.lines.length}` : row.categoryId ? categoryLabel(names, row.categoryId) : none ?? "Uncategorized"}</Fact>
          <Fact label="Notes">{row.notes ?? "-"}</Fact>
          <Fact label="State">{row.reconciled ? "Reconciled: the date, amount and state stay" : row.cleared ? "Cleared" : "Not cleared"}</Fact>
          <Fact label="From the bank">{row.importedPayee ?? (row.imported ? "Yes, without a text" : "-")}</Fact>
          {row.scheduleId && <Fact label="Schedule"><Link href="/schedules" className="underline underline-offset-2">{budget.schedules.find((s) => s.id === row.scheduleId)?.name || "A schedule without a name"}</Link></Fact>}
          {row.transferId && <Fact label="Other side">{others.isPending ? "Reading…" : other ? <button type="button" className="text-left underline underline-offset-2" onClick={() => actions.show([row.id, other.id], "Both sides of a transfer")}>{show(other.amountMinor)} in {other.accountName} on {formatTypedDate(other.date, format)}, {other.reconciled ? "reconciled" : other.cleared ? "cleared" : "not cleared"}</button> : <span className="text-destructive">Missing. Check this transfer in Actual.</span>}</Fact>}
        </dl>
        {entry.isParent && <section className="mt-3"><h3 className="mb-1 font-medium">Lines of the split</h3><ul className="divide-y divide-border/50 rounded-md border border-border">{entry.lines.map((l) => <li key={l.id} className={l.id === row.id ? "flex gap-2 bg-muted/60 px-2 py-1" : "flex gap-2 px-2 py-1"}><span className="min-w-0 flex-1 truncate" title={l.notes ?? undefined}>{l.transferId ? payeeLabel(names, l.payeeId) : categoryLabel(names, l.categoryId)}{l.notes ? <span className="text-muted-foreground"> {l.notes}</span> : null}</span><span className="tabular-nums">{show(l.amountMinor)}</span></li>)}</ul></section>}
        <div className="mt-4 flex flex-wrap gap-1.5">
          <Button size="sm" variant="outline" onClick={() => actions.duplicate(entry)}><Copy aria-hidden />Duplicate</Button>
          {!entry.transferId && <Button size="sm" variant="outline" disabled={!!why} title={why ?? undefined} onClick={() => actions.split(entry)}><Split aria-hidden />{entry.isParent ? "Change the split" : "Split"}</Button>}
          {!row.transferId && !entry.isParent && <Button size="sm" variant="outline" disabled={!!why} title={why ?? undefined} aria-expanded={asking} onClick={() => setAsking(!asking)}><ArrowLeftRight aria-hidden />Make a transfer</Button>}
          {row.transferId && !row.parentId && <Button size="sm" variant="outline" disabled={!!why || !other} title={why ?? undefined} onClick={() => actions.unlink(row.id)}><Unlink aria-hidden />Undo the transfer</Button>}
          <Button size="sm" variant="outline" className="text-destructive" disabled={!!why} title={why ?? undefined} onClick={() => actions.remove([entry.id])}><Trash2 aria-hidden />Delete</Button>
        </div>
        {why && <p className="mt-2 text-muted-foreground">{why} It can only be looked at and copied, and its category and notes {closed ? "stay" : "can change"}.</p>}
        {asking && <div className="mt-2"><AccountPicker ariaLabel="The other account of the transfer" autoFocus accounts={budget.accounts} exclude={[row.accountId]} closed="exclude" value="" placeholder="The other account…" onChange={(id) => { setAsking(false); if (id) actions.transfer([entry.id], id); }} /></div>}
      </TabsContent>
      <TabsContent value="context" className="overflow-y-auto p-3"><Payments connection={connection} budget={budget} row={row} actions={actions} /></TabsContent>
      <TabsContent value="rules" className="overflow-y-auto p-3"><Rules budget={budget} row={row} onRun={() => actions.rules([row.id])} /></TabsContent>
      <TabsContent value="history" className="overflow-y-auto p-3"><EntryHistory budget={connection.budgetSyncId} id={row.id} onUndo={actions.undo} /></TabsContent>
    </Tabs>
  </aside>;
}

const LAST = 12;
/** The same payee before, of a split only the lines that are this payee's: what it usually takes, and where it went. */
function Payments({ connection, budget, row, actions }: { connection: ConnectionInstance; budget: Budget; row: LedgerRow; actions: EntryActions }) {
  const format = useBudgetDateFormat(), payeeId = row.payeeId;
  const { data, error, isPending } = useQuery({ queryKey: ledgerKey(connection, "payee", payeeId), enabled: !!payeeId, gcTime: 60_000, queryFn: () => { const filter = emptyFilter({ closed: true, base: emptyFilterState({ payees: { ids: [payeeId!], not: false, none: false } }) }); return fetchLedger(connection, filter.base, ledgerConstraints(filter), { key: "date", direction: "desc" }, 100); } });
  if (!payeeId) return <p className="text-muted-foreground">Without a payee there is nothing to compare it with.</p>;
  if (error) return <p role="alert" className="text-destructive">{error.message}</p>;
  if (isPending) return <p role="status" className="text-muted-foreground">Reading…</p>;
  const all = data.entries, rest = all.filter((e) => e.id !== row.id && e.id !== row.parentId).flatMap((e): LedgerRow[] => (e.isParent ? e.lines.filter((l) => l.matched) : [e])), out = rest.filter((e) => e.amountMinor < 0 === row.amountMinor < 0).map((e) => Math.abs(e.amountMinor)).sort((a, b) => a - b);
  const places = new Map<string, number>(); for (const l of rest) if (l.categoryId) places.set(l.categoryId, (places.get(l.categoryId) ?? 0) + 1);
  const middle = Math.floor(out.length / 2), usual = out.length ? (out.length % 2 ? out[middle] : Math.round((out[middle - 1] + out[middle]) / 2)) : 0;
  return <div className="grid gap-3">
    <dl>
      <Fact label="Others found">{data.more ? "More than 100, the last 100 looked at" : rest.length}</Fact>
      {out.length > 0 && <Fact label="Usual amount"><span className="tabular-nums">{show(usual)}</span>, from {show(out[0])} to {show(out.at(-1)!)}</Fact>}
      {places.size > 0 && <Fact label="Categories">{[...places].sort((a, b) => b[1] - a[1]).slice(0, 4).map(([id, n]) => `${categoryLabel(budget.names, id)} (${n})`).join(", ")}</Fact>}
    </dl>
    {rest.length > 0 && <table className="w-full table-fixed"><caption className="sr-only">Last entries of this payee</caption><tbody>{rest.slice(0, LAST).map((e) => <tr key={e.id} className="border-b border-border/50"><td className="w-20 py-1 tabular-nums">{formatTypedDate(e.date, format)}</td><td className="truncate px-2 text-muted-foreground">{e.categoryId ? categoryLabel(budget.names, e.categoryId) : "-"}</td><td className="w-20 text-right tabular-nums">{show(e.amountMinor)}</td></tr>)}</tbody></table>}
    <Button size="sm" variant="outline" className="justify-self-start" onClick={() => actions.showPayee(payeeId)}>Show all in the list</Button>
  </div>;
}

function Rules({ budget, row, onRun }: { budget: Budget; row: LedgerRow; onRun: () => void }) {
  const format = useBudgetDateFormat(), [seed, setSeed] = useState<RuleSeed | null>(null), [open, setOpen] = useState<string | null>(null), { names } = budget, payees = useStagedStore((s) => s.payees), categories = useStagedStore((s) => s.categories), accounts = useStagedStore((s) => s.accounts), categoryGroups = useStagedStore((s) => s.categoryGroups), schedules = useStagedStore((s) => s.schedules);
  const maps = useMemo(() => ({ payees, categories, accounts, categoryGroups, schedules }), [payees, categories, accounts, categoryGroups, schedules]);
  const context = useMemo(() => ({ groupOf: (id: string) => budget.names.categories.get(id)?.groupId, offBudget: new Set(budget.accounts.filter((a) => a.offBudget).map((a) => a.id)) }), [budget]);
  const entry: RuleEntry = { accountId: row.accountId, date: row.date, amount: row.amountMinor, payeeId: row.payeeId, categoryId: row.categoryId, notes: row.notes, importedPayee: row.importedPayee, cleared: row.cleared, reconciled: row.reconciled };
  const rules = inOrder(budget.rules).filter((r) => !isScheduleRule(r)), { after, stuck } = runRules(rules, entry, context), fits = rules.filter((r) => fitsRule(r, entry, context));
  const changes = [after.payeeId !== entry.payeeId && `the payee ${payeeLabel(names, after.payeeId)}`, after.categoryId !== entry.categoryId && `the category ${categoryLabel(names, after.categoryId)}`, (after.notes ?? "") !== (entry.notes ?? "") && `the notes "${after.notes ?? ""}"`, after.date !== entry.date && `the date ${formatTypedDate(after.date, format)}`, after.amount !== entry.amount && `the amount ${show(after.amount)}`, !!after.cleared !== !!entry.cleared && (after.cleared ? "the state cleared" : "the state not cleared")].filter(Boolean);
  return <div className="grid gap-3">
    <p>{stuck ? `Bench cannot say what the rules make of this entry: ${stuck}.` : changes.length ? `Running the rules would give it ${changes.join(" and ")}.` : fits.length ? "The entry is as the rules make it." : "No rule fits this entry."}</p>
    {fits.length > 0 && <section><h3 className="mb-1 font-medium">Rules that fit, in the order they run</h3><ul className="grid gap-1">{fits.map((r) => <li key={r.id}><button type="button" className="w-full rounded-md border border-border px-2 py-1 text-left hover:bg-muted/50" onClick={() => setOpen(r.id)}>{rulePreview(r, maps)}</button></li>)}</ul></section>}
    <div className="flex flex-wrap gap-1.5">
      {changes.length > 0 && !row.parentId && !row.isParent && <Button size="sm" variant="outline" onClick={onRun}>Run the rules on it</Button>}
      <Button size="sm" variant="outline" disabled={!row.payeeId || !row.categoryId} title={!row.payeeId || !row.categoryId ? "It needs a payee and a category" : undefined} onClick={() => setSeed({ conditions: [{ field: "payee", op: "is", value: row.payeeId!, type: "id" }], actions: [{ field: "category", op: "set", value: row.categoryId!, type: "id" }] })}>Make a rule of this</Button>
    </div>
    <p className="text-muted-foreground">A new or changed rule waits in the pending changes until you save it there.</p>
    {(seed || open) && <RuleDrawer open onOpenChange={(o) => { if (!o) { setSeed(null); setOpen(null); } }} ruleId={open} {...(seed ? { seed } : {})} />}
  </div>;
}

function EntryHistory({ budget, id, onUndo }: { budget: string; id: string; onUndo: (record: HistoryRecord) => void }) {
  const { data, error, isPending } = useHistory(budget, id, MAX_HISTORY);
  if (error) return <p role="alert" className="text-destructive">{error.message}</p>;
  return <HistoryList records={data?.history ?? []} onUndo={onUndo} empty={isPending ? "Reading…" : "Nothing was changed from this page yet. What is changed in Actual itself is not listed here."} />;
}
