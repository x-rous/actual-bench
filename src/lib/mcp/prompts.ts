/** Ready-made requests an app can offer, in many apps as a slash command. Each names what to look up, so a small model manages it too. */
export const MCP_PROMPTS = [
  {
    name: "monthly_review", title: "Review my month", description: "What came in, what went out, what changed and what needs attention.",
    text: "Review my last complete month. Look up income and spending with money out, compare it with the month before, check the budget for overspent categories, and list what is due in the next 30 days. Give me the three things that matter most first, then a short table of the main figures. Say which month it is.",
  },
  {
    name: "find_savings", title: "Find what I could spend less on", description: "Where spending grew, and regular payments worth a second look.",
    text: "Find where I could spend less. Compare spending by category for the last 6 months with the 6 months before, look at the largest payees, and list my schedules. Point out what grew and regular payments worth a second look, with the amount a month for each. Do not judge; let me decide.",
  },
  {
    name: "debt_check", title: "Check my debts", description: "Loans and cards: what is owed, what is due, and when it ends.",
    text: "Check my debts. Look up my loans and credit cards. For each, give what is owed, the next payment and its date, and when it will be paid off if that is known. Then say how much of a typical month's income the repayments take.",
  },
  {
    name: "can_i_afford", title: "Can I afford it?", description: "Checks a purchase against cash, bills and the budget.",
    argument: { name: "purchase", description: "What it is and what it costs, such as: a laptop for 1500" },
    text: "I am thinking about buying: {purchase}. Look up my cash and cash buffer, what is due in the next 30 days, my credit cards, and this month's budget for the category that fits. Tell me what buying it would leave me with, which figures you used, and what is uncertain. Leave the decision to me.",
  },
] as const;
