"use client";
import { CheckCircle2 } from "lucide-react";
import type { CheckStatus } from "@/lib/period-close/model";
import { cn } from "@/lib/utils";
import { cardClass, TONE } from "./shared";

type Props = {
  name: string; /** Of the checks that apply; null where one is not read yet. */ statuses: readonly (CheckStatus | null)[]; /** Being read again. */ checking: boolean; checkedAt: string | null;
  running: boolean; tasksLeft: number; /** The day the user wants to be done by, in words. */ target: string | null; reopened: string | null;
};
/** How the month stands, in a few words. Tasks are the user's own and are not counted with the checks. */
export function PeriodSummary({ name, statuses, checking, checkedAt, running, tasksLeft, target, reopened }: Props) {
  const waiting = statuses.some((s) => s === null), read = statuses.filter((s) => s !== null), of = (s: CheckStatus) => statuses.filter((x) => x === s).length, applicable = read.filter((s) => s !== "not-applicable").length;
  const passed = of("passed"), review = of("review"), unknown = of("unavailable"), part = (n: number) => ({ width: `${applicable ? (n / applicable) * 100 : 0}%` }), tasks = `${tasksLeft} ${tasksLeft === 1 ? "task" : "tasks"} left`;
  const good = !waiting && !checking && applicable > 0 && passed === applicable;
  return (
    <section aria-label={`${name} review`} className={cn(cardClass, "space-y-2.5 px-4 py-3", good && !running && !tasksLeft && "border-emerald-500/40")}>
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <h2 className="text-sm font-semibold">{running ? "Current month · review to date" : `${name} review`}</h2>
        <span className="text-xs text-muted-foreground">{[target, checking && !waiting ? "Checking again. These results are from before." : checkedAt && !waiting ? `Checked ${checkedAt}` : ""].filter(Boolean).join(" · ")}</span>
      </div>
      <p role="status" className="text-lg leading-6 font-semibold">{waiting ? `Checking the month… ${read.length} of ${statuses.length} read` : applicable ? `${passed} of ${applicable} ${applicable === 1 ? "check" : "checks"} passed` : "No applicable checks"}</p>
      <div className={cn("flex h-1.5 overflow-hidden rounded-full bg-muted", checking && "opacity-50")} aria-hidden>{!waiting && <><span className="bg-emerald-600 dark:bg-emerald-500" style={part(passed)} /><span className="bg-amber-500/60" style={part(review)} /></>}</div>
      {!waiting && <p className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[13px]">
        {good ? <span className={cn("inline-flex items-center gap-1.5 font-medium", TONE.good)}><CheckCircle2 className="size-4" aria-hidden />{running ? "Nothing is open so far" : tasksLeft ? "All checks passed" : "Ready to close"}</span> : <>
          {review > 0 && <span className={cn("font-medium", TONE.look)}>{review} {review === 1 ? "needs" : "need"} review</span>}
          {unknown > 0 && <span className={cn("font-medium", TONE.bad)}>{unknown} couldn&apos;t be checked</span>}
        </>}
        {tasksLeft > 0 && <span className="text-muted-foreground">{tasks}</span>}
        {running && <span className="text-muted-foreground">It can be closed once it has ended.</span>}
      </p>}
      {reopened && <p className="text-xs text-muted-foreground">{reopened}</p>}
    </section>
  );
}
