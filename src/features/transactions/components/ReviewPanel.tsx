"use client";
import { useMemo, useState } from "react";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import { formatAmount } from "@/features/assets-debt/lib/money";
import { addDays } from "@/components/transactions/transactionPickerQuery";
import { useBudgetDateFormat } from "@/hooks/useBudgetDateFormat";
import { formatTypedDate } from "@/lib/dates/typedDate";
import { DETECTOR_LABEL, DETECTORS, type Decision, type Detector, type Finding } from "@/lib/transactions/findings";
import type { LedgerEntry } from "@/lib/transactions/ledger";
import { categoryLabel } from "@/lib/transactions/planEdit";
import { withDates } from "../lib/dates";
import type { Budget } from "../hooks/useLedger";
import { cn } from "@/lib/utils";

export type FindingActions = { show: (ids: string[], title: string) => void; merge: (ids: string[]) => void; link: (ids: [string, string], accountId: string) => void; /* The second is the other side. */ clear: (ids: string[]) => void; split: (e: LedgerEntry) => void };
const LATER_DAYS = 14, MOST_SHOWN = 100;

/** What looks worth a look, each with what it rests on. Nothing here changes an entry by itself, and dismissing is kept in Bench only. */
export function ReviewPanel({ findings, open, decisions, entries, budget, today, more, pending, error, onRetry, onDecide, onReopen, deciding, decideError, actions }: {
  findings: Finding[]; /** Those not decided about. */ open: Finding[]; decisions: readonly Decision[]; entries: ReadonlyMap<string, LedgerEntry>; budget: Budget; today: string; more: boolean; pending: boolean; error: string | null; onRetry: () => void;
  onDecide: (d: Decision) => void; onReopen: (key: string) => void; deciding: boolean; decideError: string | null; actions: FindingActions;
}) {
  const [chosen, setChosen] = useState<Detector | "all" | "away">("all"), format = useBudgetDateFormat(), away = useMemo(() => { const still = new Set(open.map((f) => f.key)); return findings.filter((f) => !still.has(f.key)); }, [findings, open]);
  const list = chosen === "away" ? away : chosen === "all" ? open : open.filter((f) => f.detector === chosen), by = new Map(decisions.map((d) => [d.key, d]));
  if (error) return <div className="p-4 text-xs"><p role="alert" className="text-destructive">{error}</p><Button size="sm" variant="outline" className="mt-2" onClick={onRetry}>Try again</Button></div>;
  if (pending) return <p role="status" className="p-4 text-xs text-muted-foreground">Looking through the entries of the last year…</p>;
  const tab = (id: Detector | "all" | "away", label: string, n: number) => <button key={id} type="button" aria-pressed={chosen === id} onClick={() => setChosen(id)} className={cn("flex w-full items-center justify-between gap-2 rounded-md px-2 py-1.5 text-left hover:bg-muted/60", chosen === id && "bg-muted font-medium")}><span>{label}</span><span className="text-muted-foreground tabular-nums">{n}</span></button>;
  const clearable = chosen === "uncleared" ? list.flatMap((f) => f.entryIds) : [];
  return <div className="flex min-h-0 flex-1 flex-col text-xs md:flex-row">
    <nav aria-label="Kinds of findings" className="shrink-0 space-y-0.5 border-b border-border p-2 md:w-60 md:border-r md:border-b-0">{tab("all", "All", open.length)}{DETECTORS.map((d) => tab(d, DETECTOR_LABEL[d], open.filter((f) => f.detector === d).length))}{tab("away", "Dismissed or put off", away.length)}</nav>
    <div className="min-h-0 flex-1 overflow-y-auto p-4">
      <p className="mb-2 text-muted-foreground">Bench looks through the last year of entries{more ? ", the newest 30,000 of them" : ""}, and future ones. These are signs, not mistakes: look at each before you change it.</p>
      {decideError && <p role="alert" className="mb-2 text-destructive">{decideError}</p>}
      {clearable.length > 1 && <Button size="sm" variant="outline" className="mb-2" onClick={() => actions.clear(clearable)}>Mark all {clearable.length} as cleared</Button>}
      {!list.length ? <p className="py-8 text-center text-muted-foreground">{chosen === "away" ? "Nothing is dismissed or put off." : "Nothing to look at here."}</p> : <ul className="max-w-6xl divide-y divide-border/60">{list.slice(0, MOST_SHOWN).map((f) => {
        const rows = f.entryIds.flatMap((id) => entries.get(id) ?? []), decided = by.get(f.key);
        return <li key={f.key} className="grid gap-1.5 py-2.5">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1"><h3 className="font-medium">{f.title}</h3><span className="text-muted-foreground">{DETECTOR_LABEL[f.detector]}</span>
            <span className="ml-auto flex flex-wrap gap-1.5">
              {chosen === "away" ? <><span className="self-center text-muted-foreground">{decided?.state === "deferred" ? `Until ${formatTypedDate(decided.until, format)}` : "Dismissed"}</span><Button size="xs" variant="outline" disabled={deciding} onClick={() => onReopen(f.key)}>Put back</Button></> : <>
                {f.detector === "duplicate" && <Button size="xs" variant="outline" onClick={() => actions.merge(f.entryIds)}>Merge the two</Button>}
                {f.detector === "transfer" && rows.length === 2 && <Button size="xs" variant="outline" onClick={() => actions.link([rows[0].id, rows[1].id], rows[1].accountId)}>Link as a transfer</Button>}
                {f.detector === "uncleared" && <Button size="xs" variant="outline" onClick={() => actions.clear(f.entryIds)}>Mark as cleared</Button>}
                {f.detector === "split" && rows[0] && <Button size="xs" variant="outline" onClick={() => actions.split(rows[0])}>Correct the split</Button>}
                {f.detector === "schedule" ? <Link href="/schedules" className="inline-flex h-6 items-center rounded-md border border-input px-2 hover:bg-muted">Open Schedules</Link> : <Button size="xs" variant="outline" onClick={() => actions.show(f.entryIds, f.title)}>Show in the list</Button>}
                <Button size="xs" variant="ghost" disabled={deciding} title={`Comes back in ${LATER_DAYS} days`} onClick={() => onDecide({ key: f.key, state: "deferred", fingerprint: f.fingerprint, until: addDays(today, LATER_DAYS) })}>Later</Button>
                <Button size="xs" variant="ghost" disabled={deciding} title="Comes back only when these entries change" onClick={() => onDecide({ key: f.key, state: "dismissed", fingerprint: f.fingerprint, until: null })}>Dismiss</Button>
              </>}
            </span></div>
          <p className="text-muted-foreground">{withDates(f.evidence, format)}</p>
          {rows.length > 1 && <div className="overflow-x-auto"><table className="w-full min-w-[560px] table-fixed"><tbody>{rows.map((r) => <tr key={r.id}><td className="w-24 py-0.5 tabular-nums">{formatTypedDate(r.date, format)}</td><td className="truncate pr-2">{r.accountName}</td><td className="truncate pr-2">{r.payeeName ?? "-"}</td><td className="truncate pr-2 text-muted-foreground">{r.isParent ? `Split into ${r.lines.length}` : r.categoryId ? categoryLabel(budget.names, r.categoryId) : "-"}</td><td className="truncate pr-2 text-muted-foreground" title={r.importedPayee ?? r.notes ?? undefined}>{r.importedPayee ?? r.notes ?? "-"}</td><td className="w-24 text-right tabular-nums">{formatAmount(r.amountMinor, 2)}</td></tr>)}</tbody></table></div>}
        </li>;
      })}</ul>}
      {list.length > MOST_SHOWN && <p className="py-2 text-muted-foreground">The first {MOST_SHOWN} of {list.length.toLocaleString("en-US")} are shown. The others follow as these are dealt with.</p>}
    </div>
  </div>;
}
