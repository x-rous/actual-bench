"use client";
import { CalendarRange } from "lucide-react";
import { formatDay } from "@/lib/financial-insights/period";
import type { CloseSnapshot } from "@/lib/period-close/model";
import { count } from "../lib/checks";
import { monthName } from "../lib/months";
import { wordsOf, type Unit } from "../lib/planning";
import type { PlanningLook } from "../lib/snapshot";
import { CheckLine } from "./CheckSection";
import { cardClass, FixButton, money, TONE, type OnFix } from "./shared";

export const planningWords = (n: { in: number; out: number; conflicts: number }) => (n.in + n.out + n.conflicts ? [`${count(n.in, "entry", "entries")} assigned in, ${n.out} assigned out`, n.conflicts ? `${n.conflicts} with more than one month tag` : ""].filter(Boolean).join(" · ") : "No entry is assigned to another month");
const UNCHANGED = "Only a way of looking at the month: dates, balances, the budget and the figures stay as Actual has them.";

/** Entries the user meant for another month, by a tag in the notes. No check, and nothing that has to be done. */
export function PlanningReview({ month, look, checking, open, onToggle, onFix }: { month: string; look: PlanningLook; checking: boolean; open: boolean; onToggle: () => void; onFix: OnFix }) {
  const { data, problem } = look, all = data ? [...data.in, ...data.out, ...data.conflicts] : [];
  const line = (u: Unit) => <tr key={u.id} className="border-t border-border/50 [&>td]:py-1 [&>td]:pr-4"><td className="whitespace-nowrap">{formatDay(u.date)}</td><td className="whitespace-nowrap">{u.meant.conflict ? <span className={TONE.look}>More than one tag</span> : monthName(u.meant.month)}</td><td className="w-full">{wordsOf(u)}</td><td className="text-right tabular-nums">{money(u.amountMinor)}</td></tr>;
  return (
    <div className={cardClass}><CheckLine id="planning" title="Planning review" icon={CalendarRange} badge={null} open={open} onToggle={onToggle} checking={checking && !!data} summary={problem ? <span className={TONE.bad}>Couldn&apos;t check: {problem}</span> : data ? planningWords({ in: data.in.length, out: data.out.length, conflicts: data.conflicts.length }) : "Reading the month tags…"}
      action={all.length ? <FixButton fix={{ label: "View transactions", to: "entries", title: `Planning review of ${monthName(month)}`, ids: [...new Set(all.map((u) => u.parentId ?? u.rowId))] }} about="Planning review" onFix={onFix} /> : null}>
      {all.length > 0 ? <div className="max-h-96 overflow-auto"><table className="w-full text-[13px]"><caption className="sr-only">Entries assigned by a month tag</caption><thead className="text-left text-xs text-muted-foreground"><tr className="[&>th]:py-1 [&>th]:pr-4 [&>th]:font-medium [&>th]:whitespace-nowrap"><th scope="col">Posted</th><th scope="col">Planning month</th><th scope="col">Payee and category</th><th scope="col" className="text-right">Amount</th></tr></thead><tbody>{all.map(line)}</tbody></table><p className="pt-2 text-xs text-muted-foreground">{UNCHANGED}</p></div> : null}
    </CheckLine></div>
  );
}
export function RecordedPlanning({ planning: p, open, onToggle }: { planning: NonNullable<CloseSnapshot["planning"]>; open: boolean; onToggle: () => void }) {
  return <div className={cardClass}><CheckLine id="planning" title="Planning review" wide icon={CalendarRange} badge={null} open={open} onToggle={onToggle} summary={p.problem ? `Couldn't check: ${p.problem}` : planningWords(p)}>
    {p.details.length > 0 ? <><ul className="divide-y divide-border/50 text-[13px]">{p.details.map((d, i) => <li key={i} className="py-1 break-words tabular-nums">{d}</li>)}</ul>{p.in + p.out + p.conflicts > p.details.length && <p className="pt-1.5 text-xs text-muted-foreground">{p.details.length} of {p.in + p.out + p.conflicts} were recorded.</p>}</> : null}
  </CheckLine></div>;
}
