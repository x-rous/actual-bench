"use client";
import { Landmark } from "lucide-react";
import { formatDay } from "@/lib/financial-insights/period";
import type { BillDays } from "@/lib/period-close/days";
import type { CheckId, Evidence as Kept, Tone } from "@/lib/period-close/model";
import { CHECK_LABEL, entriesIn, type Finding } from "../lib/checks";
import { monthName } from "../lib/months";
import type { Span } from "../lib/reads";
import { BudgetReview } from "./BudgetReview";
import { CardDetails } from "./CardDetails";
import { Band, Figures, number, OPEN, State, Table, title, when } from "./parts";
import { FixButton, money, TONE, type OnFix } from "./shared";

/** Only on a month that is open: a record leads nowhere, as Actual can have changed since. */
export type Live = { span: Span; onFix: OnFix };

const day = (d: string | null) => (d ? formatDay(d) : "-"), sum = (n: number | null) => (n === null ? "-" : money(n));

const SCHEDULE: Record<NonNullable<Kept["schedules"]>[number]["state"], [Tone, string]> = { recorded: ["good", "Recorded"], missing: ["look", "Not recorded"], uncertain: ["bad", "Not certain"], unknown: ["bad", "Couldn't check"] };
function Schedules({ rows, live }: { rows: NonNullable<Kept["schedules"]>; live: Live | null }) {
  const of = (s: string) => rows.filter((r) => r.state === s).length, recorded = of("recorded"), missing = of("missing"), unsure = of("uncertain") + of("unknown");
  if (!rows.length) return null;
  return <>
    <Figures items={[{ label: "Due", value: rows.length }, { label: "Recorded", value: recorded, tone: recorded === rows.length ? "good" : undefined }, { label: "Not recorded", value: missing, tone: missing ? "look" : undefined }, { label: "Not certain", value: unsure, tone: unsure ? "bad" : undefined }]} />
    <Table caption="Schedules of the month" heads={[{ label: "Schedule" }, { label: "Due" }, { label: "Recorded" }, { label: "Expected", right: true }, { label: "Amount", right: true }, { label: "Status" }, ...(live ? [OPEN] : [])]}>
      {rows.map((r) => { const [tone, word] = SCHEDULE[r.state], look = r.entry ?? r.similar; return (
        <tr key={r.key}><td className={title}>{r.name}</td><td className={when}>{day(r.due)}</td><td className={when}>{day(r.entry?.date ?? null)}</td><td className={number}>{r.upToMinor === null ? sum(r.expectedMinor) : `${sum(r.expectedMinor)} to ${sum(r.upToMinor)}`}</td><td className={number}>{sum(r.entry?.amountMinor ?? null)}</td>
          <td><span className="flex flex-wrap items-center gap-x-2"><State tone={tone}>{word}</State>{r.note && <span className="text-muted-foreground">{r.note}</span>}</span></td>
          {live && <td className="text-right">{look ? <FixButton quiet fix={{ label: "View transaction", to: "entries", title: r.name, ids: [look.id] }} about={`${r.name}, ${day(r.due)}`} onFix={live.onFix} /> : <FixButton quiet fix={{ label: "Open Schedules", to: "page", href: "/schedules" }} about={`${r.name}, ${day(r.due)}`} onFix={live.onFix} />}</td>}</tr>); })}
    </Table>
  </>;
}

const LOAN: Record<NonNullable<Kept["loans"]>[number]["state"], [Tone, string]> = { paid: ["good", "Paid"], short: ["look", "Paid in part"], check: ["look", "Needs review"], missing: ["late", "Missed"], upcoming: ["quiet", "Awaiting"], unknown: ["bad", "Couldn't check"] };
type LoanRow = NonNullable<Kept["loans"]>[number];
/** Each loan by itself, with the repayments that were due in the same days as the card bills, and older ones that are still open. */
function Loans({ rows, days, live }: { rows: readonly LoanRow[]; days: BillDays | undefined; live: Live | null }) {
  const now = rows.filter((r) => !r.earlier && r.state !== "unknown"), paidOf = (list: readonly LoanRow[]) => list.filter((r) => r.state === "paid").length, paid = paidOf(now), left = rows.reduce((n, r) => n + (r.leftMinor ?? 0), 0), before = rows.filter((r) => r.earlier).length, missed = rows.some((r) => r.state === "missing");
  const unsure = rows.some((r) => r.leftMinor === null), /** One payment can settle two repayments. */ payments = new Map(rows.flatMap((r) => (r.payment ? [[r.payment.id, Math.abs(r.payment.amountMinor)] as const] : []))), loans = [...new Set(rows.map((r) => r.loan))].map((id) => rows.filter((r) => r.loan === id));
  return <>
    <Figures items={[{ label: days ? `Repayments due ${formatDay(days.from)} to ${formatDay(days.through)}` : "Repayments due", value: now.length ? `${paid} of ${now.length} paid` : "None", tone: !now.length ? undefined : paid === now.length ? "good" : missed ? "late" : "look", note: before ? `${before} more still open from before` : undefined },
      { label: "Paid", value: money([...payments.values()].reduce((n, x) => n + x, 0)) }, { label: "Outstanding", value: !unsure ? money(left) : left ? `At least ${money(left)}` : "-", tone: left ? (missed ? "late" : "look") : undefined, note: unsure ? "Not known for every repayment" : undefined }]} />
    <div className="space-y-4 py-4">{loans.map((list) => { const { loan, name } = list[0], known = list.filter((r) => r.state !== "unknown"), done = paidOf(known); return (
      <section key={loan} aria-label={name} className="border-t border-border"><Band title={name} icon={<Landmark className="size-4 text-muted-foreground" aria-hidden />} badge={known.length > 0 && <State tone={done === known.length ? "good" : known.some((r) => r.state === "missing") ? "late" : known.some((r) => r.state !== "paid" && r.state !== "upcoming") ? "look" : "quiet"}>{done} of {known.length} paid</State>}
        actions={live && <FixButton fix={{ label: "Open loan", to: "page", href: `/loans/${encodeURIComponent(loan)}` }} about={name} onFix={live.onFix} />} />
        <Table caption={`Repayments of ${name}`} heads={[{ label: "Repayment" }, { label: "Due" }, { label: "Expected", right: true }, { label: "Paid", right: true }, { label: "Paid on" }, { label: "Outstanding", right: true }, { label: "Status" }, ...(live ? [OPEN] : [])]}>
          {list.map((r) => { const [tone, word] = LOAN[r.state]; return (
            <tr key={r.key}><td className="whitespace-nowrap">{r.no === null ? "-" : `No. ${r.no}`}</td><td className={when}>{day(r.due)}</td><td className={number}>{sum(r.expectedMinor)}</td><td className={number}>{sum(r.payment?.amountMinor ?? null)}</td><td className={when}>{day(r.payment?.date ?? null)}</td><td className={number}>{sum(r.leftMinor)}</td>
              <td><span className="flex flex-wrap items-center gap-x-2"><State tone={tone}>{word}</State>{(r.earlier || r.note) && <span className="text-muted-foreground">{[r.earlier ? "From an earlier month" : "", r.note].filter(Boolean).join(" · ")}</span>}</span></td>
              {live && <td className="text-right">{r.payment && <FixButton quiet fix={{ label: "View payment", to: "entries", title: r.name, ids: [r.payment.id] }} about={r.no === null ? r.name : `${r.name}, installment ${r.no}`} onFix={live.onFix} />}</td>}</tr>); })}
        </Table></section>); })}</div>
  </>;
}

type Sums = NonNullable<Kept["unreconciled"]>[number]["month"];
function Unreconciled({ rows, live }: { rows: NonNullable<Kept["unreconciled"]>; live: Live | null }) {
  const add = (part: "month" | "earlier"): Sums => rows.reduce((t, r) => ({ count: t.count + r[part].count, inMinor: t.inMinor + r[part].inMinor, outMinor: t.outMinor + r[part].outMinor }), { count: 0, inMinor: 0, outMinor: 0 }), now = add("month"), before = add("earlier"), done = rows.filter((r) => !r.month.count && !r.earlier.count).length;
  const cells = (s: Sums) => <><td className={number}>{s.count}</td><td className={number}>{s.count ? money(s.inMinor) : "-"}</td><td className={number}>{s.count ? money(s.outMinor) : "-"}</td><td className={number}>{s.count ? money(s.inMinor + s.outMinor) : "-"}</td></>;
  const table = (part: "month" | "earlier", list: typeof rows, caption: string) => (
    <Table caption={caption} heads={[{ label: "Account" }, { label: "Entries", right: true }, { label: "In", right: true }, { label: "Out", right: true }, { label: "Net", right: true }, { label: "Status" }, ...(live ? [OPEN] : [])]}>
      {list.map((r) => <tr key={r.id}><td className={title}>{r.name}</td>{cells(r[part])}<td><State tone={r[part].count ? "look" : "good"}>{r[part].count ? "Not reconciled" : "Reconciled"}</State></td>
        {live && <td className="text-right">{r[part].count > 0 && <FixButton quiet fix={{ label: "View transactions", to: "filter", filter: entriesIn([r.id], part, live.span, "unreconciled") }} about={`${r.name}, ${part === "month" ? "the month" : "earlier"}`} onFix={live.onFix} />}</td>}</tr>)}
    </Table>);
  return <>
    <Figures items={[{ label: "Accounts reconciled", value: `${done} of ${rows.length}`, tone: done === rows.length ? "good" : undefined }, { label: "Open in the month", value: now.count, tone: now.count ? "look" : undefined }, { label: "Open from before", value: before.count, tone: before.count ? "look" : undefined }]} />
    <section aria-label="In the month"><Band title="In the month" />{table("month", rows, "Unreconciled entries of the month")}</section>
    {before.count > 0 && <section aria-label="From earlier months"><Band title="From earlier months" />{table("earlier", rows.filter((r) => r.earlier.count), "Unreconciled entries of earlier months")}</section>}
  </>;
}

const QUALITY = [["uncategorized", "Uncategorized", "Entries of the month without a category"], ["duplicates", "Possible duplicates", "Two entries that look like the same one"], ["transfers", "Possible unlinked transfers", "Two entries of your own accounts that look like one transfer"]] as const;
/** The three things that are looked for, also where there is none. */
const Quality = ({ found, findings, live }: { found: NonNullable<Kept["quality"]>; findings: readonly Finding[]; live: Live | null }) => (
  <Table caption="Transaction quality" heads={[{ label: "Looked for" }, { label: "What it means" }, { label: "Found", right: true }, { label: "Status" }, ...(live ? [OPEN] : [])]}>
    {QUALITY.map(([id, label, means]) => { const fix = findings.find((f) => f.key.startsWith(`${id}:`))?.fix; return (
      <tr key={id}><td className="min-w-40">{label}</td><td className="min-w-48 text-muted-foreground">{means}</td><td className={number}>{found[id]}</td><td><State tone={found[id] ? "look" : "good"}>{found[id] ? "Needs review" : "Clear"}</State></td>{live && <td className="text-right">{fix && <FixButton quiet fix={fix} about={`${CHECK_LABEL.quality} · ${label}`} onFix={live.onFix} />}</td>}</tr>); })}
  </Table>
);

/** Entries a month tag moves, by what it does to them. It is only a way of looking at the month. */
export function PlanningRows({ rows, month, live }: { rows: NonNullable<Kept["planning"]>; month: string; live: Live | null }) {
  const parts = [{ kind: "in", title: `Dated in another month, planned for ${monthName(month)}` }, { kind: "out", title: `Dated in ${monthName(month)}, planned for another month` }, { kind: "conflict", title: "More than one month tag, so the date counts" }] as const;
  const apart = rows.every((r) => r.account !== undefined), named = (words: string | undefined) => <td className="max-w-48 truncate" title={words}>{words ?? "-"}</td>;
  const columns = apart ? [{ label: "Account" }, { label: "Payee" }, { label: "Category" }, { label: "Notes", wide: true }] : [{ label: "Payee and category", wide: true }];
  return <>{parts.map(({ kind, title }) => { const list = rows.filter((r) => r.kind === kind); return list.length > 0 && (
    <section key={kind} aria-label={title}><Band title={title} />
      <Table small caption={title} heads={[{ label: "Date" }, { label: "Planned for" }, ...columns, { label: "Amount", right: true }, ...(live ? [OPEN] : [])]}>
        {list.map((r, i) => <tr key={`${r.id}:${i}`}><td className={when}>{formatDay(r.date)}</td><td className="whitespace-nowrap">{r.month ? monthName(r.month) : <span className={TONE.look}>Not clear</span>}</td>{apart ? <>{named(r.account)}{named(r.payee)}{named(r.category)}<td className="w-full max-w-0 truncate text-muted-foreground" title={r.notes}>{r.notes ?? "-"}</td></> : <td>{r.text}</td>}<td className={number}>{money(r.amountMinor)}</td>{live && <td className="text-right"><FixButton quiet fix={{ label: "View transaction", to: "entries", title: "Planning review", ids: [r.id] }} about={`${r.text}, ${formatDay(r.date)}`} onFix={live.onFix} /></td>}</tr>)}
      </Table></section>); })}
  </>;
}

/** What a check went by, the same on an open month and in the record of a closed one. Null where it has nothing of its own to show. */
export function EvidenceOf({ id, evidence, findings = [], month, days, live }: { id: CheckId; evidence: Kept | undefined; findings?: readonly Finding[]; month: string; /** The due days of the card bills and repayments. */ days: BillDays | undefined; live: Live | null }) {
  if (id === "schedules" && evidence?.schedules) return <Schedules rows={evidence.schedules} live={live} />;
  if (id === "loans" && evidence?.loans) return <Loans rows={evidence.loans} days={days} live={live} />;
  if (id === "unreconciled" && evidence?.unreconciled) return <Unreconciled rows={evidence.unreconciled} live={live} />;
  if (id === "quality" && evidence?.quality) return <Quality found={evidence.quality} findings={findings} live={live} />;
  if (id === "cards" && evidence?.cards) return <CardDetails cards={evidence.cards} month={monthName(month)} days={days} live={live} />;
  if (id === "budget" && evidence?.budget) return <BudgetReview budget={evidence.budget} month={month} live={live} />;
  return null;
}
/** Whether the screen shows its own rows, so a plain list of findings is not needed as well. */
export const hasEvidence = (id: CheckId, evidence: Kept | undefined) => id !== "balances" && evidence?.[id] !== undefined && (id !== "cards" || evidence.cards!.some((c) => c.statements.length + c.bills.length > 0));
