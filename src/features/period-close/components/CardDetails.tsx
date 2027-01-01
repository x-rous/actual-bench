"use client";
import { AlertTriangle, CheckCircle2, CircleAlert, Clock, HelpCircle } from "lucide-react";
import type { ReactNode } from "react";
import { cn } from "@/lib/utils";
import { formatDay } from "@/lib/financial-insights/period";
import type { BillDays } from "@/lib/period-close/days";
import type { BillLine, CardResult } from "../lib/checks";
import { FixButton, money, TONE, type OnFix } from "./shared";

const ICON = { good: CheckCircle2, look: AlertTriangle, late: CircleAlert, bad: HelpCircle, quiet: Clock } as const;
const State = ({ tone, children }: { tone: BillLine["tone"]; children: ReactNode }) => { const Icon = ICON[tone]; return <span className={cn("inline-flex items-center gap-1.5 font-medium whitespace-nowrap", TONE[tone === "late" ? "bad" : tone])}><Icon className="size-3.5 shrink-0" aria-hidden />{children}</span>; };
const Head = ({ children }: { children: ReactNode }) => <thead className="text-left text-xs text-muted-foreground"><tr className="[&>th]:py-1 [&>th]:pr-4 [&>th]:font-medium [&>th]:whitespace-nowrap [&>th:last-child]:pr-0">{children}</tr></thead>;
const line = "border-t border-border/50 [&>td]:py-1 [&>td]:pr-4 [&>td:last-child]:pr-0", figure = "text-right whitespace-nowrap tabular-nums";

/** Each card by itself. A statement that matches does not mean its bill is paid, and the other way round, so the two are kept apart. */
export function CardDetails({ cards, month, days, onFix }: { cards: readonly CardResult[]; month: string; days: BillDays; onFix: OnFix }) {
  return <div className="divide-y divide-border border-y border-border text-[13px]">{cards.map((c) => (
    <section key={c.id} aria-label={c.name} className="space-y-3 py-3"><div><h3 className="font-semibold break-words">{c.name}</h3>{c.note && <p className="text-xs text-muted-foreground">{c.note}</p>}</div>
      {(c.statements.length > 0 || c.bills.length > 0) && <div className="grid gap-x-8 gap-y-3 @6xl:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
        <div className="min-w-0 overflow-x-auto"><h4 className="pb-0.5 font-medium">Statements that account for {month}</h4>
          {c.statements.length ? <table className="w-full"><Head><th scope="col">Cycle</th><th scope="col" className="w-full">Against Actual</th><th scope="col"><span className="sr-only">Open</span></th></Head>
            <tbody>{c.statements.map((l) => <tr key={l.key} className={line}><td className="whitespace-nowrap tabular-nums">{l.text}</td><td><span className="flex"><State tone={l.tone}>{l.detail}</State></span></td><td className="text-right">{l.fix && <FixButton quiet fix={l.fix} about={`${c.name} · ${l.text}`} onFix={onFix} />}</td></tr>)}</tbody></table> : <p className="py-1 text-muted-foreground">None</p>}</div>
        <div className="min-w-0 overflow-x-auto"><h4 className="pb-0.5 font-medium">Bills due from {formatDay(days.from)} to {formatDay(days.through)}</h4>
          {c.bills.length ? <table className="w-full"><Head><th scope="col">Due</th><th scope="col" className="text-right">Amount due</th><th scope="col" className="text-right">Paid</th><th scope="col" className="text-right">Left to pay</th><th scope="col" className="w-full">Status</th><th scope="col"><span className="sr-only">Open</span></th></Head>
            <tbody>{c.bills.map((b) => <tr key={b.key} className={line}><td className="whitespace-nowrap tabular-nums">{formatDay(b.dueDate)}</td>{([b.dueMinor, b.paidMinor, b.leftMinor] as const).map((n, i) => <td key={i} className={figure}>{n === null ? "-" : money(n)}</td>)}
              <td><span className="flex items-center gap-1.5 whitespace-nowrap"><State tone={b.tone}>{b.label}</State>{(b.detail || b.carried) && <span className="text-muted-foreground">· {[b.carried ? "From an earlier month" : "", b.detail].filter(Boolean).join(" · ")}</span>}</span></td><td className="text-right"><FixButton quiet fix={b.fix} about={`${c.name} · bill due on ${formatDay(b.dueDate)}`} onFix={onFix} /></td></tr>)}</tbody></table> : <p className="py-1 text-muted-foreground">No bill is due</p>}</div>
      </div>}
    </section>))}</div>;
}
