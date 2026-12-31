"use client";
import { useState } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { Button } from "@/components/ui/button";
import { monthLabel } from "@/lib/financial-insights/period";
import type { MonthState } from "@/lib/period-close/model";
import { cn } from "@/lib/utils";
import { cardClass, monthLook } from "./shared";

/** Every month of a year with how far it is; also the way to go to one. */
export function MonthsCard({ month, last, months, onMonth }: { month: string; /** The month that is running. */ last: string; months: Record<string, MonthState>; onMonth: (month: string) => void }) {
  const [turned, setTurned] = useState<{ from: string; year: number } | null>(null), year = turned?.from === month ? turned.year : Number(month.slice(0, 4)), turn = (by: number) => setTurned({ from: month, year: year + by });
  return (
    <section aria-label="Months" className={cardClass}>
      <div className="flex items-center gap-1 border-b border-border px-3 py-1.5">
        <h2 className="text-[13px] font-semibold">Months</h2>
        <Button size="icon-xs" variant="ghost" className="ml-auto" aria-label="Previous year" onClick={() => turn(-1)}><ChevronLeft /></Button>
        <span className="text-[13px] tabular-nums" aria-live="polite">{year}</span>
        <Button size="icon-xs" variant="ghost" aria-label="Next year" disabled={year >= Number(last.slice(0, 4))} onClick={() => turn(1)}><ChevronRight /></Button>
      </div>
      <div className="grid grid-cols-3 gap-1 p-2">
        {Array.from({ length: 12 }, (_, i) => `${String(year).padStart(4, "0")}-${String(i + 1).padStart(2, "0")}`).map((m) => {
          const look = monthLook(months[m]), Icon = look.icon;
          return (
            <button key={m} type="button" disabled={m > last} aria-current={m === month ? "date" : undefined} aria-label={`${monthLabel(m)}, ${look.full}`} title={look.full} onClick={() => onMonth(m)}
              className={cn("flex flex-col items-start rounded-md px-1.5 py-1 text-left whitespace-nowrap text-[13px] hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none disabled:pointer-events-none disabled:opacity-40", m === month && "bg-accent font-semibold ring-1 ring-foreground/25")}>
              {monthLabel(m).slice(0, 3)}
              <span className={cn("inline-flex items-center gap-1 text-[11px] font-normal", look.tone)}>{Icon && <Icon className="size-3" aria-hidden />}{m > last ? "-" : look.label}</span>
            </button>
          );
        })}
      </div>
    </section>
  );
}
