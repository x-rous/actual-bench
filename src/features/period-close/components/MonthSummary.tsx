"use client";
import type { MonthSummary } from "@/lib/period-close/model";
import { addMonths } from "@/lib/financial-insights/period";
import { count } from "../lib/checks";
import { monthName } from "../lib/months";
import { Band, number, Table } from "./parts";
import { money } from "./shared";

type Now = { receivedMinor: number; spentMinor: number; netMinor: number | null };
const signed = (minor: number) => `${minor > 0 ? "+" : ""}${money(minor)}`;

/** The month beside the one before it, and what to have in mind in the next one. */
export function MonthSummaryParts({ month, now, summary, open }: { month: string; now: Now | null; summary: MonthSummary; /** What was accepted while it was open, by name. */ open: readonly string[] }) {
  const { before, moved, over, due } = summary, next = monthName(addMonths(month, 1)), line = (name: string, is: number | null, was: number | null) => <tr key={name}><td className="min-w-32">{name}</td><td className={number}>{was === null ? "-" : money(was)}</td><td className={number}>{is === null ? "-" : money(is)}</td><td className={number}>{is === null || was === null ? "-" : signed(is - was)}</td></tr>;
  const heads = (first: string, then: string) => [{ label: first, wide: true }, { label: monthName(then), right: true }, { label: monthName(month), right: true }, { label: "Difference", right: true }], ahead = [
    ...(open.length ? [`Still open from ${monthName(month)}: ${open.join(", ")}`] : []),
    ...(over.length ? [`Went over: ${over.map((o) => `${o.name} by ${money(o.minor)}`).join(", ")}`] : []),
    ...(due ? [`${count(due, "schedule has its", "schedules have their")} next date in ${next}`] : []),
  ];
  return <>
    {before && now && <section aria-label={`Compared with ${monthName(before.month)}`}><Band title={`Compared with ${monthName(before.month)}`} note="Income and spending as in Financial Insights" />
      <Table caption={`Compared with ${monthName(before.month)}`} heads={heads("Result", before.month)}>{line("Income", now.receivedMinor, before.receivedMinor)}{line("Spending", now.spentMinor, before.spentMinor)}{line("Net", now.netMinor, before.netMinor)}</Table></section>}
    {moved.length > 0 && <section aria-label="What changed the most"><Band title="What changed the most" note="Spending by category, as in the budget" />
      <Table caption="What changed the most" heads={heads("Category", addMonths(month, -1))}>{moved.map((m) => line(m.name, m.spentMinor, m.beforeMinor))}</Table></section>}
    {ahead.length > 0 && <section aria-label={`For ${next}`}><Band title={`For ${next}`} /><ul className="divide-y divide-border/60 border-b border-border text-[13px]">{ahead.map((words) => <li key={words} className="px-4 py-1.5 break-words tabular-nums">{words}</li>)}</ul></section>}
  </>;
}
