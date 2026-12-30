import { money } from "@/features/financial-insights/format";
import { monthlyFlows, spendingBreakdown } from "@/lib/financial-insights/breakdowns";
import { buildLedger, rungOfFact } from "@/lib/financial-insights/measures";
import { addMonths, formatDay, lastDayOf, monthLabel, monthOf, resolvePeriod } from "@/lib/financial-insights/period";
import { doublePayments, repeatedPayments, unusualPayments } from "./patterns";
import type { ToolResult } from "./tools/definitions";
import { maybeTwice, readDue } from "./tools/featureTools";
import { moneyOut } from "./tools/moneyOut";
import { daysBefore, readPayments, REPEAT_DAYS, worthNaming } from "./tools/patternTools";
import { listNames, sum, type Runner } from "./tools/shared";
import type { ToolSource } from "./tools/source";

/**
 * "Your month": how the month stands and what needs attention, worked out by Bench alone. No model is asked, so it is free, the same
 * every time, and there without a provider. Each part is read on its own: one that fails is named, and the others still count.
 */

export type BriefingLine = {
  id: "stale" | "overdue" | "cash" | "overspent" | "uncategorized" | "double" | "unusual" | "went-up" | "grew" | "due" | "automations";
  /** Needs a look, or is good to know. */
  look: boolean;
  text: string;
  /** The question that opens it up in the assistant. */
  ask: string;
  page?: { label: string; href: string };
};
export type Beside = { nowMinor: number; /** Of an average month; null when there are no complete months yet. */ usualMinor: number | null };
export type Briefing = {
  month: string; day: number; days: number; /** Complete months the usual is taken from. */ usualMonths: number;
  spent: Beside; /** Spent and debts repaid; null when no debt is repaid. */ out: Beside | null; received: Beside;
  lines: BriefingLine[]; unread: string[];
  /** What to know about the figures, and what is missing from them, in sentences. */
  notes: string[]; /** Something could not be checked, so "nothing needs a look" would claim too much. */ partial: boolean;
};

const USUAL_MONTHS = 6;
/** How far ahead "due" looks. */
const AHEAD = 14;
/** Without a payment for longer than this, the budget has probably not been kept up. */
const QUIET_DAYS = 7;
/** An amount nobody has entered is said to be missing, not counted as nothing. */
const totalOf = (items: readonly { minor: number | null }[]) => {
  const open = items.filter((i) => i.minor === null).length;
  return open === items.length ? "of which no amount is known" : `${money(sum(items.map((i) => i.minor ?? 0)))} in all${open ? `, without ${open} of which the amount is not known` : ""}`;
};
const s = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

export async function monthBriefing(source: ToolSource): Promise<Briefing> {
  const { today } = source, month = monthOf(today), snapshot = await source.insights(), ledger = buildLedger(snapshot.facts);
  const now = resolvePeriod({ kind: "custom", startMonth: month, endMonth: month }, today, ledger.firstMonth), before = resolvePeriod({ kind: "custom", startMonth: addMonths(month, -USUAL_MONTHS), endMonth: addMonths(month, -1) }, today, ledger.firstMonth);
  const [current] = monthlyFlows(ledger, now, today, true), past = monthlyFlows(ledger, before, today, true), known = past.filter((m) => m.hasData), count = known.length;
  const usual = (total: number) => (count ? Math.round(total / count) : null);
  const outNow = moneyOut(ledger, now, snapshot.categories).debtMinor, outBefore = moneyOut(ledger, before, snapshot.categories).debtMinor;
  const spentBefore = sum(known.map((m) => m.spent));

  const lines: BriefingLine[] = [], unread: string[] = [], gaps: string[] = [];
  const part = async (what: string, work: () => Promise<void>) => { try { await work(); } catch { unread.push(what); } };
  const add = (line: BriefingLine) => { lines.push(line); };

  await part("what is due", async () => {
    const due = await readDue(source, 45), late = due.items.filter((i) => i.date < today && i.kind !== "income"), ahead = due.items.filter((i) => i.date >= today);
    gaps.push(...due.notes);
    if (due.unclear.length) unread.push(`the dates of ${listNames(due.unclear, 3)}`);
    if (late.length) add({ id: "overdue", look: true, text: `${s(late.length, "payment")} should have been made and ${late.length === 1 ? "is" : "are"} not recorded: ${listNames(late.map((i) => i.what), 3)}.`, ask: "What is overdue, and what is due in the next 30 days?", page: { label: "Schedules", href: "/schedules" } });
    const until = daysBefore(today, 1 - AHEAD), soon = ahead.filter((i) => i.date <= until && (i.kind === "bill" || i.kind === "loan" || i.kind === "card"));
    if (soon.length) add({ id: "due", look: false, text: `${s(soon.length, "payment")} in the next ${AHEAD} days, ${totalOf(soon)}. First: ${soon[0].what} on ${formatDay(soon[0].date)}.`, ask: `What is due in the next ${AHEAD} days?`, page: { label: "Schedules", href: "/schedules" } });
    // Whether the cash lasts until money comes in. Only said when there is a scheduled income to count to.
    const income = ahead.find((i) => i.kind === "income" && i.minor);
    if (income) {
      // Transfers stay with the user, or are a loan or card already here. A loan or card can be there as a scheduled bill too: then both
      // sums are looked at and said for what they are. A bill charged to a card, or paid from savings, takes nothing from this cash.
      const fromCash = (id: string | null | undefined) => { const type = id ? ledger.account.get(id)?.accountClass : undefined; return !type || type === "bank" || type === "cash"; };
      const bills = ahead.filter((i) => (i.kind === "bill" || i.kind === "loan" || i.kind === "card") && i.date < income.date && fromCash(i.accountId));
      const again = maybeTwice(ahead).filter((i) => bills.includes(i)), unknown = bills.filter((i) => i.minor === null);
      const cash = sum([...ledger.account.values()].filter((a) => a.accountClass === "bank" || a.accountClass === "cash").map((a) => ledger.balanceAt(a.id, month))), saved = sum([...ledger.account.values()].filter((a) => rungOfFact(a) === "savings").map((a) => Math.max(0, ledger.balanceAt(a.id, month)))), most = sum(bills.map((i) => i.minor ?? 0)), least = most - sum(again.map((i) => i.minor!));
      const doubt = most !== least ? ` ${listNames(again.map((i) => i.what), 3)} may be a loan or card payment that is counted twice; without it, ${money(least)} is due.` : "", more = unknown.length ? ` The amount of ${listNames(unknown.map((i) => i.what), 3)} is not known and comes on top.` : "";
      if (most > cash) add({ id: "cash", look: true, text: `${least > cash ? "" : "Up to "}${money(most)} is due before the next income on ${formatDay(income.date)}, and there is ${money(cash)} in bank and cash accounts.${saved ? ` Another ${money(saved)} is in savings that can be used now.` : ""}${doubt}${more}`, ask: `Will my cash last until ${formatDay(income.date)}? List what is due before then.`, page: { label: "Cashflow Planning", href: "/cashflow-planning" } });
      else if (unknown.length) gaps.push(`Whether the cash lasts until the next income on ${formatDay(income.date)} is not known: ${listNames(unknown.map((i) => i.what), 3)} ${unknown.length === 1 ? "has" : "have"} no amount.`);
    }
  });

  await part("the budget", async () => {
    if (!(await source.budgetMonths()).includes(month)) return;
    // A tracking budget is a plan: its hidden categories do not count, and there is no money in one to move to another.
    const plan = (await source.budgetType()) === "tracking";
    const over = (await source.budgetMonth(month)).categoryGroups.filter((g) => !g.is_income && !(plan && g.hidden)).flatMap((g) => g.categories.filter((c) => !(plan && c.hidden))).filter((c) => (c.balance ?? 0) < 0).sort((a, b) => (a.balance ?? 0) - (b.balance ?? 0));
    if (over.length) add({ id: "overspent", look: true, text: `${s(over.length, "category is", "categories are")} ${plan ? "over plan" : "overspent"}, ${money(-sum(over.map((c) => c.balance ?? 0)))} in all. Most: ${listNames(over.slice(0, 3).map((c) => `${c.name} ${money(-(c.balance ?? 0))}`), 3)}.`, ask: plan ? "Which categories are over plan this month, and what was bought there?" : "Which categories are overspent this month, and where could I move money from?", page: { label: "Budget Cockpit", href: "/budget-management" } });
  });

  const recent = new Set([addMonths(month, -1), month]);
  const open = snapshot.facts.movement.filter((r) => r.categoryId === null && !r.transferAccountId && recent.has(r.month) && ledger.account.get(r.accountId)?.offBudget === false), entries = sum(open.map((r) => r.count));
  if (entries) add({ id: "uncategorized", look: true, text: `${s(entries, "entry", "entries")} since ${monthLabel(addMonths(month, -1))} ${entries === 1 ? "has" : "have"} no category.`, ask: "Which transactions of this month and last month have no category, and what are they most likely?" });

  await part("payments", async () => {
    const { payments, cutOff } = await readPayments(source, daysBefore(today, REPEAT_DAYS)), from = daysBefore(today, 30);
    const newest = payments.reduce((a, p) => (p.date > a ? p.date : a), ""), quiet = newest ? Math.round((Date.parse(today) - Date.parse(newest)) / 86_400_000) : 0;
    if (quiet > QUIET_DAYS) add({ id: "stale", look: true, text: `The last payment in the budget is from ${formatDay(newest)}, ${quiet} days ago. Import what came since; until then these figures are behind.`, ask: "How do I bring my accounts up to date with the bank?", page: { label: "Accounts", href: "/accounts" } });
    if (cutOff) gaps.push("There are too many payments to read them all, so older ones were not looked at.");
    const twice = doublePayments(payments, from), odd = unusualPayments(payments, from, await worthNaming(source));
    if (twice.length) add({ id: "double", look: true, text: `${twice[0].second.payee} was paid ${money(twice[0].second.minor)} twice, on ${formatDay(twice[0].first.date)} and ${formatDay(twice[0].second.date)}${twice.length > 1 ? `, and ${s(twice.length - 1, "more payment")} may be double` : ""}.`, ask: "Which payments of the last 30 days may have been made twice?" });
    if (odd.length) add({ id: "unusual", look: true, text: `${odd[0].payment.payee} got ${money(odd[0].payment.minor)} on ${formatDay(odd[0].payment.date)}; ${money(odd[0].usualMinor)} is usual${odd.length > 1 ? `. ${s(odd.length - 1, "more payment is", "more payments are")} far above the usual` : ""}.`, ask: "Which payments of the last 30 days were unusually large?" });
    const up = repeatedPayments(payments, today).filter((r) => r.nextDate && r.changed && r.lastMinor > r.changed.fromMinor && r.changed.date >= daysBefore(today, 45));
    if (up.length) add({ id: "went-up", look: false, text: `${up[0].payee} went up from ${money(up[0].changed!.fromMinor)} to ${money(up[0].lastMinor)} every ${up[0].every}${up.length > 1 ? `, and ${s(up.length - 1, "other")} went up too` : ""}.`, ask: "What do my repeated payments cost in a year, and which went up?" });
  });

  await part("automations and backups", async () => {
    const { automations, waiting } = await source.status(), bad = automations.filter((a) => a.status === "failing" || a.status === "paused" || (a.status === "warning" && a.on));
    if (bad.length || waiting) {
      const text = [...(bad.length ? [`${s(bad.length, "automation needs", "automations need")} a look: ${listNames(bad.map((a) => `${a.name} (${a.type})`), 3)}.`] : []), ...(waiting ? [`${s(waiting, "synced entry waits", "synced entries wait")} for you.`] : [])].join(" ");
      add({ id: "automations", look: true, text, ask: "What went wrong with my automations and backups, and what should I do?", page: { label: "Automations", href: "/automations" } });
    }
  });

  if (count >= 2) {
    const rows = (p: typeof now, m: typeof past) => new Map(spendingBreakdown(ledger, p, snapshot.categories, m).rows.map((r) => [r.id, { name: r.name, minor: r.totalMinor }]));
    const was = rows(before, past), grew = [...rows(now, [current])].flatMap(([id, r]) => { const mean = Math.round((was.get(id)?.minor ?? 0) / count); return id !== null && mean > 0 && r.minor > mean * 1.2 ? [{ ...r, mean, more: r.minor - mean }] : []; }).sort((a, b) => b.more - a.more);
    // The month may not be over, so only what is already above a whole usual month is said.
    if (grew.length) add({ id: "grew", look: false, text: `Already above a usual month: ${listNames(grew.slice(0, 3).map((g) => `${g.name} ${money(g.minor)} (usually ${money(g.mean)})`), 3)}.`, ask: "Which categories are above a usual month so far, and what was bought there?", page: { label: "Financial Insights", href: "/financial-insights" } });
  }

  const order: BriefingLine["id"][] = ["stale", "overdue", "cash", "automations", "overspent", "double", "unusual", "uncategorized", "due", "went-up", "grew"];
  return {
    month, day: Number(today.slice(8)), days: Number(lastDayOf(month).slice(8)), usualMonths: count,
    spent: { nowMinor: current.spent, usualMinor: usual(spentBefore) }, received: { nowMinor: current.received, usualMinor: usual(sum(known.map((m) => m.received))) },
    out: outNow || outBefore ? { nowMinor: current.spent + outNow, usualMinor: usual(spentBefore + outBefore) } : null,
    lines: lines.sort((a, b) => order.indexOf(a.id) - order.indexOf(b.id)), unread, notes: [...new Set([...snapshot.notes, ...gaps])], partial: unread.length + gaps.length > 0,
  };
}

/** The same briefing as a lookup, for a model or a connected app. */
export const getBriefing: Runner<"get_briefing"> = async (source): Promise<ToolResult> => {
  const b = await monthBriefing(source), name = monthLabel(b.month), usual = (v: Beside | null) => (v && v.usualMinor !== null ? money(v.usualMinor) : null);
  return {
    title: `Briefing for ${name}`, period: { from: `${b.month}-01`, to: source.today, ...(b.day < b.days ? { partial: true } : {}) },
    totals: { days_gone: `${b.day} of ${b.days}`, spent: money(b.spent.nowMinor), usual_month_spent: usual(b.spent), ...(b.out ? { money_out: money(b.out.nowMinor), usual_month_money_out: usual(b.out) } : {}), received: money(b.received.nowMinor), usual_month_received: usual(b.received) },
    columns: ["needs a look", "what"], rows: b.lines.map((l) => [l.look ? "yes" : "good to know", l.text]),
    notes: [
      ...(b.usualMonths ? [`A usual month is the average of the ${b.usualMonths} complete months before this one.${b.day < b.days ? " This month is not over, so it covers fewer days." : ""}`] : ["There is no complete month yet to compare with."]), ...(b.out ? ["Money out is what was spent plus what was repaid on debts."] : []),
      ...(b.lines.some((l) => l.look) ? [] : [b.partial ? "Nothing needs a look in what could be checked." : "Nothing needs a look."]), ...b.notes, ...(b.unread.length ? [`Could not be read, so not checked: ${listNames([...new Set(b.unread)])}.`] : []),
    ],
    hints: ["Say what needs a look first. Another lookup gives the details of any line."],
  };
};
