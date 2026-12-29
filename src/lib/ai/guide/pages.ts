import type { GuideTopic } from "../tools/definitions";

/**
 * What the assistant can read up on: how Bench works, page by page, and how to write ActualQL. A page is read only when a question
 * needs it, so none of this costs anything otherwise. Keep each one short (`chat.test.ts` holds the limit) and in step with the
 * user guide in `docs-site/`, which stays the full description. People can open these pages under an answer, so they say "you" and never name a
 * lookup. Steps use the names on the screen.
 */
export const GUIDE_PAGES: Record<GuideTopic, string> = {
  overview: `Actual Budget is where you keep accounts, transactions and the budget. Actual Bench is a separate app that opens the same budget to manage it in bulk, analyse it and automate it. It is not for entering daily transactions; that is done in Actual.
Menu:
- Overview, and AI Assistant (this assistant on a full page; AI Assistant in the top bar opens it beside any page).
- Budget Setup: Accounts, Categories, Payees, Tags, Rules, Schedules. Edited like a spreadsheet, with CSV import and export.
- Financial Management: Financial Insights (net worth, income, spending, statements), Budget Cockpit (the budget, a year at a time), Cashflow Planning (cash forecast), Bank Reconciliation (check a bank statement), Credit Cards, Assets, Loans.
- Sync & Automations: Cross Budget Sync, Backups, Automations, Exchange Rates.
- Analyze & Cleanup: ActualQL Queries, Payee Cleanup, Rule Diagnostics, Budget File Health, Data Browser.
Saving: on the Budget Setup pages and Budget Cockpit, edits wait in the Changes panel until Save. Notes, carryover, account types and the records of Credit Cards, Assets, Loans and Cashflow Planning save at once. Cross Budget Sync and Bank Reconciliation write to Actual only on Apply.
Search is Ctrl/Cmd+K, and what is typed there can be put to the assistant. Quick Create is N.
The assistant keeps facts about the budget (Settings, What the assistant knows; or say "remember that") and saved questions. Skills are requests to run again, such as a review of the month or a check of the debts: choose one with / in the question box, or on the Assistant Skills page, where you can also write, copy, import and export your own. A new conversation on its page shows how the month stands.
The assistant can read accounts, transactions, budget, schedules, rules, loans, cards, assets and cashflow plans, and how automations, backups and syncs are doing. It cannot read the entries of a reconciliation or a sync, look inside a backup, or read exchange rates; those are on their pages.`,

  "how-figures-are-counted": `Two sets of figures exist, and they can differ on purpose.
1. Financial Insights. The assistant uses these for spending, income, comparisons and net worth:
- A transfer between your own accounts is never income or spending, even with a category. So loan principal, investing, saving and card payments are not spending. Loan interest and fees are.
- Money out = spent + the loan principal repaid: what left the household. It is shown beside spent. Repayments of an account that took over a card balance, such as an instalment plan, are not added, because the purchases were counted already. Money put into savings or investments is in neither.
- A card purchase counts once, on the day of purchase.
- An entry with a category follows it. A refund lowers spending. With no category, an on-budget entry counts by its sign and is shown as Uncategorized.
- With no category in an off-budget account: activity in an investment or retirement account is not income or spending; money into savings or a fixed deposit is income; anything else is an unidentified movement.
- A split counts by its parts, and each part has its own notes: a tag on the whole split only is on none of its parts, and an answer about that tag says how much this is. Tag the parts to have them counted.
- Opening balances and borrowed money are not income. Value changes and sales recorded in Assets are kept apart.
- Accounts you left out of reports are not counted. Nothing after today is counted.
2. The budget (Budget Cockpit), as Actual counts it: on-budget accounts only, and a transfer to an off-budget account counts as spending in its category.
So the budget usually shows more spent than Financial Insights. The difference is mostly loan principal, savings and investments paid from a budget category.
Terms: kept = received - spent. Savings rate = kept / received. Change in cash is how cash moved after saving, investing and repaying. Change in net worth is everything owned less everything owed, end against start.
Cash buffer = (cash - owed on cards) / (a typical month's spending + loan repayments).
Overspent in the budget means a negative balance. With rollover (carryover) on, that can come from earlier months.`,

  actualql: `ActualQL is a JSON query language. Read-only.
Shape: {"table":"transactions","filter":{...},"select":[...],"group_by":[...],"order_by":[...],"limit":50}
Amounts are whole cents in filters (12.50 is 1250; money out is negative) and come back written out. Dates are "YYYY-MM-DD"; the period option ("this-year", "2026-03") saves writing them for transactions and budgets.
Tables: transactions, accounts, account_groups, categories, category_groups, payees, schedules, rules, notes, zero_budgets (envelope budgets) and reflect_budgets (tracking budgets), transaction_filters, custom_reports, dashboard_pages, dashboard, cleanup_groups. A query with only a table gives all its fields and examples.
Most used of transactions: id, date, amount, notes, account, category, payee, imported_payee, cleared, reconciled, is_child, schedule. Of the budget tables: month (such as 2026-05), category, amount.
Joins use a dot: payee.name, category.name, category.group.name, account.name, account.offbudget, payee.transfer_acct.
Ids: select id, payee.id, category.id or account.id; the name comes beside it. Two fields are not available here: raw_synced_data and account_id, the bank's own record of an entry and its number for the account.
Filters: {"field":value}, or with $eq $ne $gt $gte $lt $lte $oneof (a list) $like $notlike (% is any text, case ignored) $regexp. Combine with {"$and":[...]} and {"$or":[...]}. Two limits on one field: {"date":[{"$gte":"2026-01-01"},{"$lte":"2026-03-31"}]}.
By month or year: {"date":{"$transform":"$month","$eq":"2026-03"}} (also $year).
Select: "field", or {"alias":{"$sum":"$amount"}}. Functions: $sum $count $abs $neg $month (such as 2026-03) $year $day (the whole date) $substr $lower $idiv. Bench adds $avg $median $min $max, over the entries of each group or, around a total, over all rows: {"typical_month":{"$median":{"$sum":"$amount"}}} with group_by month. And beside a total $share (of all rows), $running (total so far) and $change (from the row before). They stand on their own, not inside another function. Every selected field that is not added up goes in group_by.
Order: [{"date":"desc"}], or by a sum or count [{"$count":"$id","$dir":"desc"}].
Money out only, without transfers: {"$and":[{"amount":{"$lt":0}},{"payee.transfer_acct":null}]}. Without off-budget accounts: {"account.offbudget":false}.
Examples
Spending per month at one payee: {"table":"transactions","filter":{"$and":[{"payee.name":{"$like":"%market%"}},{"date":{"$gte":"2026-01-01"}}]},"select":[{"month":{"$month":"$date"}},{"total":{"$sum":"$amount"}},{"times":{"$count":"$id"}}],"group_by":[{"$month":"$date"}],"order_by":[{"$month":"$date"}]}
Tagged notes: {"notes":{"$like":"%#holiday%"}}
Account types (savings, loan, property and so on) are kept by Bench, not Actual, so ActualQL has no field for them. Use the account_types option to query only accounts of some types; a result that lists account.name gets an account type column added.
Splits come back as their parts; whole_splits counts each as one entry, without a category. skip gives the next rows. Totals from a query do not follow the Financial Insights rules; prefer the other lookups for spending, income and net worth.`,

  accounts: `Accounts (Budget Setup) manages accounts in bulk: create, paste from a spreadsheet, close, reopen, delete, group, and Sync banks.
On budget or off budget is chosen when an account is created and Actual does not let it change later.
Account class (type) is Bench's own label and saves at once. Set it on an account or on a whole account group. Classes: Checking, Cash, Savings, Fixed Deposit, Credit Card, Investment, Retirement, Property, Vehicle, Other Fixed Asset (gold, collectibles), Other Asset (money owed to you, deposits), Loan, Other Liability. Credit cards must be on budget; fixed deposits, investments, retirement, property, vehicles and loans off budget.
Classes drive Financial Insights, Cashflow Planning, Credit Cards and Assets.
To add an account: 1. Accounts, Add Account. 2. Name and, if wanted, Initial Balance. 3. On budget or off budget. 4. Group and class, if wanted. 5. Add Account, then Save.
To set a type: Accounts, choose the class on the row of the account; nothing to save.
To sync a bank by itself: Automations, New automation, Bank sync, choose the budget and how often. The bank is linked in Actual first.
Accessible says whether the money can be used now or is locked. Reports says whether an off-budget account is counted in Financial Insights.
Closing an account that holds money offers to move the balance to another account.`,

  "categories-payees-tags": `Categories: create, rename, hide, move and delete groups and categories in bulk. Deleting one offers to move its transactions and budget to another. Income categories stay in the income group.
Payees: rename, merge and delete. To merge: 1. Payees, tick two or more; the first one ticked is kept. 2. Merge, and check the name that stays. 3. Save. Their transactions and rules move to it. The Unused filter finds payees with no transactions or rules. Transfer payees belong to Actual and cannot be changed.
Tags: a name, colour and description for the #tags used in transaction notes. Needs Actual 26.3.0 or later.
Info on a row shows how many rules and transactions use it. All of these wait for Save, and import and export CSV.`,

  rules: `Rules run in Actual when a transaction arrives. The assistant can prepare running them over old ones. Each has conditions (joined by AND or OR) and actions such as set category, set payee, or split.
Stages run in order: pre, default, post. Usual pattern: clean up text in pre, categorise in default, catch the rest in post.
Fields: imported payee, payee, account, category, category group, date, notes, amount, amount (inflow), amount (outflow), cleared. Text can be matched with is, contains, is one of, matches (regular expression), has any tag, has all tags.
To add one: Rules, Add Rule, set conditions and actions, Add Rule, then Save.
Rules that belong to schedules are read-only there; edit them from the schedule. Rule Diagnostics finds broken, duplicate and never-running rules.`,

  schedules: `Schedules are recurring bills and income: a payee, account, amount (exact, approximate or a range) and a date or repeat pattern, with weekend adjustment and an end.
Auto-add lets Actual post the transaction when it is due. Each schedule has a rule behind it, opened with Edit as Rule.
To add one: Schedules, Add Schedule, fill it in, then Save. Schedule names must be unique.
A next date in the past means it has not been recorded yet.
Loan repayments and card payments can also exist as schedules, so the same payment may show up in two places.`,

  "financial-insights": `Financial Insights reads the whole budget and shows, for a chosen period:
- Summary: net worth, change in net worth, money kept, savings rate, and the cash buffer (months the cash would last, with a goal, and Simulate for what-ifs).
- Money in & out: where cash went, step by step. Income and Spending: by category, month and payee.
- My budget: how the budget compared with what happened, and why its totals differ.
- Investments, Property & assets, Loans & cards. Statements: cash flow, profit and loss, balance sheet.
- Progress: cards to share, with no amounts on them.
It needs a class on every account. Underlined figures open the transactions behind them.
The Cash / Cash + savings switch decides whether savings you can reach now count as cash.
See how-figures-are-counted for the rules.`,

  budget: `Budget Cockpit shows a year of the budget: a row per category, a column per month, as Budget, Actuals or Balance. Amounts can be typed, pasted and filled in bulk; edits wait for Save. Notes and carryover save at once.
Actual has two kinds of budget:
- Envelope: only money already received is given to categories. A balance is money still set aside, and rolls into the next month. The headline is To Budget: income and what came from last month, less last month's overspending, what is budgeted and what is held for next month. An overspent category is taken from next month's To Budget unless its overspending is rolled over. Hidden categories still count.
- Tracking: a monthly plan compared with what happened. Income is budgeted too, also before it arrives. A balance is what is left of the plan, not money set aside, and rolls over only when carryover is on. There is no To Budget; the headline is savings, income less expenses: planned for this month and later, saved or overspent for past months. Hidden categories and groups are left out of the totals.
Each kind keeps its own amounts, so switching the kind in Actual shows other budgeted amounts for the same transactions.
Fill keys: Alt+L last month, Alt+Y same month last year, Alt+A 3-month average.
Months ahead can be budgeted too.
To budget a month: 1. Budget Cockpit, choose Budget (V switches view). 2. Type in a cell, paste a range from a spreadsheet, or right-click for a bulk action such as 3-month average or Copy from another month. 3. Read the draft, then Save.
To cover an overspent category: raise its budget, or lower another one to pay for it. Rollover (right-click a cell) carries the balance into the next month.`,

  "cashflow-planning": `A cashflow plan forecasts cash at the end of each month, from 6 months to 50 years. Past months come from Actual; future months come from each row's basis: an average of history, the budget, a schedule, a tracked loan, a repeating rule, or typed amounts.
Sections: income, expenses, savings, debt. A plan can have a minimum cash level, goals (a balance by a month) and expected yearly growth of savings.
"Not in plan" is what Actual recorded that no row covers.
A note tag such as #2026-03 counts a transaction in another month.
To start: 1. Cashflow Planning, New plan (in the ⋯ menu once there is one). 2. Name it and choose its first and last month. 3. Start from "My Actual data, by category group". 4. If asked, choose whether cards count when you spend or when you pay them. 5. Change any future amount or a row's basis.
Plans save in Bench by themselves and never change Actual. There can be several, such as a careful and an optimistic one.`,

  "bank-reconciliation": `Bank Reconciliation compares a bank statement with one account. Start a session, import the statement (CSV, TSV, OFX, QFX, QIF or a PDF with selectable text), review the matches, decide each difference, then Apply. Only Apply changes Actual, and it never changes a category.
Sessions are kept and can be continued. Steps: 1. Bank Reconciliation, start a session for one account. 2. Import the statement. 3. Review the matches and decide every difference. 4. Read the planned changes on Review. 5. Apply.
For a card added in Credit Cards, the statement figures can be entered in the same go.`,

  "credit-cards": `Credit Cards follows each card statement by statement. You enter the bank's statement figures; Bench checks whether the transactions explain them and shows what is left to pay and when.
To add a card: 1. In Accounts, give the card's on-budget account the Credit Card class. 2. Credit Cards, Add card, pick the account. 3. Essentials: credit limit, purchase APR, first tracked statement. 4. Billing: closing day and due day.
To enter a statement: open the card, Statements, type the bank's figures, then answer Yes or No for each transaction until it says Matches bank.
Tabs: Overview, Statements, Payments, Activity, Instalment Plans, Insights.
Owed now includes purchases since the last statement and money moved into instalment plans. Left to pay is what remains of the last statement. A statement marked estimate has not been entered from the bank yet.
Everything is kept in Bench; it never changes Actual.`,

  assets: `Assets records things owned: home, car, gold, collectibles. Each follows an off-budget account in Actual, whose balance is its value.
It adds what was paid, income and expenses, linked loans (equity = value less linked debt), depreciation and return.
Update value records a new value and does write one entry in Actual, after confirming. Payments, sales and depreciation months do the same.
To add one: 1. Assets, Add Asset. 2. Name and type. 3. Its account: an off-budget one of the right class, or a new one. 4. An Opening value, if wanted. 5. Create asset.
To change its value: open it, Update value, the date and the new value, confirm.
To connect its loan: open it, Linked Loans, Link loan, choose the loan and the share it financed.
Investment and retirement accounts are not assets here; they are in Financial Insights, Investments.`,

  loans: `Loans calculates a loan as the lender does: repayment, payoff date, interest to come, offset accounts, rate changes and extra payments (what-ifs, under Terms & Schedule, Events).
A loan is a calculation until it is linked to its account in Actual. Then Bench tracks it (Actual does not): it matches each repayment to the payment you made, and splits it into principal and interest when you press Apply.
To add and link a loan (all in Bench, on the Loans page):
1. Have an off-budget account that holds only this loan, with what you owe as a negative balance. It can be made in Actual, or in Bench on Accounts.
2. In Bench, Loans, New loan. In Terms & Schedule enter the amount, rate, term, start and first repayment date, so the schedule matches the lender's.
3. In the same loan, open its Link to Actual page and choose the loan account.
4. Choose how interest reaches Actual. "Split each repayment" is the usual choice; pick the interest category and the loan payment category.
5. Choose the first installment to track, then Save. Saving changes nothing in Actual.
6. In Repayments, Apply the ones marked Unrecorded. Each Apply turns one payment in Actual into principal and interest.
Repayments recorded as an expense instead of a transfer need a payment rule, also in Link to Actual.
To try an extra payment: Terms & Schedule, Events, Extra payment; Saves shows the interest and time saved.
Outstanding comes from the loan account in Actual. For a loan that is not tracked, the rest is a calculation from its terms.
Repayment status: Recorded, Unrecorded (paid but not split yet), Check, Missing (overdue), Upcoming.
Only loans added there are listed. Other loan accounts are on Accounts, with the class Loan.`,

  "cross-budget-sync": `Cross Budget Sync copies transactions, payees or categories from one budget to another, one way per flow, with currency conversion if wanted. Preview sorts every row and writes nothing; Apply writes the chosen rows. Running it again never copies a row twice.
To start: 1. New flow, choose Transactions, Payees or Categories. 2. Pick source and target, and an account on each side for transactions. 3. Preview, and read how each row is sorted. 4. Select the New rows and Apply. Add currency sets up a whole foreign-currency budget.
A flow can run on a schedule, and then applies only items it can prove are safe.`,

  "backups-and-automations": `Backups copies the budget and Bench's own data to a server folder or an S3-compatible bucket, on a schedule. Each copy is opened and checked. Steps: 1. Backups, Setup, add a destination. 2. Add a backup rule: what, which budget, where to, when. 3. Back up now, or wait. 4. Check the copy on the Backups tab. To restore: Look inside a copy, Download it, then use Import file in Actual, which makes a new budget. Bench's own data is restored apart, on the server: stop Bench, put the copy's metadata files in its /data folder with the same secrets/vault.key, and start it again. The last good copy is never deleted.
Automations lists everything that runs on a schedule: bank sync, backups, cross budget sync, checking backups, with a history of runs.
To run with the browser closed, a budget must be enrolled (Automations, Connections), so the server has its credentials, kept encrypted.`,

  "exchange-rates": `Exchange Rates keeps daily rates for Cross Budget Sync flows that convert currency. Rates come from Frankfurter, and you can set your own for any day. A transaction uses the rate of its date, or the latest one up to 10 days earlier; otherwise it waits as FX pending. Rates already used stay locked.
A budget has one currency for all its accounts, or none. It is chosen in Actual: Settings, Currency, after switching on Currency support under Experimental features. The assistant then names it with amounts; Bench's own pages show amounts without it.`,

  "cleanup-and-diagnostics": `Payee Cleanup finds payees that are the same shop, merges them, suggests rules that stop new duplicates, and lists unused payees. Stage cleanup adds the accepted work to Changes, then Save.
Rule Diagnostics finds rules that are broken, never run, contradict themselves, are too broad, or repeat each other.
Budget File Health checks an export of the budget file for damage. Data Browser shows its raw tables. ActualQL Queries runs read-only queries with examples and saved queries.
To clean up payees: 1. Payee Cleanup, scan. 2. Accept, correct or dismiss each suggestion. 3. Stage cleanup. 4. Read Changes, then Save.
The assistant runs the same payee and rule checks, without what was dismissed on those pages, and can prepare the merge, the deletion or the better rule. Merging and deleting payees cannot be undone.
Uncategorised transactions: the assistant can list them and prepare their categories; or categorise them in Actual, or by a rule for new ones.`,

  "connections-and-privacy": `Bench opens a budget in one of two ways. Direct talks to the Actual server from the browser, with the server password or an Actual API key. HTTP API goes through a separate actual-http-api server.
Saved connections are encrypted with the Bench password.
The assistant sends the question and the budget data it looks up to the AI provider you chose, with your own key. Passwords and keys are never sent. It can prepare changes to the budget, transactions, names, schedules and rules, and to what Bench keeps: account types, the cash buffer, saved queries, automations, credit cards, cashflow plans, assets and loans; nothing is written until the user presses Apply on the card, and Undo takes it back, except merging payees, deleting an account, category, group or payee, closing an account that still holds money, a bank sync, and running an automation. The Assistant Changes page, below the list of conversations, lists them all. Conversations are kept on your Bench server and can be deleted on the AI Assistant page. Assistant Settings, next to it, has five parts: Models (the providers, which can be switched off without losing the key, the default model, favourite models), Answers (whether spent or money out comes first, what the assistant knows, saved questions), Changes (whether changes may be prepared), Connected apps, and Privacy & data (what is sent).`,
};
