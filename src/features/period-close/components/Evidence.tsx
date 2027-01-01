"use client";
import { AlertTriangle, CheckCircle2, CircleAlert, Clock, HelpCircle } from "lucide-react";
import type { ReactNode } from "react";
import { formatDay } from "@/lib/financial-insights/period";
import type { CheckId, Evidence as Kept, Tone } from "@/lib/period-close/model";
import { cn } from "@/lib/utils";
import { CHECK_LABEL, entriesIn, type Finding } from "../lib/checks";
import { monthName } from "../lib/months";
import type { Span } from "../lib/reads";
import { BudgetReview } from "./BudgetReview";
import { CardDetails } from "./CardDetails";
import { FixButton, money, TONE, type OnFix } from "./shared";

/** Only on a month that is open: a record leads nowhere, as Actual can have changed since. */
export type Live = { span: Span; onFix: OnFix };

const ICON = { good: CheckCircle2, look: AlertTriangle, late: CircleAlert, bad: HelpCircle, quiet: Clock } as const;
/** How one line stands, in a word and an icon. */
export const State = ({ tone, children }: { tone: Tone; children: ReactNode }) => { const Icon = ICON[tone]; return <span className={cn("flex items-center gap-1.5 font-medium whitespace-nowrap", TONE[tone === "late" ? "bad" : tone])}><Icon className="size-3.5 shrink-0" aria-hidden />{children}</span>; };

export type Figure = { label: string; value: ReactNode; tone?: Tone; /** Below it, such as where to look at it. */ note?: ReactNode };
/** What a screen comes to, in a few figures at its top. */
export const Figures = ({ items }: { items: readonly Figure[] }) => (
  <dl className="flex flex-wrap gap-x-10 gap-y-3 border-y border-border py-2.5">{items.map((f) => <div key={f.label} className="min-w-20"><dt className="text-xs text-muted-foreground">{f.label}</dt><dd className={cn("text-base leading-6 font-semibold tabular-nums", f.tone && TONE[f.tone === "late" ? "bad" : f.tone])}>{f.value}</dd>{f.note && <dd className="text-xs text-muted-foreground">{f.note}</dd>}</div>)}</dl>
);

export type Head = { label: string; right?: boolean; /** Takes the room that is left. */ wide?: boolean; /** Only for a screen reader. */ quiet?: boolean };
/** A name: whole on one line where there is room for it. */
export const title = "min-w-32 @min-[50rem]:whitespace-nowrap";
export const number = "text-right whitespace-nowrap tabular-nums", when = "whitespace-nowrap tabular-nums";
/** One table for every screen: figures on the right, and no wider than an eye can follow along a line. */
export const Table = ({ caption, heads, children }: { caption: string; heads: readonly Head[]; children: ReactNode }) => (
  <div className="max-w-7xl overflow-x-auto"><table className="w-full text-[13px] [&_td]:py-1.5 [&_td]:pr-3 2xl:[&_td]:pr-5 [&_td:last-child]:pr-0 [&_tbody>tr]:border-t [&_tbody>tr]:border-border/50"><caption className="sr-only">{caption}</caption>
    <thead className="text-xs text-muted-foreground"><tr>{heads.map((h) => <th key={h.label} scope="col" className={cn("py-1 pr-3 font-medium whitespace-nowrap last:pr-0 2xl:pr-5", h.right ? "text-right" : "text-left", h.wide && "w-full")}>{h.quiet ? <span className="sr-only">{h.label}</span> : h.label}</th>)}</tr></thead>
    <tbody>{children}</tbody></table></div>
);
const day = (d: string | null) => (d ? formatDay(d) : "-"), sum = (n: number | null) => (n === null ? "-" : money(n));
const OPEN: Head = { label: "Open", quiet: true };
const Title = ({ children }: { children: ReactNode }) => <h3 className="text-[13px] font-semibold">{children}</h3>;

const SCHEDULE: Record<NonNullable<Kept["schedules"]>[number]["state"], [Tone, string]> = { recorded: ["good", "Recorded"], missing: ["look", "Not recorded"], uncertain: ["bad", "Not certain"], unknown: ["bad", "Couldn't check"] };
function Schedules({ rows, live }: { rows: NonNullable<Kept["schedules"]>; live: Live | null }) {
  const of = (s: string) => rows.filter((r) => r.state === s).length, recorded = of("recorded"), missing = of("missing"), unsure = of("uncertain") + of("unknown");
  if (!rows.length) return null;
  return <>
    <Figures items={[{ label: "Due", value: rows.length }, { label: "Recorded", value: recorded, tone: recorded === rows.length ? "good" : undefined }, { label: "Not recorded", value: missing, tone: missing ? "look" : undefined }, { label: "Not certain", value: unsure, tone: unsure ? "bad" : undefined }]} />
    <Table caption="Schedules of the month" heads={[{ label: "Schedule" }, { label: "Due" }, { label: "Recorded" }, { label: "Expected", right: true }, { label: "Amount", right: true }, { label: "Status", wide: true }, ...(live ? [OPEN] : [])]}>
      {rows.map((r) => { const [tone, word] = SCHEDULE[r.state], look = r.entry ?? r.similar; return (
        <tr key={r.key}><td className={title}>{r.name}</td><td className={when}>{day(r.due)}</td><td className={when}>{day(r.entry?.date ?? null)}</td><td className={number}>{r.upToMinor === null ? sum(r.expectedMinor) : `${sum(r.expectedMinor)} to ${sum(r.upToMinor)}`}</td><td className={number}>{sum(r.entry?.amountMinor ?? null)}</td>
          <td><span className="flex flex-wrap items-center gap-x-2"><State tone={tone}>{word}</State>{r.note && <span className="text-muted-foreground">{r.note}</span>}</span></td>
          {live && <td className="text-right">{look ? <FixButton quiet fix={{ label: "View transaction", to: "entries", title: r.name, ids: [look.id] }} about={`${r.name}, ${day(r.due)}`} onFix={live.onFix} /> : <FixButton quiet fix={{ label: "Open Schedules", to: "page", href: "/schedules" }} about={`${r.name}, ${day(r.due)}`} onFix={live.onFix} />}</td>}</tr>); })}
    </Table>
  </>;
}

const LOAN: Record<NonNullable<Kept["loans"]>[number]["state"], [Tone, string]> = { paid: ["good", "Paid"], short: ["look", "Paid in part"], check: ["look", "Needs review"], missing: ["late", "Missed"], upcoming: ["quiet", "Awaiting"], unknown: ["bad", "Couldn't check"] };
function Loans({ rows, live }: { rows: NonNullable<Kept["loans"]>; live: Live | null }) {
  const now = rows.filter((r) => !r.earlier), before = rows.filter((r) => r.earlier), due = now.filter((r) => r.state !== "unknown"), paid = due.filter((r) => r.state === "paid").length, left = rows.reduce((n, r) => n + (r.leftMinor ?? 0), 0), unsure = rows.some((r) => r.leftMinor === null);
  const table = (list: typeof rows, caption: string) => (
    <Table caption={caption} heads={[{ label: "Loan" }, { label: "Due" }, { label: "Expected", right: true }, { label: "Paid", right: true }, { label: "Paid on" }, { label: "Outstanding", right: true }, { label: "Status", wide: true }, ...(live ? [OPEN] : [])]}>
      {list.map((r) => { const [tone, word] = LOAN[r.state], about = r.no === null ? r.name : `${r.name}, installment ${r.no}`; return (
        <tr key={r.key}><td className={title}>{r.name}{r.no !== null && <span className="text-muted-foreground"> · no. {r.no}</span>}</td><td className={when}>{day(r.due)}</td><td className={number}>{sum(r.expectedMinor)}</td><td className={number}>{sum(r.payment?.amountMinor ?? null)}</td><td className={when}>{day(r.payment?.date ?? null)}</td><td className={number}>{sum(r.leftMinor)}</td>
          <td><span className="flex flex-wrap items-center gap-x-2"><State tone={tone}>{word}</State>{r.note && <span className="text-muted-foreground">{r.note}</span>}</span></td>
          {live && <td><span className="flex justify-end">{r.payment && <FixButton quiet fix={{ label: "View payment", to: "entries", title: r.name, ids: [r.payment.id] }} about={about} onFix={live.onFix} />}{r.state !== "paid" && <FixButton quiet fix={{ label: "Open loan", to: "page", href: `/loans/${encodeURIComponent(r.loan)}` }} about={about} onFix={live.onFix} />}</span></td>}</tr>); })}
    </Table>);
  return <>
    <Figures items={[{ label: "Repayments due", value: due.length }, { label: "Recorded", value: paid, tone: due.length > 0 && paid === due.length ? "good" : undefined }, { label: "Outstanding", value: !unsure ? money(left) : left ? `At least ${money(left)}` : "-", tone: left ? "look" : undefined, note: unsure ? "Not known for every repayment" : undefined }]} />
    {before.length > 0 && <section aria-label="Still open from earlier months" className="space-y-1"><Title>Still open from earlier months</Title>{table(before, "Repayments of earlier months that are still open")}</section>}
    {now.length > 0 && <section aria-label="Due in the month" className="space-y-1">{before.length > 0 && <Title>Due in the month</Title>}{table(now, "Repayments due in the month")}</section>}
  </>;
}

type Sums = NonNullable<Kept["unreconciled"]>[number]["month"];
function Unreconciled({ rows, live }: { rows: NonNullable<Kept["unreconciled"]>; live: Live | null }) {
  const add = (part: "month" | "earlier"): Sums => rows.reduce((t, r) => ({ count: t.count + r[part].count, inMinor: t.inMinor + r[part].inMinor, outMinor: t.outMinor + r[part].outMinor }), { count: 0, inMinor: 0, outMinor: 0 }), now = add("month"), before = add("earlier"), done = rows.filter((r) => !r.month.count && !r.earlier.count).length;
  const cells = (s: Sums) => <><td className={number}>{s.count}</td><td className={number}>{s.count ? money(s.inMinor) : "-"}</td><td className={number}>{s.count ? money(s.outMinor) : "-"}</td><td className={number}>{s.count ? money(s.inMinor + s.outMinor) : "-"}</td></>;
  const table = (part: "month" | "earlier", list: typeof rows, caption: string) => (
    <Table caption={caption} heads={[{ label: "Account" }, { label: "Entries", right: true }, { label: "In", right: true }, { label: "Out", right: true }, { label: "Net", right: true }, { label: "Status", wide: true }, ...(live ? [OPEN] : [])]}>
      {list.map((r) => <tr key={r.id}><td className={title}>{r.name}</td>{cells(r[part])}<td><State tone={r[part].count ? "look" : "good"}>{r[part].count ? "Not reconciled" : "Reconciled"}</State></td>
        {live && <td className="text-right">{r[part].count > 0 && <FixButton quiet fix={{ label: "View transactions", to: "filter", filter: entriesIn([r.id], part, live.span, "unreconciled") }} about={`${r.name}, ${part === "month" ? "the month" : "earlier"}`} onFix={live.onFix} />}</td>}</tr>)}
    </Table>);
  return <>
    <Figures items={[{ label: "Accounts reconciled", value: `${done} of ${rows.length}`, tone: done === rows.length ? "good" : undefined }, { label: "Open in the month", value: now.count, tone: now.count ? "look" : undefined }, { label: "Open from before", value: before.count, tone: before.count ? "look" : undefined }]} />
    <section aria-label="In the month" className="space-y-1"><Title>In the month</Title>{table("month", rows, "Unreconciled entries of the month")}</section>
    {before.count > 0 && <section aria-label="From earlier months" className="space-y-1"><Title>From earlier months</Title>{table("earlier", rows.filter((r) => r.earlier.count), "Unreconciled entries of earlier months")}</section>}
  </>;
}

const QUALITY = [["uncategorized", "Uncategorized"], ["duplicates", "Possible duplicates"], ["transfers", "Possible unlinked transfers"]] as const;
/** The three things that are looked for, also where there is none. */
const Quality = ({ found, findings, live }: { found: NonNullable<Kept["quality"]>; findings: readonly Finding[]; live: Live | null }) => (
  <Table caption="Transaction quality" heads={[{ label: "Looked for" }, { label: "Found", right: true }, { label: "Status", wide: true }, ...(live ? [OPEN] : [])]}>
    {QUALITY.map(([id, label]) => { const fix = findings.find((f) => f.key.startsWith(`${id}:`))?.fix; return (
      <tr key={id}><td className="min-w-48">{label}</td><td className={number}>{found[id]}</td><td><State tone={found[id] ? "look" : "good"}>{found[id] ? "Needs review" : "Clear"}</State></td>{live && <td className="text-right">{fix && <FixButton quiet fix={fix} about={`${CHECK_LABEL.quality} · ${label}`} onFix={live.onFix} />}</td>}</tr>); })}
  </Table>
);

/** Entries a month tag moves, by what it does to them. It is only a way of looking at the month. */
export function PlanningRows({ rows, month, live }: { rows: NonNullable<Kept["planning"]>; month: string; live: Live | null }) {
  const parts = [{ kind: "in", title: `Dated in another month, planned for ${monthName(month)}` }, { kind: "out", title: `Dated in ${monthName(month)}, planned for another month` }, { kind: "conflict", title: "More than one month tag, so the date counts" }] as const;
  return <>{parts.map(({ kind, title }) => { const list = rows.filter((r) => r.kind === kind); return list.length > 0 && (
    <section key={kind} aria-label={title} className="space-y-1"><Title>{title}</Title>
      <Table caption={title} heads={[{ label: "Date" }, { label: "Planned for" }, { label: "Payee and category", wide: true }, { label: "Amount", right: true }, ...(live ? [OPEN] : [])]}>
        {list.map((r, i) => <tr key={`${r.id}:${i}`}><td className={when}>{formatDay(r.date)}</td><td className="whitespace-nowrap">{r.month ? monthName(r.month) : <span className={TONE.look}>Not clear</span>}</td><td>{r.text}</td><td className={number}>{money(r.amountMinor)}</td>{live && <td className="text-right"><FixButton quiet fix={{ label: "View transaction", to: "entries", title: "Planning review", ids: [r.id] }} about={`${r.text}, ${formatDay(r.date)}`} onFix={live.onFix} /></td>}</tr>)}
      </Table></section>); })}
  </>;
}

/** What a check went by, the same on an open month and in the record of a closed one. Null where it has nothing of its own to show. */
export function EvidenceOf({ id, evidence, findings = [], month, days, live }: { id: CheckId; evidence: Kept | undefined; findings?: readonly Finding[]; month: string; /** The due days of the card bills. */ days: { from: string; through: string } | undefined; live: Live | null }) {
  if (id === "schedules" && evidence?.schedules) return <Schedules rows={evidence.schedules} live={live} />;
  if (id === "loans" && evidence?.loans) return <Loans rows={evidence.loans} live={live} />;
  if (id === "unreconciled" && evidence?.unreconciled) return <Unreconciled rows={evidence.unreconciled} live={live} />;
  if (id === "quality" && evidence?.quality) return <Quality found={evidence.quality} findings={findings} live={live} />;
  if (id === "cards" && evidence?.cards) return <CardDetails cards={evidence.cards} month={monthName(month)} days={days} live={live} />;
  if (id === "budget" && evidence?.budget) return <BudgetReview budget={evidence.budget} month={month} live={live} />;
  return null;
}
/** Whether the screen shows its own rows, so a plain list of findings is not needed as well. */
export const hasEvidence = (id: CheckId, evidence: Kept | undefined) => id !== "balances" && evidence?.[id] !== undefined && (id !== "cards" || evidence.cards!.some((c) => c.statements.length + c.bills.length > 0));
