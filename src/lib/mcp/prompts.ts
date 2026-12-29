/** Ready-made requests an app can offer, in many apps as a slash command. Each names what to look up, so a small model manages it too. */
export const MCP_PROMPTS = [
  {
    name: "briefing", title: "How does my month look?", description: "How this month stands, and what needs attention.",
    text: "How does my month look? Use get_briefing. Tell me first what needs a look, then how spending stands beside a usual month. Keep it to a few lines, and offer to go into any of them.",
  },
  {
    name: "monthly_review", title: "Review my month", description: "What came in, what went out, what changed and what needs attention.",
    text: "Review my last complete month. Look up income and spending with money out, compare it with the month before, check the budget for overspent categories, and list what is due in the next 30 days. Give me the three things that matter most first, then a short table of the main figures. Say which month it is.",
  },
  {
    name: "year_review", title: "Look back at my year", description: "The year beside the one before: income, spending, savings, net worth and debts.",
    text: "Look back at my year. Use this year, or the last complete year if this one has barely begun. Compare it with the year before: received, spent, money out and what was left. Say which categories and payees changed most, the largest single purchases, how net worth moved, and what was paid off my loans. Begin with the three things worth remembering, then a short table. Say which months are not complete.",
  },
  {
    name: "find_savings", title: "Find what I could spend less on", description: "Where spending grew, and regular payments worth a second look.",
    text: "Find where I could spend less. Compare spending by category for the last 6 months with the 6 months before, look at the largest payees, and use check_payments for repeated payments. Point out what grew and regular payments worth a second look, with the amount a month for each. Do not judge; let me decide.",
  },
  {
    name: "tidy_up", title: "Tidy up my budget", description: "Broken rules, payees that are the same, entries with no category, automations that failed, and figures that disagree.",
    text: "Help me tidy up my budget. Use check_upkeep for rules, then for payees, then for automations, then for figures, and count the entries with no category in the last 3 months. Give me a short list, the most useful first.",
    /** Only for an app that may prepare changes. */
    changes: " Say what you can prepare for me. Prepare nothing until I choose. What is certain can go in one change, with prepare_change and subject tidy.",
  },
  {
    name: "debt_check", title: "Check my debts", description: "Loans and cards: what is owed, what is due, and when it ends.",
    text: "Check my debts. Look up my loans and credit cards. For each, give what is owed, the next payment and its date, and when it will be paid off if that is known. With more than one debt, compare paying the highest rate first with the smallest first, and say what an extra amount each month would save. Then say how much of a typical month's income the repayments take.",
  },
  {
    name: "can_i_afford", title: "Can I afford it?", description: "Checks a purchase against cash, bills and the budget.",
    argument: { name: "purchase", description: "What it is and what it costs, such as: a laptop for 1500" },
    text: "I am thinking about buying: {purchase}. Look up my cash and cash buffer, what is due in the next 30 days, my credit cards, and this month's budget for the category that fits. If there is a cashflow plan, try the purchase in it with what_if. Tell me what buying it would leave me with, which figures you used, and what is uncertain. Leave the decision to me.",
  },
  {
    name: "lending_pack", title: "Get ready for a loan application", description: "Income, debts, card limits and living costs over the last 12 months, each with where it comes from.",
    text: "Put together what a lender usually asks for, from the last 12 complete months, or 6 if there are not that many. 1. Income: by category and by payee, the average month, and which months were unusual. 2. Living costs: the average and the median month, the largest groups, and separately the loan interest that is part of what was spent. 3. Loans: what is owed, the rate, the repayment and the end date. 4. Credit cards: the limit and what is owed on each, with the limits added up. 5. What I own and owe, with get_statement and balance-sheet. Give each part as a short table and say under it which accounts and months it comes from and what is missing or not certain. Do not say whether a loan would be granted. Tell me at the end what I should check before I hand it over.",
  },
] as const;
