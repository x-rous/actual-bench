import type { ToolResult } from "@/lib/ai/tools/definitions";
import { readableDates } from "@/lib/ai/tools/readable";
import { lastDayOf } from "@/lib/financial-insights/period";
import { lookupName, lookupsOf, textOf, type AssistantMessage } from "./session";

/**
 * Questions that follow from what was looked up. Bench writes them from the lookups, not the model: they cost nothing, and each is
 * one the assistant can answer.
 */
function periodOf(result: ToolResult): string {
  if (!result.period) return "in this period";
  const from = result.period.from.slice(0, 7), to = result.period.to.slice(0, 7), year = from.slice(0, 4);
  // A week or other exact days stay what they are.
  if (!result.period.from.endsWith("-01") || (!result.period.partial && result.period.to !== lastDayOf(to))) return result.period.from === result.period.to ? `on ${readableDates(result.period.from)}` : `from ${readableDates(result.period.from)} to ${readableDates(result.period.to)}`;
  if (from === to) return `in ${readableDates(from)}`;
  return from === `${year}-01` && (to === `${year}-12` || (result.period.partial && to.startsWith(year))) ? `in ${year}` : `from ${readableDates(from)} to ${readableDates(to)}`;
}

/** The accounts a result is limited to, in words that can be asked with: "my Credit Card accounts", or an account's name. */
function accountsOf(result: ToolResult): string | null {
  const label = / from (.+) by (?:category|group|payee|account|month)\b/.exec(result.title)?.[1];
  return !label ? null : / accounts$/.test(label) ? `my ${label}` : label;
}

/** Names as they were asked for, one or several, in words that can be asked with. A semicolon stays: it can be part of a name. A whole group is called one, because a category can have the same name. */
const namesOf = (value: unknown, group = false): string => (Array.isArray(value) ? value.map(String) : [String(value)]).map((n) => n.trim()).filter(Boolean).map((n) => {
  const whole = n.replace(/\s*>\s*all$/i, "");
  return n.includes(";") ? (group ? `the groups ${n}` : n) : whole !== n || (group && !n.includes(">")) ? `the ${whole} group` : n;
}).join(" and ");
const categoriesOf = ({ category, group }: Input): string => (category ? namesOf(category) : namesOf(group, true));

const ADD_MISSING = "Add what is missing";

type Input = Record<string, unknown>;
const NEXT: Record<string, (input: Input, result: ToolResult, period: string) => string[]> = {
  get_spending: (input, result, period) => {
    if (input.kind === "income") return [`Compare my income ${period} with the period before`, `How much of it did I keep ${period}?`];
    if (input.payee || input.category || input.group) return [`Show my spending ${input.payee ? `at ${namesOf(input.payee)}` : `on ${categoriesOf(input)}`} by month for the last 12 months as a chart`, `List the largest transactions${input.payee ? ` at ${namesOf(input.payee)}` : ` in ${categoriesOf(input)}`} ${period}`];
    const from = accountsOf(result);
    if (from) return [
      ...(input.group_by === "account" || input.group_by === "month" ? [`Which categories did I spend the most on from ${from} ${period}?`] : [`What did I spend from ${from} by month, this year?`]),
      `List the largest purchases from ${from} ${period}`,
      ...(input.group_by === "payee" ? [] : [`Which payees did I spend the most on from ${from} ${period}?`]),
    ];
    if (input.group_by === "account") return [...(input.monthly ? [] : ["What did I spend from each account, by month, this year?"]), "What did I spend on each credit card, by month, this year?", `List my largest purchases ${period}`];
    const loose = result.rows?.some((r) => r[0] === "Uncategorized");
    return [...(loose ? [`Which transactions ${period} have no category?`] : []), `What changed in my spending ${period} against the period before?`, input.group_by === "payee" ? `Which categories did I spend the most on ${period}?` : `Which payees did I spend the most on ${period}?`, ...(input.group_by === "month" ? [] : ["Show my spending by month for the last 12 months as a chart"])];
  },
  get_income_and_spending: (_i, _r, period) => [`What did I spend the most on ${period}?`, "How long would my cash last?"],
  compare_periods: () => ["Which payees explain the largest change?", "Show my spending by month for the last 12 months as a chart"],
  get_net_worth: () => ["What do I owe in total, and on what?", "What are my assets worth, less what I owe on them?"],
  get_cash_buffer: () => ["What is due in the next 30 days?", "What is the lowest my cash will get in the next 12 months?"],
  get_budget: (input, _r, period) => (input.category || input.group ? [`What did I spend on ${categoriesOf(input)} by month for the last 12 months, against the budget?`, `List the largest transactions in ${categoriesOf(input)} ${period}`]
    : [...(input.only === "overspent" ? [] : [`Which categories are overspent ${period}?`]), `Why does the budget show another total than Financial Insights ${period}?`]),
  simulate_loan: (input) => [...(input.versions ? [] : ["What if I pay 100 more each month?"]), "Which debt should I pay off first?", "Can I afford that in my cashflow plan?"],
  get_statement: ({ which }, _r, period) => [...(which === "income" ? [`Why did my cash change by another amount than my result ${period}?`] : []), ...(which === "balance-sheet" ? [] : ["Show my balance sheet"]), ...(which === "balance-sheet" ? ["How has my net worth moved this year, and why?"] : []), `Compare my spending ${period} with the period before`],
  plan_debts: (input) => [...(input.extra ? [] : ["Which debt first if I pay 200 more each month?"]), "How much interest will I pay in the next 12 months?"],
  get_month_forecast: () => ["What have I spent the most on this month?", "Which categories still have money left?"],
  get_account_balance: (input) => (input.period ? [] : [`Show the balance of ${input.account as string} by month for the last 12 months`, `Which transactions of ${input.account as string} are not cleared?`]),
  get_upcoming: (_i, result) => [...(result.totals?.overdue_payments ? ["What is overdue, and since when?"] : []), "Do I have enough cash for what is due?", "What do my subscriptions cost in a year?"],
  list_schedules: () => ["What is due in the next 30 days?", "What do my subscriptions cost in a year?"],
  get_loans: () => ["Which debt should I pay off first?", "How much interest will I pay in the next 12 months?", "When will each loan be paid off?", "How do extra payments work in Loans?"],
  get_credit_cards: () => ["What did I spend on each credit card, by month, this year?", "What is due in the next 30 days?"],
  get_assets: () => ["How has my net worth moved this year, and why?"],
  get_cashflow_plan: () => ["What is due in the next 30 days?", "How long would my cash last?"],
  get_briefing: () => ["What do my repeated payments cost in a year, and which went up?", "Compare last month with the month before"],
  check_payments: (input) => (input.look_for === "repeated" ? ["Which payments of the last 90 days were unusually large?"] : ["What do my repeated payments cost in a year, and which went up?"]),
  check_upkeep: ({ of }) => ["Which rules need attention?", "Which payees are the same shop, and which are not used?", "How are my automations and backups doing?", "Do any figures disagree between Bench and Actual?"].filter((_q, i) => ["rules", "payees", "automations", "figures"][i] !== of),
  check_statement: (_i, result) => (/* Only where they can be added. */ result.hints?.length ? [ADD_MISSING] : []),
};

export function followUps(messages: readonly AssistantMessage[], max = 3): string[] {
  const last = messages[messages.length - 1];
  if (last?.role !== "assistant") return [];
  const asked = new Set(messages.filter((m) => m.role === "user").map((m) => textOf(m).trim().toLowerCase()));
  const found = lookupsOf(last).filter((p) => p.state === "output-available").flatMap((p) => {
    const result = p.output as ToolResult, next = NEXT[lookupName(p)];
    return next ? next((p.input ?? {}) as Input, result, periodOf(result)) : [];
  });
  // Every statement has missing entries of its own, so only the question just asked counts for that one.
  const now = messages.findLast((m) => m.role === "user");
  if (now && textOf(now).trim().toLowerCase() !== ADD_MISSING.toLowerCase()) asked.delete(ADD_MISSING.toLowerCase());
  return [...new Set(found)].filter((q) => !asked.has(q.toLowerCase())).slice(0, max);
}
