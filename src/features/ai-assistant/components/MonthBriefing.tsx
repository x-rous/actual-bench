"use client";

import Link from "next/link";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, ArrowRight, Info, Loader2, RotateCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { localToday } from "@/features/assets-debt/lib/calendarDate";
import { money } from "@/features/financial-insights/format";
import { monthBriefing, type Beside } from "@/lib/ai/briefing";
import { monthLabel } from "@/lib/financial-insights/period";
import { cn } from "@/lib/utils";
import type { ConnectionInstance } from "@/store/connection";
import { createBudgetSource } from "../lib/budgetSource";

export const briefingKey = (connectionId: string, today?: string) => ["aiBriefing", connectionId, ...(today ? [today] : [])];

/** Spent so far beside a usual whole month. The mark is how far the month is. */
function Measure({ label, value, gone }: { label: string; value: Beside; /** Part of the month that is over, 0 to 1. */ gone: number }) {
  const { nowMinor, usualMinor } = value, top = Math.max(nowMinor, usualMinor ?? 0, 1);
  return (
    <div className="min-w-0 flex-1">
      <p className="flex items-baseline justify-between gap-2 text-xs"><span className="text-muted-foreground">{label}</span><span className="font-semibold tabular-nums">{money(nowMinor)}</span></p>
      {usualMinor !== null && usualMinor > 0 && (
        <div aria-hidden className="relative mt-1.5 h-1.5 rounded-full bg-muted" title={gone < 1 ? "The mark is how far the month is" : undefined}>
          <div className="h-full rounded-full bg-[var(--chart-1)]" style={{ width: `${(Math.max(0, nowMinor) / top) * 100}%` }} />
          {gone < 1 && <div className="absolute -inset-y-0.5 w-0.5 rounded bg-foreground/60" style={{ left: `${(usualMinor / top) * gone * 100}%` }} />}
        </div>
      )}
      <p className="mt-1 text-[11px] text-muted-foreground tabular-nums">{usualMinor === null ? "No complete month to compare with yet" : `Usual month ${money(usualMinor)}`}</p>
    </div>
  );
}

/** "Your month", worked out by Bench without a model: how the month stands and what needs a look. Each line can be asked about. */
export function MonthBriefing({ connection, onAsk }: { connection: ConnectionInstance; /** Missing while no question can be asked. */ onAsk?: (question: string) => void }) {
  const today = localToday(), queryClient = useQueryClient();
  const { data, error, isFetching, refetch } = useQuery({ queryKey: briefingKey(connection.id, today), queryFn: () => monthBriefing(createBudgetSource(connection, today, queryClient)), staleTime: 5 * 60_000, retry: false });
  const gone = data ? data.day / data.days : 1;
  return (
    <section aria-label="Your month" className="rounded-lg border border-border text-left">
      <header className="flex min-h-10 items-center gap-2 border-b border-border px-3">
        <h3 className="text-[13px] font-semibold">{data ? monthLabel(data.month) : "Your month"}</h3>
        {data && <span className="text-xs text-muted-foreground">day {data.day} of {data.days}</span>}
        <Button variant="ghost" size="icon" className="-mr-1.5 ml-auto h-7 w-7 text-muted-foreground" aria-label="Work it out again" title="Work it out again" disabled={isFetching} onClick={() => void refetch()}>{isFetching ? <Loader2 className="animate-spin" /> : <RotateCw />}</Button>
      </header>
      {data && error && !isFetching && <p role="alert" className="border-b border-border px-3 py-2 text-xs text-destructive">This could not be worked out again, so these are the earlier figures.</p>}
      {!data ? <p className="px-3 py-3 text-xs text-muted-foreground">{error ? "Your month could not be worked out. The budget could not be read." : "Looking at your month…"}</p> : <>
        <div className="flex flex-wrap gap-x-6 gap-y-3 px-3 py-3 max-sm:flex-col">
          <Measure label="Spent" value={data.spent} gone={gone} />
          {data.out && <Measure label="Money out" value={data.out} gone={gone} />}
          <Measure label="Received" value={data.received} gone={gone} />
        </div>
        <ul className="divide-y divide-border border-t border-border">
          {!data.lines.some((l) => l.look) && <li className="px-3 py-2 text-xs text-muted-foreground">{data.partial ? "Nothing needs a look in what could be checked." : "Nothing needs a look."}</li>}
          {data.lines.map((l) => (
            <li key={l.id} className="flex items-start gap-2 px-3 py-2 text-[13px]">
              {l.look ? <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-600 dark:text-amber-400" aria-label="Needs a look" /> : <Info className="mt-0.5 h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-label="Good to know" />}
              <p className="min-w-0 flex-1 break-words">{l.text}</p>
              <span className={cn("flex shrink-0 items-center gap-1", "text-xs")}>
                {l.page && <Link href={l.page.href} className="rounded px-1.5 py-1 text-muted-foreground hover:text-foreground hover:underline max-sm:hidden">{l.page.label}</Link>}
                {onAsk && <Button variant="ghost" size="xs" title={l.ask} onClick={() => onAsk(l.ask)}>Ask<ArrowRight aria-hidden /></Button>}
              </span>
            </li>
          ))}
        </ul>
        {(data.unread.length > 0 || data.usualMonths > 0) && <p className="border-t border-border px-3 py-2 text-[11px] text-muted-foreground">{data.unread.length > 0 && <>Could not be read, so not checked: {[...new Set(data.unread)].join(", ")}. </>}{data.usualMonths > 0 && <>Usual is the average of the {data.usualMonths === 1 ? "complete month" : `${data.usualMonths} complete months`} before this one. Worked out by Bench, without AI.</>}</p>}
        {data.notes.length > 0 && <ul className="space-y-1 border-t border-border px-3 py-2 text-[11px] text-muted-foreground">{data.notes.map((n) => <li key={n}>{n}</li>)}</ul>}
      </>}
    </section>
  );
}
