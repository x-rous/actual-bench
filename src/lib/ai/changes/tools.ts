import { z } from "zod";
import { CHANGE_SUBJECTS, type ChangeSubject } from "./types";

/**
 * What a model is told about changes. Only the names of the subjects go with every request; how one is written goes along once a
 * conversation needs it. All of it uses names, as the lookups do, and nothing here writes: it prepares a change for a person to read.
 */

const amount = z.string().regex(/^-?\d{1,12}(\.\d{1,2})?$/, "Use a plain amount such as 1250.00");
const positive = z.string().regex(/^\d{1,12}(\.\d{1,2})?$/, "Use a plain amount without a sign, such as 1250.00");
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD");
const name = z.string().trim().min(1).max(200);
const note = z.string().max(4000);
const splitLines = z.array(z.strictObject({ amount: amount.optional().describe("Left out on one line: the rest"), category: name.optional(), notes: note.optional() })).min(2).max(20);

export const CHANGE_TOOLS = {
  budget: {
    name: "change_budget",
    title: "Prepare a budget change",
    description: "Prepare changes to budgeted amounts. Shows before and after; nothing is written until the user applies it.",
    input: z.strictObject({
      month: z.string().max(40).optional().describe("this-month (default), next-month or 2026-03"),
      months: z.number().int().min(1).max(24).default(1).describe("Do the same in this many months from there"),
      set: z.array(z.strictObject({ category: name, amount: amount.optional(), add: amount.optional().describe("Instead of amount: more, or less with a minus") })).max(100).optional(),
      move: z.array(z.strictObject({ from: name, to: name, amount: positive })).max(30).optional().describe("Between two categories"),
      fill: z.strictObject({ from: z.enum(["last-month", "average-3", "average-6", "average-12", "overspent", "zero"]).describe("last-month: budgeted then. average-N: spent on average in N complete months. overspent: cover what is overspent"), group: name.optional(), only_empty: z.boolean().optional() }).optional().describe("Many categories at once"),
      rollover: z.array(z.strictObject({ category: name, on: z.boolean() })).max(50).optional().describe("Rollover of overspending, from this month on"),
      hold_for_next_month: positive.optional().describe("The whole amount held; 0 for none. Envelope budgets only"),
    }),
    guidance: "Give set, move, fill, rollover or hold_for_next_month, or several. Income categories have no budget in an envelope budget. To cover overspending from one category use move; fill with overspent takes it from To Budget.",
  },
  transactions: {
    name: "change_transactions",
    title: "Prepare transactions",
    description: "Prepare new transactions, or edits, splits or deletion of existing ones. Shows before and after; nothing is written until the user applies it.",
    input: z.strictObject({
      where: z.strictObject({
        text: z.string().max(100).optional().describe("In payee, imported payee or notes"), payee: name.optional(), category: name.optional().describe("Or 'Uncategorized'"), account: name.optional(), period: z.string().max(80).optional(),
        min_amount: positive.optional(), max_amount: positive.optional(), direction: z.enum(["in", "out", "purchase"]).optional(), transfers: z.enum(["exclude", "include", "only"]).optional(),
      }).optional().describe("Which existing ones; the same words as search_transactions"),
      set: z.strictObject({ category: name.optional().describe("Or 'none'"), payee: name.optional(), notes: note.optional(), add_note: z.string().max(500).optional(), cleared: z.boolean().optional(), date: day.optional(), amount: amount.optional() }).optional(),
      split: splitLines.optional().describe("Split the one that where finds"),
      delete: z.boolean().optional(),
      add: z.array(z.strictObject({
        account: name, date: day, amount: amount.describe("Negative is money out"), payee: name.optional(), transfer_to: name.optional().describe("Another own account, instead of a payee"), category: name.optional(), notes: note.optional(), cleared: z.boolean().optional(), split: splitLines.optional(),
      })).max(100).optional(),
      bank_sync: name.optional().describe("Fetch new transactions from the bank: an account, or 'all'"),
    }),
    guidance: "Either where with one of set, split or delete, or add, or bank_sync. Search first with the same words, so you know what is meant. Up to 200 transactions at a time. date, amount and split need where to find exactly one. Amounts out are negative, in split lines too. A payee that does not exist yet is made.",
  },
  names: {
    name: "change_names",
    title: "Prepare accounts, categories, payees, tags or notes",
    description: "Prepare new, renamed, moved, hidden, closed, merged or deleted accounts, groups, categories, payees and tags, and their notes. Shows before and after; nothing is written until the user applies it.",
    input: z.strictObject({
      items: z.array(z.strictObject({
        do: z.enum(["create", "rename", "move", "hide", "show", "close", "reopen", "delete", "merge", "note", "describe"]),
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
        when: z.array(z.strictObject({ field: z.enum(["imported_payee", "payee", "account", "category", "category_group", "date", "notes", "amount", "amount-inflow", "amount-outflow", "cleared"]), op: z.string().max(20), value: z.union([z.string().max(300), z.number(), z.boolean(), z.array(z.string().max(300)).max(50)]).optional() })).max(20).optional(),
        then: z.array(z.strictObject({ set: z.enum(["category", "payee", "notes", "cleared", "account", "date", "amount", "add_before_notes", "add_after_notes", "delete_transaction"]), to: z.union([z.string().max(1000), z.number(), z.boolean()]).optional() })).max(20).optional(),
      })).min(1).max(50),
    }),
    guidance: "op: text and names take is, isNot, contains, doesNotContain, matches, oneOf, notOneOf; amounts take is, isapprox, isbetween (value [from, to]), gt, gte, lt, lte; dates is, isapprox, gt, gte, lt, lte; notes also hasTags. Amounts are plain, such as 12.50; amount-outflow compares money out without a sign. A bank's text is imported_payee. A new rule works on new transactions only: use change_transactions for the ones already there. change replaces the whole when or then that is given.",
  },
} as const satisfies Record<ChangeSubject, { name: string; title: string; description: string; input: z.ZodType; guidance: string }>;

/**
 * The one change tool that goes with every request. It answers with how the subject's own tool is used, and only from then on is that
 * tool sent along: five of them on every step of every question would double what a question costs.
 */
export const PREPARE_TOOL = "prepare_change";
export const PREPARE = {
  description: "Call this first when the user asks to change, add or delete something. budget: amounts, moves, rollover. transactions: add, edit, split, delete, bank sync. names: accounts, categories, groups, payees, tags, notes.",
  input: z.strictObject({ subject: z.enum(CHANGE_SUBJECTS) }),
};
export const prepareText = (subject: ChangeSubject): string => `${CHANGE_TOOLS[subject].guidance} Look up the exact names or transactions first if you do not have them, then call ${CHANGE_TOOLS[subject].name}.`;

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
