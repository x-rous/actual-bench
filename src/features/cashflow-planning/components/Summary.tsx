"use client";

import { useRef } from "react";
import { money, signedMoney } from "@/features/financial-insights/format";
import { useTip, useWidth } from "@/features/financial-insights/components/charts/Tip";
import { cn } from "@/lib/utils";
import type { Computed } from "@/lib/cashflow-planning/engine";
import { monthLabel, monthsBetween, yearOf } from "@/lib/cashflow-planning/months";
import { LABEL_WIDTH } from "../lib/view";
import type { Milestone } from "../lib/timeline";
import type { Month, PlanDocument } from "@/lib/cashflow-planning/types";

function Stat({ label, value, detail, tone, onClick, first }: { first?: boolean; label: string; value: string; detail?: string; tone?: "bad" | "good"; /** Shows the month the figure is about in the grid. */ onClick?: () => void }) {
  const content = (
    <>
      <p className="truncate text-[11px] text-muted-foreground">{label}</p>
      <p className={cn("truncate text-base font-semibold leading-tight tabular-nums", tone === "bad" && "text-destructive", tone === "good" && "text-emerald-700 dark:text-emerald-400")}>{value}</p>
      <p className="truncate text-[11px] text-muted-foreground">{detail ?? "\u00a0"}</p>
    </>
  );
  const box = cn(first ? "shrink-0" : "flex-1", "min-w-0 border-r border-border px-4 py-2 text-left last:border-r-0");
  return onClick
    ? <button type="button" onClick={onClick} title="Show this month in the grid" style={first ? { width: LABEL_WIDTH } : undefined} className={cn(box, "outline-none hover:bg-accent/60 focus-visible:bg-accent")}>{content}</button>
    : <div className={box} style={first ? { width: LABEL_WIDTH } : undefined}>{content}</div>;
}

/** How long cash stays above the minimum: the months from now (or from the plan's start) to the first month below it. */
function runwayDetail(computed: Computed, firstBelow: Month): string {
  const from = computed.months[Math.max(0, computed.currentIndex)];
  const count = monthsBetween(from, firstBelow);
  if (count <= 0) return computed.currentIndex >= 0 ? "This month" : "The plan's first month";
  return `${count} ${count === 1 ? "month" : "months"} ${computed.currentIndex >= 0 ? "from now" : "into the plan"}`;
}

/** The answers the plan exists for, in one row: where cash stands, how low it gets, and when. */
export function SummaryStrip({ doc, computed, onGo }: { doc: PlanDocument; computed: Computed; onGo: (month: Month) => void }) {
  const { kpis } = computed;
  const minimum = doc.minimumCash;
  const lowest = kpis.lowest12;
  // Every month of a plan that has ended is a past month: there is no next year to look at.
  const ended = computed.kinds.length > 0 && computed.kinds.every((k) => k === "actual");
  const average = kpis.next12.months ? Math.round(kpis.next12.net / kpis.next12.months) : 0;
  return (
    <div className="flex shrink-0 border-b border-border bg-background" role="group" aria-label="Key figures">
      <Stat first label={doc.useActuals ? "Cash today" : "Opening cash"} value={money(kpis.cashNow)} detail={doc.useActuals ? "In the plan's cash accounts" : "Typed in Plan settings"} />
      <Stat label="Lowest point, next 12 months" value={lowest ? money(lowest.amount) : "-"} detail={lowest ? `End of ${monthLabel(lowest.month)}` : ended ? "This plan has ended" : undefined} tone={lowest && lowest.amount < (minimum ?? 0) ? "bad" : undefined} onClick={lowest ? () => onGo(lowest.month) : undefined} />
      {minimum === null
        ? <Stat label="Minimum cash" value="Not set" detail="Set one in Plan settings" />
        : ended
          ? <Stat label={`Minimum cash (${money(minimum)})`} value="-" detail="This plan has ended" />
          : kpis.firstBelow
          ? <Stat label={`Below the minimum (${money(minimum)})`} value={monthLabel(kpis.firstBelow)} detail={runwayDetail(computed, kpis.firstBelow)} tone="bad" onClick={() => onGo(kpis.firstBelow!)} />
          : <Stat label={`Minimum cash (${money(minimum)})`} value="Never below" detail="Through the whole plan" tone="good" />}
      {kpis.endOfYear && <Stat label={`End of ${kpis.endOfYear.month.slice(0, 4)}`} value={money(kpis.endOfYear.amount)} detail="Forecast closing balance" onClick={() => onGo(kpis.endOfYear!.month)} />}
      {ended
        ? <Stat label="Next 12 months, net" value="-" detail="This plan has ended" />
        : <Stat label="Next 12 months, net" value={money(kpis.next12.net)} detail={`${money(average)} a month on average`} tone={kpis.next12.net < 0 ? "bad" : undefined} />}
      <Stat label={`End of plan (${monthLabel(kpis.endOfPlan.month)})`} value={money(kpis.endOfPlan.amount)} detail={computed.savings ? `With savings ${money(kpis.endOfPlan.amount + computed.savings[computed.savings.length - 1])}` : undefined} />
    </div>
  );
}

const RAIL = { height: 58, top: 12, bottom: 14, side: 10 };

/**
 * The whole plan at a glance, always in view: the closing cash of every month as a line (actual solid, forecast dashed), the
 * minimum, the months below it, goals, milestones and today. The framed part is exactly what the grid shows: drag it, or click
 * anywhere on the rail, to move the grid; scroll the grid and it follows. From the keyboard it is a slider.
 */
export function TimelineRail({ doc, computed, viewport, onJump, milestones }: {
  doc: PlanDocument; computed: Computed;
  /** The plan months on screen in the grid (first and last index), or null before the grid is measured. */
  viewport: { first: number; last: number } | null;
  /** Brings a plan month (by index) to the grid's left edge, or to its middle. */
  onJump: (index: number, align: "start" | "center") => void;
  milestones: Milestone[];
}) {
  const host = useRef<HTMLDivElement>(null);
  const width = useWidth(host, 900);
  const { show, hide } = useTip();
  const drag = useRef<{ x: number; first: number; pointer: number } | null>(null);
  const { months, closing, kinds } = computed;
  const count = months.length;
  const inner = Math.max(1, width - RAIL.side * 2);
  const slot = inner / Math.max(1, count);
  const x = (i: number) => RAIL.side + (i + 0.5) * slot;
  const indexAt = (clientX: number) => {
    const box = host.current?.getBoundingClientRect();
    return Math.min(count - 1, Math.max(0, Math.floor(((clientX - (box?.left ?? 0)) - RAIL.side) / slot)));
  };
  const values = [...closing, ...(doc.minimumCash !== null ? [doc.minimumCash] : []), ...computed.goals.map((g) => g.goal.amount), 0];
  const hi = Math.max(...values), lo = Math.min(...values);
  const span = hi - lo || 1;
  const y = (v: number) => RAIL.top + (1 - (v - lo) / span) * (RAIL.height - RAIL.top - RAIL.bottom);
  const lastActual = kinds.findLastIndex((k) => k === "actual");
  const path = (from: number, to: number) => closing.slice(from, to + 1).map((v, k) => `${x(from + k).toFixed(1)},${y(v).toFixed(1)}`).join(" ");
  const years = [...new Set(months.map(yearOf))];
  const yearStart = (year: number) => months.findIndex((m) => yearOf(m) === year);
  const yearEnd = (year: number) => months.findLastIndex((m) => yearOf(m) === year);
  const labelEvery = Math.max(1, Math.ceil(years.length / Math.max(1, Math.floor(inner / 44))));
  // The grid reports its months after it draws: right after the plan is shortened, the last range may run past its end.
  const first = Math.min(viewport?.first ?? 0, count - 1), last = Math.min(Math.max(first, viewport?.last ?? 11), count - 1);
  const shownSpan = last - first + 1;
  const move = (to: number) => onJump(Math.min(Math.max(0, count - shownSpan), Math.max(0, to)), "start");

  return (
    <div className="flex shrink-0 border-b border-border bg-background">
      <div className="flex shrink-0 items-center border-r border-border px-4 py-1.5" style={{ width: LABEL_WIDTH }}>
        {/* What the frame shows, then a key to the rail's lines: the rail explains itself. */}
        <div className="min-w-0 space-y-1 text-[11px] leading-snug text-muted-foreground">
          <p className="truncate"><span className="font-medium text-foreground">Showing {monthLabel(months[first])} – {monthLabel(months[last])}</span></p>
          <ul className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5" aria-label="Key to the timeline">
            {doc.useActuals && <li className="flex items-center gap-1"><svg width="14" height="6" aria-hidden><line x1="0" x2="14" y1="3" y2="3" className="stroke-[#1d4ed8] dark:stroke-blue-300" strokeWidth="1.75" /></svg>Actual</li>}
            <li className="flex items-center gap-1"><svg width="14" height="6" aria-hidden><line x1="0" x2="14" y1="3" y2="3" stroke="var(--muted-foreground)" strokeWidth="1.75" strokeDasharray={doc.useActuals ? "4 3" : undefined} /></svg>Forecast</li>
            {doc.minimumCash !== null && <li className="flex items-center gap-1"><svg width="14" height="6" aria-hidden><line x1="0" x2="14" y1="3" y2="3" stroke="var(--muted-foreground)" strokeWidth="1" strokeDasharray="2 3" /></svg>Minimum</li>}
            {doc.minimumCash !== null && <li className="flex items-center gap-1"><svg width="14" height="6" aria-hidden><line x1="0" x2="14" y1="3" y2="3" stroke="var(--destructive)" strokeWidth="1.75" strokeDasharray="4 3" /></svg>Below minimum</li>}
          </ul>
        </div>
      </div>
      <div ref={host} className="relative min-w-0 flex-1 select-none" style={{ height: RAIL.height }}
        onPointerDown={(e) => { if (e.button === 0 && !(e.target as HTMLElement).closest("[data-brush]")) onJump(indexAt(e.clientX), "center"); }}
        onMouseMove={(e) => { if (drag.current) return; show(<RailTip doc={doc} computed={computed} index={indexAt(e.clientX)} milestones={milestones} />, e); }}
        onMouseLeave={hide}>
        <svg width={width} height={RAIL.height} className="block cursor-pointer" role="img" aria-label={`Closing cash over the whole plan, ${monthLabel(months[0])} to ${monthLabel(months[count - 1])}`}>
          {years.map((yr, k) => (
            <g key={yr}>
              {k > 0 && <line x1={RAIL.side + yearStart(yr) * slot} x2={RAIL.side + yearStart(yr) * slot} y1={RAIL.top - 4} y2={RAIL.height - RAIL.bottom + 2} stroke="var(--border)" />}
              {/* Each year's label sits in the middle of its months, so a year reads as one block of time. */}
              {k % labelEvery === 0 && <text x={RAIL.side + (yearStart(yr) + (yearEnd(yr) - yearStart(yr) + 1) / 2) * slot} y={RAIL.height - 3} textAnchor="middle" className="fill-muted-foreground text-[10px]">{yr}</text>}
            </g>
          ))}
          {/* Zero is always drawn, labelled at its left end; the minimum is a neutral dotted line labelled at its right end.
              Red is kept for one thing only: the balance where it is below the minimum. */}
          <line x1={RAIL.side} x2={width - RAIL.side} y1={y(0)} y2={y(0)} stroke="var(--foreground)" strokeOpacity={0.35} />
          <text x={RAIL.side + 2} y={y(0) - 2} className="fill-muted-foreground text-[9px]">0</text>
          {doc.minimumCash !== null && (
            <g>
              <line x1={RAIL.side} x2={width - RAIL.side} y1={y(doc.minimumCash)} y2={y(doc.minimumCash)} stroke="var(--muted-foreground)" strokeDasharray="2 3" />
              <text x={width - RAIL.side - 2} y={y(doc.minimumCash) - 2} textAnchor="end" className="fill-muted-foreground text-[9px]">Min</text>
            </g>
          )}
          <polygon points={`${x(0)},${y(Math.max(lo, 0))} ${path(0, count - 1)} ${x(count - 1)},${y(Math.max(lo, 0))}`} fill="var(--muted-foreground)" opacity={0.07} />
          {lastActual >= 1 && <polyline fill="none" className="stroke-[#1d4ed8] dark:stroke-blue-300" strokeWidth={1.75} strokeLinejoin="round" points={path(0, lastActual)} />}
          <polyline fill="none" stroke="var(--muted-foreground)" strokeWidth={1.75} strokeLinejoin="round" strokeDasharray={doc.useActuals ? "4 3" : undefined} points={path(Math.max(0, lastActual), count - 1)} />
          {/* Where cash is below the minimum, the line itself turns red: no marks of their own, nothing over the years. */}
          {belowRuns(computed.belowMinimum).map(([from, to]) => (
            <polyline key={`b${from}`} fill="none" stroke="var(--destructive)" strokeWidth={1.75} strokeLinejoin="round" strokeDasharray={doc.useActuals && from > lastActual ? "4 3" : undefined}
              points={from === to ? `${(x(from) - slot / 2).toFixed(1)},${y(closing[from]).toFixed(1)} ${(x(from) + slot / 2).toFixed(1)},${y(closing[from]).toFixed(1)}` : path(from, to)} />
          ))}
          {computed.goals.filter((g) => g.projected !== null).map((g) => {
            const i = months.indexOf(g.goal.month);
            return <text key={g.goal.id} x={x(i)} y={y(g.goal.amount) + 4} textAnchor="middle" className={cn("text-[11px]", g.shortfall ? "fill-destructive" : "fill-emerald-600")}><title>{`${g.goal.name}: ${money(g.goal.amount)} by ${monthLabel(g.goal.month)}`}</title>◆</text>;
          })}
          {milestones.map((m) => (
            <g key={`${m.rowId}${m.month}`}>
              <line x1={x(m.index)} x2={x(m.index)} y1={2} y2={RAIL.height - RAIL.bottom} stroke="var(--foreground)" strokeOpacity={0.25} />
              <path d={`M${x(m.index)},2 l7,3.5 l-7,3.5 z`} fill="var(--foreground)" opacity={0.7}><title>{`${monthLabel(m.month)}: ${m.label}. ${m.detail}`}</title></path>
            </g>
          ))}
          {computed.currentIndex >= 0 && <line x1={x(computed.currentIndex)} x2={x(computed.currentIndex)} y1={RAIL.top - 6} y2={RAIL.height - RAIL.bottom} stroke="var(--color-amber-500)" strokeWidth={1.5} />}
        </svg>
        {viewport && (
          <div
            data-brush role="slider" tabIndex={0} aria-label="Months shown in the grid" aria-valuemin={0} aria-valuemax={Math.max(0, count - 1)} aria-valuenow={first}
            aria-valuetext={`${monthLabel(months[first])} to ${monthLabel(months[last])}`} title="The months shown in the grid: drag to move through the plan"
            className="absolute top-1 cursor-grab rounded border-2 border-[#1d4ed8]/60 bg-[#1d4ed8]/[0.05] outline-none dark:border-blue-300/60 focus-visible:ring-2 focus-visible:ring-ring active:cursor-grabbing"
            style={{ left: RAIL.side + first * slot, width: Math.max(8, shownSpan * slot), height: RAIL.height - RAIL.bottom - 1 }}
            onPointerDown={(e) => { e.stopPropagation(); e.currentTarget.setPointerCapture(e.pointerId); drag.current = { x: e.clientX, first, pointer: e.pointerId }; hide(); }}
            onPointerMove={(e) => { if (drag.current?.pointer === e.pointerId) move(drag.current.first + Math.round((e.clientX - drag.current.x) / slot)); }}
            onPointerUp={(e) => { if (drag.current?.pointer === e.pointerId) drag.current = null; e.currentTarget.releasePointerCapture(e.pointerId); }}
            onPointerCancel={(e) => { if (drag.current?.pointer === e.pointerId) drag.current = null; }}
            onLostPointerCapture={(e) => { if (drag.current?.pointer === e.pointerId) drag.current = null; }}
            onKeyDown={(e) => {
              const step = { ArrowLeft: -1, ArrowRight: 1, PageUp: -12, PageDown: 12 }[e.key];
              if (step !== undefined) { e.preventDefault(); move(first + step); }
              else if (e.key === "Home") { e.preventDefault(); move(0); }
              else if (e.key === "End") { e.preventDefault(); move(count - shownSpan); }
            }}
          />
        )}
      </div>
    </div>
  );
}

/** The runs of consecutive months below the minimum, as first and last index. */
function belowRuns(below: readonly boolean[]): [number, number][] {
  const runs: [number, number][] = [];
  below.forEach((b, i) => { if (!b) return; const last = runs[runs.length - 1]; if (last && last[1] === i - 1) last[1] = i; else runs.push([i, i]); });
  return runs;
}

/** What the rail says about one month: where cash ends and why, how it stands against the minimum, and what happens then. */
function RailTip({ doc, computed, index: i, milestones }: { doc: PlanDocument; computed: Computed; index: number; milestones: Milestone[] }) {
  const kind = computed.kinds[i];
  const moneyIn = computed.sectionTotals.income[i];
  const moneyOut = computed.sectionTotals.expenses[i] + computed.sectionTotals.savings[i] + computed.sectionTotals.debt[i];
  const closing = computed.closing[i];
  const gap = doc.minimumCash !== null ? closing - doc.minimumCash : null;
  const here = milestones.filter((m) => m.index === i);
  const goals = computed.goals.filter((g) => g.goal.month === computed.months[i]);
  const row = (label: string, value: string, className?: string) => <p className={cn("flex justify-between gap-4 tabular-nums", className)}><span className="text-muted-foreground">{label}</span><span>{value}</span></p>;
  return (
    <div className="min-w-52 space-y-0.5 text-xs">
      <p className="font-medium">{monthLabel(computed.months[i])}{doc.useActuals ? ` · ${kind === "actual" ? "actual" : kind === "current" ? "this month, recorded so far and expected" : "forecast"}` : ""}</p>
      {row("Money in", money(moneyIn))}
      {row("Money out", money(moneyOut))}
      {row("Net cashflow", signedMoney(computed.net[i]), "font-medium")}
      <div className="my-1 border-t border-border" />
      {row("Closing cash", money(closing), "font-medium")}
      {gap !== null && row(gap < 0 ? "Below the minimum by" : "Above the minimum by", money(Math.abs(gap)), gap < 0 ? "text-destructive" : undefined)}
      {computed.savings && row("Cash + savings", money(closing + computed.savings[i]))}
      {(here.length > 0 || goals.length > 0) && <div className="my-1 border-t border-border" />}
      {here.map((m) => <p key={m.rowId + m.month}>⚑ {m.label}</p>)}
      {goals.map(({ goal, shortfall }) => <p key={goal.id} className={shortfall ? "text-destructive" : "text-emerald-700 dark:text-emerald-400"}>◆ {goal.name}: {shortfall ? `short by ${money(shortfall)}` : "reached"}</p>)}
      <p className="pt-0.5 text-muted-foreground">Click to show it in the grid</p>
    </div>
  );
}
