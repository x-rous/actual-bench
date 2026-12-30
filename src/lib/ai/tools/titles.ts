import type { AiToolName } from "./definitions";

/** What each lookup is called for people: in the apps that list them, and where a skill names one. */
export const TOOL_TITLES: Record<AiToolName, string> = {
  list_accounts: "List accounts", find: "Find names", get_spending: "Spending", get_income_and_spending: "Income and spending", compare_periods: "Compare periods", get_net_worth: "Net worth", get_cash_buffer: "Cash buffer",
  get_budget: "Budget and actual", get_account_balance: "Account balance", get_month_forecast: "How the month may end", get_statement: "Financial statement", plan_debts: "Plan debts", simulate_loan: "Try changes to a loan", get_details: "Details", get_upcoming: "What is due", list_schedules: "Schedules", get_loans: "Loans", get_credit_cards: "Credit cards", get_assets: "Assets", get_cashflow_plan: "Cashflow plan",
  get_briefing: "Briefing for this month", check_payments: "Check payments", check_statement: "Compare a bank statement", check_upkeep: "Check rules, payees, automations and figures", search_transactions: "Search transactions", list_rules: "Rules", run_query: "Run an ActualQL query", calculate: "Calculate", read_guide: "Read the guide",
};
