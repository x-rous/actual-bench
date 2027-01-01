/**
 * What a new conversation offers on each page of Bench: questions that fit the page, those about the one loan, card or asset that is open,
 * and the skills that go with it (by their command). A page of its own address wins over the one it is under.
 */
type PageStarts = { ask: string[]; /** With the name of what is open. */ about?: (name: string) => string[]; skills?: string[] };

const PAGES: Record<string, PageStarts> = {
  "/accounts": { ask: ["What do I have in each type of account?", "Should my savings be on or off budget?", "What is the difference between a type and on or off budget?"], skills: ["balance-check"] },
  "/categories": { ask: ["Which categories did I spend the most on this year?", "Which categories grew the most compared with last year?", "What happens to the transactions when I delete a category?"], skills: ["find-savings"] },
  "/payees": { ask: ["Which payees did I spend the most on in the last 6 months?", "How do I merge duplicate payees?"], skills: ["tidy-up"] },
  "/payees/cleanup": { ask: ["Which payees look like the same shop?", "Which payees are not used any more?"], skills: ["tidy-up"] },
  "/tags": { ask: ["What did I spend under each tag this year?", "How do I tag only a part of a split transaction?"] },
  "/rules": { ask: ["Which rules set a category for my groceries?", "In what order do rules run?"], skills: ["tidy-up"] },
  "/rules/diagnostics": { ask: ["Which rules are broken or never run?", "Which rules repeat each other?"], skills: ["tidy-up"] },
  "/schedules": { ask: ["What is due in the next 30 days?", "What do my repeated payments cost in a year, and which went up?", "Which schedules were missed?"], skills: ["subscription-audit"] },
  "/transactions": { ask: ["Which entries need a category, and which one fits?", "What are my largest payments this month?", "Which entries are not cleared yet?"], skills: ["tidy-up", "balance-check"] },
  "/monthly-close": { ask: ["What is left to do before I close last month?", "How did last month compare with the one before?", "Which entries need a category, and which one fits?"], skills: ["month-end-close", "monthly-review"] },
  "/financial-insights": { ask: ["How has my net worth moved this year, and why?", "Show my income statement for last year", "Which payees did I spend the most on in the last 6 months?"], skills: ["monthly-review", "safety-net"] },
  "/budget-management": { ask: ["Which categories are overspent this month?", "How do I deal with an overspent category?", "Why does Budget Cockpit show more spent than Financial Insights?"], skills: ["plan-next-month", "month-end-close"] },
  "/cashflow-planning": { ask: ["What is the lowest my cash will get in the next 12 months?", "What does my plan expect me to spend next March?"], skills: ["can-i-afford", "safety-net"] },
  "/reconciliation": { ask: ["Which entries are not cleared yet?", "What is the difference between cleared and reconciled?"], skills: ["balance-check", "settle-statement"] },
  "/credit-cards": {
    ask: ["What do I have to pay on my cards, and when?", "How do I budget for a card I pay in full?", "I cannot pay my card in full. How do I handle that?"],
    about: (name) => [`What do I have to pay on ${name}, and when?`, `What did I spend on ${name} this month, by category?`, `What did ${name} cost me in interest and fees this year?`],
    skills: ["debt-check"],
  },
  "/assets": {
    ask: ["What are my assets worth, less what I owe on them?", "What changed the value of my assets this year?"],
    about: (name) => [`What is ${name} worth, less what I owe on it?`, `What has ${name} cost me this year?`, `How did the value of ${name} change this year?`],
  },
  "/loans": {
    ask: ["How much do I owe on all my loans?", "How much interest will I pay in the next 12 months?", "When will each loan be paid off?"],
    about: (name) => [`What is left of ${name}, and when is it paid off?`, `What would 100 extra a month save on ${name}?`, `How much interest did I pay on ${name} last year?`],
    skills: ["debt-check", "lending-pack"],
  },
  "/sync": { ask: ["Did my budget syncs run, and did they work?", "How do I copy transactions to another budget?"] },
  "/backups": { ask: ["When was my last backup, and did it work?", "How do I restore a backup?"] },
  "/automations": { ask: ["Which automations failed or did not run?", "How do I sync my bank by itself?"] },
  "/fx-rates": { ask: ["Which exchange rate does a transaction use?", "Which currency is my budget in?"] },
  "/query": { ask: ["Write a query for my spending per month at one payee", "Which tables and fields can I query?"] },
  "/budget-diagnostics": { ask: ["What does Budget File Health check?", "What in my budget needs tidying up?"], skills: ["tidy-up"] },
  "/data-browser": { ask: ["How many transactions do I have in each account?", "Which tables and fields can I query?"] },
};

export type StartsHere = { questions: string[]; skills: string[] };

/** `href` is the page as Bench's menu has it; `record` the name of what is open there. */
export function startsFor(href: string | undefined, record?: string): StartsHere {
  const page = href !== undefined && Object.hasOwn(PAGES, href) ? PAGES[href] : undefined;
  return { questions: (record && page?.about?.(record)) || page?.ask || [], skills: page?.skills ?? [] };
}
