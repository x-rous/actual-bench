"use client";
import { ListChecks } from "lucide-react";
import { Button } from "@/components/ui/button";
import { isCheckOpen, type CheckId, type Evidence, type MonthSummary } from "@/lib/period-close/model";
import { cn } from "@/lib/utils";
import { CHECK_LABEL, count, type CheckResult } from "../lib/checks";
import type { Figures as FiguresRead } from "../lib/reads";
import { dayInFull, targetAway } from "../lib/months";
import { budgetFigures } from "./BudgetReview";
import type { Item, ItemId } from "./Checklist";
import { Details } from "./Details";
import { MonthSummaryParts } from "./MonthSummary";
import { Band, DayLine, Figures } from "./parts";
import { FixButton, statusLook, TONE, type OnFix } from "./shared";

/** What to do about a check, in the words of its screen. */
const DO: Record<CheckId, string> = { balances: "Enter balances", unreconciled: "View entries", quality: "Review entries", schedules: "Review schedules", budget: "Review budget", cards: "Review cards", loans: "Review loans" };
type Props = { month: string; /** The month beside the one before it, once that is read. */ compared: { now: FiguresRead; summary: MonthSummary } | null; checks: readonly { id: CheckId; result: CheckResult | null }[]; tasks: { done: number; skipped: number; all: number; left: number }; budget: Evidence["budget"]; /** Balances that were typed and are not saved. The month cannot be closed with them. */ unsaved: number; running: boolean; /** The day the user means to be done. Null when they chose none. */ target: string | null; today: string; onSettings: () => void; onShow: (id: ItemId) => void; onFix: OnFix };
type Row = { id: ItemId; title: string; words: string; look: Item["look"]; act: string };

/** The month at a glance: its result, what is left to do, and what is done. */
export function Overview({ month, compared, checks, tasks, budget, unsaved, running, target, today, onSettings, onShow, onFix }: Props) {
  const row = (act: (id: CheckId) => string) => ({ id, result }: Props["checks"][number]): Row => ({ id, title: CHECK_LABEL[id], words: result?.summary ?? "Checking…", look: statusLook(result?.status ?? null), act: act(id) });
  const of = (by: (r: CheckResult) => boolean) => checks.filter((c) => c.result && by(c.result) && !(unsaved && c.id === "balances")), view = row(() => "View"), all = tasks.all ? [`${tasks.done} of ${tasks.all} done`, tasks.skipped ? `${tasks.skipped} skipped` : ""].filter(Boolean).join(", ") : "", mine: Row[] = tasks.all ? [{ id: "tasks", title: "Custom tasks", words: all, look: tasks.left ? { icon: ListChecks, tone: TONE.quiet } : statusLook("passed"), act: tasks.left ? "Open tasks" : "View" }] : [];
  const left = [...(unsaved ? [{ id: "balances" as const, title: CHECK_LABEL.balances, words: `${count(unsaved, "balance you typed is", "balances you typed are")} not saved yet`, look: statusLook("review"), act: DO.balances }] : []), ...of((r) => isCheckOpen(r.status)).map(row((id) => DO[id])), ...(tasks.left ? mine : [])], done = [...of((r) => r.status === "passed" || r.status === "reviewed").map(view), ...(tasks.left ? [] : mine)], none = of((r) => r.status === "not-applicable").map(view), reading = checks.filter((c) => !c.result && !(unsaved && c.id === "balances"));
  const list = (title: string, rows: readonly Row[], strong = false) => rows.length > 0 && (
    <section aria-label={title}><Band title={title} />
      <ul className="divide-y divide-border border-b border-border text-[13px]">{rows.map(({ id, title: name, words, look: { icon: Icon, tone, spin }, act }) => (
        <li key={id} className="grid grid-cols-[1rem_minmax(0,1fr)] @sm:grid-cols-[1rem_minmax(0,1fr)_auto] items-center gap-x-3 gap-y-0.5 px-4 py-2 @2xl:grid-cols-[1rem_11rem_minmax(0,1fr)_auto]">
          <Icon className={cn("size-4", tone, spin && "animate-spin motion-reduce:animate-none")} aria-hidden /><span className={cn(strong && "font-semibold")}>{name}</span><span className="col-start-2 min-w-0 text-muted-foreground @sm:order-last @sm:col-span-2 @2xl:order-none @2xl:col-span-1 @2xl:col-start-auto">{words}</span>
          <Button size={strong ? "sm" : "xs"} variant={strong ? "outline" : "ghost"} className="col-start-2 justify-self-start font-normal @sm:col-start-auto @sm:justify-self-end" aria-label={`${act}: ${name}`} onClick={() => onShow(id)}>{act}</Button></li>))}</ul></section>);
  return (
    <Details title="Overview" summary={running ? "The month is still running" : "What is left before you close the month"} actions={<FixButton big fix={{ label: "Open Financial Insights", to: "page", href: "/financial-insights" }} about="Overview" onFix={onFix} />}>
      {target && <DayLine label="Planned close" day={dayInFull(target)} note={targetAway(target, today)} action={<Button size="xs" variant="ghost" className="font-normal" aria-label="Change the planned close" onClick={onSettings}>Change</Button>} />}
      {budget && <Figures items={budgetFigures(budget)} />}
      {reading.length > 0 && list("Being checked", reading.map(view))}
      {left.length ? list(`${count(left.length, "thing is", "things are")} left`, left, true) : !reading.length && <Band title="Nothing is left" note={running ? undefined : "You can close the month."} />}
      {compared && <MonthSummaryParts month={month} now={compared.now} summary={compared.summary} open={[]} />}
      {list("Done", done)}{list("Nothing to check", none)}
    </Details>
  );
}
