import { money } from "@/features/financial-insights/format";
import { monthlyFlows } from "@/lib/financial-insights/breakdowns";
import { buildLedger } from "@/lib/financial-insights/measures";
import { addMonths, monthOf, resolvePeriod } from "@/lib/financial-insights/period";
import { notStarting } from "@/lib/financial-insights/reads";
import { doublePayments, missedPayments, nearest, repeatedPayments, unusualPayments, type Payment } from "../patterns";
import type { ToolResult } from "./definitions";
import { readDue } from "./featureTools";
import { daysPeriod } from "./periods";
import { cut, listNames, sum, weekStart, type Runner } from "./shared";
import type { ToolSource } from "./source";

/** What repeats in payments, and what looks wrong in them. */

const PAID_FROM = new Set(["bank", "cash", "credit-card", "savings"]);
/** More payments than this are not read; the newest are. */
const MAX_READ = 20_000;

export type Payments = { payments: Payment[]; /** Older ones were left out. */ cutOff: boolean };

/** What was paid to others from the everyday accounts since a day, up to today, or what came in from them. A split payment is one payment. */
export async function readPayments(source: ToolSource, from: string, way: "out" | "in" = "out"): Promise<Payments> {
  const { facts } = await source.insights(), known = new Map(facts.accounts.filter((a) => PAID_FROM.has(a.accountClass)).map((a) => [a.id, a.name]));
  const rows = await source.query<{ id: string; date: string; amount: number; payee: string | null; "payee.name": string | null; account: string }>({
    table: "transactions", options: { splits: "all" }, limit: MAX_READ, orderBy: [{ date: "desc" }], select: ["id", "date", "amount", "payee", "payee.name", "account"],
    filter: { $and: [{ date: { $gte: from } }, { date: { $lte: source.today } }, { amount: way === "out" ? { $lt: 0 } : { $gt: 0 } }, { is_child: false }, { "payee.transfer_acct": null }, notStarting] },
  });
  return { cutOff: rows.length >= MAX_READ, payments: rows.flatMap((r) => (r.payee && known.has(r.account) ? [{ id: r.id, date: r.date, minor: Math.abs(r.amount), payeeId: r.payee, payee: r["payee.name"] ?? "Unnamed payee", account: known.get(r.account)! }] : [])) };
}

export const daysBefore = (day: string, days: number) => new Date(Date.parse(`${day}T00:00:00Z`) - days * 86_400_000).toISOString().slice(0, 10);
/** Long enough to see a yearly bill three times. */
export const REPEAT_DAYS = 760;

/** The least worth pointing out as unusual: a fiftieth of what is spent in an average month. */
export async function worthNaming(source: ToolSource): Promise<number> {
  const ledger = buildLedger((await source.insights()).facts), month = monthOf(source.today);
  const months = monthlyFlows(ledger, resolvePeriod({ kind: "custom", startMonth: addMonths(month, -6), endMonth: addMonths(month, -1) }, source.today, ledger.firstMonth), source.today, true).filter((m) => m.hasData);
  return Math.max(1_000, months.length ? Math.round(sum(months.map((m) => m.spent)) / months.length / 50) : 0);
}

const LEFT_OUT = "Payments with no payee cannot be compared, so they are not in this.";

/** Around a day: long enough for a weekend, too short for the next one. */
const NEAR_DAYS = 10;

async function missing(source: ToolSource, from: string, to: string, asked: boolean): Promise<ToolResult> {
  const since = daysBefore(source.today, REPEAT_DAYS), [out, back, due] = await Promise.all([readPayments(source, since), readPayments(source, since, "in"), readDue(source, 1)]);
  // What is not written down yet is not missing, so nothing is judged by its rhythm after the newest entry.
  const all = [...out.payments, ...back.payments], newest = all.reduce((a, p) => (p.date > a ? p.date : a), ""), upTo = newest && newest < source.today ? newest : source.today;
  type Line = { what: string; kind: string; amount: string | null; minor: number; dates: string[]; near: Payment | null; last: string | null; from: string; ended: boolean };
  const planned = new Map<string, Line & { payeeId?: string }>();
  for (const i of due.items) {
    if (i.date >= source.today || i.date > to || (asked && i.date < from)) continue;
    const key = `${i.kind} ${i.what}`, line = planned.get(key), own = (i.kind === "income" ? back : out).payments.filter((p) => p.payeeId === i.payeeId);
    if (line) { line.dates.push(i.date); continue; }
    planned.set(key, { what: i.what, kind: i.kind === "bill" ? "payment" : i.kind === "loan" || i.kind === "card" ? `${i.kind} payment` : i.kind, amount: i.about ?? (i.minor === null ? null : money(i.minor)), minor: i.minor ?? 0, dates: [i.date], near: nearest(own, i.date, NEAR_DAYS), /* The newest is read first. */ last: own[0]?.date ?? null, from: i.kind === "loan" ? "Loans page" : i.kind === "card" ? "Credit Cards page" : "schedule", ended: false, payeeId: i.payeeId });
  }
  const isPlanned = (payeeId: string, date: string) => [...planned.values()].some((l) => l.payeeId === payeeId && l.dates.some((d) => Math.abs(Date.parse(d) - Date.parse(date)) <= NEAR_DAYS * 86_400_000));
  const found = ([["payment", out], ["income", back]] as const).map(([kind, read]) => ({ kind, all: missedPayments(read.payments, from, to, upTo, isPlanned) })), stopped = found.flatMap((f) => f.all.filter((m) => m.stopped));
  const usual = found.flatMap(({ kind, all }) => all.filter((m) => m.dates.length).map((m): Line => ({ what: m.payee, kind, amount: money(m.lastMinor), minor: m.lastMinor, dates: m.dates, near: m.instead, last: m.lastDate, from: `every ${m.every}`, ended: !m.nextDate && !m.stopped })));
  const lines = [...planned.values(), ...usual].sort((a, b) => Number(b.kind === "income") - Number(a.kind === "income") || b.minor - a.minor), shown = cut(lines, 40), days = (d: string[]) => (d.length > 3 ? `${d.slice(0, 3).join(", ")} and ${d.length - 3} more` : d.join(", "));
  const ended = lines.filter((l) => l.ended).map((l) => l.what);
  return {
    title: "Expected and not there", period: { from, to }, totals: { missing_income: lines.filter((l) => l.kind === "income").length, missing_payments: lines.filter((l) => l.kind !== "income").length },
    columns: ["what", "kind", "usual amount", "expected about", "something else with them around then", "last one", "known from"], ...shown,
    rows: shown.rows.map((l) => [l.what, l.kind, l.amount, days(l.dates), l.near ? `${money(l.near.minor)} on ${l.near.date}` : null, l.last, l.from]),
    notes: [
      "Missing means: a schedule is overdue, or something that came in a rhythm did not come, with some days allowed for being late. It says only that no entry is in Actual. It may have been cancelled, have come under another payee, or not be imported yet.",
      ...(upTo < source.today ? [`The newest entry is of ${upTo}. What usually comes after that cannot be judged yet, apart from schedules.`] : []),
      ...(ended.length ? [`Missed more than once at the end, so it may have been stopped: ${listNames(ended)}.`] : []),
      ...(stopped.length ? [`Did not come three times in a row or more, so taken as stopped, and not counted since then: ${listNames(stopped.map((m) => `${m.payee} (${money(m.lastMinor)} every ${m.every}, last on ${m.lastDate})`), 10)}.`] : []),
      ...(lines.length ? [] : ["Nothing is missing by this rule."]), ...(due.unclear.length ? [`The dates of ${listNames(due.unclear)} could not be worked out.`] : []), ...due.notes,
      ...(out.cutOff || back.cutOff ? ["There are too many entries to read them all, so something that comes once a year may not be noticed."] : []), LEFT_OUT,
    ],
  };
}

export const checkPayments: Runner<"check_payments"> = async (source, input): Promise<ToolResult> => {
  if (input.look_for === "repeated") {
    const [{ payments, cutOff }, schedules] = await Promise.all([readPayments(source, daysBefore(source.today, REPEAT_DAYS)), source.schedules()]);
    const scheduled = new Set(schedules.flatMap((s) => (!s.completed && s.payeeId ? [s.payeeId] : [])));
    const all = repeatedPayments(payments, source.today), going = all.filter((r) => r.nextDate), up = going.filter((r) => r.changed && r.lastMinor > r.changed.fromMinor), recent = daysBefore(source.today, 200);
    const ended = all.filter((r) => !r.nextDate && r.lastDate >= recent), shown = cut(going, 60);
    return {
      title: "Repeated payments", period: { from: daysBefore(source.today, REPEAT_DAYS), to: source.today },
      totals: { repeated_payments: going.length, together_a_year: money(sum(going.map((r) => r.yearMinor))), together_a_month: money(Math.round(sum(going.map((r) => r.yearMinor)) / 12)), went_up: up.length },
      columns: ["payee", "a year", "worked out from", "last amount", "how often", "last paid", "next about", "before", "in schedules", "account"], ...shown,
      rows: shown.rows.map((r) => [r.payee, money(r.yearMinor), { price: "its price", year: "the last year of payments", average: "the average payment" }[r.yearFrom], money(r.lastMinor), `every ${r.every}`, r.lastDate, r.nextDate, r.changed ? money(r.changed.fromMinor) : null, scheduled.has(r.payeeId) ? "yes" : "no", r.account]),
      notes: [
        "Found by their rhythm in the last two years, not taken from the schedules. The cost a year is the last amount times how often it is paid. For a bill that differs nearly every time it is what the last year of payments came to, or with fewer payments their average times how often.",
        ...(up.length ? [`Went up: ${up.slice(0, 8).map((r) => `${r.payee} from ${money(r.changed!.fromMinor)} to ${money(r.lastMinor)} on ${r.changed!.date}`).join("; ")}.`] : []),
        ...(ended.length ? [`Seem to have ended: ${ended.slice(0, 8).map((r) => `${r.payee}, last paid ${r.lastDate}`).join("; ")}.`] : []),
        ...(cutOff ? ["There are too many payments to read all of the two years, so yearly ones may be missing."] : []), LEFT_OUT,
      ],
    };
  }
  const days = daysPeriod(input.period?.trim() || "last-90-days", source.today, await weekStart(source, input.period)), first = days ? null : buildLedger((await source.insights()).facts).firstMonth, from = days?.from ?? (first ? `${first}-01` : daysBefore(source.today, REPEAT_DAYS)), to = days && days.to < source.today ? days.to : source.today;
  if (input.look_for === "missing") return missing(source, from, to, !!input.period?.trim());
  // Read from earlier on, so there is something to compare the first ones with.
  const { payments, cutOff } = await readPayments(source, daysBefore(from, 365)), until = payments.filter((p) => p.date <= to), notes = [...(cutOff ? ["There are too many payments to read them all; the newest were looked at."] : []), LEFT_OUT], period = { from, to };
  if (input.look_for === "double") {
    const found = doublePayments(until, from), shown = cut(found, 40);
    return {
      title: "Payments that may have been made twice", period, totals: { possible_double_payments: found.length, ...(found.length ? { together: money(sum(found.map((d) => d.second.minor))) } : {}) },
      columns: ["payee", "amount", "first", "again", "first account", "second account"], ...shown, rows: shown.rows.map(({ first, second }) => [second.payee, money(second.minor), first.date, second.date, first.account, second.account]),
      notes: ["The same amount to the same payee within three days. It may be right: two tickets, or two orders. A payee who often gets the same amount this way is left out.", ...notes],
    };
  }
  const found = unusualPayments(until, from, await worthNaming(source)), shown = cut(found, 40);
  return {
    title: "Payments far above the usual", period, totals: { unusual_payments: found.length },
    columns: ["payee", "amount", "usual for this payee", "date", "account"], ...shown, rows: shown.rows.map(({ payment: p, usualMinor }) => [p.payee, money(p.minor), money(usualMinor), p.date, p.account]),
    notes: [`At least three times the middle one of the payments before it, for payees with at least four before.${found.length ? "" : " None was found."}`, ...(found.length ? [`Largest: ${listNames(found.slice(0, 3).map((u) => `${u.payment.payee} ${money(u.payment.minor)} on ${u.payment.date}`))}.`] : []), ...notes],
  };
};
