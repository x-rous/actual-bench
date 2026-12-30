"use client";
import { useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { CircleAlert, CircleCheck, TriangleAlert } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { shouldTakeRecoveryPoint, takeRecoveryPoint } from "@/features/backups/lib/safetyPoint";
import { useBudgetDateFormat } from "@/hooks/useBudgetDateFormat";
import { isReversible, type ChangeItem, type ItemOutcome } from "@/lib/ai/changes/types";
import type { HistoryRecord } from "@/lib/transactions/views";
import type { ConnectionInstance } from "@/store/connection";
import { withDates } from "../lib/dates";
import { count, type Job, type JobMaker } from "../lib/jobs";
import { entriesOf, writeItems, type WriteResult } from "../lib/write";

/** Leaves lines out. What the first line makes for the others, a payee, goes with the first that stays. */
export function without(items: readonly ChangeItem[], left: ReadonlySet<number>): { at: number; item: ChangeItem }[] {
  const kept = items.map((item, at) => ({ at, item })).filter(({ at }) => !left.has(at)), made = items.flatMap((i, at) => (left.has(at) ? i.steps.filter((s) => s.do === "create") : []));
  return kept.map((k, i) => (i || !made.length ? k : { ...k, item: { ...k.item, steps: [...made, ...k.item.steps] } }));
}
/** What the lines have in common, counted: "Food to Groceries, 12". */
export function grouped(items: readonly ChangeItem[]): { now: string; next: string; n: number }[] {
  const by = new Map<string, { now: string; next: string; n: number }>();
  for (const { now, next } of items) { const key = `${now}\n${next}`, g = by.get(key); if (g) g.n += 1; else by.set(key, { now: now ?? "-", next: next ?? "deleted", n: 1 }); }
  return [...by.values()].sort((a, b) => b.n - a.n);
}

type State = { step: "reading" } | { step: "error"; message: string } | { step: "ready"; job: Job } | { step: "writing"; job: Job; done: number; of: number; stopping: boolean } | { step: "done"; job: Job; tried: { at: number; item: ChangeItem }[]; result: WriteResult };

/** Shows what a change does to each entry before anything is written, writes it, and says what became of every line. */
export function PlanDialog({ connection, make, action, onDone, onClose }: { connection: ConnectionInstance; make: JobMaker; action: string; onDone: (record: HistoryRecord | null, title: string) => void; onClose: () => void }) {
  const client = useQueryClient(), format = useBudgetDateFormat(), day = (text: string) => withDates(text, format), [state, setState] = useState<State>({ step: "reading" }), [left, setLeft] = useState<ReadonlySet<number>>(new Set()), stop = useRef<AbortController | null>(null), maker = useRef(make);
  const read = (only?: ReadonlySet<string>) => maker.current(only).then((job) => { setLeft(new Set()); setState({ step: "ready", job }); }, (error: unknown) => setState({ step: "error", message: error instanceof Error ? error.message : "The entries could not be read." }));
  const again = (only?: ReadonlySet<string>) => { setState({ step: "reading" }); void read(only); };
  // The plan is made once, when the dialog opens: a new one would move what is being read.
  useEffect(() => { let open = true; maker.current().then((job) => { if (open) setState({ step: "ready", job }); }, (error: unknown) => { if (open) setState({ step: "error", message: error instanceof Error ? error.message : "The entries could not be read." }); }); return () => { open = false; }; }, []);
  // A stopped write finishes the line it is at.
  useEffect(() => () => stop.current?.abort(), []);

  const job = "job" in state ? state.job : null, kept = job ? without(job.items, left) : [], final = kept.some(({ item }) => !isReversible({ items: [item] }));
  const write = async (job: Job) => {
    const chosen = without(job.items, left), items = chosen.map((c) => c.item);
    stop.current = new AbortController();
    setState({ step: "writing", job, done: 0, of: items.length, stopping: false });
    const deleted = items.filter((i) => i.steps.some((s) => s.do === "deleteEntry" || s.do === "fromTransfer")).length, merged = items.filter((i) => i.steps.some((s) => s.do === "mergeEntries")).length;
    try {
      if (shouldTakeRecoveryPoint({ itemCount: items.length, deleteCount: deleted, mergeCount: merged })) {
        const point = await takeRecoveryPoint(`Transactions: ${job.title}`, connection);
        if (point.status === "failed") throw new Error(`Nothing was changed, because no recovery point could be taken first: ${point.message}`);
      }
      const result = await writeItems(connection, client, items.length === job.items.length ? job.title : `${job.title}, ${items.length} of them`, items, { signal: stop.current.signal, onProgress: (done) => setState((s) => (s.step === "writing" ? { ...s, done } : s)) });
      if (result.outcome.items.every((i) => i.ok) && !result.outcome.notes.length && (result.record || !result.outcome.wrote)) { onDone(result.record, job.title); onClose(); return; }
      setState({ step: "done", job, tried: chosen, result });
    } catch (error) { setState({ step: "error", message: error instanceof Error ? error.message : "Nothing could be written." }); }
  };
  const busy = state.step === "writing", groups = job ? grouped(kept.map((k) => k.item)) : [];
  return (
    <Dialog open onOpenChange={(open) => { if (!open && !busy) { if (state.step === "done") onDone(state.result.record, state.job.title); onClose(); } }}>
      <DialogContent className="flex max-h-[85vh] flex-col sm:max-w-4xl" showCloseButton={!busy}>
        <DialogHeader>
          <DialogTitle>{job?.title ?? action}</DialogTitle>
          <DialogDescription>{state.step === "done" ? "What became of each entry." : "This is what will change in Actual. Nothing is written yet."}</DialogDescription>
        </DialogHeader>
        <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto text-xs">
          {state.step === "reading" && <p role="status" className="py-6 text-center text-muted-foreground">Reading the entries as they are now…</p>}
          {state.step === "error" && <p role="alert" className="rounded-md border border-destructive/40 bg-destructive/10 p-3 text-destructive">{state.message}</p>}
          {state.step === "writing" && <div role="status" className="grid gap-1.5"><span>{state.stopping ? "Stopping after this entry…" : state.done ? `${state.done} of ${state.of} done` : "Starting…"}</span><progress className="h-1.5 w-full" value={state.done} max={state.of} aria-label="Entries done" /></div>}
          {state.step === "done" && <Outcome tried={state.tried} result={state.result} />}
          {job && state.step !== "done" && <>
            {job.warnings.map((w) => <p key={w} className="flex gap-2 rounded-md border border-border bg-muted/40 p-2"><TriangleAlert className="mt-px size-3.5 shrink-0 text-amber-600" aria-hidden />{w}</p>)}
            {!job.items.length && <p className="py-4 text-center text-muted-foreground">{job.unchanged ? `Nothing to change: ${count(job.unchanged, "entry is", "entries are")} like this already.` : "There is nothing to change."}</p>}
            {groups.length > 0 && groups.length < kept.length && groups.length <= 8 && <ul aria-label="In short" className="grid gap-1 rounded-md border border-border p-2">{groups.map((g) => <li key={`${g.now} ${g.next}`} className="flex gap-2"><span className="w-10 shrink-0 text-right font-medium tabular-nums">{g.n}</span><span className="min-w-0 truncate text-muted-foreground">{g.now}</span><span aria-label="becomes">→</span><span className="min-w-0 truncate">{g.next}</span></li>)}</ul>}
            {job.items.length > 0 && <div className="overflow-x-auto rounded-md border border-border">
              <table className="w-full min-w-[640px] table-fixed"><thead className="text-left text-muted-foreground"><tr className="border-b border-border">
                <th className="w-9 px-2 py-1.5"><Checkbox aria-label="All entries" disabled={busy} checked={!left.size} indeterminate={left.size > 0 && kept.length > 0} onCheckedChange={(on) => setLeft(on ? new Set() : new Set(job.items.map((_, i) => i)))} /></th><th className="px-2 font-medium">Entry</th><th className="px-2 font-medium">Now</th><th className="px-2 font-medium">Will be</th></tr></thead>
                <tbody>{job.items.map((item, i) => <tr key={i} className={left.has(i) ? "border-b border-border/50 text-muted-foreground" : "border-b border-border/50"}>
                  <td className="px-2 py-1"><Checkbox aria-label={`Include ${item.what}`} disabled={busy} checked={!left.has(i)} onCheckedChange={(on) => setLeft((s) => { const next = new Set(s); if (on) next.delete(i); else next.add(i); return next; })} /></td>
                  <td className="truncate px-2" title={day(item.what)}>{day(item.what)}</td><td className="truncate px-2 text-muted-foreground" title={item.now ?? undefined}>{day(item.now ?? "-")}</td><td className="truncate px-2" title={[item.next, item.note].filter(Boolean).join(". ") || undefined}>{day(item.next ?? "Deleted")}</td>
                </tr>)}</tbody></table>
            </div>}
            {job.unchanged > 0 && job.items.length > 0 && <p className="text-muted-foreground">{count(job.unchanged, "entry is", "entries are")} like this already.</p>}
            {job.blocked.length > 0 && <section aria-label="Left out"><h3 className="mb-1 font-medium">{count(job.blocked.length, "entry is", "entries are")} left out</h3><ul className="grid gap-0.5 text-muted-foreground">{job.blocked.map((b, i) => <li key={i} className="truncate" title={`${b.label}. ${b.why}`}>{day(b.label)}: {b.why}</li>)}</ul></section>}
          </>}
        </div>
        <DialogFooter>
          {state.step === "ready" && kept.length > 0 && <span className="mr-auto self-center text-xs text-muted-foreground">{final ? "Some of this cannot be undone from here." : "You can undo this afterwards."}</span>}
          {state.step === "writing" ? <Button variant="outline" disabled={state.stopping} onClick={() => { stop.current?.abort(); setState((s) => (s.step === "writing" ? { ...s, stopping: true } : s)); }}>Stop</Button>
            : state.step === "done" ? <><Retry tried={state.tried} result={state.result} onAgain={again} /><Button onClick={() => { onDone(state.result.record, state.job.title); onClose(); }}>Close</Button></>
              : <><Button variant="outline" onClick={onClose}>{state.step === "ready" && !job?.items.length ? "Close" : "Cancel"}</Button>{state.step === "error" && <Button onClick={() => again()}>Read again</Button>}{state.step === "ready" && state.job.items.length > 0 && <Button disabled={!kept.length} onClick={() => void write(state.job)}>{action === "Merge" ? action : `${action} ${count(kept.length, "entry", "entries")}`}</Button>}</>}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

const failedOf = (tried: readonly { item: ChangeItem }[], items: readonly ItemOutcome[]) => tried.flatMap(({ item }, i) => (items[i]?.ok ? [] : [item]));
/** Only what did not go through is planned again, from what is there now, so nothing is written twice. */
function Retry({ tried, result, onAgain }: { tried: { item: ChangeItem }[]; result: WriteResult; onAgain: (only: ReadonlySet<string>) => void }) {
  const ids = entriesOf(failedOf(tried, result.outcome.items));
  return ids.length ? <Button variant="outline" onClick={() => onAgain(new Set(ids))}>Look at the {ids.length === 1 ? "one" : count(ids.length, "entry", "entries")} left again</Button> : null;
}
function Outcome({ tried, result: { outcome, record } }: { tried: { item: ChangeItem }[]; result: WriteResult }) {
  const format = useBudgetDateFormat(), ok = outcome.items.filter((i) => i.ok).length, rows = tried.map((t, i) => ({ ...t, o: outcome.items[i] })).sort((a, b) => Number(!!a.o?.ok) - Number(!!b.o?.ok));
  return <>
    <p role="status" className="font-medium">{ok} of {tried.length} changed{ok < tried.length ? `, ${tried.length - ok} not` : ""}.</p>
    {outcome.notes.map((n) => <p key={n} className="text-muted-foreground">{n}</p>)}
    {outcome.wrote && !record && <p role="alert" className="text-destructive">The change is in Actual, but Bench could not keep it in its history, so it cannot be undone from here.</p>}
    <ul className="grid gap-1">{rows.map(({ item, o }, i) => <li key={i} className="flex gap-2">{o?.ok ? <CircleCheck className="mt-px size-3.5 shrink-0 text-green-600" aria-label="Changed" /> : <CircleAlert className="mt-px size-3.5 shrink-0 text-destructive" aria-label="Not changed" />}<span className="min-w-0 truncate" title={item.what}>{withDates(item.what, format)}</span>{o && !o.ok && <span className="shrink-0 text-destructive">{o.reason}</span>}</li>)}</ul>
  </>;
}
