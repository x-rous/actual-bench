"use client";

import { memo, useId, useMemo } from "react";
import { PillGroup } from "@/components/ui/pill-group";
import { Select } from "@/components/ui/select";
import { compactAxis, money, signedMoney } from "@/features/financial-insights/format";
import { scaleY } from "@/features/financial-insights/components/charts/BarChart";
import { useTip } from "@/features/financial-insights/components/charts/Tip";
import { savingsOnBasis, type Computed, type MonthKind } from "@/lib/cashflow-planning/engine";
import { monthLabel } from "@/lib/cashflow-planning/months";
import type { PlanDocument, SavingsBasis } from "@/lib/cashflow-planning/types";
import { LABEL_WIDTH, monthIndexesOf, type Column, type ColumnLayout } from "../lib/view";

/**
 * The chart over the grid: one bar per grid column, drawn in the grid's own scroll area so each bar sits exactly above its
 * column. **Balance** is the closing cash of each month (savings stacked on top when asked for); **Flows** is what came in and
 * what went out, by section, with the net as a dot. In the months view a year's Total column carries a tick at the year-end
 * balance; in the years view every bar is a year. Actual, this month and the forecast differ in fill as well as colour; a
 * month below the minimum is hatched. The scale fits the columns on screen (the rail shows the whole plan), and its axis says so.
 */

export type ChartMode = "balance" | "flows";

export const CHART_HEIGHT = 88;
const TOP = 12, BOTTOM = 4;
/** Recorded figures are "written in ink", as in the grid's month headers; the forecast is grey. */
const INK = "fill-[#1d4ed8] dark:fill-blue-300";

type Props = {
  doc: PlanDocument; computed: Computed; columns: Column[]; layout: ColumnLayout;
  /** The columns drawn (on screen plus the overscan). */
  lo: number; hi: number;
  /** The columns on screen, which set the scale. */
  scaleLo: number; scaleHi: number;
  mode: ChartMode; onMode: (mode: ChartMode) => void;
  basis: SavingsBasis; onBasis: (basis: SavingsBasis) => void;
  hoverKey: string | null; activeKey: string | null;
  onHover: (key: string | null) => void; onPick: (key: string) => void;
};

/** What a column stands for in the chart: a month, or a year read at its last month (balance) or summed (flows). */
type Bar = { column: Column; c: number; kind: MonthKind; last: number; below: boolean; glyph: string | null; cash: number; usable: number; locked: number; flows: { income: number; expenses: number; savings: number; debt: number; net: number } };

const FLOW_COLOUR = { income: "var(--color-emerald-500)", expenses: "var(--color-red-500)", savings: "var(--color-blue-500)", debt: "var(--color-amber-500)" } as const;
const FLOW_LABEL = { income: "Income", expenses: "Spent", savings: "Saved", debt: "Debt" } as const;
const KIND_WORD: Record<MonthKind, string> = { actual: "actual", current: "this month", forecast: "forecast" };

function barOf(doc: PlanDocument, computed: Computed, column: Column, c: number, basis: SavingsBasis): Bar {
  const indexes = monthIndexesOf(column);
  const last = indexes[indexes.length - 1];
  const kinds = indexes.map((i) => computed.kinds[i]);
  const kind: MonthKind = !doc.useActuals ? "forecast" : kinds.includes("current") ? "current" : kinds.every((k) => k === "actual") ? "actual" : "forecast";
  const sum = (values: readonly number[]) => indexes.reduce((total, i) => total + (values[i] ?? 0), 0);
  const savings = savingsOnBasis(basis, computed.savings, computed.lockedSavings, last);
  const locked = basis === "total" ? computed.lockedSavings?.[last] ?? 0 : 0;
  // Only a starting balance is marked: it moves the bar without being income. Moved transactions are marked in the grid's cells.
  const glyphs = [indexes.some((i) => computed.startingBalances[i] !== 0) ? "A starting balance was recorded (an account joined the plan's cash); it is not income" : null].filter(Boolean);
  return {
    column, c, kind, last, below: indexes.some((i) => computed.belowMinimum[i]), glyph: glyphs.length ? glyphs.join(". ") : null,
    cash: computed.closing[last], usable: savings - locked, locked,
    flows: { income: sum(computed.sectionTotals.income), expenses: -sum(computed.sectionTotals.expenses), savings: -sum(computed.sectionTotals.savings), debt: -sum(computed.sectionTotals.debt), net: sum(computed.net) },
  };
}

/** The pieces of a flows bar, stacked up from zero (money in) and down from zero (money out). */
function stack(flows: Bar["flows"]): { key: keyof typeof FLOW_COLOUR; from: number; to: number; value: number }[] {
  let up = 0, down = 0;
  return (["income", "expenses", "savings", "debt"] as const).flatMap((key) => {
    const value = flows[key];
    if (value === 0) return [];
    if (value > 0) { const from = up; up += value; return [{ key, from, to: up, value }]; }
    const from = down; down += value; return [{ key, from, to: down, value }];
  });
}

export const ColumnChart = memo(function ColumnChart({ doc, computed, columns, layout, lo, hi, scaleLo, scaleHi, mode, onMode, basis, onBasis, hoverKey, activeKey, onHover, onPick }: Props) {
  const uid = useId().replace(/[^a-zA-Z0-9]/g, "");
  const { show, hide } = useTip();
  const years = columns.length > 0 && columns.every((c) => c.kind === "year");
  // Months view: a bar per month and a tick per year's Total. Years view: a bar per year.
  const barColumn = (column: Column) => (years ? column.kind === "year" : column.kind === "month");
  const shown: SavingsBasis = computed.savings === null ? "cash" : basis === "usable" && computed.lockedSavings === null ? "total" : basis;

  const bars = useMemo(() => columns.map((column, c) => barOf(doc, computed, column, c, shown)), [doc, computed, columns, shown]);
  const scale = useMemo(() => {
    let lowest = 0, highest = 0;
    // The months on screen set the scale: the rail above shows the whole plan, this chart is the close-up beside the figures.
    for (const bar of bars.slice(scaleLo, scaleHi + 1)) {
      if (!barColumn(bar.column)) continue;
      if (mode === "balance") {
        lowest = Math.min(lowest, bar.cash);
        highest = Math.max(highest, Math.max(0, bar.cash) + bar.usable + bar.locked, bar.cash);
      } else {
        const pieces = stack(bar.flows);
        for (const p of pieces) { lowest = Math.min(lowest, p.to); highest = Math.max(highest, p.to); }
        lowest = Math.min(lowest, bar.flows.net); highest = Math.max(highest, bar.flows.net);
      }
    }
    if (mode === "balance" && doc.minimumCash !== null) { lowest = Math.min(lowest, doc.minimumCash); highest = Math.max(highest, doc.minimumCash); }
    const pad = (highest - lowest || 1) * 0.06;
    return scaleY(lowest < 0 ? lowest - pad : 0, highest + pad, CHART_HEIGHT, TOP, BOTTOM, 3);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- barColumn follows `years`, which follows `columns`
  }, [bars, scaleLo, scaleHi, mode, doc.minimumCash, years]);
  const { y, marks } = scale;
  const axis = compactAxis(marks);
  const base = y(0);
  const width = Math.max(1, layout.total);

  const tip = (bar: Bar) => {
    const title = bar.column.kind === "month" ? monthLabel(bar.column.month) : `${bar.column.year}${bar.column.kind === "year" && !years ? " (year end)" : ""}`;
    return (
      <div className="space-y-0.5 text-xs">
        <p className="font-medium">{title}{doc.useActuals ? ` · ${KIND_WORD[bar.kind]}` : ""}</p>
        {mode === "balance" ? (
          <>
            <p className="tabular-nums">Closing cash {money(bar.cash)}</p>
            {shown !== "cash" && <p className="tabular-nums text-muted-foreground">{shown === "usable" ? "+ savings you can use" : "+ all savings"} {money(bar.usable + bar.locked)}</p>}
            {bar.below && doc.minimumCash !== null && <p className="text-destructive">Below the minimum of {money(doc.minimumCash)}</p>}
          </>
        ) : (
          <>
            {(["income", "expenses", "savings", "debt"] as const).map((key) => bar.flows[key] !== 0 && <p key={key} className="tabular-nums">{FLOW_LABEL[key]} {signedMoney(bar.flows[key])}</p>)}
            <p className="tabular-nums font-medium">Net {signedMoney(bar.flows.net)}</p>
          </>
        )}
        {bar.glyph && <p className="text-muted-foreground">{bar.glyph}.</p>}
        <p className="text-muted-foreground">Click to see this {bar.column.kind === "month" ? "month" : "year"}&apos;s summary.</p>
      </div>
    );
  };

  const drawn = bars.slice(lo, hi + 1);
  const opacityOf = (kind: MonthKind) => (kind === "actual" ? 0.9 : kind === "current" ? 0.6 : 0.28);

  return (
    <div className="sticky top-0 z-[35] flex border-b border-border bg-background" style={{ height: CHART_HEIGHT, width: LABEL_WIDTH + width }}>
      <div className="sticky left-0 z-10 flex shrink-0 border-r border-border bg-background" style={{ width: LABEL_WIDTH }}>
        <div className="flex min-w-0 flex-1 flex-col justify-between gap-1 px-2 py-1.5 text-[11px]">
          <div className="flex items-center gap-1.5">
            <PillGroup<ChartMode> options={[{ value: "balance", label: "Balance", title: "Closing cash at the end of each month" }, { value: "flows", label: "Flows", title: "Money in and out each month, by section, with the net" }]} value={mode} onChange={onMode} />
            {mode === "balance" && computed.savings !== null && (
              <Select size="sm" className="h-6 min-w-0 flex-1 text-[11px]" value={shown} title="What the bars count" aria-label="What the bars count" onValueChange={(v) => onBasis(v as SavingsBasis)}
                options={[{ value: "cash", label: "Cash" }, ...(computed.lockedSavings !== null ? [{ value: "usable", label: "+ usable savings" }] : []), { value: "total", label: computed.lockedSavings !== null ? "+ all savings" : "+ savings" }]} />
            )}
          </div>
          <ul className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-muted-foreground" aria-label="Chart key">
            {mode === "balance" ? (
              <>
                {doc.useActuals && <li className="flex items-center gap-1"><span aria-hidden className="inline-block size-2.5 rounded-[2px] bg-[#1d4ed8] dark:bg-blue-300" />Actual</li>}
                <li className="flex items-center gap-1"><span aria-hidden className="inline-block size-2.5 rounded-[2px] border border-muted-foreground bg-muted-foreground/25" />Forecast</li>
                {shown !== "cash" && <li className="flex items-center gap-1"><span aria-hidden className="inline-block size-2.5 rounded-[2px] bg-[var(--chart-2)] opacity-50" />Savings</li>}
                {doc.minimumCash !== null && <li className="flex items-center gap-1"><svg width="10" height="10" aria-hidden><rect width="10" height="10" fill={`url(#${uid}-below)`} stroke="var(--destructive)" /></svg>Below minimum</li>}
              </>
            ) : (
              <>{(["income", "expenses", "savings", "debt"] as const).map((key) => <li key={key} className="flex items-center gap-1"><span aria-hidden className="inline-block size-2 rounded-full" style={{ background: FLOW_COLOUR[key] }} />{FLOW_LABEL[key]}</li>)}<li className="flex items-center gap-1"><span aria-hidden className="inline-block size-1.5 rounded-full bg-foreground" />Net</li></>
            )}
          </ul>
        </div>
        <div className="relative w-11 shrink-0" aria-hidden>
          {marks.map((v, k) => <span key={v} className="absolute right-1.5 -translate-y-1/2 text-[10px] tabular-nums text-muted-foreground" style={{ top: y(v) }}>{axis[k]}</span>)}
        </div>
      </div>
      <svg width={width} height={CHART_HEIGHT} className="block shrink-0" role="img" aria-label={mode === "balance" ? "Closing cash of each column in the grid" : "Money in and out of each column in the grid"}>
        <defs>
          <pattern id={`${uid}-below`} width="5" height="5" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
            <rect width="5" height="5" fill="var(--destructive)" opacity="0.22" /><line x1="0" y1="0" x2="0" y2="5" stroke="var(--destructive)" strokeWidth="1.6" />
          </pattern>
          <pattern id={`${uid}-locked`} width="5" height="5" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
            <rect width="5" height="5" fill="var(--chart-2)" opacity="0.18" /><line x1="0" y1="0" x2="0" y2="5" stroke="var(--chart-2)" strokeWidth="1.2" strokeOpacity="0.7" />
          </pattern>
        </defs>
        {marks.map((v) => <line key={v} x1={0} x2={width} y1={y(v)} y2={y(v)} stroke="var(--border)" strokeOpacity={0.55} />)}
        {drawn.map((bar) => {
          const x = layout.starts[bar.c], w = layout.widths[bar.c];
          const highlight = bar.column.key === hoverKey || bar.column.key === activeKey;
          return highlight ? <rect key={`h${bar.column.key}`} x={x + 1} y={1} width={w - 2} height={CHART_HEIGHT - 2} rx={3} fill="var(--accent)" stroke={bar.column.key === activeKey ? "var(--primary)" : "none"} strokeOpacity={0.6} /> : null;
        })}
        {drawn.map((bar) => {
          const x = layout.starts[bar.c], w = layout.widths[bar.c];
          const bw = Math.min(w * 0.62, 58), bx = x + (w - bw) / 2;
          // The first column of a year (after the one before it) gets a faint divider.
          const yearStart = bar.c > 0 && (bar.column.kind === "year" ? years : bar.column.month.endsWith("-01") && columns[bar.c - 1]?.kind === "month");
          const divider = yearStart ? <line x1={x} x2={x} y1={0} y2={CHART_HEIGHT} stroke="var(--border)" /> : null;
          if (!barColumn(bar.column)) {
            // A year's Total in the months view: the year-end balance as a tick, so the scale stays the months'.
            return (
              <g key={bar.column.key}>
                <rect x={x} y={0} width={w} height={CHART_HEIGHT} fill="var(--muted)" opacity={0.6} />
                {mode === "balance" && <line x1={bx} x2={bx + bw} y1={y(bar.cash)} y2={y(bar.cash)} stroke="var(--foreground)" strokeOpacity={0.55} strokeWidth={2.5} strokeLinecap="round" />}
              </g>
            );
          }
          // Actual in ink blue, this month in ink blue with the amber of its header, the forecast grey and outlined.
          const recorded = bar.kind !== "forecast";
          const outline = bar.below ? "var(--destructive)" : bar.kind === "current" ? "var(--color-amber-500)" : bar.kind === "forecast" ? "var(--muted-foreground)" : "none";
          return (
            <g key={bar.column.key}>
              {divider}
              {mode === "balance" ? (
                <>
                  <rect x={bx} y={Math.min(base, y(bar.cash))} width={bw} height={Math.max(1, Math.abs(y(bar.cash) - base))} rx={2}
                    className={bar.below || !recorded ? undefined : INK} fill={bar.below ? `url(#${uid}-below)` : recorded ? undefined : "var(--muted-foreground)"}
                    fillOpacity={bar.below ? 1 : recorded ? opacityOf(bar.kind) : 0.22} stroke={outline} strokeWidth={bar.kind === "current" ? 1.5 : 1} />
                  {bar.usable > 0 && <rect x={bx} y={y(Math.max(0, bar.cash) + bar.usable)} width={bw} height={Math.max(0.5, base - y(bar.usable))} fill="var(--chart-2)" fillOpacity={bar.kind === "actual" ? 0.45 : 0.25} />}
                  {bar.locked > 0 && <rect x={bx} y={y(Math.max(0, bar.cash) + bar.usable + bar.locked)} width={bw} height={Math.max(0.5, base - y(bar.locked))} fill={`url(#${uid}-locked)`} />}
                </>
              ) : (
                <>
                  {stack(bar.flows).map((piece) => (
                    <rect key={piece.key} x={bx} y={y(Math.max(piece.from, piece.to))} width={bw} height={Math.max(0.5, Math.abs(y(piece.from) - y(piece.to)))}
                      fill={FLOW_COLOUR[piece.key]} fillOpacity={opacityOf(bar.kind) + (bar.kind === "forecast" ? 0.2 : 0)} stroke={bar.kind === "actual" ? "none" : FLOW_COLOUR[piece.key]} strokeWidth={0.75} />
                  ))}
                  <circle cx={x + w / 2} cy={y(bar.flows.net)} r={3.2} fill="var(--foreground)" stroke="var(--background)" strokeWidth={1} />
                </>
              )}
              {bar.kind === "current" && doc.useActuals && <text x={x + w / 2} y={9} textAnchor="middle" className="fill-amber-700 text-[10px] font-medium dark:fill-amber-300">Today</text>}
              {bar.glyph && <text x={bx + bw} y={9} textAnchor="end" className="fill-muted-foreground text-[10px]"><title>{bar.glyph}</title>◦</text>}
            </g>
          );
        })}
        {base > TOP && base < CHART_HEIGHT - BOTTOM && marks[0] < 0 && <line x1={0} x2={width} y1={base} y2={base} stroke="var(--muted-foreground)" strokeWidth={1} />}
        {mode === "balance" && doc.minimumCash !== null && <line x1={0} x2={width} y1={y(doc.minimumCash)} y2={y(doc.minimumCash)} stroke="var(--destructive)" strokeWidth={1} strokeDasharray="3 3" />}
        {drawn.map((bar) => {
          const x = layout.starts[bar.c], w = layout.widths[bar.c];
          return (
            <rect key={`t${bar.column.key}`} x={x} y={0} width={w} height={CHART_HEIGHT} fill="transparent" className="cursor-pointer"
              onMouseEnter={() => onHover(bar.column.key)} onMouseMove={(e) => show(tip(bar), e)} onMouseLeave={() => { onHover(null); hide(); }} onClick={() => onPick(bar.column.key)} />
          );
        })}
      </svg>
    </div>
  );
});
