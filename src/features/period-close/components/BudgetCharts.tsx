"use client";
import type { ReactNode } from "react";
import { TipProvider } from "@/features/financial-insights/components/charts/Tip";
import { Waterfall } from "@/features/financial-insights/components/charts/Waterfall";
import { cn } from "@/lib/utils";
import { Opens, type Open } from "./BudgetDrill";
import { money } from "./shared";

export const signed = (minor: number) => `${minor > 0 ? "+" : ""}${money(minor)}`;
const WITHIN = "bg-[var(--chart-1)]", ABOVE = "bg-amber-600";

/** A chart as a list: a name, its bar and its figure, so it says the same without the bar. */
function Chart({ title, note, legend, children }: { title: string; note?: string; legend?: ReactNode; children: ReactNode }) {
  return <section aria-label={title} className="min-w-0 px-4 py-3"><h3 className="text-sm font-semibold">{title}</h3><div className="flex flex-wrap gap-x-4 pb-2 text-xs text-muted-foreground">{note}{legend}</div><ul className="space-y-1 text-[13px]">{children}</ul></section>;
}
const Line = ({ name, title, value, children }: { name: string; title: string; value: ReactNode; children: ReactNode }) => (
  <li title={title} className="grid grid-cols-[minmax(8rem,13rem)_minmax(0,1fr)_auto] items-center gap-x-3 rounded-sm hover:bg-muted/50"><span className="truncate">{name}</span><span aria-hidden className="relative h-5">{children}</span><span className="min-w-20 text-right font-medium tabular-nums">{value}</span></li>
);
const Bar = ({ from, to, className }: { from: number; to: number; className: string }) => <span className={cn("absolute inset-y-[3px] rounded-xs", className)} style={{ left: `${from}%`, width: `max(2px, ${Math.max(0, to - from)}%)` }} />;
const Key = ({ className, children }: { className: string; children: ReactNode }) => <span className="inline-flex items-center gap-1.5"><span aria-hidden className={className} />{children}</span>;

export type Step = { name: string; /** What it adds, or the whole of it. */ minor: number; whole?: boolean; open?: Open };
/** How one figure became another: each column begins where the one before it ended. */
export function StepsChart({ title, note, steps }: { title: string; note: string; steps: readonly Step[] }) {
  const of = (key: string) => steps.find((s) => s.name === key)?.open;
  return <section aria-label={title} className="min-w-0 px-4 py-3"><h3 className="text-sm font-semibold">{title}</h3>
    <div className="flex flex-wrap gap-x-4 pb-2 text-xs text-muted-foreground">{note}<Key className="size-2.5 rounded-xs bg-[var(--fi-up)]">Raises it</Key><Key className="size-2.5 rounded-xs bg-[var(--fi-down)]">Lowers it</Key></div>
    <TipProvider><Waterfall ariaLabel={title} height={250} steps={steps.map((s) => ({ key: s.name, label: s.name, kind: s.whole ? "total" as const : "delta" as const, amountMinor: s.minor, opens: s.open?.shows }))} canSelect={(s) => s.amountMinor !== 0 && !!s.opens} onSelect={(s) => of(s.key)?.run()} /></TipProvider>
  </section>;
}

export type Spent = { name: string; spentMinor: number; planMinor: number; /** The part that is above the plan, or that nothing covers. */ aboveMinor: number; open?: Open };
/** What was spent in each group, and how much of it the plan did not hold. */
export function GroupsChart({ title, groups, words }: { title: string; groups: readonly Spent[]; words: { within: string; above: string; plan: string } }) {
  const most = Math.max(1, ...groups.flatMap((g) => [g.spentMinor, g.planMinor])), at = (n: number) => (Math.max(0, n) / most) * 100;
  return <Chart title={title} legend={<><Key className={cn("size-2.5 rounded-xs", WITHIN)}>{words.within}</Key><Key className={cn("size-2.5 rounded-xs", ABOVE)}>{words.above}</Key><Key className="h-3 w-0.5 bg-foreground">{words.plan}</Key></>}>{groups.map((g) => { const within = Math.max(0, g.spentMinor - g.aboveMinor); return (
    <Line key={g.name} name={g.name} title={`${g.name}: spent ${money(g.spentMinor)}, ${words.plan.toLowerCase()} ${money(g.planMinor)}${g.aboveMinor > 0 ? `, ${words.above.toLowerCase()} ${money(g.aboveMinor)}` : ""}`} value={<Opens open={g.open} about={`${g.name}, ${money(g.spentMinor)}`}>{money(g.spentMinor)}</Opens>}>
      {within > 0 && <Bar from={0} to={at(within)} className={WITHIN} />}{g.aboveMinor > 0 && <Bar from={at(within) + (within > 0 ? 0.5 : 0)} to={at(within + g.aboveMinor)} className={ABOVE} />}<span className="absolute inset-y-0 w-0.5 bg-foreground" style={{ left: `min(${at(g.planMinor)}%, calc(100% - 2px))` }} /></Line>); })}</Chart>;
}
