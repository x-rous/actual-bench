import { payoffPlan, type PayoffDebt, type PayoffResult, type PayoffStrategy } from "@/features/credit-cards/lib/payoff";
import { money } from "@/features/financial-insights/format";
import { addMonths, monthLabel, monthOf } from "@/lib/financial-insights/period";
import type { ToolCell, ToolResult } from "./definitions";
import { toMinor } from "./detailTools";
import { listNames, pick, sum, type Runner } from "./shared";
import { ToolError } from "./source";

/** Which debt to pay first: loans and cards together, by the same calculator as the payoff plan of Credit Cards. */

type Debt = PayoffDebt & { paymentMinor: number };
/** Where a card has no minimum of its own; about what many banks ask. */
const ASSUMED_MINIMUM = 0.03;
const NO_MINIMUM = { minimumPercentBps: null, minimumFloorMinor: null };

/** Money there is once, given to the first debts of that way of paying. */
/** The debts in the order in which one way pays them: what is left over goes to the first that is still open. That is not always the first to be paid off. */
const targets = <T extends Debt>(debts: readonly T[], by: PayoffStrategy): T[] => [...debts].sort((a, b) => {
  const rate = (b.aprBps ?? 0) - (a.aprBps ?? 0), size = a.balanceMinor - b.balanceMinor;
  return (by === "avalanche" ? rate || size : size || rate) || a.name.localeCompare(b.name);
});

function afterOnce(debts: Debt[], once: number, by: PayoffStrategy): Debt[] {
  let left = once;
  const first = targets(debts, by);
  const paid = new Map(first.map((d) => { const part = Math.min(left, d.balanceMinor); left -= part; return [d.id, part]; }));
  return debts.map((d) => ({ ...d, balanceMinor: d.balanceMinor - paid.get(d.id)! }));
}

export const planDebts: Runner<"plan_debts"> = async (source, input): Promise<ToolResult> => {
  const loans = (await source.loans()).filter((l) => l.state === "active" && !l.lent && (l.owedMinor ?? 1) > 0), { cards, unreadable } = await source.cards();
  const names = [...loans, ...cards].map((d) => ({ name: d.name })), out = new Set((input.leave_out ?? []).map((n) => pick(names, n, (x) => x.name, "loan or card").name));
  const debts: Debt[] = [], unknown: string[] = [], paidInFull: string[] = [], noRate: string[] = [], assumed: string[] = [], overdue: string[] = [];
  const add = (id: string, name: string, owed: number, rate: number | null, payment: number) => {
    if (rate === null) noRate.push(name);
    debts.push({ id, name, balanceMinor: owed, aprBps: rate === null ? null : Math.round(rate * 100), paymentMinor: payment, fixedMinor: payment, card: NO_MINIMUM });
  };
  for (const [i, l] of loans.entries()) {
    if (out.has(l.name)) continue;
    // Some loans are repaid every two weeks, or once a quarter.
    const perYear = l.schedule?.perYear === undefined ? 12 : l.schedule.perYear, payment = l.schedule?.repaymentMinor && perYear ? Math.round((l.schedule.repaymentMinor * perYear) / 12) : null;
    if (l.owedMinor === null || !payment) { unknown.push(l.name); continue; }
    if (l.schedule?.overdue) overdue.push(l.name);
    add(`loan${i}`, l.name, l.owedMinor, l.ratePercent, payment);
  }
  for (const [i, c] of cards.entries()) {
    if (out.has(c.name)) continue;
    if (c.owedMinor === null) { unknown.push(c.name); continue; }
    const owed = c.owedMinor - c.inPlansMinor - (c.inBalancePlansMinor ?? 0);
    if (owed <= 0) continue;
    // A card whose last statement is paid costs nothing: what is on it are new purchases.
    if (c.bill && c.bill.leftToPayMinor === 0) { paidInFull.push(c.name); continue; }
    if (c.minimumMinor == null) assumed.push(c.name);
    add(`card${i}`, c.name, owed, c.aprPercent, Math.min(owed, c.minimumMinor ?? Math.max(1, Math.round(owed * ASSUMED_MINIMUM))));
  }
  if (!debts.length) throw new ToolError(`There is no debt to plan for.${unknown.length ? ` What is owed or paid each month is not known for ${listNames(unknown)}: add it on the Loans or Credit Cards page.` : ""}${paidInFull.length ? ` The last statement of ${listNames(paidInFull)} is paid.` : ""}`);

  const extra = input.extra ? toMinor(input.extra) : 0, once = input.once ? toMinor(input.once) : 0, regular = sum(debts.map((d) => d.paymentMinor)), start = monthOf(source.today);
  const when = (month: number) => addMonths(start, month), never = "not within 50 years";
  const alone = new Map(debts.map((d) => [d.id, payoffPlan([d], d.paymentMinor, "avalanche")]));
  const stuck = debts.filter((d) => !alone.get(d.id)!.feasible), asNow = stuck.length ? null : { months: Math.max(...debts.map((d) => (alone.get(d.id) as Extract<PayoffResult, { feasible: true }>).months)), interest: sum(debts.map((d) => (alone.get(d.id) as Extract<PayoffResult, { feasible: true }>).interestMinor)) };
  const ways = (["avalanche", "snowball"] as const).map((by) => {
    const left = once ? afterOnce(debts, once, by) : debts, result = payoffPlan(left, regular + extra, by), at = new Map(left.filter((d) => !d.balanceMinor).map((d) => [d.id, 0]));
    if ("order" in result) for (const o of result.order) at.set(o.id, o.month);
    return { by, result, at };
  });
  const [highest, smallest] = ways, end = (r: PayoffResult) => (r.feasible ? when(r.months) : never), cell = (at: Map<string, number>, id: string): ToolCell => (at.has(id) ? when(at.get(id)!) : never);
  const saved = (r: PayoffResult) => (r.feasible && asNow ? money(asNow.interest - r.interestMinor) : null), order = (by: PayoffStrategy) => targets(debts, by).map((d) => d.name);
  const both = highest.result.feasible && smallest.result.feasible ? smallest.result.interestMinor - highest.result.interestMinor : null;
  return {
    title: "Paying off your debts",
    totals: {
      pay_first_to_save_interest: order("avalanche")[0], pay_first_to_close_one_soonest: order("snowball")[0],
      owed: money(sum(debts.map((d) => d.balanceMinor))), paid_each_month_now: money(regular), ...(extra ? { extra_each_month: money(extra) } : {}), ...(once ? { paid_once: money(once) } : {}),
      as_now_free_of_debt: asNow ? when(asNow.months) : never, as_now_interest_to_come: asNow ? money(asNow.interest) : null,
      highest_rate_first_free_of_debt: end(highest.result), highest_rate_first_interest: highest.result.feasible ? money(highest.result.interestMinor) : null, highest_rate_first_saves: saved(highest.result),
      smallest_first_free_of_debt: end(smallest.result), smallest_first_interest: smallest.result.feasible ? money(smallest.result.interestMinor) : null, smallest_first_saves: saved(smallest.result),
    },
    hints: ["Start with the name of the debt to pay first, then what that saves."],
    columns: ["debt", "owed", "rate", "paid each month", "paid off as now", "paid off, highest rate first", "paid off, smallest first"],
    rows: targets(debts, "avalanche").map((d) => {
      const own = alone.get(d.id)!;
      return [d.name, money(d.balanceMinor), d.aprBps === null ? null : `${d.aprBps / 100}%`, money(d.paymentMinor), own.feasible ? when(own.months) : never, cell(highest.at, d.id), cell(smallest.at, d.id)];
    }),
    notes: [
      `Highest rate first: ${order("avalanche").join(", ")}. Smallest first: ${order("snowball").join(", ")}.`,
      "Every debt gets its usual payment, and all that is left over goes to the first one that is still open. When one is paid off, its payment goes to the next. As now means that this does not happen.",
      ...(both === null ? [] : [both > 0 ? `Highest rate first costs ${money(both)} less interest. Smallest first closes single debts sooner.` : "Both ways cost the same."]),
      `An estimate from ${monthLabel(start)} on, with interest once a month and today's rates. The Loans page counts by day and with each loan's own terms, so its dates can differ. Some lenders charge for extra payments.`,
      ...(stuck.length ? [`The usual payment of ${listNames(stuck.map((d) => d.name))} does not cover its interest, or takes more than 50 years.`] : []),
      ...(noRate.length ? [`No interest rate is entered for ${listNames(noRate)}, so none is counted there.`] : []), ...(assumed.length ? [`No minimum payment is entered for ${listNames(assumed)}, so 3% of what is owed today is assumed.`] : []),
      ...(overdue.length ? [`Overdue payments of ${listNames(overdue)} come on top.`] : []), ...(unknown.length ? [`Not counted, because what is owed or paid each month is not known: ${listNames(unknown)}.`] : []),
      ...(paidInFull.length ? [`Not counted, because the last statement is paid: ${listNames(paidInFull)}.`] : []), ...(out.size ? [`Left out as asked: ${listNames([...out])}.`] : []), ...(unreadable ? ["Some saved cards could not be read."] : []),
      ...(cards.some((c) => c.inPlansMinor + (c.inBalancePlansMinor ?? 0) > 0 && !out.has(c.name)) ? ["Instalment plans of cards are not counted."] : []),
    ],
  };
};
