"use client";
import { CheckCircle2 } from "lucide-react";
import type { ReactNode } from "react";
import { isCheckOpen, type CheckStatus } from "@/lib/period-close/model";
import { cn } from "@/lib/utils";
import { count, STATUS_LABEL } from "../lib/checks";
import { Progress } from "./parts";
import { statusTone, TONE } from "./shared";

/** How many checks stand where, in words. Reviewed by the user is not the same as passed, so it is a number of its own. */
export function CheckCounts({ statuses }: { statuses: readonly CheckStatus[] }) {
  const of = (s: CheckStatus) => statuses.filter((x) => x === s).length, applicable = statuses.length - of("not-applicable"), n = { overdue: of("overdue"), review: of("review"), awaiting: of("awaiting"), unknown: of("unavailable"), reviewed: of("reviewed") };
  return (
    <>
      <span className="font-semibold">{applicable ? `${of("passed")} of ${count(applicable, "check")} passed` : "No applicable checks"}</span>
      {n.reviewed > 0 && <span className="text-muted-foreground">{n.reviewed} reviewed</span>}
      {n.overdue > 0 && <span className={cn("font-medium", TONE.bad)}>{n.overdue} overdue</span>}
      {n.review > 0 && <span className={cn("font-medium", TONE.look)}>{n.review} {n.review === 1 ? "needs" : "need"} review</span>}
      {n.awaiting > 0 && <span className="text-muted-foreground">{n.awaiting} awaiting</span>}
      {n.unknown > 0 && <span className={cn("font-medium", TONE.bad)}>{n.unknown} couldn&apos;t be checked</span>}
    </>
  );
}

export type Stand = { name: string; /** Null while it is not read yet. */ status: CheckStatus | null; /** How much of it is done already, from 0 to 1. */ part?: number };
/** A piece for each check, and one for the user's tasks. What it says is beside it in words. */
function Pieces({ checks, tasks }: { checks: readonly Stand[]; tasks: { done: number; skipped: number; all: number } }) {
  return (
    <div aria-hidden className="flex gap-1">
      {checks.filter((c) => c.status !== "not-applicable").map((c) => <span key={c.name} title={`${c.name}: ${c.status ? STATUS_LABEL[c.status] : "Checking…"}`} className="flex-1"><Progress className="h-2" part={c.status ? c.part ?? 1 : 0} tone={c.status ? statusTone(c.status) : "quiet"} /></span>)}
      {tasks.all > 0 && <span title={`Custom tasks: ${tasks.done} of ${tasks.all} done`} className="flex-1"><Progress className="h-2" part={(tasks.done + tasks.skipped) / tasks.all} tone="good" /></span>}
    </div>
  );
}

type Props = { /** The month, how far it is and its days. */ children: ReactNode; checks: readonly Stand[]; /** Being read again. */ checking: boolean; tasks: { done: number; skipped: number; all: number; left: number }; running: boolean; /** A balance is typed and not saved, so the month cannot be closed yet. */ unsaved?: boolean; /** What is counted was recorded, and nothing is left to do. */ closed?: boolean };
/** Where the month stands. The user's own tasks are counted apart from the checks. */
export function SummaryLine({ children, checks, checking, tasks, running, unsaved = false, closed = false }: Props) {
  const read = checks.flatMap((c) => (c.status ? [c.status] : [])), waiting = read.length < checks.length, ready = !closed && !unsaved && !waiting && !checking && !running && !tasks.left && !read.some(isCheckOpen);
  return (
    <section aria-label="Summary" className="grid shrink-0 items-center gap-x-10 gap-y-2.5 border-b border-border px-4 py-3 @4xl/page:grid-cols-2">
      <div className="min-w-0">{children}</div>
      <div className="min-w-0 space-y-2">
        <Pieces checks={checks} tasks={tasks} />
        <div role="status" className="flex flex-wrap items-center gap-x-4 gap-y-0.5 text-[13px]">
          {waiting ? <span className="font-semibold">Checking the month… {read.length} of {checks.length} read</span> : <CheckCounts statuses={read} />}
          {tasks.all > 0 && <span className="text-muted-foreground">{tasks.done} of {count(tasks.all, "task")} done{tasks.skipped > 0 && `, ${tasks.skipped} skipped`}</span>}
          {ready && <span className={cn("inline-flex items-center gap-1.5 font-medium", TONE.good)}><CheckCircle2 className="size-4" aria-hidden />Ready to close</span>}
        </div>
      </div>
    </section>
  );
}
