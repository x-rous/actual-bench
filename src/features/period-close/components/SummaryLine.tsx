"use client";
import { CheckCircle2 } from "lucide-react";
import { isCheckOpen, type CheckStatus } from "@/lib/period-close/model";
import { cn } from "@/lib/utils";
import { count } from "../lib/checks";
import { TONE } from "./shared";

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

/** How much of it is settled: passed, and lighter beside it what the user reviewed. The numbers say the same in words. */
function Progress({ statuses }: { statuses: readonly CheckStatus[] }) {
  const all = statuses.filter((s) => s !== "not-applicable").length, part = (s: CheckStatus) => `${all ? (statuses.filter((x) => x === s).length / all) * 100 : 0}%`;
  return <span aria-hidden className="flex h-1.5 w-32 overflow-hidden rounded-full bg-muted"><span className="bg-foreground/70" style={{ width: part("passed") }} /><span className="bg-foreground/35" style={{ width: part("reviewed") }} /></span>;
}

type Props = { /** Null where one is not read yet. */ statuses: readonly (CheckStatus | null)[]; /** Being read again. */ checking: boolean; tasks: { done: number; skipped: number; all: number; left: number }; running: boolean; /** A balance is typed and not saved, so the month cannot be closed yet. */ unsaved?: boolean; /** What is counted was recorded, and nothing is left to do. */ closed?: boolean; /** On the right: what there is to know about the month. */ notes: readonly (string | null)[] };
/** Where the month stands, in one line. The user's own tasks are counted apart from the checks. */
export function SummaryLine({ statuses, checking, tasks, running, unsaved = false, closed = false, notes }: Props) {
  const read = statuses.filter((s) => s !== null), waiting = read.length < statuses.length, ready = !closed && !unsaved && !waiting && !checking && !running && !tasks.left && !read.some(isCheckOpen);
  return (
    <section aria-label="Summary" className="flex shrink-0 flex-wrap items-center gap-x-4 gap-y-0.5 border-b border-border px-4 py-2 text-[13px]">
      <div role="status" className="flex flex-wrap items-center gap-x-4 gap-y-0.5">
        {waiting ? <span className="font-semibold">Checking the month… {read.length} of {statuses.length} read</span> : <><Progress statuses={read} /><CheckCounts statuses={read} /></>}
        {tasks.all > 0 && <span>{tasks.done} of {count(tasks.all, "task")} done{tasks.skipped > 0 && `, ${tasks.skipped} skipped`}</span>}
        {ready && <span className={cn("inline-flex items-center gap-1.5 font-medium", TONE.good)}><CheckCircle2 className="size-4" aria-hidden />Ready to close</span>}
      </div>
      <span className="text-xs text-muted-foreground sm:ml-auto">{[running ? "The month is still running" : null, ...notes, checking && !waiting ? "Checking again" : null].filter(Boolean).join(" · ")}</span>
    </section>
  );
}
