"use client";

import { useState } from "react";
import Link from "next/link";
import { useMutation, useMutationState, useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, ArrowRight, Check, ListChecks, Loader2, Undo2, X } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import { plural } from "@/lib/ai/changes/directory";
import { canUndo, isReversible, type ChangeRecord, type ChangeState } from "@/lib/ai/changes/types";
import { readableDates } from "@/lib/ai/tools/readable";
import { entryLineOf, type EntryPick } from "@/lib/ai/changes/entries";
import { cn } from "@/lib/utils";
import type { ConnectionInstance } from "@/store/connection";
import { aiApi, changeKey, changesKey, waitingKey } from "../api";
import { changeFigures } from "../lib/changeFigures";
import { CHANGES_HREF } from "../store";
import { carryOut, NoRecoveryPoint, NotRecorded } from "../lib/changes";
import { linePick, useEntryNames, type Picked } from "../lib/entryLines";
import { DashboardPreview } from "./DashboardPreview";
import { EntryTable } from "./EntryTable";

/** A figure or a word with its dates made readable. A text of several lines, such as a skill, stays as it will be kept. */
const said = (value: string) => (value.includes("\n") ? value : readableDates(value));

export const STATE_LABELS: Record<ChangeState, string> = { waiting: "Pending review", applying: "Being applied", applied: "Applied", partly: "Partly applied", failed: "Not applied", declined: "Declined", replaced: "Replaced", undoing: "Being undone", undone: "Undone" };
const TONES: Partial<Record<ChangeState, "status-active" | "status-warning" | "status-error">> = { waiting: "status-warning", applied: "status-active", partly: "status-warning", failed: "status-error", applying: "status-warning", undoing: "status-warning" };
export const StateBadge = ({ state }: { state: ChangeState }) => <Badge variant={TONES[state] ?? "outline"} className="h-5 shrink-0 px-1.5 text-[10px]">{STATE_LABELS[state]}</Badge>;
export const changeTime = (iso: string) => new Date(iso).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
/** For a list: the year only where it is another one. */
export const shortTime = (iso: string) => { const at = new Date(iso), old = at.getFullYear() !== new Date().getFullYear(); return at.toLocaleString(undefined, { month: "short", day: "numeric", ...(old ? { year: "numeric" } : { hour: "numeric", minute: "2-digit" }) }); };

const Note = ({ children }: { children: React.ReactNode }) => <p className="flex items-start gap-1.5"><AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-600 dark:text-amber-400" aria-hidden /><span className="min-w-0">{children}</span></p>;

const NONE_LEFT: ReadonlySet<number> = new Set(), NOTHING_PICKED: ReadonlyMap<number, Picked> = new Map();
const CARRY_OUT = ["ai-assistant", "carry-out"];
/** What came of a change is only known on this page until it is recorded, so nothing may lead away from it before that. */
export const useUnrecorded = () => useMutationState({ filters: { mutationKey: CARRY_OUT }, select: ({ state }) => state.status === "pending" || state.error instanceof NotRecorded }).some(Boolean);

/** A change that was prepared: every line of it before and after, and the buttons that decide. Nothing is written until Apply is pressed. */
export function ChangeDetails({ record, connection, tall, link }: { record: ChangeRecord; connection: ConnectionInstance; /** On its own page: as tall as there is room for, with the buttons always in sight. */ tall?: boolean; /** Where else it can be seen, at the end of the last row. */ link?: React.ReactNode }) {
  const queryClient = useQueryClient(), budget = connection.budgetSyncId;
  const [progress, setProgress] = useState<string | null>(null);
  const { plan, outcome, state } = record, waiting = state === "waiting";
  // Lines about one transaction each have a table of their own, with every value in its column.
  const lines = plan.items.map(entryLineOf), others = plan.items.flatMap((item, at) => (lines[at] ? [] : [{ item, at }])), isEntries = others.length < plan.items.length || !!plan.left;
  const known = useEntryNames(connection, isEntries, [...plan.items, ...(plan.left?.items.map((l) => l.item) ?? [])]);
  const table = isEntries && !known.failed, names = known.names;
  const [out, setLeft] = useState<ReadonlySet<number>>(new Set()), [pickedNow, setPicked] = useState<ReadonlyMap<number, Picked>>(new Map());
  // Once it is taken up, the change itself holds only what was chosen.
  const left = waiting ? out : NONE_LEFT, picked = waiting ? pickedNow : NOTHING_PICKED;
  const picks = names ? [...picked].flatMap(([at, set]): EntryPick[] => (left.has(at) ? [] : [linePick(plan.items[at], at, set, names)])) : [];
  const choice = left.size || picks.length ? { ...(left.size ? { left: [...left] } : {}), ...(picks.length ? { picks } : {}) } : undefined;
  const taken = plan.items.length - left.size, shown = waiting && left.size ? plan.items.filter((_, at) => !left.has(at)) : plan.items;
  const [recoveryPoint, setRecoveryPoint] = useState<string | null>(null);
  const run = useMutation({
    mutationKey: CARRY_OUT, gcTime: 0, // Forgotten as soon as its card has moved on, so an old failure holds nothing back.
    mutationFn: async ({ action, anyway, again }: { action: "apply" | "undo"; anyway?: boolean; /** Only records what came of it. */ again?: NotRecorded }) => again ? { change: await again.again().catch(() => { throw again; }), recoveryPoint } : carryOut(connection, queryClient, record, action, { withoutRecoveryPoint: anyway, ...(action === "apply" && choice ? { choice } : {}), onProgress: (done, of) => setProgress(of > 1 ? `${done} of ${of}` : null) }),
    onSuccess: (done) => setRecoveryPoint(done.recoveryPoint),
    onSettled: () => setProgress(null),
    // Somebody else may have decided it meanwhile: show where it stands now.
    onError: () => void queryClient.invalidateQueries({ queryKey: changeKey(budget, record.id) }),
  });
  const decline = useMutation({
    mutationFn: () => aiApi.decideChange(budget, record.id, "decline"),
    onSuccess: (data) => queryClient.setQueryData(changeKey(budget, record.id), data),
    onSettled: () => { void queryClient.invalidateQueries({ queryKey: changesKey(budget) }); void queryClient.invalidateQueries({ queryKey: waitingKey(budget) }); },
  });
  const busy = run.isPending || decline.isPending;
  const working = run.isPending ? (run.variables.action === "apply" ? "Applying" : "Undoing") : null;
  const stuck = !busy && (state === "applying" || state === "undoing"), error = run.error ?? decline.error;
  const failed = outcome?.items.filter((i) => !i.ok).length ?? 0, decided = !!outcome && state !== "undone";
  const open = state === "waiting" || state === "applying" || state === "declined" || state === "replaced";
  const { differences, total } = changeFigures(shown), right = differences ? "text-right tabular-nums" : "";
  // Counted in lines, as they are shown. When only some can be taken back there is no saying how many.
  const done = plan.items.length - failed, undoes = done > 1 && isReversible(plan) && (outcome?.undo.length ?? 0) >= done ? `Undo ${done} changes` : "Undo";

  const doing = shown.map((i) => entryLineOf(i)?.kind), count = (kind: string) => doing.filter((k) => k === kind).length, onlyDeletes = count("delete") === shown.length && shown.length > 0;
  const mixed = [["add", count("add")], ["edit", count("edit")], ["delete", count("delete")]].filter(([, n]) => n);
  const applies = !taken ? "Nothing is ticked" : onlyDeletes ? `Delete ${plural(taken, "transaction")}` : !doing.includes(undefined) && mixed.length > 1 ? `Apply: ${mixed.map(([kind, n]) => `${kind} ${n}`).join(", ")}` : left.size ? `Apply ${taken} of ${plural(plan.items.length, "change")}` : `Apply ${plural(taken, "change")}`;

  const away = useUnrecorded() ? null : link;

  return (
    <section aria-label={`Prepared change: ${plan.title}`} className={cn("flex flex-col overflow-hidden rounded-lg border border-border text-xs", tall && "max-h-full min-h-0")}>
      <div className="flex shrink-0 flex-wrap items-center gap-x-2 gap-y-1 border-b border-border bg-muted/30 px-3 py-2">
        <ListChecks className="h-4 w-4 shrink-0" aria-hidden />
        <h3 className="min-w-0 text-[13px] font-semibold break-words">{readableDates(plan.title)}</h3>
        <span className="mr-auto text-muted-foreground tabular-nums">{waiting && left.size ? `${taken} of ${plural(plan.items.length, "line")}` : plan.left ? `${plan.items.length} of ${plural(plan.items.length + plan.left.items.length, "line")}` : plural(plan.items.length, "line")}</span>
        {total && !failed && <span className="tabular-nums"><span className="text-muted-foreground">{total.label}</span> <span className="font-semibold">{total.value}</span></span>}
        <StateBadge state={state} />
      </div>
      <DashboardPreview items={plan.items} />
      <div className={cn("overflow-auto", tall ? plan.items.length > 3 && "min-h-24" : "max-h-96")} tabIndex={0} role="group" aria-label="What it changes">
        {table && <EntryTable plan={plan} lines={lines} names={names} entities={known.entities} outcome={decided ? outcome : null} choosing={waiting && !busy && !!names ? { left, setLeft, picked, setPicked } : null} left={left} picked={picked} />}
        {(!table || others.length > 0) && <table className="w-full border-collapse">
          <thead className="sticky top-0 bg-muted"><tr className="text-left text-muted-foreground"><th scope="col" className="px-3 py-1.5 font-medium">What</th><th scope="col" className={cn("px-3 py-1.5 font-medium", right)}>{open ? "Current" : "Before"}</th><th scope="col" className={cn("px-3 py-1.5 font-medium", right)}>{open ? "Proposed" : "After"}</th>{differences && <th scope="col" className={cn("px-3 py-1.5 font-medium", right)}>Difference</th>}</tr></thead>
          <tbody>
            {(table ? others : plan.items.map((item, at) => ({ item, at }))).map(({ item, at: i }) => {
              const result = decided ? outcome.items[i] : undefined, left = !!result && !result.ok, cell = cn(right, differences?.[i] && "whitespace-nowrap");
              return (
                <tr key={i} className="border-t border-border/60 align-top">
                  <td className="px-3 py-1.5 break-words">
                    {result?.ok && <Check className="mr-1.5 inline h-3.5 w-3.5 align-[-0.2em] text-emerald-600 dark:text-emerald-400" aria-label="Done" />}{readableDates(item.what)}
                    {result && !result.ok && <span className="mt-0.5 block text-destructive">Not done: {result.reason}</span>}
                  </td>
                  <td className={cn("px-3 py-1.5 break-words whitespace-pre-line text-muted-foreground", cell)}>{item.now === null ? "-" : said(item.now)}</td>
                  <td className={cn("px-3 py-1.5 break-words whitespace-pre-line", left ? "text-muted-foreground" : "font-medium", cell)}>{left ? "Not completed" : item.next === null ? "-" : said(item.next)}</td>
                  {differences && <td className={cn("px-3 py-1.5", cell)}>{left ? "" : differences[i] ?? "-"}</td>}
                </tr>
              );
            })}
          </tbody>
        </table>}
      </div>
      {(plan.warnings.length > 0 && state === "waiting" || !!outcome?.notes.length || stuck || recoveryPoint || state === "replaced") && (
        <div className={cn("space-y-1 border-t border-border px-3 py-2", tall && "max-h-40 shrink-0 overflow-y-auto")}>
          {state === "waiting" && plan.warnings.map((w) => <Note key={w}>{w}</Note>)}
          {outcome?.notes.map((n) => <Note key={n}>{n}</Note>)}
          {state === "replaced" && <p className="text-muted-foreground">A later version in the same conversation took its place, so this one cannot be applied.</p>}
          {stuck && <Note>This was started and has not reported back. It may still be running in another tab or app. If nothing is heard for 10 minutes, Bench ends it here with what is known to be done.</Note>}
          {recoveryPoint && <p className="text-muted-foreground">{recoveryPoint}</p>}
        </div>
      )}
      {error && (
        <div role="alert" className="flex shrink-0 flex-wrap items-center gap-2 border-t border-border bg-destructive/10 px-3 py-2">
          <span className="min-w-0 flex-1">{error instanceof NoRecoveryPoint ? `No recovery point could be taken before this. ${error.message}` : error.message}</span>
          {error instanceof NotRecorded && <Button size="xs" variant="outline" disabled={busy} onClick={() => run.mutate({ action: run.variables?.action ?? "apply", again: error })}>Record it again</Button>}
          {error instanceof NoRecoveryPoint && state === "waiting" && <Button size="xs" variant="outline" onClick={() => run.mutate({ action: "apply", anyway: true })}>Apply without one</Button>}
        </div>
      )}
      {(state === "waiting" || working || canUndo(record) || away) && (
        <div className="flex shrink-0 flex-wrap items-center gap-2 border-t border-border bg-muted/30 px-3 py-2">
          {(state === "waiting" || working === "Applying") && <>
            <Button size="sm" variant={onlyDeletes ? "destructive" : "default"} disabled={busy || !taken || (isEntries && !names && !known.failed)} onClick={() => { decline.reset(); run.mutate({ action: "apply" }); }}>{working ? <Loader2 className="animate-spin" /> : <Check />}{working ? `Applying${progress ? ` ${progress}` : "…"}` : applies}</Button>
            {!working && <Button size="sm" variant="outline" disabled={busy} onClick={() => { run.reset(); decline.mutate(); }}><X />Decline</Button>}
            {!working && <span className="text-muted-foreground">{isReversible({ items: shown }) ? "You can undo this afterwards." : "Not all of this can be undone afterwards."}</span>}
          </>}
          {(working === "Undoing" || (!working && canUndo(record))) && <>
            <Button size="sm" variant="outline" disabled={busy} onClick={() => run.mutate({ action: "undo" })}>{working ? <Loader2 className="animate-spin" /> : <Undo2 />}{working ? `Undoing${progress ? ` ${progress}` : "…"}` : undoes}</Button>
            {!working && <span className="text-muted-foreground">{failed ? `${plan.items.length - failed} of ${plan.items.length} done. ` : ""}Applied{record.decidedAt ? ` on ${changeTime(record.decidedAt)}` : ""}.</span>}
          </>}
          {away && <span className="ml-auto">{away}</span>}
        </div>
      )}
      <p className="sr-only" role="status">{working ? `${working}…` : STATE_LABELS[state]}</p>
    </section>
  );
}

/** The same, for a change in a conversation: what became of it is read from the server, so it is right in an old conversation too. */
export function ChangeCard({ id, connection }: { id: string; connection: ConnectionInstance }) {
  const { data, error } = useQuery({ queryKey: changeKey(connection.budgetSyncId, id), queryFn: () => aiApi.change(connection.budgetSyncId, id), staleTime: 0, retry: false, /* Another tab or an app may decide it. */ refetchInterval: 60_000, refetchOnWindowFocus: "always" });
  if (data) return <ChangeDetails record={data.change} connection={connection} link={<Link href={`${CHANGES_HREF}?id=${encodeURIComponent(id)}`} className={cn(buttonVariants({ variant: "ghost", size: "sm" }), "text-muted-foreground")}>Open in Changes<ArrowRight aria-hidden /></Link>} />;
  return <p className="rounded-lg border border-border px-3 py-2 text-xs text-muted-foreground">{error ? error.message : "Loading the change…"}</p>;
}
