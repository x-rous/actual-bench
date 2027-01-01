"use client";
import { formatDay } from "@/lib/financial-insights/period";
import type { Tone } from "@/lib/period-close/model";
import { cardFix, toneOf, type CardResult } from "../lib/checks";
import { Figures, number, State, Table, when, type Live } from "./Evidence";
import { FixButton, money, StatusBadge } from "./shared";

const STATUS = { late: "overdue", bad: "unavailable", look: "review", quiet: "awaiting", good: "passed" } as const satisfies Record<Tone, string>;
/** Each card by itself, the one that needs the user first. A statement that matches does not mean its bill is paid, and the other way round, so the two are kept apart. */
export function CardDetails({ cards, month, days, live }: { cards: readonly CardResult[]; month: string; days: { from: string; through: string } | undefined; live: Live | null }) {
  const statements = cards.flatMap((c) => c.statements), bills = cards.flatMap((c) => c.bills), matching = statements.filter((s) => s.tone === "good").length, settled = bills.filter((b) => b.tone === "good").length, late = bills.filter((b) => b.tone === "late").length, unknown = bills.filter((b) => b.dueMinor === null).length, left = bills.reduce((n, b) => n + (b.leftMinor ?? 0), 0);
  if (!statements.length && !bills.length) return null;
  const heading = "text-[13px] font-medium";
  return <>
    <Figures items={[{ label: `Statements for ${month}`, value: `${matching} of ${statements.length} match`, tone: !statements.length ? undefined : matching === statements.length ? "good" : "look" },
      { label: days ? `Bills due ${formatDay(days.from)} to ${formatDay(days.through)}` : "Bills", value: bills.length ? `${settled} of ${bills.length} paid` : "None", tone: !bills.length ? undefined : settled === bills.length ? "good" : late ? "late" : "look" },
      { label: "Left to pay", value: money(left), tone: left ? "look" : undefined, note: unknown > 0 ? "Without the bills that are not known" : undefined }]} />
    <div className="divide-y divide-border border-b border-border text-[13px]">{cards.map((c) => (
      <section key={c.id} aria-label={c.name} className="space-y-2 pt-1 pb-4 [&:not(:first-child)]:pt-4"><div className="flex flex-wrap items-center gap-x-3 gap-y-1"><h3 className="text-sm font-semibold break-words">{c.name}</h3>{(c.statements.length > 0 || c.bills.length > 0) && <StatusBadge status={STATUS[toneOf(c)]} />}{c.note && <p className="text-xs text-muted-foreground">{c.note}</p>}</div>
        {(c.statements.length > 0 || c.bills.length > 0) && <div className="grid gap-x-10 gap-y-3 @5xl:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
          <div className="min-w-0"><h4 className={heading}>Statements</h4>
            {c.statements.length ? <Table caption={`Statements of ${c.name}`} heads={[{ label: "Cycle" }, { label: "Against Actual", wide: true }, ...(live ? [{ label: "Open", quiet: true }] : [])]}>
              {c.statements.map((l) => <tr key={l.key}><td className={when}>{l.text}</td><td><span className="flex"><State tone={l.tone}>{l.detail}</State></span></td>{live && <td className="text-right"><FixButton quiet fix={cardFix(c.id, l.statement)} about={`${c.name} · ${l.text}`} onFix={live.onFix} /></td>}</tr>)}</Table> : <p className="py-1 text-muted-foreground">None</p>}</div>
          <div className="min-w-0"><h4 className={heading}>Bills</h4>
            {c.bills.length ? <Table caption={`Bills of ${c.name}`} heads={[{ label: "Due" }, { label: "Amount due", right: true }, { label: "Paid", right: true }, { label: "Left to pay", right: true }, { label: "Status", wide: true }, ...(live ? [{ label: "Open", quiet: true }] : [])]}>
              {c.bills.map((b) => <tr key={b.key}><td className={when}>{formatDay(b.dueDate)}</td>{[b.dueMinor, b.paidMinor, b.leftMinor].map((n, i) => <td key={i} className={number}>{n === null ? "-" : money(n)}</td>)}
                <td><span className="flex flex-wrap items-center gap-x-2"><State tone={b.tone}>{b.label}</State>{(b.detail || b.carried) && <span className="text-muted-foreground">{[b.carried ? "From an earlier month" : "", b.detail].filter(Boolean).join(" · ")}</span>}</span></td>{live && <td className="text-right"><FixButton quiet fix={cardFix(c.id, b.statement)} about={`${c.name} · bill due on ${formatDay(b.dueDate)}`} onFix={live.onFix} /></td>}</tr>)}</Table>
              : <p className="py-1 text-muted-foreground">{c.statements.some((s) => !s.statement && s.tone === "look") ? "No bill is known in these days. A statement is missing, so there can be one." : "No bill is due"}</p>}</div>
        </div>}
      </section>))}</div>
  </>;
}
