"use client";
import { useState } from "react";
import { PillGroup } from "@/components/ui/pill-group";
import { Button } from "@/components/ui/button";
import { emptyFilterState } from "@/components/transactions/transactionPickerQuery";
import { emptyFilter } from "@/features/transactions/lib/startingViews";
import type { Evidence, Tone } from "@/lib/period-close/model";
import { cn } from "@/lib/utils";
import { count } from "../lib/checks";
import { Figures, number, State, Table, type Live } from "./Evidence";
import { FixButton, money, TONE } from "./shared";

type Budget = NonNullable<Evidence["budget"]>;
type Row = Budget["rows"][number];
const STATE: Record<Row["state"], [Tone, string]> = { over: ["look", "Over plan"], unplanned: ["look", "Without a plan"], on: ["good", "On plan"], under: ["good", "Under plan"], covered: ["good", "Covered"], carried: ["quiet", "Carried over"], uncovered: ["look", "Not covered"] };
const PLAN = { income: "Income", spending: "Spending", net: "Net" }, AMOUNT = { income: "Income", assigned: "Assigned", spent: "Spent", available: "Available", "to-budget": "To budget" };
const isOver = (r: Row) => r.state === "over" || r.state === "unplanned" || r.state === "uncovered";
/** How much a category is over: past its plan, or what nothing covers. */
const overBy = (r: Row) => (r.state === "uncovered" ? 0 - r.balanceMinor : r.spentMinor - r.plannedMinor);
const LARGEST = 5, LISTED = 25;

/** The budget of the month in Budget Cockpit's own figures: how it did as a whole, what made the difference, and every category. */
export function BudgetReview({ budget, month, live }: { budget: Budget; month: string; live: Live | null }) {
  const tracking = budget.mode === "tracking", over = budget.rows.filter(isOver).sort((a, b) => overBy(b) - overBy(a)), total = over.reduce((n, r) => n + overBy(r), 0), [shown, setShown] = useState<"review" | "all">(over.length ? "review" : "all"), [all, setAll] = useState(false);
  const unplanned = over.filter((r) => r.state === "unplanned").reduce((n, r) => n + overBy(r), 0), spending = budget.plan.find((p) => p.name === "spending"), rows = shown === "review" ? over : [...budget.rows].sort((a, b) => a.group.localeCompare(b.group) || a.name.localeCompare(b.name)), hidden = tracking ? budget.rows.filter((r) => r.hidden && r.spentMinor).length : 0;
  return <>
    {!tracking && <Figures items={[...budget.amounts.map((a) => ({ label: AMOUNT[a.name], value: money(a.minor), tone: a.minor < 0 && (a.name === "available" || a.name === "to-budget") ? ("look" as const) : undefined })), { label: "Not covered", value: money(total), tone: total ? "look" : undefined }]} />}
    <div className="grid gap-x-10 gap-y-5 @5xl:grid-cols-[minmax(0,24rem)_minmax(0,1fr)]">
      <div className="min-w-0 space-y-5">
        {tracking && <section aria-label="Planned and actual" className="space-y-2">
          <Table caption="Planned and actual" heads={[{ label: "The month", wide: true }, { label: "Planned", right: true }, { label: "Actual", right: true }, { label: "Difference", right: true }]}>
            {budget.plan.map((p) => <tr key={p.name} className={cn(p.name === "net" && "font-semibold")}><td>{PLAN[p.name]}</td><td className={number}>{money(p.plannedMinor)}</td><td className={number}>{money(p.actualMinor)}</td><td className={cn(number, p.differenceMinor < 0 && TONE.look, p.differenceMinor > 0 && TONE.good)}>{signed(p.differenceMinor)}</td></tr>)}
          </Table>
          {spending && spending.plannedMinor > 0 && <div className="space-y-1"><Bar part={spending.actualMinor} of={Math.max(spending.plannedMinor, spending.actualMinor)} over={spending.differenceMinor < 0} /><p className="text-xs text-muted-foreground">{Math.round((spending.actualMinor / spending.plannedMinor) * 100)}% of planned spending used</p></div>}
        </section>}
        {over.length > 0 && <section aria-label="What made the difference" className="space-y-2">
          <div><h3 className="text-[13px] font-semibold">{tracking ? "Largest overruns" : "Largest shortfalls"}</h3>
            <p className="text-xs text-muted-foreground">{count(over.length, "category", "categories")}, {money(total)} together{tracking && total > 0 && `: ${money(total - unplanned)} over a plan, ${money(unplanned)} without one. Other categories can be under their plan, so this is not the result of the month.`}</p></div>
          <ul className="space-y-2 text-[13px]">{[...over.slice(0, LARGEST).map((r) => ({ key: r.id, name: r.name, minor: overBy(r), rest: false })), ...(over.length > LARGEST ? [{ key: "rest", name: `${count(over.length - LARGEST, "other category", "other categories")}`, minor: over.slice(LARGEST).reduce((n, r) => n + overBy(r), 0), rest: true }] : [])].map((b, _, bars) => (
            <li key={b.key} className="space-y-1"><span className="flex items-baseline justify-between gap-3"><span className="min-w-0 break-words">{b.name}</span><span className="tabular-nums">{money(b.minor)}</span></span><Bar part={b.minor} of={Math.max(...bars.map((x) => x.minor))} over={!b.rest} /></li>))}</ul>
        </section>}
        {!over.length && <p className="text-[13px]"><State tone="good">{tracking ? "No category is over its plan" : "Every category is covered"}</State></p>}
      </div>
      <section aria-label="Categories" className="min-w-0 space-y-1">
        <div className="flex flex-wrap items-center gap-2"><h3 className="text-[13px] font-semibold">Categories</h3><PillGroup options={[{ value: "review", label: `Needs review ${over.length}` }, { value: "all", label: `All ${budget.rows.length}` }]} value={shown} onChange={(v) => { setShown(v); setAll(false); }} /></div>
        {rows.length > 0 ? <Table caption={shown === "review" ? "Categories to review" : "All categories"} heads={[{ label: "Category", wide: true }, { label: tracking ? "Planned" : "Assigned", right: true }, { label: tracking ? "Actual" : "Spent", right: true }, { label: tracking ? "Difference" : "Available", right: true }, { label: "Status" }, ...(live ? [{ label: "Open", quiet: true }] : [])]}>
          {(all ? rows : rows.slice(0, LISTED)).map((r) => { const [tone, word] = STATE[r.state], last = tracking ? r.plannedMinor - r.spentMinor : r.balanceMinor; return (
            <tr key={r.id}><td className="min-w-40"><span>{r.name}</span>{r.hidden && <span className="text-muted-foreground"> (hidden)</span>}</td><td className={number}>{money(r.plannedMinor)}</td><td className={number}>{money(r.spentMinor)}</td><td className={cn(number, isOver(r) && TONE.look)}>{tracking ? signed(last) : money(last)}</td><td><State tone={tone}>{word}</State></td>
              {live && <td className="text-right"><FixButton quiet fix={{ label: "View transactions", to: "filter", filter: emptyFilter({ base: emptyFilterState({ date: { preset: "custom", from: live.span.start, to: live.span.cutoff }, categories: { ids: [r.id], not: false, uncategorized: false } }), closed: true }) }} about={`${r.name}, ${month}`} onFix={live.onFix} /></td>}</tr>); })}
        </Table> : <p className="py-2 text-[13px] text-muted-foreground">{shown === "review" ? "No category needs review." : "No category had anything planned or spent."}</p>}
        {rows.length > LISTED && <Button size="xs" variant="ghost" className="-ml-2" onClick={() => setAll(!all)}>{all ? "Show fewer" : `Show all ${rows.length}`}</Button>}
        {hidden > 0 && <p className="text-xs text-muted-foreground">{count(hidden, "hidden category has", "hidden categories have")} spending that Actual leaves out of the totals.</p>}
      </section>
    </div>
  </>;
}
const signed = (minor: number) => `${minor > 0 ? "+" : ""}${money(minor)}`;
/** A share of something. The figure is beside it in words, so it says nothing by itself. */
const Bar = ({ part, of, over }: { part: number; of: number; over: boolean }) => <span aria-hidden className="block h-1.5 overflow-hidden rounded-full bg-muted"><span className={cn("block h-full rounded-full", over ? "bg-amber-600 dark:bg-amber-500" : "bg-foreground/40")} style={{ width: `${of > 0 ? Math.min(100, Math.max(1, (part / of) * 100)) : 0}%` }} /></span>;
