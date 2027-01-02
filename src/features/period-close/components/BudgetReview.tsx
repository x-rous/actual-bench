"use client";
import { useState, type ReactNode } from "react";
import { ChevronDown, ChevronRight } from "lucide-react";
import { PillGroup } from "@/components/ui/pill-group";
import { Button } from "@/components/ui/button";
import type { Evidence, Tone } from "@/lib/period-close/model";
import { cn } from "@/lib/utils";
import { count } from "../lib/checks";
import { GroupsChart, signed, StepsChart, type Spent } from "./BudgetCharts";
import { Opens, useBudgetDrill } from "./BudgetDrill";
import type { Live } from "./Evidence";
import { Figures, Note, number, State, Table, type Figure } from "./parts";
import { money, TONE } from "./shared";

type Budget = NonNullable<Evidence["budget"]>;
type Row = Budget["rows"][number];
const STATE: Record<Row["state"], [Tone, string]> = { over: ["look", "Over plan"], unplanned: ["look", "Without a plan"], on: ["good", "On plan"], under: ["good", "Under plan"], covered: ["good", "Covered"], carried: ["quiet", "Carried over"], uncovered: ["look", "Not covered"] };
const PLAN = { income: "Income", spending: "Spending", net: "Net" }, AMOUNT = { income: "Income", assigned: "Assigned", spent: "Spent", available: "Available", "to-budget": "To budget" };
const isOver = (r: Row) => r.state === "over" || r.state === "unplanned" || r.state === "uncovered";
/** How much a category is over: past its plan, or what nothing covers. */
const overBy = (r: Row) => (r.state === "uncovered" ? 0 - r.balanceMinor : r.spentMinor - r.plannedMinor);
const add = (rows: readonly Row[], of: (r: Row) => number) => rows.reduce((n, r) => n + of(r), 0);
/** How many groups the chart shows by name. */
const CHARTED = 10;

/** A figure of the strip that can be opened. */
export type FigureKey = "income" | "income-difference" | "spending" | "spending-difference" | "spent" | "available" | "uncovered";
const PLAIN = (_: FigureKey, text: string): ReactNode => text;

/** The budget's own figures: the result of the month, with what was planned where the budget is a plan. */
export function budgetFigures(budget: Budget, shown: (key: FigureKey, text: string) => ReactNode = PLAIN): Figure[] {
  if (budget.mode === "tracking") return budget.plan.map((p) => {
    const difference = <span className={cn(p.differenceMinor < 0 && TONE.look, p.differenceMinor > 0 && TONE.good)}>{p.name !== "net" && (p.plannedMinor || p.actualMinor) ? shown(`${p.name}-difference`, signed(p.differenceMinor)) : signed(p.differenceMinor)}</span>;
    return { label: PLAN[p.name], value: p.name !== "net" && p.actualMinor ? shown(p.name, money(p.actualMinor)) : money(p.actualMinor), note: <>Planned {money(p.plannedMinor)}, {difference}</> };
  });
  const short = add(budget.rows.filter(isOver), overBy), OPENED: Partial<Record<keyof typeof AMOUNT, FigureKey>> = { income: "income", spent: "spent", available: "available" };
  return [...budget.amounts.map((a): Figure => { const key = OPENED[a.name]; return { label: AMOUNT[a.name], value: key && a.minor ? shown(key, money(a.minor)) : money(a.minor), tone: a.minor < 0 && (a.name === "available" || a.name === "to-budget") ? "look" : undefined }; }), { label: "Not covered", value: short ? shown("uncovered", money(short)) : money(short), tone: short ? "look" : undefined }];
}

/** The budget of the month in Budget Cockpit's own figures: how it did as a whole, what made the difference, and every category in its group. */
export function BudgetReview({ budget, month, live }: { budget: Budget; month: string; live: Live | null }) {
  const tracking = budget.mode === "tracking", over = budget.rows.filter(isOver), total = add(over, overBy), /** Actual leaves the hidden ones out of the totals. */ counts = (r: Row) => !(tracking && r.hidden);
  const groups = [...new Set(budget.rows.map((r) => r.group))].map((name) => { const all = budget.rows.filter((r) => r.group === name), rows = all.filter(counts), review = all.filter(isOver); return { name, all, review, overMinor: add(review, overBy), planned: add(rows, (r) => r.plannedMinor), spent: add(rows, (r) => r.spentMinor), balance: add(rows, (r) => r.balanceMinor), above: add(rows.filter(isOver), overBy) }; });
  const [shown, setShown] = useState<"review" | "all">(over.length ? "review" : "all"), [order, setOrder] = useState<"budget" | "largest">("budget");
  // The rows come as the budget has its groups and categories, so that order is theirs until another is asked for.
  const ordered = <T,>(items: readonly T[], amount: (t: T) => number, name: (t: T) => string) => (order === "budget" ? [...items] : [...items].sort((a, b) => amount(b) - amount(a) || name(a).localeCompare(name(b))));
  const listed = ordered(shown === "review" ? groups.filter((g) => g.review.length) : groups, (g) => g.overMinor, (g) => g.name), most = listed.reduce<(typeof listed)[number] | undefined>((top, g) => (top && top.overMinor >= g.overMinor ? top : g), undefined);
  // The one with the most in it is open from the beginning, so it is seen what is inside.
  const [turned, setTurned] = useState<Readonly<Record<string, boolean>>>({}), isOpen = (name: string) => turned[name] ?? name === most?.name, whole = listed.length > 0 && listed.every((g) => isOpen(g.name));
  const unplanned = add(over.filter((r) => r.state === "unplanned"), overBy), hidden = tracking ? budget.rows.filter((r) => r.hidden && r.spentMinor).length : 0, planOf = (name: string) => budget.plan.find((p) => p.name === name);
  const net = planOf("net"), income = planOf("income"), spending = planOf("spending"), above = add(over.filter(counts), overBy);
  const drill = useBudgetDrill(month, tracking, !!live);
  const idsOf = (rows: readonly Row[]) => rows.filter(counts).map((r) => r.id), under = budget.rows.filter((r) => r.state === "under" && counts(r));
  const spentIn = (ids: string[], title: string) => drill.spent({ title, side: "expense", set: title, ids }), differsIn = (ids: string[], title: string) => drill.differs({ title, side: "expense", set: title, ids });
  const allSpent = drill.spent({ title: "All expenses", side: "expense", whole: true }), allIncome = drill.spent({ title: "All income", side: "income", whole: true }), spendingDiffers = drill.differs({ title: "All expenses", side: "expense", whole: true }), incomeDiffers = drill.differs({ title: "All income", side: "income", whole: true });
  const uncovered = differsIn(idsOf(over), "Not covered");
  const OPENS = { income: allIncome, "income-difference": incomeDiffers, spending: allSpent, "spending-difference": spendingDiffers, spent: allSpent, available: spendingDiffers, uncovered };
  const charted: (Spent & { ids: string[] })[] = groups.map((g) => ({ name: g.name, ids: idsOf(g.all), spentMinor: g.spent, planMinor: g.planned, aboveMinor: tracking ? Math.max(0, g.spent - Math.max(0, g.planned)) : Math.min(Math.max(0, g.spent), g.above) })).filter((g) => g.spentMinor > 0 || g.planMinor > 0).sort((a, b) => b.spentMinor - a.spentMinor), rest = charted.slice(CHARTED);
  const bars: Spent[] = (rest.length ? [...charted.slice(0, CHARTED), { name: count(rest.length, "other group"), ids: rest.flatMap((g) => g.ids), spentMinor: rest.reduce((n, g) => n + g.spentMinor, 0), planMinor: rest.reduce((n, g) => n + g.planMinor, 0), aboveMinor: rest.reduce((n, g) => n + g.aboveMinor, 0) }] : charted).map((g, i) => ({ ...g, open: g.spentMinor === 0 ? undefined : i < CHARTED ? drill.spent({ title: g.name, side: "expense", group: g.name, ids: g.ids }) : spentIn(g.ids, g.name) }));
  const last = (planned: number, spent: number, balance: number) => (tracking ? signed(planned - spent) : money(balance));
  return <>
    <Figures items={budgetFigures(budget, (key, text) => <Opens open={OPENS[key]} about={`${key.replace("-", " ")}, ${text}`}>{text}</Opens>)} />
    {bars.length > 0 && <div className="grid divide-y divide-border border-b border-border @4xl:grid-cols-2 @4xl:divide-x @4xl:divide-y-0">
      {net && income && spending ? <StepsChart title="From the planned to the actual result" note="What moved the net of the month" steps={[{ name: "Planned net", minor: net.plannedMinor, whole: true }, { name: income.differenceMinor < 0 ? "Less income" : "Extra income", minor: income.differenceMinor, open: income.plannedMinor || income.actualMinor ? incomeDiffers : undefined }, { name: "Overspent", minor: 0 - above, open: differsIn(idsOf(over), "Overspent") }, { name: "Saved", minor: spending.differenceMinor + above, open: differsIn(under.map((r) => r.id), "Saved") }, { name: "Actual net", minor: net.actualMinor, whole: true }]} />
        : <StepsChart title="What was assigned and spent" note="Without what was carried over from before" steps={[{ name: "Assigned", minor: budget.amounts.find((a) => a.name === "assigned")?.minor ?? 0, whole: true }, { name: "Spent", minor: 0 - (budget.amounts.find((a) => a.name === "spent")?.minor ?? 0), open: allSpent }, { name: "Left of it", minor: (budget.amounts.find((a) => a.name === "assigned")?.minor ?? 0) - (budget.amounts.find((a) => a.name === "spent")?.minor ?? 0), whole: true, open: spendingDiffers }]} />}
      <GroupsChart title="Spending by group" groups={bars} words={tracking ? { within: "Within plan", above: "Above plan", plan: "Plan" } : { within: "Covered", above: "Not covered", plan: "Assigned" }} />
    </div>}
    <section aria-label="Categories">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 border-b border-border px-4 py-2"><PillGroup options={[{ value: "review", label: `Needs review ${over.length}` }, { value: "all", label: `All ${budget.rows.length}` }]} value={shown} onChange={setShown} />
        <PillGroup options={[{ value: "budget", label: "Budget order" }, { value: "largest", label: "Largest first" }]} value={order} onChange={setOrder} />
        {over.length > 0 ? <p className="text-xs text-muted-foreground tabular-nums">{count(over.length, "category", "categories")}, {money(total)} together{tracking && `: ${money(total - unplanned)} over a plan, ${money(unplanned)} without one`}</p> : <State tone="good">{tracking ? "No category is over its plan" : "No category needs review"}</State>}
        {listed.length > 0 && <Button size="xs" variant="ghost" className="ml-auto font-normal" onClick={() => setTurned(Object.fromEntries(groups.map((g) => [g.name, !whole])))}>{whole ? "Collapse all" : "Expand all"}</Button>}</div>
      {listed.length > 0 ? <Table caption={shown === "review" ? "Categories to review" : "All categories"} heads={[{ label: "Category group" }, { label: tracking ? "Planned" : "Assigned", right: true }, { label: tracking ? "Actual" : "Spent", right: true }, { label: tracking ? "Difference" : "Available", right: true }, { label: "Status" }]}>
        {listed.flatMap((g) => { const open = isOpen(g.name), Icon = open ? ChevronDown : ChevronRight, diff = tracking ? g.planned - g.spent : g.balance, inside = ordered(shown === "review" ? g.review : g.all, (r) => (isOver(r) ? overBy(r) : 0), (r) => r.name), ids = idsOf(g.all); return [
          <tr key={g.name} className="font-medium"><td className="min-w-40"><button type="button" aria-expanded={open} className="-ml-1 flex items-center gap-1.5 rounded-sm px-1 text-left outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring" onClick={() => setTurned((t) => ({ ...t, [g.name]: !open }))}><Icon className="size-3.5 shrink-0" aria-hidden />{g.name}</button></td>
            <td className={number}>{money(g.planned)}</td>
            <td className={number}><Opens open={g.spent ? drill.spent({ title: g.name, side: "expense", group: g.name, ids }) : undefined} about={`${g.name}, ${money(g.spent)}`}>{money(g.spent)}</Opens></td>
            <td className={cn(number, diff < 0 && TONE.look, tracking && diff > 0 && TONE.good)}><Opens open={g.planned || g.spent || g.balance ? drill.differs({ title: g.name, side: "expense", group: g.name, ids }) : undefined} about={`${g.name}, ${last(g.planned, g.spent, g.balance)}`}>{last(g.planned, g.spent, g.balance)}</Opens></td>
            <td className={cn("whitespace-nowrap tabular-nums", g.review.length ? TONE.look : "font-normal text-muted-foreground")}>{g.review.length ? `${g.review.length} to review, ${money(g.overMinor)} ${tracking ? "over" : "not covered"}` : count(g.all.length, "category", "categories")}</td></tr>,
          ...(open ? inside.map((r) => { const [tone, word] = STATE[r.state]; return (
            <tr key={r.id} className="bg-muted/20"><td className="min-w-40"><span className="block pl-5">{r.name}{r.hidden && <span className="text-muted-foreground"> (hidden)</span>}</span></td><td className={number}>{money(r.plannedMinor)}</td>
              <td className={number}><Opens open={r.spentMinor ? drill.spent({ title: r.name, side: "expense", category: r.id }) : undefined} about={`${r.name}, ${money(r.spentMinor)}`}>{money(r.spentMinor)}</Opens></td>
              <td className={cn(number, isOver(r) && TONE.look)}><Opens open={counts(r) && (r.plannedMinor || r.spentMinor || r.balanceMinor) ? drill.differs({ title: r.name, side: "expense", category: r.id }) : undefined} about={`${r.name}, ${last(r.plannedMinor, r.spentMinor, r.balanceMinor)}`}>{last(r.plannedMinor, r.spentMinor, r.balanceMinor)}</Opens></td><td><State tone={tone}>{word}</State></td></tr>); }) : [])]; })}
      </Table> : <p className="px-4 py-3 text-[13px] text-muted-foreground">{shown === "review" ? "No category needs review." : "No category had anything planned or spent."}</p>}
      {tracking && (over.length > 0 || hidden > 0) && <Note>{[over.length ? "Other categories can be under their plan, so the amount over plan is not the result of the month." : "", hidden ? `${count(hidden, "hidden category has", "hidden categories have")} spending that Actual leaves out of the totals.` : ""].filter(Boolean).join(" ")}</Note>}
    </section>
    {drill.dialogs}
  </>;
}
