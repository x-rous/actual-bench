"use client";
import { useState } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { Button } from "@/components/ui/button";
import { formatDay, monthLabel } from "@/lib/financial-insights/period";
import { targetOf } from "@/lib/period-close/days";
import type { ClosingPreference, MonthState } from "@/lib/period-close/model";
import { cn } from "@/lib/utils";
import { dayOfMoment, shortDay } from "../lib/months";
import { CHANGED, monthLook } from "./shared";

/** The months of a year and how far each is; also the way to go to one. One low row where there is room for it. */
export function MonthStrip({ month, last, months, changed, closedAt, closing, onMonth }: { month: string; /** The month that is running. */ last: string; months: Record<string, MonthState>; /** Closed ones in which something changed since. */ changed: readonly string[]; /** When the closed ones were closed. */ closedAt: Record<string, string>; /** When the user means to be done with the others. */ closing: ClosingPreference; onMonth: (month: string) => void }) {
  const [turned, setTurned] = useState<{ from: string; year: number } | null>(null), year = turned?.from === month ? turned.year : Number(month.slice(0, 4)), turn = (by: number) => setTurned({ from: month, year: year + by });
  return (
    <section aria-label="Months" className="flex shrink-0 items-stretch overflow-hidden border-b border-border">
      <div className="flex shrink-0 items-center px-3">
        <Button size="icon-xs" variant="ghost" aria-label="Previous year" onClick={() => turn(-1)}><ChevronLeft /></Button>
        <span className="w-9 text-center text-[13px] font-semibold tabular-nums" aria-live="polite">{year}</span>
        <Button size="icon-xs" variant="ghost" aria-label="Next year" disabled={year >= Number(last.slice(0, 4))} onClick={() => turn(1)}><ChevronRight /></Button>
      </div>
      <div className="-mb-px grid min-w-0 flex-1 grid-cols-3 @lg/page:grid-cols-4 @min-[40rem]/page:grid-cols-6 @min-[60rem]/page:grid-cols-12">
        {Array.from({ length: 12 }, (_, i) => `${String(year).padStart(4, "0")}-${String(i + 1).padStart(2, "0")}`).map((m) => {
          const look = closedAt[m] && changed.includes(m) ? CHANGED : monthLook(months[m]), Icon = look.icon, ahead = m > last, closed = closedAt[m] && dayOfMoment(closedAt[m]), day = closed || targetOf(closing, m), word = closed ? "Closed" : "Target", full = [ahead ? "not begun" : look.full, day && `${word.toLowerCase()} ${formatDay(day)}`].filter(Boolean).join(", ");
          return (
            <button key={m} type="button" disabled={ahead} aria-current={m === month ? "date" : undefined} aria-label={`${monthLabel(m)}, ${full}`} title={full} onClick={() => onMonth(m)}
              className={cn("relative flex min-h-9 min-w-0 flex-col items-center justify-center border-b border-l border-border px-1 py-1 text-[13px] whitespace-nowrap hover:bg-muted/50 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none focus-visible:ring-inset disabled:pointer-events-none disabled:text-muted-foreground/60", m === month && "bg-accent font-semibold before:absolute before:inset-x-0 before:bottom-0 before:h-0.5 before:bg-foreground hover:bg-accent")}>
              <span className="flex max-w-full min-w-0 items-center gap-1.5">{!ahead && <Icon className={cn("size-3.5 shrink-0", look.tone)} aria-hidden />}{monthLabel(m).slice(0, 3)}
              {!ahead && <span className={cn("min-w-0 truncate text-[11px] font-normal @min-[60rem]/page:hidden @min-[92rem]/page:inline", look.tone)}>{look.label}</span>}</span>
              {day && <span className="max-w-full truncate text-[11px] leading-4 font-normal text-muted-foreground tabular-nums"><span className="@min-[60rem]/page:hidden @min-[76rem]/page:inline">{word} </span>{shortDay(day)}</span>}
            </button>
          );
        })}
      </div>
    </section>
  );
}
