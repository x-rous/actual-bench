"use client";
import { useMemo, useState, type ReactNode } from "react";
import Link from "next/link";
import { ArrowRight, ArrowUpRight, BadgeCheck, CalendarX2, Check, ChevronLeft, CircleCheck, CircleCheckBig, CircleDashed, Clock, Copy, Landmark, MoveHorizontal, PencilLine, Split, Tags, TrendingUp, X, type LucideIcon } from "lucide-react";
import { formatAmount } from "@/features/assets-debt/lib/money";
import { addDays } from "@/components/transactions/transactionPickerQuery";
import { useBudgetDateFormat } from "@/hooks/useBudgetDateFormat";
import { formatTypedDate } from "@/lib/dates/typedDate";
import { DETECTOR_LABEL, DETECTORS, type Decision, type Detector, type Finding } from "@/lib/transactions/findings";
import type { LedgerEntry } from "@/lib/transactions/ledger";
import { categoryLabel, payeeLabel } from "@/lib/transactions/planEdit";
import { withDates } from "../lib/dates";
import { count } from "../lib/jobs";
import { splitText, transferLabel, type Budget } from "../hooks/useLedger";
import { cn } from "@/lib/utils";
import { Button } from "./controls";
import { hasPieces, NoteText } from "./Notes";

export type FindingActions = { show: (ids: string[], title: string) => void; merge: (ids: string[]) => void; link: (ids: [string, string], accountId: string) => void; /* The second is the other side. */ clear: (ids: string[]) => void; split: (e: LedgerEntry) => void };
const LATER_DAYS = 14, MOST_SHOWN = 60, /** Of a list, which can hold thousands where nobody ever clears. */ LINES_SHOWN = 50, /** Of one payee, in its card. */ PAIRS_SHOWN = 20, AWAY_SHOWN = 200;
const LOOK: Record<Detector, { icon: LucideIcon; tone: string; /** What the user says by putting it away. */ fine: string }> = {
  duplicate: { icon: Copy, tone: "bg-violet-500/10 text-violet-600 dark:text-violet-400", fine: "Keep both" }, transfer: { icon: MoveHorizontal, tone: "bg-sky-500/10 text-sky-600 dark:text-sky-400", fine: "Not a transfer" },
  uncleared: { icon: CircleDashed, tone: "bg-amber-500/10 text-amber-600 dark:text-amber-400", fine: "Leave it" }, split: { icon: Split, tone: "bg-rose-500/10 text-rose-600 dark:text-rose-400", fine: "Leave it" },
  amount: { icon: TrendingUp, tone: "bg-orange-500/10 text-orange-600 dark:text-orange-400", fine: "Looks right" }, price: { icon: Tags, tone: "bg-teal-500/10 text-teal-600 dark:text-teal-400", fine: "Looks right" }, schedule: { icon: CalendarX2, tone: "bg-indigo-500/10 text-indigo-600 dark:text-indigo-400", fine: "Leave it" },
};
const money = (minor: number) => formatAmount(minor, 2), size = (minor: number) => formatAmount(Math.abs(minor), 2);
const daysIn = (n: number) => `${n} ${n === 1 ? "day" : "days"}`;
const Badge = ({ kind, className = "size-6" }: { kind: Detector; className?: string }) => { const Icon = LOOK[kind].icon; return <span className={cn("inline-flex shrink-0 items-center justify-center rounded-md", LOOK[kind].tone, className)} aria-hidden><Icon className="size-3.5" /></span>; };
/** The kind of one card, where kinds stand side by side. */
const ONE: Record<Detector, string> = { duplicate: "Possible duplicate", transfer: "Unlinked transfer", uncleared: "Not cleared for long", split: "Does not add up", amount: "Unusual amount", price: "Price change", schedule: "Missed schedules" };

/** What looks worth a look, drawn so that it is understood at a glance. Nothing here changes an entry by itself, and putting something away is kept in Bench only. */
export function ReviewPanel({ scoped = false, findings, open, decisions, entries, budget, today, more, most, pending, error, onRetry, onDecide, onReopen, deciding, decideError, actions }: {
  /** Only the findings another page asked for. */ scoped?: boolean; findings: Finding[]; /** Those not decided about. */ open: Finding[]; decisions: readonly Decision[]; entries: ReadonlyMap<string, LedgerEntry>; budget: Budget; today: string; more: boolean; /** So many entries can be changed at once. */ most: number; pending: boolean; error: string | null; onRetry: () => void;
  onDecide: (all: Decision[]) => void; onReopen: (keys: string[]) => void; deciding: boolean; decideError: string | null; actions: FindingActions;
}) {
  const [chosen, setChosen] = useState<Detector | null>(null), [away, setAway] = useState(false), format = useBudgetDateFormat(), day = (date: string | null) => formatTypedDate(date, format);
  const put = useMemo(() => { const still = new Set(open.map((f) => f.key)); return findings.filter((f) => !still.has(f.key)); }, [findings, open]), by = useMemo(() => new Map(DETECTORS.map((d) => [d, open.filter((f) => f.detector === d)])), [open]);
  if (error) return <div className="p-4 text-xs"><p role="alert" className="text-destructive">{error}</p><Button size="sm" variant="outline" className="mt-2" onClick={onRetry}>Try again</Button></div>;
  if (pending) return <div role="status" className="grid gap-3 p-4 text-xs text-muted-foreground"><p>Looking through the entries of the last year…</p><div className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,440px),1fr))] gap-3" aria-hidden>{[0, 1, 2, 3].map((i) => <div key={i} className="h-32 animate-pulse rounded-lg border border-border bg-muted/40 motion-reduce:animate-none" />)}</div></div>;

  const some = DETECTORS.filter((d) => by.get(d)!.length), clean = DETECTORS.filter((d) => !by.get(d)!.length), shown = chosen && by.get(chosen)!.length ? [chosen] : some;
  const rowsOf = (f: Finding) => f.entryIds.flatMap((id) => entries.get(id) ?? []);
  /** A transfer entered twice is decided about in both accounts, so that a change on either side brings it back. */
  const decide = (all: Finding[], state: Decision["state"]) => onDecide(all.flatMap((f) => [f, ...(f.twin ? [f.twin] : [])]).map(({ key, fingerprint }) => ({ key, state, fingerprint, until: state === "deferred" ? addDays(today, LATER_DAYS) : null })));
  const why = (f: Finding) => withDates(f.evidence, format);
  const what = (r: LedgerEntry) => r.isParent ? splitText(budget, r) : r.categoryId ? categoryLabel(budget.names, r.categoryId) : transferLabel(budget, r);

  /** The same for every card: what it is fine with, and two quiet ones. */
  const quiet = (f: Finding) => <>
    <Button size="sm" variant="ghost" disabled={deciding} title="Puts it away. It comes back only when these entries change" onClick={() => decide([f], "dismissed")}><Check aria-hidden />{LOOK[f.detector].fine}</Button>
    <span className="ml-auto flex items-center gap-0.5 text-muted-foreground">
      <Button size="icon-sm" variant="ghost" disabled={deciding} aria-label={`Remind me of ${f.title} later`} title={`Later: comes back in ${LATER_DAYS} days`} onClick={() => decide([f], "deferred")}><Clock aria-hidden /></Button>
      {f.entryIds.length > 0 && <Button size="icon-sm" variant="ghost" aria-label={`Show ${f.title} in the list`} title="Show in the list" onClick={() => actions.show(f.entryIds, f.title)}><ArrowUpRight aria-hidden /></Button>}
    </span></>;
  const card = (key: string, kind: Detector, title: string, under: ReactNode, side: ReactNode, body: ReactNode, explains?: string) => <li key={key} className="flex min-w-0 flex-col gap-3 rounded-lg border border-border bg-card p-3" title={explains}>
    <div className="flex items-start gap-2.5"><Badge kind={kind} className="size-8" /><div className="min-w-0 flex-1"><h3 className="truncate text-[13px] font-medium" title={title}>{title}</h3><p className="truncate text-muted-foreground">{under}</p></div><div className="shrink-0 text-right text-[13px] font-medium tabular-nums">{side}</div></div>{body}</li>;
  /** Only what tells the two apart is worth reading, so what is the same in both is left out. */
  const side = (r: LedgerEntry, other: LedgerEntry | undefined, right: boolean) => { const note = r.notes && r.notes !== other?.notes ? r.notes : null, category = what(r); return <div className={cn("min-w-0 flex-1 space-y-0.5", right && "@sm:text-right")}>
    <p className="font-medium tabular-nums">{day(r.date)}</p>
    <p className={cn("flex items-center gap-1 text-muted-foreground", right && "@sm:justify-end")}>{r.imported ? <><Landmark className="size-3 shrink-0" aria-hidden />From the bank</> : <><PencilLine className="size-3 shrink-0" aria-hidden />Entered</>}{r.cleared && <><span aria-hidden>·</span>{r.reconciled ? "Reconciled" : "Cleared"}</>}</p>
    {category && other && category !== what(other) && <p className="truncate" title={category}>{category}</p>}
    {note && <p className="truncate text-muted-foreground">{hasPieces(note) ? <NoteText notes={note} colors={budget.tagColors} /> : note}</p>}</div>; };
  const gap = (a: string, b: string) => Math.abs(Math.round((Date.parse(b) - Date.parse(a)) / 86_400_000));
  const between = (label: string, icon?: ReactNode) => <div className="flex w-28 min-w-14 items-center gap-1.5 pt-0.5 text-[11px] whitespace-nowrap text-muted-foreground"><span className="h-px flex-1 bg-border" />{icon}{label}<span className="h-px flex-1 bg-border" /></div>;
  const bar = (label: string, minor: number, most: number, tone: string, amount = size(minor)) => <div className="grid grid-cols-[52px_minmax(0,1fr)_auto] items-center gap-2"><span className="text-muted-foreground">{label}</span><span className="h-2 rounded-full bg-muted"><span className={cn("block h-2 min-w-1 rounded-full", tone)} style={{ width: `${Math.min(100, Math.abs(minor) / Math.max(1, Math.abs(most)) * 100)}%` }} /></span><span className="tabular-nums">{amount}</span></div>;
  const buttons = (f: Finding, main?: ReactNode) => <div className="mt-auto flex flex-wrap items-center gap-1.5">{main}{quiet(f)}</div>;

  const pairs = (all: Finding[]) => {
    const [first] = all, rows = rowsOf(first), who = rows[0]?.payeeId ? payeeLabel(budget.names, rows[0].payeeId) : first.title, accounts = [...new Set(all.map((f) => rowsOf(f)[0]?.accountName))];
    return card(first.key, "duplicate", who, <>{all.length > 1 ? `${all.length} possible duplicates` : ONE.duplicate}, {accounts.join(", ")}</>, all.length === 1 ? money(first.amountMinor) : <Button size="sm" variant="outline" disabled={deciding} title="Puts all of these away. Each comes back only when its entries change" onClick={() => decide(all, "dismissed")}>Keep all {all.length * 2}</Button>,
      <ul className="flex flex-1 flex-col divide-y divide-border/60">{all.slice(0, PAIRS_SHOWN).map((f) => { const [a, b] = rowsOf(f); return <li key={f.key} className="flex flex-1 flex-col gap-2 py-2.5 first:pt-0 last:pb-0">
        {all.length > 1 && <p className="text-[13px] font-medium tabular-nums">{money(f.amountMinor)}</p>}
        {a && b && <div className="@container"><div className="flex flex-col gap-2 @sm:flex-row @sm:items-start">{side(a, b, false)}{between(gap(a.date, b.date) ? daysIn(gap(a.date, b.date)) : "same day")}{side(b, a, true)}</div></div>}
        {buttons(f, <Button size="sm" variant="outline" onClick={() => actions.merge(f.entryIds)}>Merge</Button>)}</li>; })}{all.length > PAIRS_SHOWN && <li className="py-2.5 text-muted-foreground">And {(all.length - PAIRS_SHOWN).toLocaleString("en-US")} more, which follow as these are dealt with.</li>}</ul>);
  };
  const one = (f: Finding) => {
    const [r, other] = rowsOf(f), { usual = 0, was = 0, lines = 0 } = f.facts ?? {}, where = r ? <>{ONE[f.detector]}, {r.accountName}, {day(r.date)}</> : null;
    if (f.detector === "transfer" && r && other) return card(f.key, f.detector, ONE.transfer, "The same amount in two accounts", size(f.amountMinor), <>
      <div className="flex items-start gap-2"><div className="min-w-0 flex-1"><p className="truncate font-medium">{r.accountName}</p><p className="truncate text-muted-foreground">{day(r.date)}, {r.payeeName ?? r.importedPayee ?? "no payee"}</p></div><ArrowRight className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden /><div className="min-w-0 flex-1 text-right"><p className="truncate font-medium">{other.accountName}</p><p className="truncate text-muted-foreground">{day(other.date)}, {other.payeeName ?? other.importedPayee ?? "no payee"}</p></div></div>
      {buttons(f, <Button size="sm" variant="outline" onClick={() => actions.link([r.id, other.id], other.accountId)}>Link the two</Button>)}</>, why(f));
    if (f.detector === "amount" && r) return card(f.key, f.detector, f.title, where, money(f.amountMinor), <><div className="grid gap-1.5">{bar("Usually", usual, f.amountMinor, "bg-muted-foreground/40")}{bar("This one", f.amountMinor, f.amountMinor, "bg-orange-500")}</div>{buttons(f)}</>, why(f));
    if (f.detector === "price" && r) { const up = Math.abs(f.amountMinor) > was; return card(f.key, f.detector, f.title, where, <span className="inline-flex rounded-full bg-muted px-2 py-0.5 text-xs">{up ? "+" : "-"}{((Math.abs(Math.abs(f.amountMinor) - was) / Math.max(1, was)) * 100).toFixed(1)}%</span>, <><p className="flex items-center gap-2 text-[13px] tabular-nums"><span className="text-muted-foreground line-through">{size(was)}</span><ArrowRight className="size-3.5 text-muted-foreground" aria-hidden /><span className="font-medium">{size(f.amountMinor)}</span><span className="text-xs text-muted-foreground">{size(Math.abs(f.amountMinor) - was)} {up ? "more" : "less"} each time</span></p>{buttons(f)}</>, why(f)); }
    return r ? card(f.key, f.detector, f.title, where, money(f.amountMinor), <><div className="grid gap-1.5">{bar("Lines", lines, Math.max(Math.abs(lines), Math.abs(f.amountMinor)), "bg-rose-500", money(lines))}{bar("Entry", f.amountMinor, Math.max(Math.abs(lines), Math.abs(f.amountMinor)), "bg-muted-foreground/40", money(f.amountMinor))}</div>{buttons(f, <Button size="sm" variant="outline" onClick={() => actions.split(r)}>Correct the split</Button>)}</>, why(f)) : null;
  };
  /** Things that are gone through as a list, in one card. */
  const lines = (list: Finding[], unit: string) => <ul className="max-h-56 divide-y divide-border/60 overflow-y-auto">{list.slice(0, LINES_SHOWN).map((f) => <li key={f.key} className="flex items-center gap-2 py-1"><span className="w-20 shrink-0 tabular-nums">{day(f.date)}</span><span className="min-w-0 flex-1 truncate" title={f.title}>{f.title}</span><span className="shrink-0 text-muted-foreground">{daysIn(f.facts?.days ?? 0)}{unit}</span>{f.entryIds.length > 0 && <span className="w-20 shrink-0 text-right tabular-nums">{money(f.amountMinor)}</span>}
    <span className="flex shrink-0 items-center text-muted-foreground">{f.entryIds.length > 0 && <><Button size="icon-xs" variant="ghost" aria-label={`Mark ${f.title} as cleared`} title="Mark as cleared" onClick={() => actions.clear(f.entryIds)}><CircleCheck aria-hidden /></Button><Button size="icon-xs" variant="ghost" aria-label={`Show ${f.title} in the list`} title="Show in the list" onClick={() => actions.show(f.entryIds, f.title)}><ArrowUpRight aria-hidden /></Button></>}<Button size="icon-xs" variant="ghost" disabled={deciding} aria-label={`Remind me of ${f.title} later`} title={`Later: comes back in ${LATER_DAYS} days`} onClick={() => decide([f], "deferred")}><Clock aria-hidden /></Button><Button size="icon-xs" variant="ghost" disabled={deciding} aria-label={`Leave ${f.title} as it is`} title="Leave it as it is" onClick={() => decide([f], "dismissed")}><X aria-hidden /></Button></span></li>)}{list.length > LINES_SHOWN && <li className="py-1.5 text-muted-foreground">And {(list.length - LINES_SHOWN).toLocaleString("en-US")} more, which follow as these are dealt with.</li>}</ul>;
  const waiting = (all: Finding[]) => {
    const accounts = new Map<string, Finding[]>();
    for (const f of all) { const list = accounts.get(f.accountIds[0]); if (list) list.push(f); else accounts.set(f.accountIds[0], [f]); }
    return [...accounts].map(([id, list]) => card(`uncleared:${id}`, "uncleared", budget.names.accounts.get(id)?.name ?? entries.get(list[0].entryIds[0])?.accountName ?? "An account", "Not cleared, while later entries are", <Button size="sm" variant="outline" onClick={() => actions.clear(list.slice(0, most).flatMap((f) => f.entryIds))}>{list.length === 1 ? "Mark as cleared" : list.length > most ? `Mark the first ${most} as cleared` : `Mark all ${list.length} as cleared`}</Button>, lines(list, "")));
  };
  const cards = (d: Detector) => {
    const list = by.get(d)!;
    if (!list.length) return [];
    if (d === "uncleared") return waiting(list);
    if (d === "schedule") return [card("schedule", d, ONE.schedule, "They were due, and nothing is linked to them", <Link href="/schedules" className="inline-flex h-7 items-center rounded-md border border-border px-2.5 text-xs font-normal hover:bg-muted">Open Schedules</Link>, lines(list, " late"))];
    if (d !== "duplicate") return list.flatMap((f) => one(f) ?? []);
    // The pairs of one payee stand together.
    const payees = new Map<string, Finding[]>();
    for (const f of list) payees.set(f.title, [...(payees.get(f.title) ?? []), f]);
    return [...payees.values()].map(pairs);
  };

  // Lists are tall, and would stretch the small cards beside them.
  const isList = (d: Detector) => d === "uncleared" || d === "schedule", small = shown.filter((d) => !isList(d)).flatMap(cards), tall = shown.filter(isList).flatMap(cards), grid = "mb-3 grid grid-cols-[repeat(auto-fill,minmax(min(100%,440px),1fr))] gap-3";
  const failed = decideError && <p role="alert" className="mb-3 text-destructive">{decideError}</p>;
  if (away) return <div className="min-h-0 flex-1 overflow-y-auto p-4 text-xs"><div className="mb-3 flex items-center gap-2"><Button size="sm" variant="outline" onClick={() => setAway(false)}><ChevronLeft aria-hidden />Back to what is open</Button><h2 className="font-medium">{count(put.length, "thing", "things")} put away</h2></div>
    {failed}
    {!put.length ? <p className="py-8 text-center text-muted-foreground">Nothing is put away.</p> : <ul className="max-w-4xl divide-y divide-border/60">{put.slice(0, AWAY_SHOWN).map((f) => { const kept = decisions.filter((d) => d.key === f.key || d.key === f.twin?.key), until = kept.find((d) => d.state === "deferred")?.until; return <li key={f.key} className="flex items-center gap-3 py-1.5" title={why(f)}><Badge kind={f.detector} /><span className="min-w-0 flex-1 truncate"><span className="font-medium">{f.title}</span> <span className="text-muted-foreground">{DETECTOR_LABEL[f.detector]}, {day(f.date)}</span></span>{f.amountMinor !== 0 && <span className="shrink-0 tabular-nums">{money(f.amountMinor)}</span>}<span className="w-32 shrink-0 text-right text-muted-foreground">{until ? `Until ${day(until)}` : LOOK[f.detector].fine}</span><Button size="xs" variant="outline" disabled={deciding} onClick={() => onReopen(kept.map((d) => d.key))}>Put back</Button></li>; })}</ul>}{put.length > AWAY_SHOWN && <p className="mt-2 text-muted-foreground">The first {AWAY_SHOWN} are shown.</p>}
  </div>;
  return <div className="min-h-0 flex-1 overflow-y-auto p-4 text-xs">
    <div className="mb-4 flex flex-wrap items-center gap-2">
      {some.map((d) => <button key={d} type="button" aria-pressed={chosen === d} title={chosen === d ? "Show all kinds" : `Only ${DETECTOR_LABEL[d].toLocaleLowerCase()}`} onClick={() => setChosen(chosen === d ? null : d)} className={cn("flex items-center gap-2.5 rounded-lg border px-3 py-2 text-left hover:bg-muted/50", chosen === d ? "border-foreground/40 bg-accent/40" : "border-border bg-card")}><Badge kind={d} className="size-7" /><span><span className="block text-base leading-5 font-semibold tabular-nums">{by.get(d)!.length}</span><span className="block text-muted-foreground">{DETECTOR_LABEL[d]}</span></span></button>)}
      {!scoped && some.length > 0 && clean.length > 0 && <span className="inline-flex items-center gap-1.5 px-2 text-muted-foreground" title={clean.map((d) => DETECTOR_LABEL[d]).join(", ")}><CircleCheckBig className="size-4 text-emerald-600 dark:text-emerald-400" aria-hidden />{count(clean.length, "check", "checks")} found nothing</span>}
      {put.length > 0 && <Button size="sm" variant="ghost" className="ml-auto text-muted-foreground" onClick={() => setAway(true)}>{put.length} put away</Button>}
    </div>
    {failed}
    {!some.length ? <div className="grid justify-items-center gap-2 py-20 text-center"><BadgeCheck className="size-10 text-emerald-600 dark:text-emerald-400" strokeWidth={1.5} aria-hidden /><p className="text-sm font-medium">{scoped ? "These are dealt with" : "Nothing to look at"}</p><p className="text-muted-foreground">{scoped ? "None of the entries you came for needs a look any more." : <>All {DETECTORS.length} checks of the last year of entries are fine{put.length ? ", or put away" : ""}.</>}</p></div>
      : <>{small.length > 0 && <ul className={grid}>{small.slice(0, MOST_SHOWN)}</ul>}{small.length > MOST_SHOWN && <p className="mb-3 text-muted-foreground">The first {MOST_SHOWN} of {small.length.toLocaleString("en-US")} cards are shown. The others follow as these are dealt with.</p>}{tall.length > 0 && <ul className={cn(grid, "items-start")}>{tall}</ul>}</>}
    <p className="text-muted-foreground">From the last year of entries{more ? ", the newest 30,000 of them" : ""}, and future ones. These are signs, not mistakes, and nothing changes until you say so.</p>
  </div>;
}
