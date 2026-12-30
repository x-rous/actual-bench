import { useState } from "react";
import { Download, Maximize2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { localToday } from "@/features/assets-debt/lib/calendarDate";
import { downloadCsv } from "@/lib/csv";
import { fileName, resultCsv } from "../lib/exports";
import { BarChart, type BarSeries } from "@/features/financial-insights/components/charts/BarChart";
import { LineChart } from "@/features/financial-insights/components/charts/LineChart";
import { TipNote, TipProvider, TipRow, TipTitle } from "@/features/financial-insights/components/charts/Tip";
import { PillGroup } from "@/components/ui/pill-group";
import type { ToolCell, ToolResult } from "@/lib/ai/tools/definitions";
import { readableCell, readableDates, readableLabel } from "@/lib/ai/tools/readable";
import { cn } from "@/lib/utils";
import { keptLine, minorOf, moneyOutLine, putAside, type SumPart } from "../lib/visuals";

/** Draws the result of a lookup: the same figures the model was given, never the model's own. */

const isFigure = (cell: unknown) => typeof cell === "number" || (typeof cell === "string" && /^[-+]?[\d,]+(\.\d+)?%?$/.test(cell));
/** Short values stay on one line; names and notes wrap, so the figures beside them are never pushed out of sight. */
const isShort = (cell: unknown) => isFigure(cell) || (typeof cell === "string" && /^\d{4}-\d{2}(-\d{2})?$/.test(cell));
/** Where there is less room, a table with more columns than this shows each row as a small list, so nothing is off to the side. */
const MAX_COLUMNS = 6;

/** For a row with transactions behind it: what opens them. */
export type OnRow = (row: readonly ToolCell[]) => (() => void) | undefined;
/** The name of a row, which opens its transactions where it has any. */
function RowName({ text, open }: { text: string; open: (() => void) | undefined }) {
  if (!open) return text;
  return <button type="button" title="Show the transactions" onClick={open} className="cursor-pointer rounded-sm text-left underline decoration-muted-foreground/50 decoration-dotted underline-offset-2 hover:decoration-solid hover:decoration-current focus-visible:outline-2 focus-visible:outline-ring">{text}</button>;
}

function Rows({ columns, rows, openers }: { columns: string[]; rows: ToolCell[][]; openers: ((() => void) | undefined)[] }) {
  return (
    <ul className="divide-y divide-border/50">
      {rows.map((row, i) => (
        <li key={i} className="px-2 py-1.5">
          <p className="break-words font-medium text-foreground"><RowName text={readableCell(row[0])} open={openers[i]} /></p>
          <dl className="mt-0.5 grid grid-cols-[1fr_auto] gap-x-4 gap-y-0.5">
            {columns.slice(1).map((c, n) => <div key={c} className="contents"><dt className="text-muted-foreground">{readableLabel(c)}</dt><dd className={cn("text-right", isFigure(row[n + 1]) && "tabular-nums")}>{readableCell(row[n + 1])}</dd></div>)}
          </dl>
        </li>
      ))}
    </ul>
  );
}

/** Saves the rows of a result as a CSV file. */
export function SaveCsv({ result }: { result: ToolResult }) {
  if (!result.columns || !result.rows?.length) return null;
  const title = readableDates(result.title);
  return <Button variant="ghost" size="sm" className="text-muted-foreground" aria-label={`Download "${title}" as CSV`} title="Download as CSV" onClick={() => downloadCsv(fileName(title, localToday(), "csv"), resultCsv(result), { includeBom: true })}><Download />CSV</Button>;
}

/** `framed`: inside a frame that has a border of its own. */
export function ResultTable({ result, full, framed, onRow }: { result: ToolResult; full?: boolean; framed?: boolean; onRow?: OnRow }) {
  const all = result.columns;
  if (!all || !result.rows?.length) return null;
  // Under an answer the group is the first to go when there is no room, unless it tells two rows of one name apart: the source has it.
  const alike = new Set(result.rows.map((row) => row[0])).size < result.rows.length;
  const drop = !full && !alike && all.length > MAX_COLUMNS ? all.indexOf("group", 1) : -1, keep = <T,>(row: T[]) => (drop < 0 ? row : row.filter((_, i) => i !== drop));
  const columns = keep(all), rows = result.rows.map(keep), openers = result.rows.map((row) => onRow?.(row));
  // Months against accounts or categories only read as a grid, so that one scrolls instead.
  const grid = columns[0] === "month";
  const figures = columns.map((_, c) => rows.some((row) => isFigure(row[c])));
  // Too many columns for a narrow place, and room enough on the page: which of the two is drawn follows the width it has.
  const listed = columns.length > MAX_COLUMNS && !full && !grid;
  const pinned = (c: number) => grid && c === 0 && "sticky left-0";
  return (
    <div className={cn("@container min-h-0 overflow-auto", !framed && "rounded-md border border-border", !full && (framed ? "max-h-96" : "max-h-80"))} tabIndex={0} role="region" aria-label={readableDates(result.title)}>
      {listed && <div className="@3xl:hidden"><Rows columns={columns} rows={rows} openers={openers} /></div>}
      <table className={cn("w-full", listed && "hidden @3xl:table")}>
        <thead className="sticky top-0 z-10 bg-muted"><tr>{columns.map((c, i) => <th key={i} scope="col" className={cn("px-3 py-1.5 align-bottom font-medium text-muted-foreground", pinned(i) && "sticky left-0 bg-muted", figures[i] ? "text-right" : "text-left")}>{readableLabel(c)}</th>)}</tr></thead>
        <tbody>{rows.map((row, i) => <tr key={i} className="border-t border-border/50 align-top">{row.map((cell, c) => <td key={c} title={columns[c] === "notes" && !full ? readableCell(cell) : undefined} className={cn("px-3 py-1.5", pinned(c) && "sticky left-0 bg-background", isShort(cell) ? "whitespace-nowrap" : columns[c] === "notes" && !full ? "max-w-48 truncate" : "min-w-20 [overflow-wrap:anywhere]", figures[c] && "text-right", isFigure(cell) && "tabular-nums")}>{c === 0 ? <RowName text={readableCell(cell)} open={openers[i]} /> : readableCell(cell)}</td>)}</tr>)}</tbody>
      </table>
    </div>
  );
}

const COLOURS: Record<string, string> = {
  kept: "var(--fi-networth)", received: "var(--fi-income)", spent: "var(--fi-spend)", "money out": "var(--fi-spend)", "loan principal": "var(--fi-loan-principal, var(--chart-4))", "debts repaid": "var(--chart-4)", assets: "var(--fi-income)", debts: "var(--fi-spend)", "net worth": "var(--fi-networth)",
};
/** As many as a result can have columns (`MAX_SPLIT` and one more), so no two parts share a colour. */
const OTHERS = ["var(--chart-1)", "var(--chart-5)", "var(--chart-2)", "var(--chart-4)", "var(--chart-rate-change)", "var(--fi-other-liability)", "var(--chart-3)"];

/** The row that adds up the rest, as `withOthers` names it. */
const isRest = (name: string) => /^All \d+ others$/.test(name);

/** One bar for each row, for names rather than months: a long name keeps a line of its own. The rest together gets no bar, which would dwarf the others. */
function RankedBars({ rows, series }: { rows: { name: string; cells: string[]; open?: () => void }[]; series: BarSeries[] }) {
  const top = Math.max(1, ...series.flatMap((s) => s.values.map((v, i) => (isRest(rows[i].name) ? 0 : Math.abs(v ?? 0)))));
  return (
    <ul className="space-y-2">
      {rows.map((row, i) => isRest(row.name) ? <li key={i} className="flex justify-between gap-3 border-t border-border pt-2 text-muted-foreground"><span>{row.name}</span><span className="tabular-nums">{row.cells.map((c, n) => (series.length > 1 ? `${series[n].label} ${c}` : c)).join(", ")}</span></li> : (
        <li key={i}>
          <div className="flex justify-between gap-3"><span className="min-w-0 truncate" title={row.name}><RowName text={row.name} open={row.open} /></span>{series.length === 1 && <span className="shrink-0 tabular-nums">{row.cells[0]}</span>}</div>
          {series.map((s, n) => (
            <div key={s.key} className="mt-0.5 flex items-center gap-2">
              <span className="h-2 flex-1 overflow-hidden rounded-sm bg-muted/60" aria-hidden><span className="block h-full rounded-sm" style={{ width: `${(Math.abs(s.values[i] ?? 0) / top) * 100}%`, background: s.colour }} /></span>
              {series.length > 1 && <span className="w-24 shrink-0 text-right tabular-nums"><span className="sr-only">{s.label} </span>{row.cells[n]}</span>}
            </div>
          ))}
        </li>
      ))}
    </ul>
  );
}

function ResultChartView({ result, height = 220, onRow }: { result: ToolResult; height?: number; onRow?: OnRow }) {
  const { chart, columns = [], rows = [] } = result;
  if (!chart) return null;
  const at = chart.columns.map((c) => columns.indexOf(c));
  const series: BarSeries[] = chart.columns.map((c, n) => ({ key: c, label: readableLabel(c), colour: isRest(c) ? "var(--chart-3)" : COLOURS[c] ?? OTHERS[n % OTHERS.length], values: rows.map((r) => minorOf(r[at[n]])) }));
  const labels = rows.map((r) => readableCell(r[0])), partial = result.period?.partial ? rows.length - 1 : null;
  const sumAt = chart.type !== "stacked" ? -1 : Math.max(columns.indexOf("money out"), columns.lastIndexOf("total"));
  const tip = (i: number) => (
    <>
      <TipTitle>{labels[i]}{i === partial ? " (not over yet)" : ""}</TipTitle>
      {series.map((s, n) => <TipRow key={s.key} colour={s.colour} name={s.label} value={readableCell(rows[i][at[n]])} />)}
      {sumAt >= 0 && <TipNote><TipRow strong name={readableLabel(columns[sumAt])} value={readableCell(rows[i][sumAt])} /></TipNote>}
    </>
  );
  const title = readableDates(result.title);
  return (
    <div className="space-y-2">
      {series.length > 1 && <ul className="flex flex-wrap gap-x-3 gap-y-1 text-muted-foreground">{series.map((s) => <li key={s.key} className="flex items-center gap-1.5"><span className="size-2 rounded-sm" style={{ background: s.colour }} aria-hidden />{s.label}</li>)}</ul>}
      {chart.type === "ranked" ? <RankedBars rows={rows.map((r, i) => ({ name: labels[i], cells: at.map((c) => readableCell(r[c])), open: onRow?.(r) }))} series={series} />
        : <TipProvider>{chart.type === "line"
          ? <LineChart labels={labels} partialIndex={partial} series={series.map((s, n) => ({ ...s, primary: n === series.length - 1 }))} height={height} tip={tip} ariaLabel={title} />
          : <BarChart labels={labels} partialIndex={partial} series={series} stacked={chart.type === "stacked"} totals={chart.type === "stacked"} valueLabels={series.length === 1} height={height} tip={tip} ariaLabel={title} />}</TipProvider>}
      {partial !== null && chart.type !== "ranked" && <p className="text-[11px] text-muted-foreground">* Not over yet</p>}
    </div>
  );
}

function SumLine({ sum }: { sum: SumPart[] }) {
  return (
    <dl className="flex flex-wrap items-end gap-x-3 gap-y-1.5">
      {sum.map((s) => <div key={s.label} className="flex items-end gap-3">{s.sign && <span className="pb-px text-muted-foreground" aria-hidden>{s.sign}</span>}<div><dt className="text-[11px] text-muted-foreground">{s.label}</dt><dd className={cn("text-sm tabular-nums", s.sign !== "+" && s.sign !== "−" && "font-semibold")}>{s.value}</dd></div></div>)}
    </dl>
  );
}

/** What Bench shows under an answer: the household's two totals where there are two, and the chart or the table. */
export function Visual({ result, withTotals, withKept, about, onRow, action }: { /** What it covers, where no answer says so. */ about?: string; onRow?: OnRow; /** One more button, for what is drawn now. */ action?: (view: ToolResult["display"]) => React.ReactNode; result: ToolResult; /** False when an earlier one already gave the same totals. */ withTotals: boolean; /** The same for what was kept. */ withKept: boolean }) {
  const [chosen, setView] = useState(result.display), [large, setLarge] = useState(false);
  // Read again, a result can have too few rows left for a chart.
  const view = chosen === "chart" && !result.chart ? "table" : chosen;
  const sum = withTotals ? moneyOutLine(result) : null, title = readableDates(result.title), apart = putAside(result), kept = withKept ? keptLine(result) : null;
  if (result.display === "figures" && !sum && !kept) return null;
  const drawn = result.display !== "figures";
  const buttons = drawn && <>
    {result.chart && <PillGroup value={view as "chart" | "table"} onChange={setView} options={[{ value: "chart", label: "Chart" }, { value: "table", label: "Table" }]} />}
    <SaveCsv result={result} />
  </>, own = action?.(view);
  const heading = (text: React.ReactNode, end: React.ReactNode, className?: string) => <div className={cn("flex min-h-10 shrink-0 flex-wrap items-center justify-between gap-x-3 gap-y-1 border-b border-border py-1 pr-1.5 pl-3", className)}>{text}<div className="flex max-w-full flex-wrap items-center gap-1">{end}</div></div>;
  const totals = (kept || sum) && (
    <div className="shrink-0 space-y-2 p-3">
      {kept && <div className="space-y-1"><SumLine sum={kept.sum} />{kept.average && <p className="text-muted-foreground">{kept.average}.</p>}</div>}
      {sum && <SumLine sum={sum} />}
      {sum && apart.length > 0 && <p className="text-muted-foreground">Apart from these: {apart.join(", ")}.</p>}
    </div>
  );
  const listed = result.listed && drawn && <p className="shrink-0 border-t border-border px-3 py-2 text-muted-foreground">{result.listed.shown} of {result.listed.of} listed.</p>;
  return (
    <figure className="overflow-hidden rounded-lg border border-border text-xs">
      {heading(<figcaption className="min-w-0 flex-[1_1_12rem] leading-tight font-medium">{title}{about && <span className="block text-[11px] font-normal text-muted-foreground">{about}</span>}</figcaption>, <>{buttons}{own}{drawn && <Button variant="ghost" size="icon-sm" className="text-muted-foreground" aria-label={`Expand "${title}"`} title="Expand" onClick={() => setLarge(true)}><Maximize2 /></Button>}</>)}
      {totals}
      {view === "chart" ? <div className={cn("p-3", totals && "pt-1")}><ResultChartView result={result} onRow={onRow} /></div> : view === "table" ? <div className={cn(totals && "border-t border-border")}><ResultTable result={result} framed onRow={onRow} /></div> : null}
      {listed}
      {drawn && (
        <Dialog open={large} onOpenChange={setLarge}>
          <DialogContent className="flex max-h-[90dvh] max-w-[calc(100vw-2rem)] flex-col gap-0 overflow-hidden p-0 text-xs sm:max-w-[min(100vw-4rem,1400px)]">
            {heading(<DialogTitle className="min-w-0 flex-[1_1_12rem] text-sm font-semibold">{title}</DialogTitle>, buttons, "pr-11")}
            {totals}
            <div className="flex min-h-0 flex-col overflow-auto">{view === "chart" ? <div className="p-4"><ResultChartView result={result} height={420} onRow={onRow} /></div> : <ResultTable result={result} full framed onRow={onRow} />}</div>
            {listed}
          </DialogContent>
        </Dialog>
      )}
    </figure>
  );
}
