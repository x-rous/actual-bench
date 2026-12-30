import type { AiToolName, ResultChart, ToolCell, ToolResult } from "./definitions";

/**
 * Decides what Bench draws under an answer. The model only says "chart" or "table"; the drawing is made from the result itself, so
 * no figure in it can be mistyped, and the model does not spend words on copying rows. Where a chart or table is what people expect,
 * it is shown without being asked for, because small models forget to ask.
 */

const isMoney = (cell: ToolCell | undefined) => typeof cell === "string" && /^-?\d{1,3}(,\d{3})*\.\d{2}$/.test(cell);
const isMonth = (cell: ToolCell | undefined) => typeof cell === "string" && /^\d{4}-\d{2}(-\d{2})?$/.test(cell);
const MIN_ROWS = 3, MAX_BARS = 60;

/** The columns worth drawing where a result has many; for other lookups, the amounts in the order they come. */
const COLUMNS: Partial<Record<AiToolName, readonly string[]>> = {
  get_income_and_spending: ["received", "spent", "kept"], get_net_worth: ["assets", "debts", "net worth"], get_cashflow_plan: ["cash at end", "savings at end"],
  get_loans: ["owed"], plan_debts: ["owed"], get_credit_cards: ["owed", "left to pay"], get_assets: ["value", "linked debt"], get_budget: ["budgeted", "spent", "received", "spent (income: received)", "overspent by"], get_account_balance: ["balance at end", "balance"], get_month_forecast: ["budgeted", "likely spent"],
};
const LINES = new Set<AiToolName>(["get_net_worth", "get_cashflow_plan", "get_account_balance", "simulate_loan"]);
/** Entries one by one say little as bars. */
const NO_CHART = new Set<AiToolName>(["search_transactions", "get_upcoming", "list_schedules", "list_rules", "find", "get_briefing", "check_statement", "get_details", "get_statement"]);

export function chartOf(name: AiToolName, result: ToolResult): ResultChart | null {
  const { columns = [], rows = [] } = result;
  if (NO_CHART.has(name) || rows.length < 2 || rows.length > MAX_BARS) return null;
  const amounts = columns.filter((_, i) => i > 0 && rows.some((r) => isMoney(r[i])) && rows.every((r) => r[i] === null || isMoney(r[i])));
  if (!amounts.length) return null;
  const byTime = rows.every((r) => isMonth(r[0]));
  if (byTime && amounts.includes("spent") && amounts.includes("money out") && !amounts.includes("received")) return { type: "stacked", columns: amounts.filter((c) => c !== "money out") };
  // One column for each account or category, and their total.
  if (byTime && name === "get_spending" && amounts.length > 2 && amounts.at(-1) === "total") return { type: "stacked", columns: amounts.slice(0, -1) };
  // The balance of each version.
  const chosen = name === "simulate_loan" ? amounts.filter((c) => c.startsWith("balance")) : COLUMNS[name]?.filter((c) => amounts.includes(c));
  const drawn = chosen?.length ? chosen : name === "compare_periods" ? amounts.slice(0, 2) : amounts.slice(0, byTime ? 3 : 2);
  return { type: !byTime ? "ranked" : LINES.has(name) ? "line" : "bars", columns: drawn };
}

/** Drawn only when asked for: steps on the way to an answer, and lists that are far longer than most questions about them. All others are drawn, because small models forget to ask and then write the rows out. */
const NOT_BY_ITSELF = new Set<AiToolName>(["list_accounts", "find", "get_details", "get_cash_buffer", "get_briefing", "calculate", "read_guide"]);

export function presented(name: AiToolName, show: unknown, result: ToolResult): ToolResult {
  const rows = result.rows?.length ?? 0, chart = chartOf(name, result);
  const asked = show === "chart" || show === "table";
  if (!asked && NOT_BY_ITSELF.has(name)) return result;
  // The two totals of a household are always shown, whatever the model makes of them.
  if (rows < (asked ? 1 : MIN_ROWS)) return result.totals?.money_out ? { ...result, display: "figures" } : result;
  const display = show === "table" || !chart ? "table" as const : "chart" as const;
  const hints = [
    ...(show === "chart" && display === "table" ? ["This cannot be drawn as a chart, so it is shown as a table. Say so."] : []),
    `The user sees this ${display} with every row right under your answer. Do not write its rows out again: no list, no bullets, no table, even if the user asked for a list. Say in one to three sentences what stands out.`,
  ];
  return { ...result, display, ...(chart ? { chart } : {}), hints: [...(result.hints ?? []), ...hints] };
}
