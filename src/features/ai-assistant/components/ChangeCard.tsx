"use client";

import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, ArrowRight, Check, Loader2, Undo2, X } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { canUndo, isReversible, type ChangeRecord, type ChangeState } from "@/lib/ai/changes/types";
import { readableDates } from "@/lib/ai/tools/readable";
import { cn } from "@/lib/utils";
import type { ConnectionInstance } from "@/store/connection";
import { aiApi, changeKey, changesKey, waitingKey } from "../api";
import { carryOut, NoRecoveryPoint, NotRecorded } from "../lib/changes";

export const STATE_LABELS: Record<ChangeState, string> = { waiting: "Not applied yet", applying: "Being applied", applied: "Applied", partly: "Partly applied", failed: "Not applied", declined: "Declined", undoing: "Being undone", undone: "Undone" };
const TONES: Partial<Record<ChangeState, "status-active" | "status-warning" | "status-error">> = { waiting: "status-warning", applied: "status-active", partly: "status-warning", failed: "status-error", applying: "status-warning", undoing: "status-warning" };
export const StateBadge = ({ state }: { state: ChangeState }) => <Badge variant={TONES[state] ?? "outline"} className="h-5 shrink-0 px-1.5 text-[10px]">{STATE_LABELS[state]}</Badge>;
export const changeTime = (iso: string) => new Date(iso).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
/** For a list: the year only where it is another one. */
export const shortTime = (iso: string) => { const at = new Date(iso), old = at.getFullYear() !== new Date().getFullYear(); return at.toLocaleString(undefined, { month: "short", day: "numeric", ...(old ? { year: "numeric" } : { hour: "numeric", minute: "2-digit" }) }); };

const Note = ({ children }: { children: React.ReactNode }) => <p className="flex items-start gap-1.5"><AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-600 dark:text-amber-400" aria-hidden /><span className="min-w-0">{children}</span></p>;

/** A change that was prepared: every line of it before and after, and the buttons that decide. Nothing is written until Apply is pressed. */
export function ChangeDetails({ record, connection, tall }: { record: ChangeRecord; connection: ConnectionInstance; /** On its own page, where there is room for all lines. */ tall?: boolean }) {
  const queryClient = useQueryClient(), budget = connection.budgetSyncId;
  const [progress, setProgress] = useState<string | null>(null);
  const [recoveryPoint, setRecoveryPoint] = useState<string | null>(null);
  const run = useMutation({
    mutationFn: async ({ action, anyway, again }: { action: "apply" | "undo"; anyway?: boolean; /** Only records what came of it. */ again?: NotRecorded }) => again ? { change: await again.again().catch(() => { throw again; }), recoveryPoint } : carryOut(connection, queryClient, record, action, { withoutRecoveryPoint: anyway, onProgress: (done, of) => setProgress(of > 1 ? `${done} of ${of}` : null) }),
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
  const { plan, outcome, state } = record, busy = run.isPending || decline.isPending;
  const working = run.isPending ? (run.variables.action === "apply" ? "Applying" : "Undoing") : null;
  const stuck = !busy && (state === "applying" || state === "undoing"), error = run.error ?? decline.error;
  const failed = outcome?.items.filter((i) => !i.ok).length ?? 0, decided = !!outcome && state !== "undone";

  return (
    <section aria-label={`Prepared change: ${plan.title}`} className="overflow-hidden rounded-lg border border-border text-xs">
      <div className="flex items-center gap-2 border-b border-border px-3 py-2">
        <h3 className="min-w-0 flex-1 text-[13px] font-medium break-words">{readableDates(plan.title)}</h3>
        <StateBadge state={state} />
      </div>
      <div className={cn("overflow-auto", !tall && "max-h-80")} tabIndex={0} role="group" aria-label="What it changes">
        <table className="w-full border-collapse">
          <thead><tr className="text-left text-[11px] text-muted-foreground"><th scope="col" className="px-3 py-1.5 font-medium">What</th><th scope="col" className="px-3 py-1.5 font-medium">{decided ? "Before" : "Now"}</th><th scope="col" className="px-3 py-1.5 font-medium">{decided ? "After" : "Will be"}</th></tr></thead>
          <tbody>
            {plan.items.map((item, i) => {
              const result = decided ? outcome.items[i] : undefined;
              return (
                <tr key={i} className="border-t border-border/60 align-top">
                  <td className="px-3 py-1.5 break-words">
                    {readableDates(item.what)}
                    {result && !result.ok && <span className="mt-0.5 block text-destructive">Not done: {result.reason}</span>}
                  </td>
                  <td className="px-3 py-1.5 break-words text-muted-foreground">{item.now === null ? "-" : readableDates(item.now)}</td>
                  <td className="px-3 py-1.5 break-words"><span className="flex items-start gap-1.5">{result?.ok ? <Check className="mt-0.5 h-3.5 w-3.5 shrink-0 text-emerald-600 dark:text-emerald-400" aria-label="Done" /> : <ArrowRight className="mt-0.5 h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-hidden />}<span className="min-w-0">{item.next === null ? "-" : readableDates(item.next)}</span></span></td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {(plan.warnings.length > 0 && state === "waiting" || !!outcome?.notes.length || stuck || recoveryPoint) && (
        <div className="space-y-1 border-t border-border px-3 py-2">
          {state === "waiting" && plan.warnings.map((w) => <Note key={w}>{w}</Note>)}
          {outcome?.notes.map((n) => <Note key={n}>{n}</Note>)}
          {stuck && <Note>This was started and has not reported back. It may still be running in another tab or app. If nothing is heard for 10 minutes, Bench ends it here with what is known to be done.</Note>}
          {recoveryPoint && <p className="text-muted-foreground">{recoveryPoint}</p>}
        </div>
      )}
      {error && (
        <div role="alert" className="flex flex-wrap items-center gap-2 border-t border-border bg-destructive/10 px-3 py-2">
          <span className="min-w-0 flex-1">{error instanceof NoRecoveryPoint ? `No recovery point could be taken before this. ${error.message}` : error.message}</span>
          {error instanceof NotRecorded && <Button size="xs" variant="outline" disabled={busy} onClick={() => run.mutate({ action: run.variables?.action ?? "apply", again: error })}>Record it again</Button>}
          {error instanceof NoRecoveryPoint && state === "waiting" && <Button size="xs" variant="outline" onClick={() => run.mutate({ action: "apply", anyway: true })}>Apply without one</Button>}
        </div>
      )}
      {(state === "waiting" || working || canUndo(record)) && (
        <div className="flex flex-wrap items-center gap-2 border-t border-border bg-muted/30 px-3 py-2">
          {(state === "waiting" || working === "Applying") && <>
            <Button size="sm" disabled={busy} onClick={() => { decline.reset(); run.mutate({ action: "apply" }); }}>{working ? <Loader2 className="animate-spin" /> : <Check />}{working ? `Applying${progress ? ` ${progress}` : "…"}` : "Apply"}</Button>
            {!working && <Button size="sm" variant="outline" disabled={busy} onClick={() => { run.reset(); decline.mutate(); }}><X />Decline</Button>}
            {!working && <span className="text-muted-foreground">{isReversible(plan) ? "You can undo this afterwards." : "Not all of this can be undone afterwards."}</span>}
          </>}
          {(working === "Undoing" || (!working && canUndo(record))) && <>
            <Button size="sm" variant="outline" disabled={busy} onClick={() => run.mutate({ action: "undo" })}>{working ? <Loader2 className="animate-spin" /> : <Undo2 />}{working ? `Undoing${progress ? ` ${progress}` : "…"}` : "Undo"}</Button>
            {!working && <span className="text-muted-foreground">{failed ? `${plan.items.length - failed} of ${plan.items.length} done. ` : ""}Applied{record.decidedAt ? ` on ${changeTime(record.decidedAt)}` : ""}.</span>}
          </>}
        </div>
      )}
      <p className="sr-only" role="status">{working ? `${working}…` : STATE_LABELS[state]}</p>
    </section>
  );
}

/** The same, for a change in a conversation: what became of it is read from the server, so it is right in an old conversation too. */
export function ChangeCard({ id, connection }: { id: string; connection: ConnectionInstance }) {
  const { data, error } = useQuery({ queryKey: changeKey(connection.budgetSyncId, id), queryFn: () => aiApi.change(connection.budgetSyncId, id), staleTime: 0, retry: false, /* Another tab or an app may decide it. */ refetchInterval: 60_000, refetchOnWindowFocus: "always" });
  if (data) return <ChangeDetails record={data.change} connection={connection} />;
  return <p className="rounded-lg border border-border px-3 py-2 text-xs text-muted-foreground">{error ? error.message : "Loading the change…"}</p>;
}
