"use client";
import { formatDay } from "@/lib/financial-insights/period";
import { count } from "../lib/checks";
import { monthName } from "../lib/months";
import { wordsOf, type Unit } from "../lib/planning";
import type { PlanningLook } from "../lib/snapshot";
import { money, TONE } from "./shared";

export const planningWords = (n: { in: number; out: number; conflicts: number }) => (n.in + n.out + n.conflicts ? [`${count(n.in, "entry", "entries")} assigned in, ${n.out} assigned out`, n.conflicts ? `${n.conflicts} with more than one month tag` : ""].filter(Boolean).join(" · ") : "No entry is assigned to another month");
export const planningUnits = ({ data }: PlanningLook): Unit[] => (data ? [...data.in, ...data.out, ...data.conflicts] : []);
/** Entries the user meant for another month, by a tag in the notes. No check, and nothing that has to be done. */
export function PlanningReview({ look }: { look: PlanningLook }) {
  return <>
    <div className="overflow-x-auto border-b border-border"><table className="w-full text-[13px]"><caption className="sr-only">Entries assigned by a month tag</caption><thead className="text-left text-xs text-muted-foreground"><tr className="[&>th]:py-1 [&>th]:pr-4 [&>th]:font-medium [&>th]:whitespace-nowrap"><th scope="col">Posted</th><th scope="col">Planning month</th><th scope="col">Payee and category</th><th scope="col" className="text-right">Amount</th></tr></thead>
      <tbody>{planningUnits(look).map((u) => <tr key={u.id} className="border-t border-border/50 [&>td]:py-1 [&>td]:pr-4"><td className="whitespace-nowrap">{formatDay(u.date)}</td><td className="whitespace-nowrap">{u.meant.conflict ? <span className={TONE.look}>More than one tag</span> : monthName(u.meant.month)}</td><td className="w-full">{wordsOf(u)}</td><td className="text-right tabular-nums">{money(u.amountMinor)}</td></tr>)}</tbody></table></div>
    <p className="text-xs text-muted-foreground">Only a way of looking at the month: dates, balances, the budget and the figures stay as Actual has them.</p>
  </>;
}
