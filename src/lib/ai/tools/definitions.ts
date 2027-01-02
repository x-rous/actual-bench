import { z } from "zod";
import { ACCOUNT_CLASSES, type AccountClass } from "@/lib/account-class";
import { upTo } from "../text";
import { EACH_GROUP, GROUP_MARK, IN_GROUP, LIST_MARK } from "./names";

/**
 * What each AI Assistant tool is called, does and accepts. Definitions only, with nothing that runs: the server sends them to
 * the model, and the tools run where the budget is open (`run.ts`). Names are used instead of ids throughout, because a model
 * copies a name reliably and an id less so.
 *
 * All of this is sent with every step, so it is kept short: how to write a period is explained once in the instructions, and
 * inputs are strict, so a made-up option is refused instead of
 * being ignored without a word, and anything longer belongs in the guide (`guide/`), which is read only when needed. `chat.test.ts` holds the limit.
 */

/** The pages of the assistant's guide. Only these names go with every request; a page itself is read when it is needed. */
export const GUIDE_TOPICS = [
  "overview", "how-figures-are-counted", "actualql", "accounts", "categories-payees-tags", "rules", "schedules", "financial-insights", "budget", "cashflow-planning",
  "bank-reconciliation", "credit-cards", "assets", "loans", "cross-budget-sync", "backups-and-automations", "exchange-rates", "cleanup-and-diagnostics", "connections-and-privacy",
  "starting-out", "card-paid-in-full", "card-with-debt", "transfers-and-savings", "refunds-and-lending", "overspending-and-rollover", "shared-accounts", "reconciling",
] as const;
export type GuideTopic = (typeof GUIDE_TOPICS)[number];

/** One that has no sign. */
const positive = z.string().refine((v) => /^\d{1,12}(\.\d{1,2})?$/.test(v), "Use a plain amount without a minus, such as 1250.00");
const amount = z.string().refine((v) => /^-?\d{1,12}(\.\d{1,2})?$/.test(v), "Use a plain amount such as 1250.00");
const period = upTo(80).optional();
const accountType = z.string().refine((v): v is AccountClass => (ACCOUNT_CLASSES as readonly string[]).includes(v), `Use one of: ${ACCOUNT_CLASSES.join(", ")}`);
const names = upTo(1000).optional();
/**
 * What is counted, the same wherever single entries can be told apart (`narrow.ts`). Each takes several names, joined by a semicolon.
 * The words are explained where they are used most; saying them four times would leave no room for anything else.
 */
const parts = { category: names, account: names, payee: names, tag: names, without: z.strictObject({ category: names, account: names, payee: names, tag: names }).optional() };
const entries = {
  ...parts, category: names.describe("Or a group, or Uncategorized. Several: A; B"), account: names.describe("Or a group, or a type: credit-card, bank, savings, loan"), tag: names.describe("Or any, none"),
  notes: upTo(100).optional().describe("Words in them; or with, without"), state: z.enum(["cleared", "not-cleared", "reconciled", "not-reconciled"]).optional(), min_amount: amount.optional(), max_amount: amount.optional(),
  without: parts.without.describe("Left out"),
};
const day = z.string().refine((v) => /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(v)) && new Date(v).toISOString().startsWith(v), "Use a date that exists, as YYYY-MM-DD");
const month = z.string().refine((v) => /^\d{4}-(0[1-9]|1[0-2])$/.test(v), "Use YYYY-MM");
const percent = z.string().refine((v) => /^\d{1,2}(\.\d{1,6})?$/.test(v), "Use a plain percentage such as 5.4");
const loanTerms = { amount: positive.optional(), rate_percent: percent.optional(), term_months: z.number().int().min(1).max(600).optional() };
const limit = (max: number, normal: number) => z.number().int().min(1).max(max).default(normal);
const kind = z.enum(["spending", "income"]).default("spending");
const show = z.enum(["chart", "table"]).optional();
const skip = z.number().int().min(0).max(100_000).optional().describe("For the next ones");
const expressions = z.array(z.union([z.string(), z.record(z.string(), z.unknown())]));

export const AI_TOOLS = {
  list_accounts: {
    description: "Every account with its type, balance today, last reconciled and bank sync, and the totals: assets, debts, net worth.",
    input: z.strictObject({ type: accountType.optional().describe("Such as credit-card") }),
  },
  find: {
    description: "Look up names by a part, or notes by their text. With kind and no text, lists all; payees the most used first.",
    input: z.strictObject({ text: upTo(100).optional(), kind: z.enum(["account", "account-group", "category", "group", "payee", "tag", "note"]).optional() }),
  },
  get_spending: {
    description: "Spending or income of a period, its average and median month, and money out: spent plus loan principal repaid. For each card: account credit-card, group_by account.",
    input: z.strictObject({
      period, group_by: z.enum(["category", "group", "payee", "account", "tag", "month"]).default("category"), monthly: z.boolean().optional().describe("Also one row a month"), kind, ...entries, limit: limit(100, 10),
      count: z.enum(["spent", "money-out"]).optional().describe("money-out: whole budget only"), show,
    }),
  },
  get_income_and_spending: {
    description: "Received, spent, money out and kept per month of a period, with totals, averages and savings rate.",
    input: z.strictObject({ period, ...parts, show }),
  },
  compare_periods: {
    description: "What changed in spending or income between two periods: of everything or a part.",
    input: z.strictObject({ period, compare_to: upTo(80).optional().describe("previous (default), year-ago, or a period"), group_by: z.enum(["category", "group", "payee", "account"]).default("category"), kind, ...parts, limit: limit(100, 10), show }),
  },
  get_net_worth: {
    description: "Assets, debts and net worth at each month end of a period, and what made it change.",
    input: z.strictObject({ period, investments: z.boolean().optional().describe("Each one: put in, taken out"), show }),
  },
  get_statement: {
    description: "A financial statement for whole months, as on the Statements tab: income (profit and loss), cash-flow (why cash went up or down) or balance-sheet (every account at the end). Not a bank or card statement.",
    input: z.strictObject({ which: z.enum(["income", "cash-flow", "balance-sheet"]), period, show }),
  },
  get_cash_buffer: {
    description: "How many months the user's cash would last, and what a typical month needs.",
    input: z.strictObject({ leave_out: names.describe("To try: without these categories, groups or loans"), amounts: z.record(z.string(), positive).optional().describe("To try: a month of them, as Food: 300") }),
  },
  get_budget: {
    description: "The budget, past or future: budgeted, spent, balance and goal of a category, a group or everything, for one month or several.",
    input: z.strictObject({
      period: period.describe("Default this-month; also months ahead"), category: names.describe("Or a group"),
      by: z.enum(["category", "group", "month"]).optional(), only: z.enum(["overspent", "money-left", "not-budgeted"]).optional(), show,
    }),
  },
  get_month_forecast: {
    description: "Will this month stay within budget: spent so far, likely still to come, categories that will be short.",
    input: z.strictObject({ category: names, show }),
  },
  get_account_balance: {
    description: "Balance of an account on a day, cleared and not cleared, or over a period with money in and out. With bank_says: why the bank shows another balance.",
    input: z.strictObject({ account: upTo(200).describe("Name or type"), on: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD").optional(), period, by: z.enum(["day", "week", "month"]).optional().describe("With period"), bank_says: amount.optional(), show }),
  },
  get_details: {
    description: "All Actual keeps about one of these: note, settings, use, rules and schedules.",
    input: z.strictObject({ kind: z.enum(["account", "category", "group", "payee", "tag", "month", "dashboard"]), name: upTo(200, 1) }),
  },
  get_upcoming: {
    description: "What is due in the next days: scheduled bills and income, loan and card payments. With balances: is there enough until payday.",
    input: z.strictObject({ days: z.number().int().min(1).max(366).default(30), text: upTo(100).optional().describe("Only this bill, with all its dates"), balances: upTo(200).optional().describe("Balance after each day: all (bank and cash), or an account"), show }),
  },
  list_schedules: {
    description: "All recurring bills, subscriptions and income, with amount, next date and how often.",
    input: z.strictObject({ text: upTo(100).optional().describe("In name, payee or account"), include_completed: z.boolean().optional() }),
  },
  get_loans: {
    description: "Loans on the Loans page: owed, rate, next payment, interest paid and to come, payoff date. With period or by: paid, principal and interest over time.",
    input: z.strictObject({ loan: z.string().optional().describe("Only this loan, with more detail"), period: period.describe("Also years ahead"), by: z.enum(["month", "year"]).optional(), show }),
  },
  plan_debts: {
    description: "Which debt to pay first, loans and cards together: by highest rate or smallest debt, interest saved, payoff dates.",
    input: z.strictObject({ extra: positive.optional().describe("More each month than now"), once: positive.optional().describe("Money there is once"), leave_out: z.array(z.string()).max(50).optional(), show }),
  },
  simulate_loan: {
    description: "What a loan would cost, and what changes to it save: extra payments, an offset account, a new rate, another repayment. A loan on the Loans page, or a new one from amount, rate_percent and term_months. Up to 3 versions side by side.",
    input: z.strictObject({
      loan: z.string().optional().describe("One on the Loans page"), ...loanTerms, start_date: day.optional().describe("New loan; default today"), first_payment: day.optional(),
      versions: z.array(z.strictObject({
        name: upTo(40).optional(), ...loanTerms,
        changes: z.array(z.strictObject({
          do: z.enum(["extra", "offset", "rate", "repayment"]).describe("extra: paid on top. offset: put in the offset account. repayment: the new regular one"), amount: positive.optional(), rate_percent: percent.optional(),
          date: day.optional().describe("From; default now"), every: z.enum(["week", "two-weeks", "month", "quarter", "year"]).optional().describe("Without it, once"), until: day.optional(),
        })).max(12).optional(),
      })).min(1).max(3).optional().describe("Each is compared with the loan as it is. amount, rate_percent and term_months: new loan only"), show,
    }),
  },
  get_credit_cards: {
    description: "Cards on the Credit Cards page: owed, limit, last statement, left to pay, due date, instalment plans.",
    input: z.strictObject({ card: z.string().optional().describe("Only this card, with its statements"), list: z.enum(["statements", "plans", "history"]).optional().describe("With card: every statement with all bank figures; every plan, also those found and not added; or limits and billing days over time"), period: period.describe("Interest and fees in it"), show }),
  },
  get_assets: {
    description: "Things owned on the Assets page (home, car, gold): value, linked debt, equity, and what changed the value in a period.",
    input: z.strictObject({ period, show }),
  },
  get_cashflow_plan: {
    description: "The Cashflow Planning forecast: cash at each month end, lowest point, goals, planned income and expenses. Best for questions about the future.",
    input: z.strictObject({
      plan: z.string().optional().describe("Plan name, if there are several"), months: limit(60, 12),
      // One line alone is taken as well.
      what_if: z.preprocess((v) => (v && typeof v === "object" && !Array.isArray(v) ? [v] : v), z.array(z.strictObject({ amount: amount.describe("Out; with a minus, more in"), month: month.optional(), every_month: z.boolean().optional(), until: month.optional().describe("Last month of every_month"), name: upTo(60).optional() })).min(1).max(12)).optional()
        .describe("Can I afford it: tries more payments or income, together"), show,
    }),
  },
  get_briefing: {
    description: "How this month stands and what needs attention. Start here for a general question.",
    input: z.strictObject({}),
  },
  check_payments: {
    description: "repeated: subscriptions and bills found by their rhythm, cost a year, which went up or ended. double: possibly paid twice. unusual: far above what a payee usually gets. missing: usual or scheduled income and payments that did not come.",
    input: z.strictObject({ look_for: z.enum(["repeated", "double", "unusual", "missing"]), period: period.describe("Not for repeated; default the last 90 days"), show }),
  },
  check_upkeep: {
    description: "What needs tidying or has failed. rules: broken or double ones. payees: one shop under several names, unused ones. automations: also backups, syncs, open reconciliations. budget: entries with no category or not cleared for long, bank links. figures: where Bench, Actual and a bank disagree about a card, loan or asset, accounts never reconciled.",
    input: z.strictObject({ of: z.enum(["rules", "payees", "automations", "budget", "figures"]) }),
  },
  check_statement: {
    description: "Compare a bank statement with an account: missing in Actual, not in the file, or not sure. The attached file or pasted rows.",
    input: z.strictObject({ account: upTo(200), file: upTo(200).optional().describe("Name, if several are attached"), text: upTo(200_000).optional().describe("Without a file: the rows as CSV, OFX or QIF, unchanged") }),
  },
  search_transactions: {
    description: "Single transactions, such as the largest purchases (direction purchase, sort largest), with the count and total of all matches.",
    input: z.strictObject({
      text: upTo(100).optional().describe("In payee, imported payee or notes"), ...entries,
      notes: z.union([upTo(100), z.array(upTo(100, 1)).min(1).max(50)]).optional().describe("One literal phrase, with/without, or an array to match ANY phrase. Preserve spelling and spaces."),
      period, direction: z.enum(["in", "out", "purchase"]).optional(), transfers: z.enum(["exclude", "include", "only"]).default("exclude"),
      sort: z.enum(["newest", "oldest", "largest"]).default("newest"), limit: limit(50, 20), skip, show,
    }),
  },
  list_rules: {
    description: "Rules that change transactions automatically, in words.",
    input: z.strictObject({ text: upTo(100).optional().describe("Such as a payee or category"), limit: limit(100, 30) }),
  },
  run_query: {
    description: "A read-only ActualQL query, for questions no other tool answers. With only a table: its fields. Read the actualql guide first, once.",
    input: z.strictObject({
      table: upTo(40, 1).optional().describe("transactions, accounts, payees, zero_budgets, ..."), saved: upTo(200).optional().describe("Instead: a filter saved in Actual or query saved in Bench. all: the list"),
      period, filter: z.record(z.string(), z.unknown()).optional(), select: expressions.max(15).optional(), group_by: expressions.max(5).optional(), order_by: expressions.max(3).optional(),
      account_types: z.array(accountType).max(13).optional().describe("Transactions only"), whole_splits: z.boolean().optional().describe("A split as one entry"), limit: limit(200, 50), skip, show,
    }),
  },
  calculate: {
    description: "Exact arithmetic: + - * / ^ %, brackets, round(x; places), min, max, avg(a; b).",
    input: z.strictObject({ expression: upTo(500, 1), label: upTo(100).optional() }),
  },
  read_guide: {
    description: "How Bench and Actual work: what a page does, where to do something, how a figure is worked out.",
    input: z.strictObject({ topic: z.union([z.enum(GUIDE_TOPICS), z.string().regex(/^skill:/)]) }),
  },
} as const satisfies Record<string, { description: string; input: z.ZodType }>;

/** Other names models use for the options that take names, from `run_query` and from habit. */
const OTHER_NAMES: Record<string, readonly string[]> = { account: ["account_types", "account_type", "accounts"], category: ["categories"], payee: ["payees"], tag: ["tags"] };

type Given = Record<string, unknown>;
const present = (input: object): Given => Object.fromEntries(Object.entries(input).filter(([, v]) => v !== null && v !== "" && !(Array.isArray(v) && !v.length)));

/**
 * Names under the option they belong to, a list of them as one text. A category group is asked for with `category`, and written
 * "Living >> all" where the word group was used, so that a category of the same name is not taken for it.
 */
function namesTidied(given: Given, takes: object): Given {
  const out = { ...given }, one = (v: unknown) => (Array.isArray(v) && v.every((n) => typeof n === "string") ? v.join(LIST_MARK) : v);
  for (const [option, others] of Object.entries(OTHER_NAMES)) {
    if (!(option in takes)) continue;
    const other = others.find((n) => n in out && !(n in takes));
    if (other && !(option in out)) { out[option] = out[other]; delete out[other]; }
    if (option in out) out[option] = one(out[option]);
  }
  if ("category" in takes && !("group" in takes) && "group" in out && (out.category === undefined || typeof out.category === "string")) {
    const { group } = out, inEach = (names: string, write: (name: string) => string) => names.split(LIST_MARK).map((n) => n.trim()).filter(Boolean).map(write).join(LIST_MARK) || names;
    const groups = one(group);
    if (typeof groups !== "string") return out;
    delete out.group;
    // A semicolon can be part of a name: whether it is, is known only where the names are.
    const several = /[;\u001f]/.test(groups), any = typeof out.category === "string" && out.category.trim().toLowerCase() === "all";
    if (out.category === undefined) out.category = inEach(groups, (g) => (!g.includes(";") && (g.includes(">") || g.toLowerCase() === "uncategorized") ? g : `${g}${EACH_GROUP}`));
    // "all" of several groups: each of them has to be a group, so the mark is there also when they were written as one text.
    else if (several && any) out.category = `${groups.replaceAll(LIST_MARK, GROUP_MARK)}${GROUP_MARK}${EACH_GROUP}`;
    else out.category = inEach(out.category as string, (c) => (c.includes(">") && !c.includes(";") ? c : `${groups.replaceAll(LIST_MARK, GROUP_MARK)}${several || /[;,\n]/.test(c) ? IN_GROUP : " > "}${c}`));
  }
  return out;
}

/**
 * What a model sent, tidied before it is checked: an option sent as null or as an empty text is one it did not want, and an account or
 * type of account under another name is still that account. Anything else unknown is refused, never ignored.
 */
export function tidied(name: AiToolName, input: unknown): unknown {
  if (!input || typeof input !== "object" || Array.isArray(input)) return input ?? {};
  const known = AI_TOOLS[name].input.shape, given = namesTidied(present(input), known);
  if (given.show === "none") delete given.show;
  // As ActualQL itself and SQL write them.
  if (name === "run_query") for (const [other, own] of [["groupBy", "group_by"], ["orderBy", "order_by"], ["offset", "skip"]]) if (other in given && !(own in given)) { given[own] = given[other]; delete given[other]; }
  for (const key of ["min_amount", "max_amount"]) if (typeof given[key] === "number") given[key] = String(given[key]);
  if (name === "get_cash_buffer" && given.amounts && typeof given.amounts === "object") given.amounts = Object.fromEntries(Object.entries(given.amounts).map(([k, v]) => [k, typeof v === "number" ? String(v) : v]));
  if ("without" in known && given.without && typeof given.without === "object" && !Array.isArray(given.without)) {
    const without = namesTidied(present(given.without), known.without.unwrap().shape);
    if (Object.keys(without).length) given.without = without; else delete given.without;
  }
  // As the budget was asked for before it could cover several months, and as models still write it.
  if (name === "get_budget") { const { month, only_overspent, ...rest } = given; return { ...(month !== undefined ? { period: month } : {}), ...(only_overspent ? { only: "overspent" } : {}), ...rest }; }
  return given;
}

/** Where a lookup is asked for: in Bench, which draws results and takes files, or in a connected app, which has neither. */
export type Place = "assistant" | "app";

/** What concerns only drawing and attached files. */
const NOT_FOR_APPS: Partial<Record<AiToolName, readonly string[]>> = { check_statement: ["file"] };
const APP_DESCRIPTIONS: Partial<Record<AiToolName, string>> = {
  check_statement: "Compare a bank statement with an account: missing in Actual, not in the statement, or not sure. Give the statement's rows as text.",
};
const APP_OPTIONS: Partial<Record<AiToolName, Record<string, string>>> = { check_statement: { text: "The rows as CSV, OFX or QIF, unchanged" }, run_query: { saved: "Instead: a filter saved in Actual, by name. all: the list" } };

export const descriptionOf = (name: AiToolName, place: Place): string => (place === "app" ? APP_DESCRIPTIONS[name] : undefined) ?? AI_TOOLS[name].description;

/** The options of a lookup in one place. */
export function inputFor(name: AiToolName, place: Place): z.ZodObject {
  if (place === "assistant") return AI_TOOLS[name].input;
  const shape = Object.entries(AI_TOOLS[name].input.shape as Record<string, z.ZodType>).filter(([option]) => option !== "show" && !NOT_FOR_APPS[name]?.includes(option));
  return z.strictObject(Object.fromEntries(shape.map(([option, schema]) => { const words = APP_OPTIONS[name]?.[option]; return [option, words ? schema.describe(words) : schema]; })));
}

/** What was sent, repaired and checked, or why it cannot be used. The same in both places: only the options named differ. */
export function readInput(name: AiToolName, input: unknown, place: Place = "assistant"): { ok: true; data: Record<string, unknown> } | { ok: false; error: string } {
  const parsed = inputFor(name, place).safeParse(tidied(name, input));
  if (parsed.success) return { ok: true, data: parsed.data };
  const issues = parsed.error.issues.slice(0, 3).map((i) => `${i.path.join(".") || "input"}: ${i.message}`);
  return { ok: false, error: `Invalid input. ${issues.join("; ")}. ${optionsOf(name, place)}` };
}

/** Added to a refusal: what the tool does accept, so the next try is not another guess. */
export const optionsOf = (name: AiToolName, place: Place = "assistant"): string => { const keys = Object.keys(inputFor(name, place).shape); return `${name} takes ${keys.length ? keys.join(", ") : "no options"}.${keys.includes("without") ? " account, category, payee and tag each take one name or several, as A; B, and without takes the same four for what to leave out." : keys.includes("account") ? " account is one name or one type, such as credit-card." : ""} This is not a limit of Bench: correct it and call again now, or use another tool.`; };

export type AiToolName = keyof typeof AI_TOOLS;
export type AiToolInput<N extends AiToolName> = z.output<(typeof AI_TOOLS)[N]["input"]>;
export const isAiToolName = (name: string): name is AiToolName => Object.hasOwn(AI_TOOLS, name);

export type ToolCell = string | number | null;

/** How a result is drawn: which of its columns, against its first one. "ranked" is one bar a row, for names instead of months. */
export type ResultChart = { type: "bars" | "stacked" | "line" | "ranked"; columns: string[] };

/**
 * What every tool returns: one shape, so the model reads each result the same way and the page can show any of them as a table.
 * Amounts are already written out ("1,234.56"), so nothing has to be converted before it is quoted.
 */
export type GuideLink = { label: string; href: string };

export type ToolResult = {
  /** What was looked up, in words: the source line under an answer. */
  title: string;
  period?: { from: string; to: string; /** The last month is not over yet. */ partial?: boolean };
  /** What every amount here is in, as set in Actual. Not there when none is set. */
  currency?: string;
  totals?: Record<string, ToolCell>;
  columns?: string[];
  rows?: ToolCell[][];
  /** Set when not every row is listed. Totals always cover all of them. */
  listed?: { shown: number; of: number };
  /** What the figures leave out or assume, for the model and for people alike: no instructions, and no lookup's name. */
  notes?: string[];
  /** For the model only: how to use this result. Never shown, and never a figure. */
  hints?: string[];
  /** Drawn by Bench under the answer (`present.ts`). "figures" is only the totals. */
  display?: "chart" | "table" | "figures";
  chart?: ResultChart;
  /** Set on a change that was prepared: Bench shows it with what to press, under this id. */
  change?: string;
  /** What a query asked of Actual, for a person to open in ActualQL Queries. Never sent to a model. */
  query?: Record<string, unknown>;
  /** The query gives the data behind the result: what Bench worked out from it, and sorted by, is not in it. */
  queryIsData?: true;
  /** The two times a comparison is of, so a row can be opened as its transactions. For the page only. */
  compared?: { label: string; from: string; to: string }[];
  /** A page of the guide, instead of figures. */
  text?: string;
  /** Where to read more. From Bench's own list, never from a model or the budget. */
  links?: readonly GuideLink[];
};
