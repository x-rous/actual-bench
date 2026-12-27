import { money } from "@/features/financial-insights/format";
import { scheduleDates } from "@/lib/cashflow-planning/scheduleDates";
import { addMonths, lastDayOf, monthLabel, monthOf } from "@/lib/financial-insights/period";
import { listNames, sum } from "@/lib/ai/tools/shared";
import { ToolError, type ToolSource } from "@/lib/ai/tools/source";

/** A budget for a month from what is known about it: the bills that fall in it, and what is usually spent besides them. */

const LOOK_BACK = 3;
/** Cutting usual spending by more than half is no plan anybody keeps. */
const LEAST_PART = 0.5;
/** What a category gets, and why. */
export type Drafted = { amount: number; bills: number; usual: number; kept: boolean };

type Wanted = { id: string; name: string; isIncome: boolean; budgeted: number };
const whole = (minor: number) => Math.ceil(minor / 100) * 100;

export async function draftBudget(source: ToolSource, month: string, wanted: readonly Wanted[], lastBudget: ReadonlyMap<string, number>, /** What there is for these categories; null where nothing limits it. */ available: number | null): Promise<{ by: Map<string, Drafted>; notes: string[] }> {
  const now = monthOf(source.today), end = month <= now ? addMonths(month, -1) : addMonths(now, -1), notes: string[] = [];
  const base = [{ "account.offbudget": false }, { category: { $ne: null } }], spent = new Map<string, number>(), months: string[] = [];
  for (let i = LOOK_BACK - 1; i >= 0; i -= 1) {
    const m = addMonths(end, -i), read = (more: object[]) => source.query<{ category: string; total: number }>({ table: "transactions", options: { splits: "inline" }, filter: { $and: [...base, { date: { $gte: `${m}-01` } }, { date: { $lte: lastDayOf(m) } }, ...more] }, select: ["category", { total: { $sum: "$amount" } }], groupBy: ["category"] });
    if (!(await read([])).length) continue;
    months.push(m);
    for (const r of await read([{ schedule: null }])) spent.set(r.category, (spent.get(r.category) ?? 0) + r.total);
  }
  if (!months.length) throw new ToolError("There is no complete month with transactions to draft a budget from.");

  // The category of a bill is the one its last payment had.
  const paid = await source.query<{ schedule: string; category: string }>({ table: "transactions", options: { splits: "inline" }, filter: { $and: [{ schedule: { $ne: null } }, ...base] }, select: ["schedule", "category"], orderBy: [{ date: "desc" }], limit: 2_000 });
  const categoryOf = new Map([...paid].reverse().map((r) => [r.schedule, r.category])), bills = new Map<string, number>(), loose: string[] = [], unread: string[] = [], offBudget = new Set((await source.accounts()).filter((a) => a.offBudget).map((a) => a.id));
  // What is paid already has no date to come any more, but the month still has to hold the money for it.
  if (month <= now) for (const r of await source.query<{ category: string; total: number }>({ table: "transactions", options: { splits: "inline" }, filter: { $and: [...base, { schedule: { $ne: null } }, { date: { $gte: `${month}-01` } }, { date: { $lte: lastDayOf(month) } }] }, select: ["category", { total: { $sum: "$amount" } }], groupBy: ["category"] })) bills.set(r.category, r.total);
  const payees = new Map((await source.payees()).map((p) => [p.id, p]));
  let income = 0;
  for (const s of await source.schedules()) {
    if (s.completed) continue;
    // Between two accounts of the budget nothing comes in and nothing is spent. From one off budget to one of the budget it does, seen from the other side.
    const to = s.payeeId ? payees.get(s.payeeId)?.transferAccountId : null, outside = !!s.accountId && offBudget.has(s.accountId), into = !!to && !offBudget.has(to);
    if (outside !== into) continue;
    const name = s.name?.trim() || "a schedule without a name", found = scheduleDates(s, lastDayOf(month)), amount = s.amount == null ? 0 : typeof s.amount === "number" ? s.amount : Math.round((s.amount.num1 + s.amount.num2) / 2);
    if (!found.ok) { unread.push(name); continue; }
    const total = (outside ? -1 : 1) * amount * found.dates.filter((d) => d >= `${month}-01`).length, category = categoryOf.get(s.id);
    if (!total) continue;
    if (total > 0) income += total;
    if (category) bills.set(category, (bills.get(category) ?? 0) + total); else if (total < 0) loose.push(`${name} ${money(-total)}`);
  }

  const by = new Map<string, Drafted>();
  for (const c of wanted) {
    const sign = c.isIncome ? 1 : -1, due = Math.max(0, sign * (bills.get(c.id) ?? 0)), usual = Math.max(0, Math.round((sign * (spent.get(c.id) ?? 0)) / months.length));
    // Money put aside for later is neither spent nor due, so what it got before stays.
    const kept = !due && !usual ? lastBudget.get(c.id) ?? 0 : 0;
    by.set(c.id, { amount: due + usual ? whole(due + usual) : kept, bills: due, usual, kept: kept > 0 });
  }
  // Income that is scheduled and not there yet is counted on, or next month would always look too short.
  const spending = wanted.filter((c) => !c.isIncome), needed = sum(spending.map((c) => by.get(c.id)!.amount)), there = available === null ? needed : available + income, short = needed - there;
  if (short > 0) {
    const flexible = sum(spending.map((c) => by.get(c.id)!.usual)), part = flexible ? 1 - short / flexible : 0, needs = `${money(needed)} would be needed and there is ${money(there)}${income ? " with the scheduled income" : ""}`;
    if (part >= LEAST_PART) {
      for (const c of spending) { const d = by.get(c.id)!; if (!d.usual) continue; const exact = Math.max(Math.floor(d.usual * part), Math.ceil(d.usual * LEAST_PART)), whole = Math.floor(exact / 100) * 100; by.set(c.id, { ...d, amount: d.bills + (whole >= d.usual * LEAST_PART ? whole : exact) }); }
      notes.push(`${needs}, so what is not a bill was cut to ${Math.floor(part * 100)}% of the usual.`);
    } else notes.push(`${needs}: too little to only cut the usual spending, so nothing was cut. Decide with the user what gets less.`);
  }
  return { by, notes: [
    `Bills due in ${monthLabel(month)}, and what was spent besides them on average in ${listNames(months.map(monthLabel))}, up to a whole amount. A category with neither keeps what it had the month before.`,
    ...notes, ...(income ? [`Income of ${money(income)} is scheduled in ${monthLabel(month)}.`] : []), ...(loose.length ? [`No payment is linked to these schedules yet, so they count only as far as they are part of the usual spending: ${listNames(loose)}.`] : []), ...(unread.length ? [`The dates of ${listNames(unread)} could not be worked out.`] : []),
  ] };
}
