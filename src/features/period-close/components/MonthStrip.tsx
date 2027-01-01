"use client";
import { useState } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { Button } from "@/components/ui/button";
import { monthLabel } from "@/lib/financial-insights/period";
import type { MonthState } from "@/lib/period-close/model";
import { cn } from "@/lib/utils";
import { monthLook } from "./shared";

/** The months of a year and how far each is; also the way to go to one. One low row where there is room for it. */
export function MonthStrip({ month, last, months, onMonth }: { month: string; /** The month that is running. */ last: string; months: Record<string, MonthState>; onMonth: (month: string) => void }) {
  const [turned, setTurned] = useState<{ from: string; year: number } | null>(null), year = turned?.from === month ? turned.year : Number(month.slice(0, 4)), turn = (by: number) => setTurned({ from: month, year: year + by });
  return (
    <section aria-label="Months" className="flex shrink-0 items-center gap-1.5 border-b border-border px-4 py-1.5">
      <div className="flex shrink-0 items-center">
        <Button size="icon-xs" variant="ghost" aria-label="Previous year" onClick={() => turn(-1)}><ChevronLeft /></Button>
        <span className="w-9 text-center text-[13px] font-semibold tabular-nums" aria-live="polite">{year}</span>
        <Button size="icon-xs" variant="ghost" aria-label="Next year" disabled={year >= Number(last.slice(0, 4))} onClick={() => turn(1)}><ChevronRight /></Button>
      </div>
      <div className="grid min-w-0 flex-1 grid-cols-3 gap-0.5 @lg/page:grid-cols-4 @min-[54rem]/page:grid-cols-6 @min-[76rem]/page:grid-cols-12">
        {Array.from({ length: 12 }, (_, i) => `${String(year).padStart(4, "0")}-${String(i + 1).padStart(2, "0")}`).map((m) => {
          const look = monthLook(months[m]), Icon = look.icon, ahead = m > last;
          return (
            <button key={m} type="button" disabled={ahead} aria-current={m === month ? "date" : undefined} aria-label={`${monthLabel(m)}, ${ahead ? "not begun" : look.full}`} title={ahead ? undefined : look.full} onClick={() => onMonth(m)}
              className={cn("flex h-7 min-w-0 items-center gap-1 rounded-md border border-transparent px-1 text-[13px] whitespace-nowrap @min-[96rem]/page:px-1.5 hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none disabled:pointer-events-none disabled:opacity-40", m === month && "border-foreground/25 bg-accent font-semibold")}>
              {monthLabel(m).slice(0, 3)}
              {!ahead && <span className={cn("inline-flex min-w-0 items-center gap-0.5 text-[11px] @min-[96rem]/page:gap-1 font-normal", look.tone)}><Icon className="size-3 shrink-0" aria-hidden /><span className="truncate @min-[76rem]/page:hidden @min-[96rem]/page:inline">{look.label}</span><span className="hidden truncate @min-[76rem]/page:inline @min-[96rem]/page:hidden">{look.short}</span></span>}
            </button>
          );
        })}
      </div>
    </section>
  );
}
