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
The assistant keeps facts about the budget (Settings, What the assistant knows; or say "remember that") and saved questions. Skills are requests to run again, such as a review of the month or a check of the debts: choose one with / in the question box, or on the Skills tab of the AI Assistant, where you can also write, copy, import and export your own. A new conversation on its page shows how the month stands. The pin above a chart or table keeps it on Overview, always up to date; a dotted name in it opens its transactions. Tokens and cost by month: Settings, Usage.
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
To cover an overspent category: raise its budget, or lower another one to pay for it. Rollover carries the balance into the next month: in a tracking budget right-click the cell; in an envelope budget it is set in Actual, by clicking the balance, or the assistant can prepare it.`,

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
Everything is kept in Bench; it never changes Actual.
How to budget for a card and record its payments is in card-paid-in-full, and in card-with-debt when it cannot be paid in full.`,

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
The assistant sends the question and the budget data it looks up to the AI provider you chose, with your own key. Passwords and keys are never sent. It can prepare changes to the budget, transactions, names, schedules and rules, and to what Bench keeps: account types, the cash buffer, saved queries, automations, credit cards, cashflow plans, assets and loans; nothing is written until the user presses Apply on the card, and Undo takes it back, except merging payees, deleting an account, category, group or payee, closing an account that still holds money, a bank sync, and running an automation. The Changes tab of the assistant lists them all. Conversations are kept on your Bench server and can be deleted on the AI Assistant page. Assistant Settings, next to it, has five parts: Models (the providers, which can be switched off without losing the key, the default model, favourite models), Answers (whether spent or money out comes first, what the assistant knows, saved questions), Changes (whether changes may be prepared), Connected apps, and Privacy & data (what is sent).`,

  "starting-out": `How to begin with Actual, and what Bench adds.
In Actual:
1. Choose the kind of budget. Envelope (the usual one) gives out only money you have. Tracking compares a plan with what happened. It can be changed later in Settings, and each kind keeps its own amounts.
2. Add your accounts with the balance of the day you start; the first of this month is a good day. What you owe is negative. Bank accounts, cash and credit cards go on budget. Investments, loans, property and vehicles go off budget. Changing this later changes past months too. Savings can be either; on budget is usually easier.
3. Make categories for what you spend on, and give each an amount for the month.
4. Enter transactions, import a file from the bank, or link the bank. Give each a category.
5. Record money between your own accounts as a transfer, also when you pay a credit card.
Then in Bench:
1. Accounts: give every account a class. Financial Insights, Cashflow Planning, Credit Cards and Assets need it.
2. Add your cards in Credit Cards, your loans in Loans, and your home or car in Assets.
3. After a month or two of entries, Financial Insights shows how you are doing, and Rules saves you repeated work.
Daily entries are made in Actual. Bench is for setting up in bulk, looking back and planning ahead.`,

  "card-paid-in-full": `For a card whose statement you pay in full every month. A purchase uses its category on the day you buy. Paying the bill only moves money between two accounts of yours.
To set it up:
1. Add the card as an on-budget account, in Actual or in Bench on Accounts, with what you owe today as a negative balance.
2. In Bench, Accounts, give it the class Credit Card.
3. In Bench, Credit Cards, Add card, to follow its statements and due dates.
The card itself needs no budget category.
Every month:
1. In Actual, record each purchase in the card account, with its normal category such as Groceries. In an envelope budget, use only categories that still have money in them; then the money for the bill is there.
2. When the statement comes, enter the bank's figures in Bench: Credit Cards, Statements. It shows what is left to pay and by when.
3. In Actual, record the payment as a transfer from the bank account to the card. It has no category.
Recording the payment as an expense instead would count the purchases twice.
A refund goes into the card account with the category of the purchase. A fee or interest gets a category like any other cost.
A payment the bank takes by itself can be a schedule, made as a transfer; change its amount to that of the statement.
In a tracking budget the steps are the same, and you compare spending with the plan instead of using money set aside.
If you cannot pay a statement in full, see the page on a card with debt.`,

  "card-with-debt": `For a card you cannot pay off in full yet. The old debt gets a category of its own, so it is paid down on purpose, and new purchases stay in their normal categories. The steps are for an envelope budget.
To set it up, in Actual:
1. Keep the card on budget. In Bench, give it the class Credit Card and add it in Credit Cards.
2. Make a category group Credit Card Debt, with one category for each card, such as Visa Debt.
3. Click the balance of that category and choose Rollover overspending.
4. Give the card's starting balance, all you owe today, the category Visa Debt. Its balance is then the debt, below zero.
Every month:
1. Budget the minimum payment to Visa Debt, and any extra you can spare after your other needs. With several cards, put the extra on the one with the highest rate.
2. Record new purchases in the card account with their normal categories. It is safer to buy with another card, or none.
3. When the statement comes, record its interest and fees in the card account, with the category Visa Debt.
4. Pay what the card account owes less what Visa Debt is below zero. Example: the account owes 2,000 and Visa Debt is at -1,500, so pay 500. Never pay less than the minimum on the statement; if you have to pay more, budget more to Visa Debt.
5. Record the payment as a transfer from the bank account to the card, without a category.
If a purchase cannot be covered by any category, it is new debt: lower the budget of Visa Debt by that amount and raise the overspent category by the same.
Bench helps: Payoff plan in Credit Cards compares paying the highest rate first with the smallest balance first, and the assistant can plan cards and loans together.
In a tracking budget no money is set aside: record purchases, interest and payments the same way, with a normal category for interest, and plan the payoff in Bench.
A card you will never use again and close once it is paid can be off budget instead. Bench then treats it as a loan, with the class Loan. Moving a card that is already in the budget changes past months and To Budget too, so it is simpler to leave that one on budget.`,

  "transfers-and-savings": `Money moved between two of your accounts is a transfer: one entry in each account, linked to each other.
To record one, in Actual: 1. Add a transaction in the account the money leaves. 2. As payee choose the other account, or Make Transfer. 3. Actual adds the other side by itself.
Both sides already there, from the bank for example? In Actual open All accounts, tick both, and choose Make transfer. The amounts have to be the same.
Category: none between two on-budget accounts, or two off-budget ones. Between on and off budget, the on-budget side needs one, because the money leaves the budget.
Two ways to save:
- Savings account on budget: move money freely, and use categories such as Holiday or Emergencies to say what it is for. Usually the easier way.
- Savings or investments off budget: every deposit is a transfer with a category, such as Investing.
How it is counted: the budget shows a transfer to an off-budget account as spent in its category. Financial Insights and the assistant do not: saving, investing and repaying a loan are not spending there, with or without a category.
In Bench, give the account its class on Accounts: Savings, Fixed Deposit, Investment or Retirement.
When an investment changes in value: in Actual open the account, press the lock, enter the new value, and choose Create reconciliation transaction. For something in Assets, use Update value there.
Interest on savings is income: in an on-budget account, give it an income category.
The two sides can have different dates, when the money takes a few days.`,

  "refunds-and-lending": `Refund: record it as money in, in the account it is paid to, with the category of the purchase. It is not income; it gives the category its money back and lowers what was spent.
Costs somebody pays back, such as work expenses:
1. Make a category for them, such as Work Expenses, and use it for what you pay.
2. Give the repayment the same category. At zero, everything has come back.
3. In an envelope budget, either budget the money first, or choose Rollover overspending on the category so it can stay below zero until you are paid.
A bill you share: split the transaction, your part to its normal category and the rest to the category for what is owed to you.
Money you lend or borrow, two ways:
- A small amount for a short time: a category such as Loan to Alex. Use it when the money leaves and when it comes back. Net worth is lower until then.
- A larger amount: an off-budget account for the person, starting at 0. Lending is a transfer to it, and a repayment is a transfer back. Its balance is what is still owed, and net worth stays right. The on-budget side of each transfer needs a category.
In Bench give such an account the class Other Asset when you are owed, or Other Liability when you owe. If it is repaid by a plan with interest, add it in Loans too. The class Loan is only for what you owe.`,

  "overspending-and-rollover": `Overspent means that the balance of a category is below zero.
In an envelope budget:
- Cover it: in Bench, Budget Cockpit, right-click the cell, Cover Overspending, and choose where the money comes from. Then Save. In Actual, click the balance.
- Leave it: at the end of the month the category goes back to zero, and the amount is taken from next month's To Budget.
- Roll it over: with Rollover overspending the balance stays below zero in the next month. Use it for what is paid back later and for card debt, not for everyday categories.
- Money left over always stays in the category.
- Hold for next month puts money of To Budget aside, to live on last month's income. In Actual click To Budget; in Budget Cockpit use the To Budget cell.
- A purchase on a credit card that is not covered means the card cannot be paid in full from the budget.
In a tracking budget:
- Over plan is only a comparison. Nothing is taken from next month. Raise the plan if it was too low.
- Rollover carries what is left, or what is over, into the next month. Without it each month starts new.
- To Budget and Hold do not exist.
Rollover is set for one category, from a month on. In Actual click its balance. In Bench right-click the cell in Budget Cockpit, for a tracking budget only; it saves at once. The assistant can prepare it for both kinds.`,

  "shared-accounts": `Two ways to budget with a partner.
One budget together: both use the same budget file on an Actual server both can reach.
1. Put the shared accounts in it, and decide what each of you pays in.
2. Give the money each one pays in an income category, such as Contributions.
3. Someone paid something personal from the shared account? Use a category such as Personal Alex with rollover, and the same category when it is paid back.
Your own budget, with a shared account in it:
1. Add the shared account on budget, and make a category group for shared costs.
2. What you pay in is a transfer from your account, without a category.
3. What your partner pays in gets an income category such as Partner Contribution. Or give it straight to the shared categories, split between them; then it lowers what you spent instead of counting as income.
4. The money in the shared account and in the shared categories should be the same. Nothing checks this for you.
In Bench: with a contribution as income, received and the savings rate in Financial Insights are higher than your own income alone. To copy the shared entries of one budget into another, use Cross Budget Sync.`,

  reconciling: `Reconciling means checking that an account agrees with the bank.
Two tools:
- In Actual, for a quick check against the bank's balance: 1. Open the account and press the lock. 2. Enter the balance the bank shows (negative for a card or loan). 3. Mark as cleared what the bank has too, until the difference is zero. 4. Lock transactions.
- In Bench, Bank Reconciliation, for a whole statement: it reads the file or PDF, matches every row, shows what is missing on either side, and changes Actual only on Apply. It marks entries as cleared and does not lock them; that is done in Actual.
For a credit card, Credit Cards in Bench also compares each statement with your entries. It changes nothing in Actual.
Cleared means that the bank has it too. Reconciled means checked and locked, so it is not changed by accident.
If it does not agree, look for: an entry that is missing or there twice, a wrong amount, a transfer with only one side, a wrong starting balance, or entries the bank has not booked yet.
Create reconciliation transaction adds the difference as one entry. That is right for the value of a house or an investment. For a bank account or a card, look for the cause first.
The assistant can say why the bank shows another balance, and compare a statement file you attach.
Once a month, when the statement comes, is a good rhythm.`,
};
