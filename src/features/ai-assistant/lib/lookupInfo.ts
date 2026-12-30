import { PREPARE_TOOL, type ChangeToolName } from "@/lib/ai/changes/tools";
import type { AiToolName } from "@/lib/ai/tools/definitions";

/** What each lookup is called while it runs, and the page that shows the same thing. Links are made here, never by a model. */
export const LOOKUPS: Record<AiToolName | ChangeToolName | typeof PREPARE_TOOL, { doing: string; page?: { label: string; href: string } }> = {
  list_accounts: { doing: "Reading accounts", page: { label: "Accounts", href: "/accounts" } },
  find: { doing: "Looking for a name" },
  get_spending: { doing: "Adding up spending", page: { label: "Financial Insights", href: "/financial-insights" } },
  get_income_and_spending: { doing: "Adding up income and spending", page: { label: "Financial Insights", href: "/financial-insights" } },
  compare_periods: { doing: "Comparing periods", page: { label: "Financial Insights", href: "/financial-insights" } },
  get_net_worth: { doing: "Working out net worth", page: { label: "Financial Insights", href: "/financial-insights" } },
  get_cash_buffer: { doing: "Working out the cash buffer", page: { label: "Financial Insights", href: "/financial-insights" } },
  get_account_balance: { doing: "Reading a balance", page: { label: "Accounts", href: "/accounts" } },
  simulate_loan: { doing: "Working out the loan", page: { label: "Loans", href: "/loans" } },
  get_statement: { doing: "Reading the statements", page: { label: "Financial Insights", href: "/financial-insights" } },
  plan_debts: { doing: "Comparing ways to pay off debts", page: { label: "Loans", href: "/loans" } },
  get_month_forecast: { doing: "Working out how the month may end", page: { label: "Budget Cockpit", href: "/budget-management" } },
  get_details: { doing: "Looking up details" },
  get_budget: { doing: "Reading the budget", page: { label: "Budget Cockpit", href: "/budget-management" } },
  get_upcoming: { doing: "Looking at what is due", page: { label: "Schedules", href: "/schedules" } },
  list_schedules: { doing: "Reading schedules", page: { label: "Schedules", href: "/schedules" } },
  get_loans: { doing: "Reading loans", page: { label: "Loans", href: "/loans" } },
  get_credit_cards: { doing: "Reading credit cards", page: { label: "Credit Cards", href: "/credit-cards" } },
  get_assets: { doing: "Reading assets", page: { label: "Assets", href: "/assets" } },
  get_cashflow_plan: { doing: "Reading the cashflow plan", page: { label: "Cashflow Planning", href: "/cashflow-planning" } },
  get_briefing: { doing: "Looking at your month" },
  check_payments: { doing: "Checking payments" },
  check_statement: { doing: "Comparing the statement", page: { label: "Bank Reconciliation", href: "/reconciliation" } },
  check_upkeep: { doing: "Checking what needs tidying" },
  search_transactions: { doing: "Searching transactions" },
  list_rules: { doing: "Reading rules", page: { label: "Rules", href: "/rules" } },
  run_query: { doing: "Running a query", page: { label: "ActualQL Queries", href: "/query" } },
  calculate: { doing: "Calculating" },
  read_guide: { doing: "Reading the guide" },
  prepare_change: { doing: "Reading how to prepare a change" },
  change_budget: { doing: "Preparing a budget change", page: { label: "Budget Cockpit", href: "/budget-management" } },
  change_transactions: { doing: "Preparing transactions" },
  change_names: { doing: "Preparing a change" },
  change_schedules: { doing: "Preparing schedules", page: { label: "Schedules", href: "/schedules" } },
  change_rules: { doing: "Preparing rules", page: { label: "Rules", href: "/rules" } },
  change_settings: { doing: "Preparing settings", page: { label: "Accounts", href: "/accounts" } },
  change_tidy: { doing: "Preparing to tidy up", page: { label: "Payee Cleanup", href: "/payees/cleanup" } },
  change_cards: { doing: "Preparing a credit card change", page: { label: "Credit Cards", href: "/credit-cards" } },
  change_plans: { doing: "Preparing a cashflow plan", page: { label: "Cashflow Planning", href: "/cashflow-planning" } },
  change_assets: { doing: "Preparing an asset change", page: { label: "Assets", href: "/assets" } },
  change_dashboards: { doing: "Preparing a dashboard" },
  change_loans: { doing: "Preparing a loan change", page: { label: "Loans", href: "/loans" } },
};

const GENERAL = ["How does my month look?", "How did my spending change last month?", "Compare this year with last year", "What is due in the next 30 days?", "How long would my cash last?"];

/** First questions that fit the page, by its address. */
const IDEAS: Record<string, string[]> = {
  "/budget-management": ["Which categories are overspent this month?", "Why does Budget Cockpit show more spent than Financial Insights?", "What have I budgeted for next month?"],
  "/financial-insights": ["How has my net worth moved this year, and why?", "Show my income statement for last year", "Which payees did I spend the most on in the last 6 months?", "How long would my cash last?"],
  "/loans": ["How much do I owe on all my loans?", "How much interest will I pay in the next 12 months?", "When will each loan be paid off?", "Put together what a lender asks for: income, debts, card limits and living costs over 12 months"],
  "/credit-cards": ["What do I have to pay on my cards, and when?", "How much of my credit limits am I using?", "What did I spend on each credit card, by month, this year?"],
  "/assets": ["What are my assets worth, less what I owe on them?", "What changed the value of my assets this year?"],
  "/cashflow-planning": ["What is the lowest my cash will get in the next 12 months?", "What does my plan expect me to spend next March?", "Can I afford 1000 next month?"],
  "/schedules": ["What is due in the next 30 days?", "What do my repeated payments cost in a year, and which went up?", "Which schedules were missed?"],
  "/accounts": ["What do I have in each type of account?", "What is the difference between a type and on or off budget?"],
  "/rules": ["Which rules set a category for my groceries?", "In what order do rules run?"],
  "/payees": ["Which payees did I spend the most on in the last 6 months?", "How do I merge duplicate payees?"],
  "/query": ["Write a query for my spending per month at one payee", "Which tables and fields can I query?"],
};

export const ideasFor = (href: string | undefined): string[] => [...(href ? IDEAS[href] ?? [] : []), ...GENERAL].filter((idea, i, all) => all.indexOf(idea) === i).slice(0, 5);
