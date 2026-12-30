import { CHANGE_TOOLS, PREPARE_TOOL } from "@/lib/ai/changes/tools";
import type { ChangeSubject } from "@/lib/ai/changes/types";
import type { AiToolName } from "@/lib/ai/tools/definitions";
import { TOOL_TITLES } from "@/lib/ai/tools/titles";

/** Everything the assistant can look up and prepare, in words for people: the guide lists it, and a skill can name any of it. */
export type CatalogueEntry = { id: string; title: string; about: string; example: string; /** As it stands in the instructions of a skill. */ named: string; change: boolean };

type Told = [about: string, example: string];

const LOOKUP_GROUPS: { label: string; tools: Partial<Record<AiToolName, Told>> }[] = [
  { label: "This month and the budget", tools: {
    get_briefing: ["How this month stands and what needs attention. A good start for a general question.", "What needs my attention this month?"],
    get_budget: ["What is budgeted, spent and left for a category, a group or everything, in any month.", "How much is left for groceries this month?"],
    get_month_forecast: ["Whether this month stays within budget: spent so far, still to come, and which categories will be short.", "Will I stay within my budget this month?"],
    get_upcoming: ["Bills, income, and loan and card payments of the next days, and whether the balances cover them.", "What is due in the next 14 days?"],
    list_schedules: ["All repeated bills, subscriptions and income, with the amount, the next date and how often.", "List my yearly bills"],
  } },
  { label: "Income and spending", tools: {
    get_spending: ["Spending or income of a period, in total or by category, payee, account or month.", "What did I spend on eating out in the last 6 months?"],
    get_income_and_spending: ["Received, spent and kept for each month, with averages and the savings rate.", "How much did I save each month this year?"],
    compare_periods: ["What changed between two periods, and what made the difference.", "Why did I spend more last month than the month before?"],
    search_transactions: ["Single transactions by payee, category, amount, date or note.", "Show my 10 largest purchases this year"],
    check_payments: ["Subscriptions and bills found by their rhythm, payments made twice, unusually large ones, and usual ones that did not come.", "Which subscriptions went up in price?"],
  } },
  { label: "Accounts and net worth", tools: {
    list_accounts: ["Every account with its type, balance and last reconciliation, and the totals.", "List my accounts with their balances"],
    get_account_balance: ["What an account held on a day, or over a period. It also helps to find why the bank shows something else.", "What was in my checking account on 1 January?"],
    get_net_worth: ["Assets, debts and net worth at each month end, and what made them change.", "How has my net worth moved this year?"],
    get_cash_buffer: ["How many months your cash would last, and what a typical month needs.", "How long would my cash last?"],
    get_statement: ["The income statement, cash flow statement or balance sheet of whole months.", "Show my income statement for last year"],
    check_statement: ["Compares a statement you attach or paste with an account: what is missing on either side.", "Compare the statement I attached with my checking account"],
  } },
  { label: "Cards, loans, assets and plans", tools: {
    get_credit_cards: ["What is owed on each card, its limit, last statement, due date and instalment plans.", "What do I have to pay on my cards, and when?"],
    get_loans: ["What is owed on each loan, its rate, next payment, interest and payoff date.", "When will each loan be paid off?"],
    simulate_loan: ["What a loan costs, and what extra payments, an offset account or another rate would save.", "What would I save by paying 200 more on my loan each month?"],
    plan_debts: ["Which debt to pay first, and what each way saves.", "Which debt should I pay off first?"],
    get_assets: ["What you own on the Assets page: value, linked debt, and what changed the value.", "What are my assets worth, less what I owe on them?"],
    get_cashflow_plan: ["Your cashflow plan: cash at each month end, the lowest point and goals. It can also try a purchase in it.", "Can I afford 1000 next month?"],
  } },
  { label: "Keeping it in order", tools: {
    check_upkeep: ["Broken or double rules, payees to merge, failed automations, entries without a category, and figures that do not match.", "What should I tidy up in my budget?"],
    list_rules: ["The rules that change transactions automatically, in words.", "Which rules set the category Groceries?"],
    get_details: ["Everything kept about one account, category, payee, rule or schedule, with its notes and where it is used.", "Where is the payee Rent used?"],
    find: ["Names by a part of them, and notes by their text.", "Which payees have market in their name?"],
  } },
  { label: "Everything else", tools: {
    run_query: ["A read-only ActualQL query, for what no other lookup answers.", "How many transactions did I enter each month this year?"],
    calculate: ["Exact arithmetic, so the model does not add up in its head.", "What is 15% of what I spent last month?"],
    read_guide: ["How Bench and Actual work, where to do something, and your skills.", "How do I set up a credit card?"],
  } },
];

const CHANGES: Record<ChangeSubject, [title: string, ...Told]> = {
  budget: ["Budget", "Budgeted amounts, moves between categories, whole months, and rollover.", "Budget the average of the last 3 months for groceries"],
  transactions: ["Transactions", "Add, edit, split, merge or delete entries, run rules over them, or sync the bank.", "Set the category of my last payment at the pharmacy to Health"],
  names: ["Accounts, categories and payees", "Create, rename, move, merge, close or delete them, and their tags and notes.", "Rename the category Food to Groceries"],
  schedules: ["Schedules", "Create, change or delete repeated bills and income.", "Add my rent of 900 on the 1st of each month as a schedule"],
  rules: ["Rules", "Create, change or delete rules, tried first on the last 12 months.", "Make a rule that puts payments at the pharmacy under Health"],
  settings: ["Bench settings", "Account types, the cash buffer, saved queries, what the assistant knows, skills, and automations.", "Remember that I am paid on the 25th"],
  cards: ["Credit cards", "Set up a card, change its limit, rate and dates, or enter a statement.", "Change the limit of my credit card to 5000"],
  plans: ["Cashflow plans", "Make or change a plan: its rows, amounts, goals and the least cash to keep.", "Add a holiday of 2000 in July to my cashflow plan"],
  assets: ["Assets", "Add an asset, change its details or enter a new value.", "My car is worth 12000 now"],
  loans: ["Loans", "Add a loan, a new rate or an extra repayment, and record payments.", "Add an extra repayment of 500 to my loan next month"],
  dashboards: ["Dashboards in Actual", "Design or change a dashboard on Actual's Reports page.", "Design a dashboard for my savings goals in Actual"],
  tidy: ["Tidying up", "Fills in missing categories, merges payees that are plainly the same, and removes unused payees and rules.", "Tidy up what is certain in my budget"],
};

const entry = (id: string, title: string, [about, example]: Told, named: string, change: boolean): CatalogueEntry => ({ id, title, about, example, named, change });

export const CATALOGUE: readonly { label: string; change: boolean; entries: readonly CatalogueEntry[] }[] = [
  ...LOOKUP_GROUPS.map(({ label, tools }) => ({ label, change: false, entries: Object.entries(tools).map(([name, told]) => entry(name, TOOL_TITLES[name as AiToolName], told, `\`${name}\``, false)) })),
  { label: "Changes it can prepare", change: true, entries: Object.entries(CHANGES).map(([subject, [title, ...told]]) => entry(CHANGE_TOOLS[subject as ChangeSubject].name, title, told, `\`${PREPARE_TOOL}\`, subject ${subject}`, true)) },
];

/** The groups with what fits a search in them. A name is found with its underscores or without. */
export function catalogueFor(search: string, changes = true) {
  const words = search.toLowerCase().replaceAll("_", " ").split(/\s+/).filter(Boolean);
  const fits = (e: CatalogueEntry, label: string) => { const text = `${label} ${e.title} ${e.about} ${e.named} ${e.id} ${e.example}`.toLowerCase().replaceAll("_", " "); return words.every((w) => text.includes(w)); };
  return CATALOGUE.filter((g) => changes || !g.change).map((g) => ({ ...g, entries: g.entries.filter((e) => fits(e, g.label)) })).filter((g) => g.entries.length);
}
