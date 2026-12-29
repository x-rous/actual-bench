import { getBriefing } from "../briefing";
import { failureOf, logFailure, type FailureKind } from "../failure";
import { isAiToolName, readInput, type AiToolName, type Place, type ToolResult } from "./definitions";
import { getBudget } from "./budgetTools";
import { calculateTool, find, listRules, listSchedules, readGuide, searchTransactions } from "./detailTools";
import { getAssets, getCashflowPlan, getCreditCards, getLoans, getUpcoming } from "./featureTools";
import { comparePeriods, getCashBuffer, getIncomeAndSpending, getNetWorth, getSpending, listAccounts } from "./moneyTools";
import { checkPayments } from "./patternTools";
import { presented } from "./present";
import { runQuery } from "./queryTool";
import { getAccountBalance, getDetails } from "./recordTools";
import { planDebts } from "./debtTools";
import { getStatement } from "./financeStatements";
import { simulateLoan } from "./loanTools";
import { getMonthForecast } from "./forecastTools";
import type { Runner } from "./shared";
import type { ToolSource } from "./source";
import { checkStatement } from "./statementTools";
import { checkUpkeep } from "./upkeepTools";

/** Runs the assistant's tools. All figures come from the calculators the Bench pages use; nothing is worked out differently here. */

const RUNNERS: { [N in AiToolName]: Runner<N> } = {
  list_accounts: listAccounts, find, get_spending: getSpending, get_income_and_spending: getIncomeAndSpending, compare_periods: comparePeriods, get_net_worth: getNetWorth, get_cash_buffer: getCashBuffer,
  get_budget: getBudget, get_account_balance: getAccountBalance, get_details: getDetails, get_month_forecast: getMonthForecast, get_statement: getStatement, plan_debts: planDebts, simulate_loan: simulateLoan, get_upcoming: getUpcoming, list_schedules: listSchedules, get_loans: getLoans, get_credit_cards: getCreditCards, get_assets: getAssets, get_cashflow_plan: getCashflowPlan,
  get_briefing: getBriefing, check_payments: checkPayments, check_upkeep: checkUpkeep, check_statement: checkStatement, search_transactions: searchTransactions, list_rules: listRules, run_query: runQuery, calculate: calculateTool, read_guide: readGuide,
};

export const TOOL_FAILED = "The budget could not be read. Tell the user this lookup failed; do not guess the figures.";

export type RunOptions = { /** In an app nothing is drawn under the answer, so the model has to write the figures itself. */ place?: Place };
export type ToolAnswer = { ok: true; result: ToolResult } | { ok: false; error: string };
/** `kind`: whether the question or something else was at fault. */
export type LookupAnswer = { ok: true; result: ToolResult } | { ok: false; error: string; kind: FailureKind };

/** A number from calculate can be anything, and a guide page is about no budget. */
const NO_CURRENCY = new Set<AiToolName>(["calculate", "read_guide"]);
const isAmount = (cell: unknown) => typeof cell === "string" && /\d\.\d{2}(?![\d%])/.test(cell);

/** Names the budget's currency once on a result with amounts. A budget without one, or a setting that cannot be read, leaves plain figures. */
async function withCurrency(source: ToolSource, name: AiToolName, result: ToolResult): Promise<ToolResult> {
  if (NO_CURRENCY.has(name) || !source.currency || ![...Object.values(result.totals ?? {}), ...(result.rows ?? []).flat(), ...(result.notes ?? [])].some(isAmount)) return result;
  const currency = await source.currency().catch(() => null);
  return currency ? { ...result, currency } : result;
}

/** Runs one tool. Never throws: a problem comes back as text the model can act on, written here or taken from a `ToolError`. */
export async function runAiTool(source: ToolSource, name: string, input: unknown, { place = "assistant" }: RunOptions = {}): Promise<LookupAnswer> {
  if (!isAiToolName(name)) return { ok: false, kind: "asked", error: `There is no tool called ${name}` };
  const given = readInput(name, input, place);
  if (!given.ok) return { ok: false, kind: "asked", error: given.error };
  try {
    const result = await withCurrency(source, name, await (RUNNERS[name] as Runner<AiToolName>)(source, given.data as never));
    return { ok: true, result: place === "app" ? result : presented(name, given.data.show, result) };
  } catch (error) {
    const failure = failureOf(error);
    logFailure(name, error, failure);
    if (failure.kind === "asked") return { ok: false, kind: failure.kind, error: failure.text! };
    return { ok: false, kind: failure.kind, error: failure.text ? `${failure.text} Tell the user this lookup failed; do not guess the figures.` : TOOL_FAILED };
  }
}
