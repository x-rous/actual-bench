import { getBriefing } from "../briefing";
import { AI_TOOLS, isAiToolName, optionsOf, tidied, type AiToolName, type ToolResult } from "./definitions";
import { getBudget } from "./budgetTools";
import { calculateTool, find, listRules, listSchedules, readGuide, runQuery, searchTransactions } from "./detailTools";
import { getAssets, getCashflowPlan, getCreditCards, getLoans, getUpcoming } from "./featureTools";
import { comparePeriods, getCashBuffer, getIncomeAndSpending, getNetWorth, getSpending, listAccounts } from "./moneyTools";
import { checkPayments } from "./patternTools";
import { presented } from "./present";
import { getAccountBalance, getDetails } from "./recordTools";
import { planDebts } from "./debtTools";
import { getMonthForecast } from "./forecastTools";
import type { Runner } from "./shared";
import { ToolError, type ToolSource } from "./source";
import { checkStatement } from "./statementTools";
import { checkUpkeep } from "./upkeepTools";

/** Runs the assistant's tools. All figures come from the calculators the Bench pages use; nothing is worked out differently here. */

const RUNNERS: { [N in AiToolName]: Runner<N> } = {
  list_accounts: listAccounts, find, get_spending: getSpending, get_income_and_spending: getIncomeAndSpending, compare_periods: comparePeriods, get_net_worth: getNetWorth, get_cash_buffer: getCashBuffer,
  get_budget: getBudget, get_account_balance: getAccountBalance, get_details: getDetails, get_month_forecast: getMonthForecast, plan_debts: planDebts, get_upcoming: getUpcoming, list_schedules: listSchedules, get_loans: getLoans, get_credit_cards: getCreditCards, get_assets: getAssets, get_cashflow_plan: getCashflowPlan,
  get_briefing: getBriefing, check_payments: checkPayments, check_upkeep: checkUpkeep, check_statement: checkStatement, search_transactions: searchTransactions, list_rules: listRules, run_query: runQuery, calculate: calculateTool, read_guide: readGuide,
};

export const TOOL_FAILED = "The budget could not be read. Tell the user this lookup failed; do not guess the figures.";

export type RunOptions = {
  /** False where nothing is drawn under the answer, so the model has to write the figures itself. */
  drawn?: boolean;
  /** Puts a failure of the connection in words, where the reader cannot see it otherwise. */
  explain?: (error: unknown) => string | null;
};

/** Runs one tool. Never throws: a problem comes back as text the model can act on, written here or taken from a `ToolError`. */
export async function runAiTool(source: ToolSource, name: string, input: unknown, { drawn = true, explain }: RunOptions = {}): Promise<{ ok: true; result: ToolResult } | { ok: false; error: string }> {
  if (!isAiToolName(name)) return { ok: false, error: `There is no tool called ${name}` };
  const parsed = AI_TOOLS[name].input.safeParse(tidied(name, input));
  if (!parsed.success) return { ok: false, error: `Invalid input. ${parsed.error.issues.slice(0, 3).map((i) => `${i.path.join(".") || "input"}: ${i.message}`).join("; ")}. ${optionsOf(name)}` };
  try {
    const result = await (RUNNERS[name] as Runner<AiToolName>)(source, parsed.data as never);
    return { ok: true, result: !drawn ? result : presented(name, (parsed.data as { show?: unknown }).show, result) };
  } catch (error) {
    return { ok: false, error: error instanceof ToolError ? error.message : explain?.(error) ?? TOOL_FAILED };
  }
}

