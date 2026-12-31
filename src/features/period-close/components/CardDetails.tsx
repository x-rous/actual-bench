"use client";
import { AlertTriangle, CheckCircle2, Clock, HelpCircle } from "lucide-react";
import { cn } from "@/lib/utils";
import type { CardLine, CardResult } from "../lib/checks";
import { FixButton, money, TONE, type OnFix } from "./shared";

const ICON = { good: CheckCircle2, look: AlertTriangle, bad: HelpCircle, quiet: Clock } as const;
/** Each card by itself. A statement that matches does not mean its bill is paid, and the other way round, so the two are kept apart. */
export function CardDetails({ cards, month, until, onFix }: { cards: readonly CardResult[]; month: string; until: string; onFix: OnFix }) {
  const part = (card: CardResult, title: string, lines: readonly CardLine[], none: string) => (
    <div className="min-w-0"><h5 className="pb-0.5 text-xs text-muted-foreground">{title}</h5>
      {lines.length ? <ul className="divide-y divide-border/50">{lines.map((l) => { const Icon = ICON[l.tone]; return (
        <li key={l.key} className="grid grid-cols-[1rem_minmax(0,1fr)] items-start @sm:grid-cols-[1rem_minmax(0,1fr)_auto] gap-x-2 gap-y-0.5 py-1 @3xl:grid-cols-[1rem_13rem_minmax(0,1fr)_auto_7.5rem]">
          <Icon className={cn("mt-0.5 size-4", TONE[l.tone])} aria-hidden /><span className="tabular-nums">{l.text}</span>
          <span className={cn("col-start-2 break-words @sm:order-last @sm:col-span-2 @3xl:order-none @3xl:col-span-1 @3xl:col-start-auto", l.tone === "good" || l.tone === "quiet" ? TONE.quiet : TONE[l.tone])}>{l.detail}{l.amountMinor !== undefined && <span className="tabular-nums @3xl:hidden"> {money(l.amountMinor)}</span>}</span>
          <span className="hidden text-right tabular-nums @3xl:block">{l.amountMinor === undefined ? "" : money(l.amountMinor)}</span>
          {l.fix ? <FixButton quiet fix={l.fix} about={`${card.name} · ${l.text}`} onFix={onFix} className="col-start-2 -ml-2 justify-self-start @sm:col-start-auto @sm:ml-0 @sm:justify-self-end" /> : <span className="hidden @sm:block" />}
        </li>); })}</ul> : <p className="py-1 text-muted-foreground">{none}</p>}
    </div>);
  return <div className="divide-y divide-border text-[13px]">{cards.map((c) => (
    <section key={c.id} aria-label={c.name} className="space-y-2 py-2.5 first:pt-1 last:pb-1"><h4 className="font-semibold break-words">{c.name}</h4>{c.note && <p className="text-xs text-muted-foreground">{c.note}</p>}
      {(c.statements.length > 0 || c.payments.length > 0) && <>{part(c, `Statements that account for ${month}`, c.statements, "None")}{part(c, `Payments due by ${until}`, c.payments, "No bill was due")}</>}
    </section>))}</div>;
}
