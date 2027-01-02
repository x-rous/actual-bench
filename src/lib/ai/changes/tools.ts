import { z } from "zod";
import { CARD_KIND_NAMES, PERIOD_WORDS } from "../dashboard";
import { factText } from "../memory";
import { MAX_SKILL_TEXT } from "../skills/skill";
import { upTo } from "../text";
import { ACCOUNT_CLASSES } from "@/lib/account-class";
import { CHANGE_SUBJECTS, type ChangeSubject } from "./types";

/**
 * What a model is told about changes. Only the names of the subjects go with every request; how one is written goes along once a
 * conversation needs it. All of it uses names, as the lookups do, and nothing here writes: it prepares a change for a person to read.
 */

const amount = z.string().regex(/^-?\d{1,12}(\.\d{1,2})?$/, "Use a plain amount such as 1250.00");
const positive = z.string().regex(/^\d{1,12}(\.\d{1,2})?$/, "Use a plain amount without a sign, such as 1250.00");
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD");
const name = upTo(200, 1);
const note = upTo(4000);
const splitLines = z.array(z.strictObject({ amount: amount.optional().describe("Left out on one line: the rest"), category: name.optional(), notes: note.optional() })).min(2).max(20);

/** As cron counts them. */
export const DAYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"] as const;

export const CHANGE_TOOLS = {
  budget: {
    name: "change_budget",
    title: "Prepare a budget change",
    description: "Prepare changes to budgeted amounts. Nothing is written until the user applies it.",
    input: z.strictObject({
      month: z.string().max(40).optional().describe("this-month (default), next-month or 2026-03"),
      months: z.number().int().min(1).max(24).default(1).describe("Do the same in this many months from there"),
      set: z.array(z.strictObject({ category: name, amount: amount.optional(), add: amount.optional().describe("Instead of amount: more, or less with a minus") })).max(100).optional(),
      move: z.array(z.strictObject({ from: name, to: name, amount: positive })).max(30).optional().describe("Between two categories"),
      fill: z.strictObject({ from: z.enum(["last-month", "average-3", "average-6", "average-12", "overspent", "zero", "draft"]).describe("draft: bills due that month and usual spending, cut to what there is. last-month: budgeted then. average-N: spent on average in N complete months. overspent: cover what is overspent"), group: name.optional(), only_empty: z.boolean().optional() }).optional().describe("Many categories at once"),
      rollover: z.array(z.strictObject({ category: name, on: z.boolean() })).max(50).optional().describe("Rollover of overspending, from this month on"),
      hold_for_next_month: positive.optional().describe("The whole amount held; 0 for none. Envelope budgets only"),
    }),
    guidance: "Give set, move, fill, rollover or hold_for_next_month, or several. Income categories have no budget in an envelope budget. To cover overspending from one category use move; fill with overspent takes it from To Budget. A tracking budget has no money in it: there both only change the plan. To draft the budget of any month give only month and fill with from draft, such as {\"month\":\"next-month\",\"fill\":{\"from\":\"draft\"}}: Bench works out the amounts, so do not ask for them.",
  },
  transactions: {
    name: "change_transactions",
    title: "Prepare transactions",
    description: "Prepare new transactions, changes to existing ones, or a settled statement. Nothing is written until the user applies it.",
    input: z.strictObject({
      where: z.strictObject({
        text: upTo(100).optional().describe("In payee, imported payee or notes"), payee: name.optional(), category: name.optional().describe("Or 'Uncategorized'"), account: name.optional(), period: upTo(80).optional(),
        min_amount: positive.optional(), max_amount: positive.optional(), direction: z.enum(["in", "out", "purchase"]).optional(), transfers: z.enum(["exclude", "include", "only"]).optional(),
      }).optional().describe("As in search_transactions"),
      set: z.strictObject({ category: name.optional().describe("Or 'none'"), payee: name.optional(), notes: note.optional(), add_note: upTo(500).optional(), cleared: z.boolean().optional(), date: day.optional(), amount: amount.optional() }).optional(),
      split: splitLines.optional(),
      delete: z.boolean().optional(),
      run_rules: upTo(400, 1).optional().describe("'all', or one rule's words"),
      transfer_to: name.optional().describe("The other own account"),
      merge: z.boolean().optional().describe("Two that are one payment"),
      add: z.array(z.strictObject({
        account: name, date: day, amount: amount.describe("Negative is money out"), payee: name.optional(), transfer_to: name.optional().describe("Instead of a payee"), category: name.optional(), notes: note.optional(), cleared: z.boolean().optional(), split: splitLines.optional(),
      })).max(100).optional(),
      add_missing: z.strictObject({
        account: name, file: upTo(200).optional(), text: upTo(200_000).optional().describe("Or the rows"), cleared: z.boolean().optional(),
        settle: z.strictObject({ closing_balance: amount.optional(), closing_date: upTo(10).optional().describe("If after the last entry"), correct_amounts: z.boolean().optional().describe("Where only that differs"), book_rest: name.optional().describe("Category, or 'none'") }).optional().describe("Also mark what matches as cleared"),
        as: z.array(z.strictObject({ text: upTo(200, 1).describe("Part of the bank's text"), payee: name.optional(), category: name.optional(), skip: z.boolean().optional() })).max(200).optional().describe("For new texts, or to skip"),
      }).optional().describe("What a statement has more"),
      correct_balance: z.strictObject({ account: name, balance: amount.describe("Really there"), category: name.optional(), payee: name.optional(), notes: note.optional(), date: day.optional() }).optional(),
      bank_sync: name.optional().describe("An account, or 'all'"),
    }),
    guidance: "Either where with one of set, split, delete, run_rules, transfer_to or merge, or add, or add_missing, or correct_balance, or bank_sync. For a bank statement: check_statement first, then add_missing; Bench takes dates and amounts from the file and reuses the payee and category the same bank text had before, so give as only for the others, one line a shop. To settle a statement in one go add settle, with the closing balance and date the user reads from it; book_rest only when the user wants the rest booked. Payments to the user's own other account are transfers: skip them there and put them in add with transfer_to, and cleared true. Search first with the same words, so you know what is meant. Up to 200 transactions at a time. date, amount and split need where to find exactly one. Amounts out are negative, in split lines too. A payee that does not exist yet is made. correct_balance books the difference. Before it look for what is missing or there twice: it is booked without a reason.",
  },
  names: {
    name: "change_names",
    title: "Prepare accounts, categories, payees, tags or notes",
    description: "Prepare new, renamed, moved, hidden, closed, merged or deleted accounts, groups, categories, payees and tags, and their notes. Shows before and after; nothing is written until the user applies it.",
    input: z.strictObject({
      items: z.array(z.strictObject({
        do: z.enum(["create", "rename", "move", "hide", "show", "close", "reopen", "on-budget", "off-budget", "delete", "merge", "note", "describe"]),
        kind: z.enum(["account", "account-group", "category", "category-group", "payee", "tag", "month"]),
        name: name.describe("As it is now; 'Group > Category' if two share a name; 2026-03 for a month"),
        to: name.optional().describe("rename: the new name. move: the group. merge: the payee that stays. close and delete: the account or category that takes over"),
        group: name.optional().describe("create: the group it goes in"),
        income: z.boolean().optional(), off_budget: z.boolean().optional(), balance: amount.optional().describe("create account: what is in it"),
        category: name.optional().describe("close: for moving money between on and off budget"),
        note: note.optional().describe("The whole new note; empty removes it"),
        color: z.string().regex(/^#[0-9a-fA-F]{6}$/, "Use a colour such as #FF5733").optional(), description: z.string().max(500).optional().describe("Tags only"),
      })).min(1).max(100),
    }),
    guidance: "One item for each thing, in the order to do them: a category can go in a group made earlier in the same list. note works for accounts, categories, category groups and months. move puts an account or category in another group. A category with transactions can only be deleted with to. Merging payees and deleting categories or payees cannot be undone.",
  },
  schedules: {
    name: "change_schedules",
    title: "Prepare schedules",
    description: "Prepare new, changed or deleted schedules (bills, subscriptions, income). Shows before and after; nothing is written until the user applies it.",
    input: z.strictObject({
      items: z.array(z.strictObject({
        do: z.enum(["create", "change", "delete"]), schedule: name.describe("Its name; for create the new one"), rename: name.optional(),
        payee: name.optional(), account: name.optional(), amount: amount.optional().describe("Negative is money out"), amount_to: amount.optional().describe("With amount: anything between the two"), about: z.boolean().optional().describe("The amount varies a little"),
        date: day.optional().describe("The only or the first date"), every: z.number().int().min(1).max(100).optional(), unit: z.enum(["day", "week", "month", "year", "once"]).optional(),
        on: z.string().max(40).optional().describe("Monthly only: 15, last day, 2nd friday or last monday"), weekend: z.enum(["before", "after", "as-is"]).optional().describe("Move a date on a weekend"),
        until: day.optional(), times: z.number().int().min(1).max(1000).optional(), post_automatically: z.boolean().optional(),
      })).min(1).max(50),
    }),
    guidance: "create needs amount, date and unit (once for a single date). change only needs what is different. Names must be unique.",
  },
  rules: {
    name: "change_rules",
    title: "Prepare rules",
    description: "Prepare new, changed or deleted rules, which edit transactions automatically. Shows before and after; nothing is written until the user applies it.",
    input: z.strictObject({
      items: z.array(z.strictObject({
        do: z.enum(["create", "change", "delete"]), rule: z.string().max(400).optional().describe("change and delete: the rule's words as list_rules gives them, or a part only it has"),
        match: z.enum(["all", "any"]).optional(), stage: z.enum(["pre", "default", "post"]).optional(),
        when: z.array(z.strictObject({ field: z.enum(["imported_payee", "payee", "account", "account_group", "category", "category_group", "date", "notes", "amount", "amount-inflow", "amount-outflow", "cleared"]), op: z.string().max(20), value: z.union([z.string().max(300), z.number(), z.boolean(), z.array(z.string().max(300)).max(50)]).optional() })).max(20).optional(),
        then: z.array(z.strictObject({ set: z.enum(["category", "payee", "notes", "cleared", "account", "date", "amount", "add_before_notes", "add_after_notes", "delete_transaction"]), to: z.union([z.string().max(1000), z.number(), z.boolean()]).optional() })).max(20).optional(),
      })).min(1).max(50),
    }),
    guidance: "op: text and names take is, isNot, contains, doesNotContain, matches, oneOf, notOneOf; amounts take is, isapprox, isbetween (value [from, to]), gt, gte, lt, lte; dates is, isapprox, gt, gte, lt, lte; notes also hasTags, hasAnyTag, hasNoneOfTags. Amounts are plain, such as 12.50; amount-outflow compares money out without a sign. A bank's text is imported_payee. A new rule works on new transactions only: for the ones already there use run_rules in change_transactions. change replaces the whole when or then that is given.",
  },
  settings: {
    name: "change_settings",
    title: "Prepare Bench settings",
    description: "Prepare account types, what Financial Insights leaves out, the cash buffer, a saved query, what to remember about this budget, a skill, when bank syncs run, or an automation to run or turn off. Shows before and after; nothing is written until the user applies it.",
    input: z.strictObject({
      account_types: z.array(z.strictObject({ account: name.optional(), account_group: name.optional(), type: z.enum([...ACCOUNT_CLASSES, "none"]) })).max(100).optional().describe("bank is a checking account"),
      leave_out: z.array(z.strictObject({ account: name.optional(), account_group: name.optional(), out: z.boolean() })).max(100).optional().describe("Leave off-budget accounts out of Financial Insights, or count them again"),
      access: z.array(z.strictObject({ account: name, usable_now: z.boolean() })).max(100).optional().describe("Whether the money in an off-budget account can be used now or is locked"),
      cash_buffer: z.strictObject({ goal_months: z.number().int().min(0).max(120).optional().describe("Months of spending to keep; 0 for no goal"), typical_month: z.enum(["3", "6", "12"]).optional().describe("Months a typical month is taken over"), typical_by: z.enum(["average", "median"]).optional(), count: z.enum(["cash", "cash-and-savings"]).optional() }).optional(),
      save_query: z.strictObject({ name: z.string().trim().min(1).max(120), query: z.string().max(20_000).describe("ActualQL as JSON text") }).optional(),
      remember: z.array(factText).max(10).optional().describe("Facts to know in later conversations, one short sentence each"), forget: z.array(z.string().max(300)).max(40).optional().describe("Kept facts that no longer hold, word for word"),
      save_skill: z.strictObject({ title: upTo(80, 1), description: upTo(300, 1).describe("What it does and when to use it"), text: upTo(MAX_SKILL_TEXT, 1).describe("The instructions, as Markdown"), ask_for: upTo(120, 1).optional().describe("What to ask before it runs; {input} in the text"), changes: z.boolean().optional().describe("It may prepare changes"), replace: upTo(64, 1).optional().describe("The own skill it takes the place of") }).optional(),
      automations: z.array(z.strictObject({ automation: name, do: z.enum(["run", "turn-on", "turn-off"]) })).max(20).optional().describe("Backups, bank syncs and budget syncs, by the name check_upkeep gives"),
      bank_sync_schedule: z.strictObject({ at: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Use HH:MM").optional(), days: z.array(z.enum(DAYS)).max(7).optional().describe("With at; every day if left out"), every_hours: z.number().int().min(1).max(168).optional().describe("Instead of at") }).optional().describe("When Bench fetches from the linked banks by itself; sets it up if there is none"),
    }),
    guidance: "Give one or more parts. A group's type wins over its accounts' own, unless the own one is a narrower kind, such as savings in a bank group. Run a query first, then save it as it worked.",
  },
  cards: {
    name: "change_cards",
    title: "Prepare Credit Cards",
    description: "Prepare the set-up of a credit card, or a statement from the bank. Shows before and after; nothing is written until the user applies it.",
    input: z.strictObject({
      items: z.array(z.strictObject({
        do: z.enum(["add", "change", "statement", "no-statement", "plan"]), card: name.describe("The card's account in Actual"),
        limit: positive.optional(), limit_from: day.optional().describe("change: the day a new limit starts, today if left out"), apr_percent: z.number().min(0).max(100).optional(),
        closing_day: z.number().int().min(1).max(31).optional(), due_day: z.number().int().min(1).max(31).optional(), due_days_after_closing: z.number().int().min(0).max(90).optional(), billing_from: day.optional().describe("change: the day new billing days start; earlier statements keep theirs"),
        minimum_percent: z.number().min(0).max(100).optional().describe("The card's, or a minimum-deadline plan's own"), minimum_at_least: positive.optional(), autopay: z.enum(["unknown", "off", "minimum", "full", "fixed"]).optional(), yearly_fee: positive.optional(), yearly_fee_date: day.optional(), active: z.boolean().optional(),
        closing_date: day.optional(), due_date: day.optional(), balance: amount.optional().describe("statement: positive is owed"), minimum: positive.optional().describe("statement: the minimum due"), period_start: day.optional(), amount_due: positive.optional().describe("statement: only if the bank prints one besides the balance"), previous_balance: amount.optional(), expect_again: z.boolean().optional().describe("no-statement: takes the mark back"),
        plan: name.optional().describe("plan: its name, or the name or tag it was found under"), rename: name.optional(), kept_in: z.enum(["plan-account", "card-instalments", "card-balance"]).optional(), plan_account: name.optional(), plan_tag: name.optional(), original: positive.optional(), start: day.optional(),
        schedule: z.enum(["fixed", "minimum-deadline", "promotional", "none"]).optional(), first_due: day.optional(), instalments: z.number().int().min(1).max(360).optional(), instalment: positive.optional(), plan_rate: z.number().min(0).max(100).optional(), upfront_fee: positive.optional(), monthly_fee: positive.optional(),
        plan_until: day.optional().describe("End of a promotion"), left: positive.optional().describe("With left_on: principal still owed then"), left_on: day.optional(), state: z.enum(["active", "completed", "cancelled"]).optional(), ended_on: day.optional(),
      })).min(1).max(40),
    }),
    guidance: "add sets a card up in Credit Cards; its account needs the type credit-card. statement needs closing_date, due_date, balance and minimum, as the bank printed them: never fill in one the user did not give. For a closing_date that is saved already it corrects that statement: give only what changes. no-statement marks a cycle, by closing_date, for which the bank issued none. plan adds an instalment plan or changes the one of that name: look first with get_credit_cards, list plans, and give only terms the user or a found plan has. Reviews of transactions are done on the Credit Cards page.",
  },
  plans: {
    name: "change_plans",
    title: "Prepare a cashflow plan",
    description: "Prepare a new cashflow plan, or its rows, amounts and goals. Shows before and after; nothing is written until the user applies it.",
    input: z.strictObject({
      plan: name.optional().describe("The plan's name; the last one worked on if left out"),
      create: z.strictObject({ name: z.string().trim().min(1).max(80), start: z.string().max(40).optional(), months: z.number().int().optional().describe("How long, 24 if left out") }).optional().describe("Make a new plan; the other parts then go in it"),
      delete_plan: z.boolean().optional(),
      settings: z.strictObject({ rename: z.string().trim().min(1).max(80).optional(), months: z.number().int().min(6).max(600).optional(), minimum_cash: z.union([amount, z.literal("none")]).optional(), savings_growth_percent: z.number().min(-50).max(100).optional() }).optional(),
      rows: z.array(z.strictObject({
        do: z.enum(["add", "change", "remove"]), row: z.string().trim().min(1).max(80), rename: z.string().trim().min(1).max(80).optional(), section: z.enum(["income", "expenses", "savings", "debt"]).optional().describe("Needed for add"), group: z.string().trim().min(1).max(80).optional().describe("A heading in the plan; made when new"),
        categories: z.array(name).max(50).optional().describe("What the row follows in Actual"), category_groups: z.array(name).max(50).optional(), accounts: z.array(name).max(20).optional().describe("Transfers between cash and these"),
        forecast: z.enum(["manual", "average-3", "average-6", "average-12", "average-24", "budget", "loan"]).optional().describe("From what it follows; average-12 if left out"), schedules: z.array(name).max(30).optional().describe("Forecast from these schedules"),
        amount: amount.optional().describe("Repeating amount, positive in the section's usual direction"), every_months: z.number().int().min(1).max(120).optional(), from: z.string().max(40).optional(), until: z.string().max(40).optional(), growth_percent: z.number().min(-50).max(100).optional().describe("A year"), note: z.string().max(2000).optional(),
      })).max(60).optional(),
      amounts: z.array(z.strictObject({ row: name, month: z.string().max(40).describe("Such as 2027-03"), until: z.string().max(40).optional(), amount: z.union([amount, z.literal("clear")]).describe("clear: back to the forecast") })).max(100).optional().describe("Typed amounts for single months"),
      goals: z.array(z.strictObject({ do: z.enum(["add", "change", "remove"]), goal: z.string().trim().min(1).max(80), month: z.string().max(40).optional(), amount: amount.optional(), counts: z.enum(["cash", "usable", "total"]).optional().describe("cash, cash and usable savings, or cash and all savings") })).max(20).optional(),
    }),
    guidance: "A full plan has rows that follow the income and spending category groups, so past months fill themselves; each category in one row only. A one-time cost is an amount in a month. Savings rows take accounts. Loans take the loan's account with forecast loan.",
  },
  assets: {
    name: "change_assets",
    title: "Prepare Assets",
    description: "Prepare a new asset, its details, what it is worth now, or the months of depreciation that are due. Shows before and after; nothing is written until the user applies it.",
    input: z.strictObject({
      items: z.array(z.strictObject({
        do: z.enum(["add", "change", "value", "depreciate", "archive", "restore"]), asset: name, account: name.optional().describe("add: its own off-budget account"), type: z.enum(["real-estate", "vehicle", "precious-metal", "collectible", "other"]).optional(),
        value: positive.optional().describe("value: what it is worth today"), note: z.string().max(200).optional(), rename: name.optional(), description: z.string().max(2000).optional(), owned_percent: z.number().min(0).max(100).optional(), earns_income: z.boolean().optional(), until: day.optional().describe("depreciate: months ending up to then"),
      })).min(1).max(40),
    }),
    guidance: "add needs account and type; make the account first with change_names if there is none. value writes the difference as an entry of today in the asset's account. depreciate posts the months that are due by the asset's own schedule. That schedule, buying, selling and linked costs are done on the Assets page.",
  },
  loans: {
    name: "change_loans",
    title: "Prepare Loans",
    description: "Prepare a new loan, a rate change, a planned extra repayment, a new name, or its payments split into principal and interest. Shows before and after; nothing is written until the user applies it.",
    input: z.strictObject({
      items: z.array(z.strictObject({
        do: z.enum(["add", "rate", "extra", "rename", "record"]), loan: name, rename: name.optional(),
        amount: positive.optional().describe("add: what was borrowed at start_date. extra: the repayment"), rate_percent: z.string().regex(/^\d{1,2}(\.\d{1,6})?$/, "Use a plain percentage such as 5.4").optional().describe("A year"), term_months: z.number().int().min(1).max(600).optional(), start_date: day.optional(), first_payment: day.optional(),
        type: z.enum(["mortgage", "personal-loan", "car-loan", "student-loan", "other"]).optional(), account: name.optional().describe("add: the loan's own off-budget account"), pay_from: name.optional(), lent: z.boolean().optional().describe("Money lent to somebody else"),
        date: day.optional().describe("rate and extra: from this day"), until: day.optional().describe("extra: every month until then. record: due up to then"), note: z.string().max(500).optional(),
      })).min(1).max(20),
    }),
    guidance: "add needs amount, rate_percent, term_months and start_date, and makes an ordinary loan with a level monthly repayment; other kinds are set up on the Loans page. record takes the payments that are in Actual already and splits each into principal and interest, or makes it a transfer to the loan; it needs a loan whose payments Bench follows. Ask for what is missing, never guess terms.",
  },
  dashboards: {
    name: "change_dashboards",
    title: "Prepare a dashboard in Actual",
    description: "Prepare a new dashboard on Actual's Reports page, or other cards on one there is. Shows every card; nothing is written until the user applies it.",
    input: z.strictObject({
      dashboard: name.optional().describe("Its name; may be left out if there is only one"), create: z.boolean().optional().describe("Make a new one with this name"), rename: name.optional(), delete: z.boolean().optional(),
      cards: z.array(z.strictObject({
        do: z.enum(["add", "change", "remove"]).optional().describe("add if left out"), card: upTo(80, 1).describe("Its title"), rename: upTo(80, 1).optional(), kind: z.enum(CARD_KIND_NAMES).optional().describe("Needed for add"),
        period: upTo(40).optional().describe(PERIOD_WORDS), size: z.enum(["small", "medium", "half", "wide", "full"]).optional().describe("Share of the row's width"),
        accounts: z.array(name).max(50).optional(), categories: z.array(name).max(50).optional().describe("Or category groups"), payees: z.array(name).max(50).optional(),
        direction: z.enum(["in", "out"]).optional().describe("total: money in or out"), show: z.enum(["sum", "per-month", "per-year", "per-entry"]).optional().describe("total: sum if left out"),
        compare: z.enum(["last-month", "last-year", "budget", "average-3", "average-6", "average-12"]).optional().describe("spending: with what"),
        text: upTo(2000).optional().describe("text: as Markdown, such as ## Money now"), report: name.optional().describe("report: a custom report of Actual"),
      })).max(24).optional().describe("In the order they should stand"),
      arrange: z.boolean().optional().describe("Lay all cards out again without gaps"),
    }),
    guidance: "Bench places the cards: rows are filled from left to right. A good dashboard answers a few questions: a row of 3 or 4 totals first, then charts two in a row, a short text card as a heading only where it helps, 6 to 12 cards in all. total is one figure; spending is this month day by day beside another; calendar shows each day. Look up the user's own accounts and categories first and use those that matter. budget and forecast need an experimental feature of Actual, and money-flow only before Actual 27.1. get_details with kind dashboard shows the cards there are.",
  },
  tidy: {
    name: "change_tidy",
    title: "Prepare tidying up",
    description: "Prepare one change from what check_upkeep finds, with only what is certain: categories, payees, rules. Nothing is written until the user applies it.",
    input: z.strictObject({
      categories: z.boolean().optional().describe("Transactions without a category get the one the rules or their payee's past say"), payees: z.boolean().optional().describe("Merge payees that are plainly the same"),
      unused_payees: z.boolean().optional().describe("Delete payees nothing uses"), rules: z.boolean().optional().describe("Delete rules that can never do anything, and copies"), leave: z.array(name).max(50).optional().describe("Payees to leave alone"),
    }),
    guidance: "Take the parts the user wants. categories and rules can be undone; payees and unused_payees cannot, and then the whole change waits for the user in Bench, so prepare those apart from the others. What is left over is named: decide it with the user, line by line.",
  },
} as const satisfies Record<ChangeSubject, { name: string; title: string; description: string; input: z.ZodType; guidance: string }>;

/**
 * The one change tool that goes with every request. It answers with how the subject's own tool is used, and only from then on is that
 * tool sent along: five of them on every step of every question would double what a question costs.
 */
export const PREPARE_TOOL = "prepare_change";
export const PREPARE = {
  description: "Call this first when the user asks to change, add or delete something. budget: amounts, moves, rollover. transactions: add, edit, split, delete, bank sync. names: accounts, categories, groups, payees, tags, notes. settings: account types, cash buffer, queries, memory, skills, automations. cards, plans (cashflow), assets, loans: those pages. dashboards (Actual). tidy: categories, payees, rules.",
  input: z.strictObject({ subject: z.enum(CHANGE_SUBJECTS) }),
};
export const prepareText = (subject: ChangeSubject): string => `${CHANGE_TOOLS[subject].guidance} Look up the exact names or transactions first if you do not have them, then call ${CHANGE_TOOLS[subject].name} in this answer. If the user asked to pay somebody, say first that Bench cannot pay anyone.`;

export const isChangeTool = (tool: string): boolean => tool === PREPARE_TOOL || subjectOfTool(tool) !== null;

/** The subjects a conversation has got to, so their tools go along. */
export function subjectsIn(messages: readonly { parts: readonly { type: string }[] }[]): ChangeSubject[] {
  const found = new Set<ChangeSubject>();
  for (const part of messages.flatMap((m) => m.parts)) {
    const asked = part.type === `tool-${PREPARE_TOOL}` ? (part as { input?: { subject?: string } }).input?.subject : null, own = part.type.startsWith("tool-") ? subjectOfTool(part.type.slice(5)) : null;
    if (own) found.add(own); else if (asked && Object.hasOwn(CHANGE_TOOLS, asked)) found.add(asked as ChangeSubject);
  }
  return CHANGE_SUBJECTS.filter((s) => found.has(s));
}

export type ChangeToolName = (typeof CHANGE_TOOLS)[ChangeSubject]["name"];
export type ChangeInput<S extends ChangeSubject> = z.output<(typeof CHANGE_TOOLS)[S]["input"]>;
export const subjectOfTool = (tool: string): ChangeSubject | null => (Object.keys(CHANGE_TOOLS) as ChangeSubject[]).find((s) => CHANGE_TOOLS[s].name === tool) ?? null;
