import { money } from "@/features/financial-insights/format";
import { adjustedBuffer, categoryKey, type BufferAdjustments, type BufferCategoryRow, type BufferSettings } from "@/lib/financial-insights/bufferScenario";
import type { CashBuffer, Ledger } from "@/lib/financial-insights/measures";
import type { ResolvedPeriod } from "@/lib/financial-insights/period";
import { otherOf, portfolioBridge } from "@/lib/financial-insights/wealth";
import type { AiToolInput, ToolCell, ToolResult } from "./definitions";
import { categoryScope, eachName, fits, fold, fullName, listed } from "./names";
import { toMinor } from "./narrow";
import { periodLabel } from "./periods";
import { periodNotes, range, sum } from "./shared";
import { ToolError } from "./source";

/** What went into the investments and came out, and how long the cash would last if less was spent. Both by the calculators of Financial Insights. */

/** What the Investments tab of Financial Insights shows: what went into each account, what came out, and what was recorded inside it. */
export function investmentsOver(ledger: Ledger, period: ResolvedPeriod, notes: readonly string[]): ToolResult {
  const { accounts, total: t } = portfolioBridge(ledger, period), seen = accounts.filter((a) => a.opening || a.closing || a.funding || a.withdrawals || a.activity || a.openingBalances);
  if (!accounts.length) throw new ToolError("No account is of the type investment or retirement. For what changed in other accounts, leave out investments, or use get_account_balance with a period.");
  const rest = (s: typeof t) => otherOf(s) + s.openingBalances, other = seen.some((a) => rest(a) !== 0);
  return {
    title: `Investments, ${periodLabel(period)}`, period: range(period),
    totals: { value_before: money(t.opening), put_in: money(t.funding), taken_out: money(0 - t.withdrawals), recorded_inside: money(t.activity), ...(rest(t) ? { other: money(rest(t)) } : {}), value_at_end: money(t.closing), change_in_value: money(t.closing - t.opening) },
    columns: ["account", "value before", "put in", "taken out", "recorded inside", ...(other ? ["other"] : []), "value at end", "type"],
    rows: seen.sort((a, b) => b.closing - a.closing).map((a) => [a.name, money(a.opening), money(a.funding), money(0 - a.withdrawals), money(a.activity), ...(other ? [money(rest(a))] : []), money(a.closing), a.treatment]),
    notes: [
      "Put in and taken out is money moved from and to accounts outside the investments. Recorded inside is what was entered there with no category: price changes, dividends, interest and fees. It is not a return, and a price change that nobody entered is not in it.",
      ...(other ? ["Other is starting balances of accounts opened in the period, transfers between the investment accounts, sales of assets, and entries with a category."] : []),
      ...(t.fundingFromExcluded ? [`Of what was put in, ${money(t.fundingFromExcluded)} came from accounts left out of Financial Insights.`] : []), ...periodNotes(ledger, period), ...notes,
    ],
  };
}

/** The amount for several categories together, shared out as they are now, so that it adds up to exactly that. */
function sharedOut(rows: readonly BufferCategoryRow[], amount: number): [string, number][] {
  const weights = rows.map((r) => Math.max(0, r.avgMinor)), all = sum(weights);
  let left = amount;
  return rows.map((r, i) => { const own = i === rows.length - 1 ? left : Math.floor(all ? (amount * weights[i]) / all : amount / rows.length); left -= own; return [categoryKey(r), own]; });
}

/** "How long would I last spending less": the cash buffer as its scenarios on Financial Insights work it out. */
export function bufferIf(b: CashBuffer, rows: readonly BufferCategoryRow[], settings: BufferSettings, input: AiToolInput<"get_cash_buffer">): ToolResult {
  const items = rows.map((r) => ({ id: categoryKey(r), name: r.id === null ? "Uncategorized" : r.name, groupName: r.group, row: r })), names = items.map(fullName), notes: string[] = [];
  const loansFor = (name: string) => b.loans.filter((l) => fold(l.name) === fold(name));
  /** A loan by its exact name, else categories or a group, else a loan that the name fits. */
  const meant = (name: string): { rows: BufferCategoryRow[]; loans: CashBuffer["loans"] } => {
    if (!name.trim()) throw new ToolError("One of the names is empty. Name a category, a group or a loan.");
    const exact = loansFor(name);
    if (exact.length && !items.some((i) => fold(i.name) === fold(name) || fold(i.groupName) === fold(name))) return { rows: [], loans: exact };
    try { const found = categoryScope(items, name)!; notes.push(...found.notes); return { rows: found.items.map((i) => i.row), loans: [] }; }
    catch (error) {
      const near = b.loans.filter((l) => fits(l.name, name));
      if (near.length) return { rows: [], loans: near };
      if (!(error instanceof ToolError)) throw error;
      throw new ToolError(`"${name}" is not in a typical month of the cash buffer. In it are: ${listed(names, 40)}${b.loans.length ? `, and the loans ${listed(b.loans.map((l) => l.name), 20)}` : ""}.`);
    }
  };
  const a: BufferAdjustments = { excluded: [], amounts: {}, loansExcluded: [], loanAmounts: {} }, lines: ToolCell[][] = [];
  const known = (n: string) => [...items.flatMap((i) => [i.name, i.groupName]), ...b.loans.map((l) => l.name)].some((x) => fold(x) === fold(n));
  const usual = (of: ReturnType<typeof meant>) => sum(of.rows.map((r) => r.avgMinor)) + sum(of.loans.map((l) => l.monthlyMinor)), taken = new Set<string>();
  const once = (of: ReturnType<typeof meant>, name: string) => { for (const key of [...of.rows.map(categoryKey), ...of.loans.map((l) => `loan ${l.accountId}`)]) { if (taken.has(key)) throw new ToolError(`"${name}" was named twice, by itself and as a part of another name. Name each category once.`); taken.add(key); } };
  for (const [name, of] of input.leave_out?.trim() ? eachName(input.leave_out, known, (n) => [n, meant(n)] as const) : []) { once(of, name); a.excluded.push(...of.rows.map(categoryKey)); a.loansExcluded.push(...of.loans.map((l) => l.accountId)); lines.push([name, money(usual(of)), money(0)]); }
  for (const [name, text] of Object.entries(input.amounts ?? {})) {
    const of = meant(name), amount = toMinor(text);
    once(of, name);
    if (of.loans.length > 1) throw new ToolError(`"${name}" fits several loans: ${listed(of.loans.map((l) => l.name), 10)}. Name one of them.`);
    Object.assign(a.amounts, Object.fromEntries(sharedOut(of.rows, amount))); if (of.loans[0]) a.loanAmounts[of.loans[0].accountId] = amount;
    lines.push([name, money(usual(of)), money(amount)]);
  }
  const then = adjustedBuffer(b, rows, a);
  if (then.state !== "ready") return { title: "Cash buffer, if", columns: ["what", "typical month", "in this case"], rows: lines, notes: [`${then.reason}.`] };
  const v = then.value;
  return {
    title: "Cash buffer, if you spend differently",
    totals: {
      months_of_cover_then: v.months.toFixed(1), months_of_cover_now: b.months.toFixed(1), goal_in_months: settings.goalMonths, a_month_would_need: money(v.monthlyNeedMinor), a_typical_month_needs: money(b.monthlyNeedMinor), cash_after_cards: money(v.cashMinor),
      ...(v.monthsWithAccessible === undefined ? {} : { months_with_other_money_available_now: v.monthsWithAccessible.toFixed(1) }),
    },
    columns: ["what", "typical month", "in this case"], rows: lines,
    notes: ["Nothing was changed: this only tries it. No income is counted at all, so this is also how long the cash lasts without a job.", `A typical month is the ${settings.method} of the last ${b.spendingMonths} complete months.`, ...notes],
  };
}
