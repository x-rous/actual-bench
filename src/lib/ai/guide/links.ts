import type { GuideLink, GuideTopic } from "../tools/definitions";

const actual = (page: string, title: string): GuideLink => ({ label: `${title} (Actual's docs)`, href: `https://actualbudget.org/docs/${page}` });
const bench = (page: string, title: string): GuideLink => ({ label: `${title} (Bench's docs)`, href: `https://x-rous.github.io/actual-bench/user-guide/${page}/` });
/** Its lessons have no address of their own. */
const tutorial: GuideLink = { label: "Beginner's course for Actual, in 9 lessons", href: "https://x-rous.github.io/actual-tutorial/" };

/**
 * Where to read more about a page of the guide. Bench draws these itself: an answer never has a link, because a model can make one up.
 * Check them when Bench moves to a new version of Actual.
 */
export const GUIDE_LINKS: Partial<Record<GuideTopic, readonly GuideLink[]>> = {
  "starting-out": [tutorial, actual("getting-started/starting-fresh", "Starting fresh"), actual("getting-started/envelope-budgeting", "Envelope budgeting"), actual("getting-started/tracking-budget", "Tracking budget")],
  "card-paid-in-full": [actual("budgeting/credit-cards/paying-in-full", "Paying in full, with an example"), bench("credit-cards", "Credit Cards"), tutorial],
  "card-with-debt": [actual("budgeting/credit-cards/carrying-debt", "Carrying debt, with an example"), bench("credit-cards", "Credit Cards"), tutorial],
  "transfers-and-savings": [actual("transactions/transfers", "Transfers"), actual("accounts/", "Accounts on and off budget")],
  "refunds-and-lending": [actual("budgeting/returns-and-reimbursements", "Returns, reimbursements and lending")],
  "overspending-and-rollover": [actual("budgeting/", "How budgeting works"), bench("budget-management", "Budget Cockpit")],
  "shared-accounts": [actual("budgeting/joint-accounts", "Joint accounts"), bench("budget-sync", "Cross Budget Sync")],
  reconciling: [actual("accounts/reconciliation", "Reconciliation"), bench("bank-reconciliation", "Bank Reconciliation")],
  accounts: [bench("accounts", "Accounts"), actual("accounts/", "Accounts")],
  "categories-payees-tags": [actual("budgeting/categories", "Categories"), actual("transactions/payees", "Payees"), actual("transactions/tags", "Tags")],
  rules: [bench("rules", "Rules"), actual("budgeting/rules/", "Rules")],
  schedules: [bench("schedules", "Schedules"), actual("schedules/", "Schedules")],
  budget: [bench("budget-management", "Budget Cockpit"), actual("getting-started/envelope-budgeting", "Envelope budgeting"), actual("getting-started/tracking-budget", "Tracking budget")],
  "credit-cards": [bench("credit-cards", "Credit Cards"), actual("budgeting/credit-cards/", "Credit cards")],
  loans: [bench("assets-debt", "Loans")],
  assets: [bench("asset-registry", "Assets")],
  "bank-reconciliation": [bench("bank-reconciliation", "Bank Reconciliation")],
  "financial-insights": [bench("financial-insights", "Financial Insights")],
  "cashflow-planning": [bench("cashflow-planning", "Cashflow Planning")],
  "cross-budget-sync": [bench("budget-sync", "Cross Budget Sync")],
};
