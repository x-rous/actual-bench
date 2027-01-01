"use client";
import { CreditCard } from "lucide-react";
import { formatDay } from "@/lib/financial-insights/period";
import type { Tone } from "@/lib/period-close/model";
import { cardFix, toneOf, type CardResult } from "../lib/checks";
import type { Live } from "./Evidence";
import { Band, Figures, Progress, State } from "./parts";
import { FixButton, money, StatusBadge } from "./shared";

const STATUS = { late: "overdue", bad: "unavailable", look: "review", quiet: "awaiting", good: "passed" } as const satisfies Record<Tone, string>;
const part = "min-w-0 px-4 py-3", heading = "pb-1 text-xs font-medium text-muted-foreground", line = "flex min-h-7 flex-wrap items-center gap-x-3 gap-y-1";
/** Each card by itself, the one that needs the user first. A statement that matches does not mean its bill is paid, and the other way round, so the two are kept apart. */
export function CardDetails({ cards, month, days, live }: { cards: readonly CardResult[]; month: string; days: { from: string; through: string } | undefined; live: Live | null }) {
  const statements = cards.flatMap((c) => c.statements), bills = cards.flatMap((c) => c.bills), matching = statements.filter((s) => s.tone === "good").length, settled = bills.filter((b) => b.tone === "good").length, late = bills.filter((b) => b.tone === "late").length, unknown = bills.filter((b) => b.dueMinor === null).length, left = bills.reduce((n, b) => n + (b.leftMinor ?? 0), 0);
  if (!statements.length && !bills.length) return null;
  return <>
    <Figures items={[{ label: `Statements for ${month}`, value: `${matching} of ${statements.length} match`, tone: !statements.length ? undefined : matching === statements.length ? "good" : "look" },
      { label: days ? `Bills due ${formatDay(days.from)} to ${formatDay(days.through)}` : "Bills", value: bills.length ? `${settled} of ${bills.length} paid` : "None", tone: !bills.length ? undefined : settled === bills.length ? "good" : late ? "late" : "look" },
      { label: "Left to pay", value: money(left), tone: left ? (late ? "late" : "look") : undefined, note: unknown > 0 ? "Without the bills that are not known" : undefined }]} />
    <div className="space-y-4 py-4 text-[13px]">{cards.map((c) => (
      <section key={c.id} aria-label={c.name} className="border-y border-border"><Band title={c.name} icon={<CreditCard className="size-4 text-muted-foreground" aria-hidden />} badge={(c.statements.length > 0 || c.bills.length > 0) && <StatusBadge status={STATUS[toneOf(c)]} />} note={c.note} actions={live && <FixButton fix={cardFix(c.id)} about={c.name} onFix={live.onFix} />} />
        {(c.statements.length > 0 || c.bills.length > 0) && <div className="-mt-px grid divide-y divide-border border-t border-border @4xl:grid-cols-2 @4xl:divide-x @4xl:divide-y-0">
          <div className={part}><h4 className={heading}>Statements</h4>
            {c.statements.length ? <ul aria-label={`Statements of ${c.name}`} className="space-y-1">{c.statements.map((l) => <li key={l.key} className={line}><span className="whitespace-nowrap tabular-nums">{l.text}</span><span className="ml-auto flex min-w-0 items-center gap-2"><State tone={l.tone}>{l.detail}</State>{live && <FixButton quiet fix={{ ...cardFix(c.id, l.statement), ...(l.statement ? {} : { label: "Enter statement" }) }} about={`${c.name} · ${l.text}`} onFix={live.onFix} />}</span></li>)}</ul> : <p className="py-1 text-muted-foreground">None</p>}</div>
          <div className={part}><h4 className={heading}>Bill payment</h4>
            {c.bills.length ? <ul aria-label={`Bills of ${c.name}`} className="space-y-3">{c.bills.map((b) => <li key={b.key} className="space-y-1"><div className={line}><span className="whitespace-nowrap tabular-nums">Due {formatDay(b.dueDate)}</span>{b.carried && <span className="text-muted-foreground">From an earlier month</span>}<span className="ml-auto flex items-center gap-2"><State tone={b.tone}>{b.label}</State>{live && <FixButton quiet fix={{ ...cardFix(c.id, b.statement), ...(b.statement ? {} : { label: "Enter statement" }) }} about={`${c.name} · bill due on ${formatDay(b.dueDate)}`} onFix={live.onFix} />}</span></div>
              {b.dueMinor !== null && b.paidMinor !== null && <Progress part={b.dueMinor > 0 ? b.paidMinor / b.dueMinor : 1} tone={b.tone} />}
              <p className="flex flex-wrap gap-x-4 text-xs text-muted-foreground tabular-nums">{b.dueMinor !== null && <span>{b.paidMinor === null ? "Amount due " : <><span className="font-semibold text-foreground">{money(b.paidMinor)}</span> paid of </>}{money(b.dueMinor)}</span>}{b.leftMinor !== null && <span>{money(b.leftMinor)} left to pay</span>}{b.detail && <span className="sm:ml-auto">{b.detail}</span>}</p></li>)}</ul>
              : <p className="py-1 text-muted-foreground">{c.statements.some((s) => !s.statement && s.tone === "look") ? "No bill is known in these days. A statement is missing, so there can be one." : "No bill is due"}</p>}</div>
        </div>}
      </section>))}</div>
  </>;
}
