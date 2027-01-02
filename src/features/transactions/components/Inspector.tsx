"use client";
import { useDeferredValue, useMemo, useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { ArrowLeftRight, Copy, Split, Trash2, Unlink, X } from "lucide-react";
import Link from "next/link";
import { AccountPicker } from "@/components/ui/entity-picker";
import { emptyFilterState } from "@/components/transactions/transactionPickerQuery";
import { RuleDrawer, type RuleSeed } from "@/features/rules/components/RuleDrawer";
import { formatAmount } from "@/features/assets-debt/lib/money";
import { useBudgetDateFormat } from "@/hooks/useBudgetDateFormat";
import { formatTypedDate } from "@/lib/dates/typedDate";
import { rulePreview } from "@/features/rules/utils/rulePreview";
import { fitsRule, inOrder, isScheduleRule, runRules, type RuleEntry } from "@/lib/rules/runRules";
import { fetchLedger, ledgerConstraints, type LedgerEntry, type LedgerRow } from "@/lib/transactions/ledger";
import { categoryLabel, payeeLabel, takesCategory } from "@/lib/transactions/planEdit";
import type { ConnectionInstance } from "@/store/connection";
import { ClearedStatus } from "@/components/ui/cleared-status";
import { cn } from "@/lib/utils";
import { useStagedStore } from "@/store/staged";
import { transferLabel, useSettled, type Budget } from "../hooks/useLedger";
import { otherSides } from "../lib/jobs";
import { payeeHint } from "../lib/rows";
import { emptyFilter } from "../lib/startingViews";
import { ledgerKey } from "../lib/write";
import { Button } from "./controls";
import { hasPieces, NoteText } from "./Notes";

export type EntryActions = { duplicate: (e: LedgerEntry) => void; split: (e: LedgerEntry) => void; categorize: (row: LedgerRow, categoryId: string) => void; remove: (ids: string[]) => void; transfer: (ids: string[], accountId: string) => void; unlink: (id: string) => void; rules: (ids: string[]) => void; showPayee: (payeeId: string, accountId?: string) => void; show: (ids: string[], title: string) => void };
const show = (minor: number) => formatAmount(minor, 2);
const Fact = ({ label, children }: { label: string; children: ReactNode }) => <div className="grid grid-cols-[88px_minmax(0,1fr)] gap-2 py-1"><dt className="text-muted-foreground">{label}</dt><dd className="min-w-0 break-words">{children}</dd></div>;

/** A long text on one line, all of it on hover. */
const OneLine = ({ title, children }: { title: string; children: ReactNode }) => <span className="block truncate" title={title}>{children}</span>;
const Section = ({ title, action, children }: { title: string; action?: ReactNode; children: ReactNode }) => <section className="border-t border-border px-3 py-2.5"><div className="mb-1.5 flex min-h-5 items-center justify-between gap-2"><h3 className="font-medium">{title}</h3>{action}</div>{children}</section>;
/** As high as the header of the list beside it, so that the two make one line. */
export const PanelHead = ({ onClose }: { onClose?: () => void }) => <div className="flex h-8 shrink-0 items-center justify-between border-b border-border pr-1 pl-3 font-medium text-muted-foreground"><span>Details</span>{onClose && <Button size="icon-xs" variant="ghost" aria-label="Hide the details" title="Hide the details (Shift+Enter)" onClick={onClose}><X aria-hidden /></Button>}</div>;

/** Everything about one entry in one view, and what can be done with it. Editing itself happens in the list. */
export function Inspector({ connection, budget, row, entry, actions, onClose }: { connection: ConnectionInstance; budget: Budget; row: LedgerRow; entry: LedgerEntry; actions: EntryActions; onClose?: () => void }) {
  const names = budget.names, format = useBudgetDateFormat(), [askingFor, setAskingFor] = useState<string | null>(null), asking = askingFor === row.id, account = names.accounts.get(row.accountId), closed = !!account?.closed;
  const others = useQuery({ queryKey: ledgerKey(connection, "otherSide", row.id, row.transferId), queryFn: () => otherSides(connection, [row]).then((m) => m.get(row.id) ?? null), enabled: !!row.transferId, gcTime: 60_000 });
  const other = others.data, none = takesCategory(names, row), group = row.categoryId ? budget.groupNames.get(names.categories.get(row.categoryId)?.groupId ?? "") : null, payee = payeeLabel(names, row.payeeId);
  // A loan payment is often a split with the principal in one line, so the lines say what the whole is.
  const paid = [row, ...(row.isParent ? entry.lines : [])].flatMap((r) => { const label = transferLabel(budget, r), to = r.payeeId ? names.payees.get(r.payeeId)?.transferAccountId : null, sides = [budget.classes.get(r.accountId), to && budget.classes.get(to)]; return label ? [{ label, link: sides.includes("loan") ? { href: "/loans", text: "Open Loans" } : sides.includes("credit-card") ? { href: "/credit-cards", text: "Open Credit Cards" } : null }] : []; })[0];
  // The two sections below follow after the list has moved, so that they never hold it up.
  const later = useDeferredValue(row);
  const why = closed ? `${row.accountName} is closed.` : row.reconciled ? "It is reconciled." : null;
  return <aside aria-label="Details of the entry" className="flex h-full min-h-0 flex-col text-xs">
    <PanelHead onClose={onClose} />
    <div className="min-h-0 flex-1 overflow-y-auto text-[11px] [&_[data-slot=button]]:text-[11px]">
      <div className="px-3 pt-2.5 pb-3">
        <div className="flex items-baseline gap-3 text-[13px] font-semibold"><h2 className="min-w-0 flex-1 truncate" title={payeeHint(payee, row)}>{payee}</h2><span className="shrink-0 tabular-nums">{show(row.amountMinor)}</span></div>
        <p className="mt-0.5 truncate text-muted-foreground">{formatTypedDate(row.date, format)}, {row.accountName}{account?.offBudget ? " (off budget)" : ""}{closed ? " (closed)" : ""}{row.parentId ? ", line of a split" : ""}</p>
        <div className="mt-2.5 flex items-center gap-1">
          <Button size="sm" variant="outline" onClick={() => actions.duplicate(entry)}><Copy aria-hidden />Duplicate</Button>
          {!entry.transferId && <Button size="sm" variant="outline" disabled={!!why} title={why ?? undefined} onClick={() => actions.split(entry)}><Split aria-hidden />{entry.isParent ? "Change the split" : "Split"}</Button>}
          {!row.transferId && !entry.isParent && <Button size="sm" variant="outline" disabled={!!why} title={why ?? undefined} aria-expanded={asking} onClick={() => setAskingFor(asking ? null : row.id)}><ArrowLeftRight aria-hidden />Make a transfer</Button>}
          {row.transferId && !row.parentId && <Button size="sm" variant="outline" disabled={!!why || !other} title={why ?? undefined} onClick={() => actions.unlink(row.id)}><Unlink aria-hidden />Undo the transfer</Button>}
          <Button size="icon-sm" variant="outline" className="ml-auto text-destructive" disabled={!!why} aria-label="Delete" title={why ?? "Delete"} onClick={() => actions.remove([entry.id])}><Trash2 aria-hidden /></Button>
        </div>
        {asking && <div className="mt-2"><AccountPicker ariaLabel="The other account of the transfer" autoFocus accounts={budget.accounts} exclude={[row.accountId]} closed="exclude" value="" placeholder="The other account…" onChange={(id) => { setAskingFor(null); if (id) actions.transfer([entry.id], id); }} /></div>}
        {why && <p className="mt-2 text-muted-foreground">{why} It can only be looked at and copied, and its category and notes {closed ? "stay" : "can change"}.</p>}
      </div>
      <dl className="border-t border-border px-3 py-2">
        {!(paid && none && !row.isParent) && <Fact label="Category">{row.isParent ? `Split into ${entry.lines.length}` : row.categoryId ? <OneLine title={`${categoryLabel(names, row.categoryId)}${group ? ` in ${group}` : ""}`}>{categoryLabel(names, row.categoryId)}{group && <span className="text-muted-foreground"> in {group}</span>}</OneLine> : none ?? <span className="italic">Uncategorized</span>}</Fact>}
        {paid && <Fact label="Kind">{paid.label}{paid.link && <> <Link href={paid.link.href} className="ml-1 underline underline-offset-2">{paid.link.text}</Link></>}</Fact>}
        <Fact label="Notes">{hasPieces(row.notes) ? <NoteText notes={row.notes} colors={budget.tagColors} className="break-words" /> : row.notes ?? "-"}</Fact>
        <Fact label="State"><span className="flex items-center gap-1.5"><span className="inline-flex w-4 justify-center" aria-hidden><ClearedStatus cleared={row.cleared} reconciled={row.reconciled} /></span>{row.reconciled ? "Reconciled: the date, amount and state stay" : row.cleared ? "Cleared" : "Not cleared"}</span></Fact>
        {row.scheduleId && <Fact label="Schedule"><Link href="/schedules" className="underline underline-offset-2">{budget.schedules.find((s) => s.id === row.scheduleId)?.name || "A schedule without a name"}</Link></Fact>}
        {row.transferId && <Fact label="Other side">{others.isPending ? "Reading…" : others.isError ? <span className="text-destructive">It could not be read.</span> : other ? <button type="button" className="text-left underline underline-offset-2" onClick={() => actions.show([row.id, other.id], "Both sides of a transfer")}>{show(other.amountMinor)} in {other.accountName} on {formatTypedDate(other.date, format)}, {other.reconciled ? "reconciled" : other.cleared ? "cleared" : "not cleared"}</button> : <span className="text-destructive">Missing. Check this transfer in Actual.</span>}</Fact>}
      </dl>
      {entry.isParent && <Section title="Lines of the split"><ul className="divide-y divide-border/50 rounded-md border border-border">{entry.lines.map((l) => <li key={l.id} className={cn("flex gap-2 px-2 py-1", l.id === row.id && "bg-muted/60")}><span className="min-w-0 flex-1 truncate" title={l.notes ?? undefined}>{l.transferId ? <>{payeeLabel(names, l.payeeId)}{transferLabel(budget, l) && <span className="text-muted-foreground"> {transferLabel(budget, l)}</span>}</> : categoryLabel(names, l.categoryId)}{l.notes ? <span className="text-muted-foreground"> {l.notes}</span> : null}</span><span className="tabular-nums">{show(l.amountMinor)}</span></li>)}</ul></Section>}
      {later.payeeId && <Payments connection={connection} budget={budget} row={later} payeeId={later.payeeId} actions={actions} closed={!!names.accounts.get(later.accountId)?.closed} />}
      <Rules key={later.id} budget={budget} row={later} onRun={() => actions.rules([later.id])} />
    </div>
  </aside>;
}

const LAST = 5, BARS = 12, /** How sure the entries before have to be about a category before it is offered. */ MOSTLY = 0.6;
/** The other entries of this payee, of a split only the lines that are this payee's: what it usually takes, and where it went. */
function Payments({ connection, budget, row, payeeId, actions, closed }: { connection: ConnectionInstance; budget: Budget; row: LedgerRow; payeeId: string; actions: EntryActions; closed: boolean }) {
  // Moving through the list with the arrow keys reads nothing until it stops.
  const format = useBudgetDateFormat(), settled = useSettled(row.id), { names } = budget;
  // The payee of a transfer is only the other account, which many accounts share: what is alike is between the same two.
  const within = row.transferId ? row.accountId : undefined;
  const { data, error } = useQuery({ queryKey: ledgerKey(connection, "payee", payeeId, within), enabled: settled === row.id, gcTime: 60_000, queryFn: () => { const filter = emptyFilter({ closed: true, base: emptyFilterState({ payees: { ids: [payeeId], not: false, none: false }, ...(within ? { accounts: { ids: [within], not: false } } : {}) }) }); return fetchLedger(connection, filter.base, ledgerConstraints(filter), { key: "date", direction: "desc" }, 100); } });
  const title = row.transferId ? "Between these two accounts" : "This payee";
  if (error) return <Section title={title}><p role="alert" className="text-destructive">{error.message}</p></Section>;
  // As high as it mostly becomes, so that what is below stays where it is.
  if (!data) return <Section title={title}><p role="status" className="min-h-44 text-muted-foreground">Reading…</p></Section>;
  const all = data.entries, rest = all.filter((e) => e.id !== row.id && e.id !== row.parentId).flatMap((e): LedgerRow[] => (e.isParent ? e.lines.filter((l) => l.matched) : [e]))
    // Only what is alike says what is usual: whole payments with whole payments of any category, as the list below shows them, a line with the same kind of line, in the same account and direction.
    , like = (row.parentId ? rest.filter((e) => e.parentId && e.categoryId === row.categoryId && !e.transferId === !row.transferId) : all.filter((e): boolean => e.id !== row.id && e.payeeId === payeeId)).filter((e) => e.accountId === row.accountId && e.amountMinor < 0 === row.amountMinor < 0)
    , out = like.map((e) => Math.abs(e.amountMinor)).sort((a, b) => a - b), listed: LedgerRow[] = row.parentId ? rest : all.filter((e) => e.id !== row.id);
  if (!listed.length) return <Section title={title}><p className="text-muted-foreground">{row.transferId ? "This is the only one." : "This is its only entry."}</p></Section>;
  const places = new Map<string, number>(); for (const l of rest) if (l.categoryId) places.set(l.categoryId, (places.get(l.categoryId) ?? 0) + 1);
  const middle = Math.floor(out.length / 2), usual = out.length ? (out.length % 2 ? out[middle] : Math.round((out[middle - 1] + out[middle]) / 2)) : 0;
  const where = [...places].sort((a, b) => b[1] - a[1]), counted = where.reduce((n, [, m]) => n + m, 0), [best, times] = where[0] ?? [null, 0], known = best ? names.categories.get(best) : null;
  const offer = known && !known.hidden && !row.categoryId && !closed && !takesCategory(names, row) && times / counted >= MOSTLY ? known : null;
  const bars = [...like.slice(0, BARS - 1), row].sort((a, b) => a.date.localeCompare(b.date)), high = Math.max(1, ...bars.map((e) => Math.abs(e.amountMinor)));
  return <Section title={title} action={<button type="button" className="text-muted-foreground underline underline-offset-2 hover:text-foreground" onClick={() => actions.showPayee(payeeId, within)}>{data.more ? "Show all, more than 100" : `Show all ${all.length}`}</button>}>
    {offer && <div className="mb-2.5 flex items-center gap-2 rounded-md border border-border bg-muted/30 py-1.5 pr-1.5 pl-2"><span className="min-w-0 flex-1">{counted === 1 ? "The other entry is" : times === counted ? `All ${times} others are` : `${times} of ${counted} others are`} in <span className="font-medium">{offer.name}</span>.</span><Button size="sm" variant="outline" onClick={() => actions.categorize(row, offer.id)}>Use it</Button></div>}
    {out.length > 0 && <p>Usually <span className="font-medium tabular-nums">{show(usual)}</span>{out[0] === out.at(-1) ? (out.length > 1 && ", always the same") : <span className="text-muted-foreground tabular-nums">, from {show(out[0])} to {show(out.at(-1)!)}</span>}</p>}
    {bars.length > 2 && <div role="img" aria-label={`The last ${bars.length} amounts, this one marked`} className="mt-1.5 flex h-9 items-end gap-0.5">{bars.map((e) => <span key={e.id} title={`${formatTypedDate(e.date, format)}: ${show(e.amountMinor)}`} style={{ height: `${Math.max(6, (Math.abs(e.amountMinor) / high) * 100)}%` }} className={cn("max-w-6 flex-1 rounded-t-sm", e.id === row.id ? "bg-primary" : "bg-muted-foreground/25")} />)}</div>}
    <table className="mt-2 w-full table-fixed"><caption className="sr-only">Last entries of this payee</caption><colgroup><col className="w-20" /><col /><col className="w-24" /></colgroup><tbody>{listed.slice(0, LAST).map((e) => { const to = e.isParent && "lines" in e ? [...new Set((e as LedgerEntry).lines.map((l) => transferLabel(budget, l) ?? categoryLabel(names, l.categoryId)))].join(", ") : e.categoryId ? categoryLabel(names, e.categoryId) : transferLabel(budget, e) ?? "-"; return <tr key={e.id} className="border-t border-border/50"><td className="py-1 tabular-nums">{formatTypedDate(e.date, format)}</td><td className="truncate px-2 text-muted-foreground" title={to}>{to}</td><td className="text-right tabular-nums">{show(e.amountMinor)}</td></tr>; })}</tbody></table>
  </Section>;
}

function Rules({ budget, row, onRun }: { budget: Budget; row: LedgerRow; onRun: () => void }) {
  const format = useBudgetDateFormat(), [seed, setSeed] = useState<RuleSeed | null>(null), [open, setOpen] = useState<string | null>(null), { names } = budget, payees = useStagedStore((s) => s.payees), categories = useStagedStore((s) => s.categories), accounts = useStagedStore((s) => s.accounts), categoryGroups = useStagedStore((s) => s.categoryGroups), accountGroups = useStagedStore((s) => s.accountGroups), schedules = useStagedStore((s) => s.schedules);
  const maps = useMemo(() => ({ payees, categories, accounts, categoryGroups, accountGroups, schedules }), [payees, categories, accounts, categoryGroups, accountGroups, schedules]);
  const context = useMemo(() => ({ groupOf: (id: string) => budget.names.categories.get(id)?.groupId, accountGroupOf: (id: string) => { const account = budget.accounts.find((a) => a.id === id); return account && (account.groupId ?? null); }, offBudget: new Set(budget.accounts.filter((a) => a.offBudget).map((a) => a.id)) }), [budget]);
  const entry: RuleEntry = { accountId: row.accountId, date: row.date, amount: row.amountMinor, payeeId: row.payeeId, categoryId: row.categoryId, notes: row.notes, importedPayee: row.importedPayee, cleared: row.cleared, reconciled: row.reconciled };
  const rules = inOrder(budget.rules).filter((r) => !isScheduleRule(r)), { after, stuck } = runRules(rules, entry, context), fits = rules.filter((r) => fitsRule(r, entry, context));
  const changes = [after.payeeId !== entry.payeeId && `the payee ${payeeLabel(names, after.payeeId)}`, after.categoryId !== entry.categoryId && `the category ${categoryLabel(names, after.categoryId)}`, (after.notes ?? "") !== (entry.notes ?? "") && `the notes "${after.notes ?? ""}"`, after.date !== entry.date && `the date ${formatTypedDate(after.date, format)}`, after.amount !== entry.amount && `the amount ${show(after.amount)}`, !!after.cleared !== !!entry.cleared && (after.cleared ? "the state cleared" : "the state not cleared")].filter(Boolean);
  // How it stands is said beside the title. A sentence comes only when there is something to say.
  const stands = !fits.length ? "None fits this entry" : `${fits.length} ${fits.length === 1 ? "fits" : "fit"}${stuck || changes.length ? "" : ", nothing to change"}`;
  return <Section title="Rules" action={<span className="text-muted-foreground" title={fits.length > 1 ? "In the order they run" : undefined}>{stands}</span>}><div className="grid gap-2">
    {(stuck || changes.length > 0) && <p>{stuck ? `Bench cannot say what the rules make of this entry: ${stuck}.` : `Running the rules would give it ${changes.join(" and ")}.`}</p>}
    {fits.length > 0 && <ul aria-label="Rules that fit, in the order they run" className="grid gap-1">{fits.map((r) => { const text = rulePreview(r, maps); return <li key={r.id}><button type="button" className="w-full rounded-md border border-border px-2 py-1 text-left hover:bg-muted/50" title={text} onClick={() => setOpen(r.id)}><span className="line-clamp-2 break-words">{text}</span></button></li>; })}</ul>}
    <div className="flex flex-wrap gap-1.5">
      {changes.length > 0 && !row.parentId && !row.isParent && <Button size="sm" variant="outline" onClick={onRun}>Run the rules on it</Button>}
      <Button size="sm" variant="outline" disabled={!row.payeeId || !row.categoryId} title={!row.payeeId || !row.categoryId ? "It needs a payee and a category" : undefined} onClick={() => setSeed({ conditions: [{ field: "payee", op: "is", value: row.payeeId!, type: "id" }], actions: [{ field: "category", op: "set", value: row.categoryId!, type: "id" }] })}>Make a rule of this</Button>
    </div>
    {row.payeeId && row.categoryId && <p className="text-muted-foreground">A new or changed rule waits in the pending changes until you save it there.</p>}
    {(seed || open) && <RuleDrawer open onOpenChange={(o) => { if (!o) { setSeed(null); setOpen(null); } }} ruleId={open} {...(seed ? { seed } : {})} />}
  </div></Section>;
}
