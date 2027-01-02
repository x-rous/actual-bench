import { z } from "zod";
import { fnv1aHex } from "@/lib/sync/hash";
import { isIsoDate } from "@/lib/financial-models/calendar/dates";
import { comparesRecord, ruleConditionSchema, type RuleCondition } from "@/lib/transactions/conditions";
import type { BillDays } from "./days";

/**
 * What Monthly Close keeps in Bench's own database, shared by the server and the page. Amounts are signed integer minor units in Actual's
 * sign, dates `YYYY-MM-DD` and months `YYYY-MM`. Nothing here is ever written to Actual. Of the entries of a closed month only
 * what is compared later is kept: no payee and no note.
 */

const id = z.string().trim().min(1).max(200);
const minor = z.number().int().min(Number.MIN_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER);
const month = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/);
const date = z.string().refine(isIsoDate, "Use a date that exists, as YYYY-MM-DD");
const reason = z.string().trim().min(3, "Give a short reason").max(500);
const accountIds = z.array(id).max(1_000);

export const MAX_TASKS = 50;
const day = z.union([z.number().int().min(1).max(31), z.literal("last")]);
/** When a task comes back. `first` is the month it begins with, and the one the longer steps are counted from; null: every month there is. */
export const scheduleSchema = z.strictObject({ frequency: z.enum(["once", "monthly", "quarterly", "yearly"]), first: month.nullable(), due: z.strictObject({ /** 0: in the month itself, 1: in the one after it. */ offset: z.union([z.literal(0), z.literal(1)]), day }).nullable() });
export type TaskSchedule = z.infer<typeof scheduleSchema>;
const size = z.number({ error: "Enter an amount such as 1500.00" }).int("Enter an amount such as 1500.00").positive("Enter an amount above zero").max(Number.MAX_SAFE_INTEGER);
/** How much, without a sign: the direction is a question of its own. */
export const amountRuleSchema = z.discriminatedUnion("kind", [z.strictObject({ kind: z.literal("any") }), z.strictObject({ kind: z.literal("exact"), minor: size }), z.strictObject({ kind: z.literal("minimum"), minor: size }), z.strictObject({ kind: z.literal("range"), minMinor: size, maxMinor: size })]);
export type AmountRule = z.infer<typeof amountRuleSchema>;
const around = z.number().int().min(0).max(31);
/** Where an entry has to be to stand for a month: dated in it, dated around the due day, or meant for it by its month tag. */
export const taskScopeSchema = z.discriminatedUnion("kind", [z.strictObject({ kind: z.literal("month") }), z.strictObject({ kind: z.literal("due"), before: around, after: around }), z.strictObject({ kind: z.literal("planning") })]);
export type TaskScope = z.infer<typeof taskScopeSchema>;
const evidence = z.enum(["recorded", "cleared"]);
export const completionSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("manual") }),
  z.strictObject({ kind: z.literal("transaction"), match: z.enum(["all", "any"]), conditions: z.array(ruleConditionSchema).max(1_000), /** The account at the other end of a transfer. */ other: id.nullable(), direction: z.enum(["any", "in", "out"]), amount: amountRuleSchema, evidence, scope: taskScopeSchema }),
]);
export type TaskCompletion = z.infer<typeof completionSchema>;

/** A condition that says what an entry is, and not only what it is not. */
const says = (c: RuleCondition) => !["notEquals", "notContains", "doesNotHaveTag"].includes(c.operator);
export const taskSchema = z.strictObject({
  id, name: z.string().trim().min(1, "Give the task a name").max(120), note: z.string().trim().max(300).default(""), enabled: z.boolean().default(true),
  schedule: scheduleSchema.default({ frequency: "monthly", first: null, due: null }), completion: completionSchema.default({ kind: "manual" }),
}).superRefine(({ schedule, completion: c }, ctx) => {
  const issue = (message: string) => ctx.addIssue({ code: "custom", message });
  if (schedule.frequency !== "monthly" && !schedule.first) issue("Choose the month it starts with");
  if (c.kind === "manual") return;
  if (c.scope.kind === "due" && !schedule.due) issue("Choose a due day, or look in the whole month");
  if (c.amount.kind === "range" && c.amount.minMinor > c.amount.maxMinor) issue("The first amount must not exceed the second");
  if (c.conditions.some((x) => x.field === "amount")) issue("The amount has a field of its own");
  // Anything in an account, of any amount, would tick the task with the first entry there is.
  const narrow = (x: RuleCondition) => says(x) && (x.field !== "account" || c.amount.kind !== "any");
  if (!c.other && !(c.conditions.length > 0 && (c.match === "all" ? c.conditions.some(narrow) : c.conditions.every(narrow)))) issue("Say what to look for: a payee, a category, a tag or text in the notes, or an account together with an amount");
});
export type CloseTask = z.infer<typeof taskSchema>;
/** Settings as they are kept, in today's form: a task for a card payment was a kind of its own once, and is a transfer to the card now. */
export function upgradeSettings(kept: unknown): unknown {
  const tasks = (kept as { tasks?: unknown } | null)?.tasks;
  if (!Array.isArray(tasks)) return kept;
  return { ...(kept as object), tasks: tasks.map((task: { completion?: { kind?: unknown; cardAccountId?: unknown; funding?: unknown } } | null) => {
    if (task?.completion?.kind !== "card") return task;
    const { cardAccountId: other, funding, ...rest } = task.completion;
    return { ...task, completion: { ...rest, kind: "transaction", match: "any", conditions: (Array.isArray(funding) ? funding : []).map((value: unknown) => ({ field: "account", operator: "equals", value })), other, direction: "out" } };
  }) };
}
/** The records a rule names, to notice when one of them is gone. */
export const recordsIn = (c: TaskCompletion) => (c.kind === "transaction" ? c.conditions.filter(comparesRecord).map((x) => ({ field: x.field as "payee" | "category" | "account", id: x.value })) : []);
export const newTask = (taskId: string, name: string, first: string | null): CloseTask => ({ id: taskId, name, note: "", enabled: true, schedule: { frequency: "monthly", first, due: null }, completion: { kind: "manual" } });

/** What the user said about one task in one month. An entry is kept by its id and by what it was then, so a change to it is noticed. */
export const choiceSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("evidence"), id, sign: z.string().max(600) }),
  z.strictObject({ kind: z.literal("manual"), reason }),
  z.strictObject({ kind: z.literal("skip"), reason: z.string().trim().max(500).nullable() }),
]);
export type TaskChoice = z.infer<typeof choiceSchema>;

/** When the user wants to be done with a month. Only a target: nothing closes by itself, and nothing waits for it. */
export const closingSchema = z.discriminatedUnion("kind", [z.strictObject({ kind: z.literal("manual") }), z.strictObject({ kind: z.literal("day"), day: z.number().int().min(1).max(31) }), z.strictObject({ kind: z.literal("weekday"), after: z.number().int().min(1).max(31), /** 0 is Sunday. */ weekday: z.number().int().min(0).max(6) })]);
export type ClosingPreference = z.infer<typeof closingSchema>;

export const settingsSchema = z.strictObject({
  /** Accounts whose balance is checked although their type would leave them out, and the other way round. */
  include: accountIds.default([]), exclude: accountIds.default([]),
  /** Accounts in which every entry is expected to be reconciled. None until the user chooses. */
  reconcile: accountIds.default([]),
  /** In the order they are shown. */
  tasks: z.array(taskSchema).max(MAX_TASKS).default([]).refine((tasks) => new Set(tasks.map((t) => t.id)).size === tasks.length, "Two tasks have the same id"),
  /** What the closing dialog starts with. */
  backup: z.strictObject({ after: z.boolean(), policyId: id.nullable() }).default({ after: false, policyId: null }),
  closing: closingSchema.default({ kind: "manual" }),
  /** Whether a month tag in the notes, such as #2026-11, says which month an entry is meant for. */
  planningTags: z.boolean().default(false),
  /** On a card account a month tag names the statement, as the Credit Cards page reads it, so it plans nothing. */
  planningSkipCards: z.boolean().default(true),
});
export type CloseSettings = z.infer<typeof settingsSchema>;
export const DEFAULT_SETTINGS: CloseSettings = { include: [], exclude: [], reconcile: [], tasks: [], backup: { after: false, policyId: null }, closing: { kind: "manual" }, planningTags: false, planningSkipCards: true };

/** A closing balance the user typed. `actualMinor` is what Actual had then; the check always compares with what it has now. */
export type CloseProof = { accountId: string; amountMinor: number; actualMinor: number; checkedAt: string };

export const CHECK_IDS = ["balances", "unreconciled", "quality", "schedules", "budget", "cards", "loans"] as const;
export type CheckId = (typeof CHECK_IDS)[number];
/** `awaiting`: nothing is wrong, and something is still to come. `reviewed`: the user looked at what was found and is content with it. */
export const CHECK_STATUSES = ["passed", "review", "unavailable", "not-applicable", "awaiting", "overdue", "reviewed"] as const;
export type CheckStatus = (typeof CHECK_STATUSES)[number];
/** What has to be accepted to close a month. */
export const isCheckOpen = (status: CheckStatus) => status === "review" || status === "unavailable" || status === "awaiting" || status === "overdue";
/** Checks in which the user can say that what was found is fine. A balance that differs or a payment that was missed is not a matter of opinion. */
export const REVIEWABLE = ["quality", "schedules", "budget"] as const satisfies readonly CheckId[];
export type ReviewableId = (typeof REVIEWABLE)[number];
export const isReviewable = (check: CheckId): check is ReviewableId => (REVIEWABLE as readonly CheckId[]).includes(check);
/** What the user looked at, by what it said then: once it says something else, it was not looked at. */
export type CheckReview = { sign: string; at: string };

/** How many findings of one check are kept by name. The count is always whole. */
export const KEPT_FINDINGS = 25;
const accountSnapshot = z.strictObject({
  id, name: z.string().max(300), balanceMinor: minor,
  proof: z.strictObject({ source: z.enum(["manual", "reconciliation"]), amountMinor: minor, statement: z.string().max(300).nullable(), /** Worked out from the rows of a statement that closes on another day. */ derived: z.boolean().optional() }).nullable(),
  /** The part of the balance that was cleared when it was read. */ clearedMinor: minor.optional(),
});

/** How a task stood. `due` and `missing` are open, `upcoming` is not due yet, and `skipped` was left out on purpose. */
export const TASK_STATES = ["done", "matched", "manual", "skipped", "upcoming", "due", "missing", "review", "unavailable"] as const;
export type TaskState = (typeof TASK_STATES)[number];
/** The fields after `done` came later: a record without them has a plain list of what was ticked. */
const taskSnapshot = z.strictObject({
  id, name: z.string().max(120), done: z.boolean(), state: z.enum(TASK_STATES).optional(), /** `card` is in older records only. */ kind: z.enum(["manual", "transaction", "card"]).optional(), due: date.nullable().optional(), detail: z.string().max(600).optional(),
  /** The entry that stood for it, as it was then. */ evidence: z.strictObject({ id, date, amountMinor: minor, text: z.string().max(400) }).nullable().optional(), reason: z.string().max(500).nullable().optional(),
});
const text = (most: number) => z.string().max(most), whole = z.number().int().nonnegative();
const entryRef = z.strictObject({ id, date, amountMinor: minor });
const sums = z.strictObject({ count: whole, inMinor: minor, outMinor: minor });
export const TONES = ["good", "look", "late", "bad", "quiet"] as const;
export type Tone = (typeof TONES)[number];
/** How many lines of one check are kept. */
export const KEPT_ROWS = 1_000;
/** And how many statements and bills of one card. */
export const KEPT_OF_CARD = 100;
const rows = <T extends z.ZodType>(row: T) => z.array(row).max(KEPT_ROWS);
/**
 * What the checks went by, also where all is well. The page shows it, and the record of a close keeps it, so a closed month is never worked
 * out again from entries that can have changed since. An entry is kept by its id, date and amount only.
 */
export const evidenceSchema = z.strictObject({
  /** By account: entries of the month, and older ones that are still open. */
  unreconciled: rows(z.strictObject({ id, name: text(300), month: sums, earlier: sums })),
  quality: z.strictObject({ uncategorized: whole, duplicates: whole, transfers: whole }),
  /** Every date a schedule was due on. `uncertain`: Actual moved on without an entry. `similar` is an entry that may be it, and is not linked. */
  schedules: rows(z.strictObject({ key: text(300), name: text(300), due: date.nullable(), expectedMinor: minor.nullable(), /** With a range, the other end of it. */ upToMinor: minor.nullable(), entry: entryRef.nullable(), similar: z.strictObject({ id, date }).nullable(), state: z.enum(["recorded", "missing", "uncertain", "unknown"]), note: text(600).nullable() })),
  /** The budget's own figures, as Budget Cockpit has them. */
  budget: z.strictObject({
    mode: z.enum(["envelope", "tracking"]),
    /** Tracking: what was planned and what came of it. Differences are good when above zero. */ plan: z.array(z.strictObject({ name: z.enum(["income", "spending", "net"]), plannedMinor: minor, actualMinor: minor, differenceMinor: minor })).max(3),
    /** Envelope. */ amounts: z.array(z.strictObject({ name: z.enum(["income", "assigned", "spent", "available", "to-budget"]), minor })).max(5),
    rows: rows(z.strictObject({ id, name: text(300), group: text(300), hidden: z.boolean(), plannedMinor: minor, spentMinor: minor, balanceMinor: minor, state: z.enum(["under", "on", "over", "unplanned", "covered", "carried", "uncovered"]) })),
  }),
  cards: rows(z.strictObject({
    id, name: text(300), note: text(600).nullable(),
    statements: z.array(z.strictObject({ key: text(300), text: text(300), detail: text(600), tone: z.enum(TONES), /** The saved statement, where there is one. */ statement: id.nullable() })).max(KEPT_OF_CARD),
    /** With the figures and the words of the Credit Cards page; null where that page has none. */
    bills: z.array(z.strictObject({ key: text(300), dueDate: date, dueMinor: minor.nullable(), paidMinor: minor.nullable(), leftMinor: minor.nullable(), label: text(300), detail: text(600), tone: z.enum(TONES), /** Due in an earlier month, and still not paid. */ carried: z.boolean(), statement: id.nullable() })).max(KEPT_OF_CARD),
  })),
  loans: rows(z.strictObject({ key: text(300), loan: id, name: text(300), no: z.number().int().nullable(), due: date.nullable(), expectedMinor: minor.nullable(), payment: entryRef.nullable(), leftMinor: minor.nullable(), state: z.enum(["paid", "short", "check", "missing", "upcoming", "unknown"]), /** From a month before, and still open. */ earlier: z.boolean(), note: text(1_000).nullable() })),
  planning: rows(z.strictObject({ id, kind: z.enum(["in", "out", "conflict"]), date, month: month.nullable(), text: text(600), amountMinor: minor, /* A column each. Records closed before they were kept have only the words. */ account: text(300).optional(), payee: text(300).optional(), category: text(300).optional(), notes: text(300).optional() })),
  /** Of these there were more lines than are kept, so what is counted from them is not the whole. */ cut: z.array(z.enum([...CHECK_IDS, "planning"])).max(CHECK_IDS.length + 1),
}).partial();
export type Evidence = z.infer<typeof evidenceSchema>;
const planningSnapshot = z.strictObject({ in: z.number().int().nonnegative(), out: z.number().int().nonnegative(), conflicts: z.number().int().nonnegative(), details: z.array(z.string().max(600)).max(KEPT_FINDINGS), /** Why it could not be read. */ problem: z.string().max(1_000).nullable() });
export const isTaskOpen = (t: { done: boolean; state?: TaskState }) => !t.done && t.state !== "skipped";

/** How many entries of a month are kept to notice what changes later. With more, only the balances are compared. */
export const KEPT_ENTRIES = 5_000;
/** An entry of a closed month, a split by its lines: its id, date, amount, account and category. No payee and no note. */
const keptEntry = z.tuple([id, date, minor, id, id.nullable()]), keptEntries = z.array(keptEntry).max(KEPT_ENTRIES), keptBalances = z.array(z.tuple([id, minor])).max(1_000);
export type KeptEntry = z.infer<typeof keptEntry>;
const figuresThen = z.strictObject({ month, receivedMinor: minor, spentMinor: minor, netMinor: minor.nullable() });
/** What the month came to beside the one before it, and what to have in mind in the next one. */
const summarySchema = z.strictObject({
  before: figuresThen.nullable(), /** Categories whose spending moved the most, by how much. */ moved: z.array(z.strictObject({ name: z.string().max(300), spentMinor: minor, beforeMinor: minor })).max(5),
  /** Over their plan, or not covered. */ over: z.array(z.strictObject({ name: z.string().max(300), minor })).max(5), /** Schedules with a date in the next month. Null where that is past. */ due: z.number().int().nonnegative().nullable(),
});
export type MonthSummary = z.infer<typeof summarySchema>;

export const snapshotSchema = z.strictObject({
  version: z.literal(1), month, periodEnd: date, budgetMode: z.enum(["envelope", "tracking"]).nullable(),
  accounts: z.array(accountSnapshot).max(1_000), /** Open accounts of a kind that is checked, left out by the user. */ excluded: z.array(z.string().max(300)).max(1_000),
  /** As Financial Insights defines them. `netNote` says what may be counted twice, or why there is no net result. */
  receivedMinor: minor, spentMinor: minor, netMinor: minor.nullable(), netNote: z.string().max(1_000).nullable(), plannedMinor: minor.nullable(),
  checks: z.array(z.strictObject({ id: z.enum(CHECK_IDS), status: z.enum(CHECK_STATUSES), summary: z.string().max(1_000), checkedAt: z.string().max(40), findings: z.number().int().nonnegative(), details: z.array(z.string().max(600)).max(KEPT_FINDINGS), /** What could not be read at all. */ unread: z.array(z.string().max(600)).max(KEPT_FINDINGS).optional() })).max(CHECK_IDS.length),
  tasks: z.array(taskSnapshot).max(MAX_TASKS),
  /** The day the user meant to be done by, and when everything was last read. */ target: date.nullable().optional(), evidenceAt: z.string().max(40).optional(),
  /** Entries meant for another month by their tag; missing where the tags are not used. */ planning: planningSnapshot.nullable().optional(),
  /** The due days of the card bills that were looked at. The months around it begin and end where these do. */ bills: z.strictObject({ from: date, through: date }).optional(),
  /** What the checks went by. Missing in older records, which only have `details`. */ evidence: evidenceSchema.optional(),
  /** What the month is compared with later. Missing where there were too many, or they could not be read. */ entries: keptEntries.optional(), summary: summarySchema.optional(),
  /** What was still open and was accepted. Its checks keep the status they had. */
  accepted: z.strictObject({ reason, checks: z.array(z.enum(CHECK_IDS)), tasks: z.array(id) }).nullable(),
}).superRefine((s, ctx) => {
  const checks = s.checks.filter((c) => isCheckOpen(c.status)).map((c) => c.id), tasks = s.tasks.filter(isTaskOpen).map((t) => t.id);
  const named = (all: readonly string[], given: readonly string[] | undefined) => all.length === (given?.length ?? 0) && all.every((x) => given?.includes(x));
  if (!named(checks, s.accepted?.checks) || !named(tasks, s.accepted?.tasks)) ctx.addIssue({ code: "custom", message: "What is still open has to be accepted with a reason" });
});
export type CloseSnapshot = z.infer<typeof snapshotSchema>;

/** `wanted`: asked for, and not started yet. A failed one leaves the month closed and can be tried again. */
export const backupSchema = z.strictObject({
  policyId: id, policyName: z.string().max(300), /** Whether the rule also copies Bench's own data, and with it this record. */ holdsBench: z.boolean(),
  state: z.enum(["wanted", "running", "verified", "failed"]), attempt: id.nullable(), /** The run on the server, to follow it from another page. */ runId: id.nullable(),
  startedAt: z.string().nullable(), finishedAt: z.string().nullable(), message: z.string().max(1_000).nullable(),
});
export type CloseBackup = z.infer<typeof backupSchema>;
/** A backup nobody reports about any more, such as after its tab was closed, can be started again after this long. */
export const BACKUP_SILENT_MS = 15 * 60_000;

const howMany = z.number().int().nonnegative(), changesSchema = z.strictObject({ added: howMany, removed: howMany, changed: howMany, /** What they come to in the month. */ netMinor: minor });
export type ChangeCounts = z.infer<typeof changesSchema>;
/** A closed month as the user accepted it after something in it changed in Actual. The record of the close stays as it was. */
export const acceptedSchema = z.strictObject({ entries: keptEntries.nullable(), balances: keptBalances, changes: changesSchema });
export type Baseline = Pick<z.infer<typeof acceptedSchema>, "entries" | "balances">;
export type CloseRecord = { id: string; month: string; closedAt: string; snapshot: CloseSnapshot; backup: CloseBackup | null; /** Changes that were accepted since, the last one at the end. */ accepts: ({ at: string } & ChangeCounts)[]; /** What the month is compared with now, where that is not the record itself. */ baseline: Baseline | null };
/** The entries of a month in a few characters, to see whether any of them changed. Their order does not matter. */
export const markOf = (entries: readonly KeptEntry[]) => `${entries.length}:${fnv1aHex(entries.map((e) => JSON.stringify(e)).sort().join("\n"))}`;
export type PeriodCloseWatch = { months: Record<string, MonthState>; /** Closed months that can be compared. */ watched: Record<string, string> };
export type MonthState = "in-progress" | "closed" | "closed-with-exceptions";
export type PeriodCloseState = {
  month: string; settings: CloseSettings; revision: number;
  /** Ids of the tasks done in this month. */ done: string[]; proofs: CloseProof[]; /** What the user said about a task in this month. */ choices: Record<string, TaskChoice>;
  /** Checks the user looked at and is content with. */ reviews: Partial<Record<ReviewableId, CheckReview>>;
  /** The due days of the card bills that belong to this month. */ bills: BillDays; /** Those each month was closed with, also one that was reopened. They do not move with the target. */ recorded: (BillDays & { month: string })[];
  /** Entries that stand for a task in another month already: chosen there, or in its record. */ claims: { month: string; taskId: string; id: string }[];
  close: CloseRecord | null; /** The last time this month was opened again. */ reopened: { at: string; reason: string } | null;
  /** Months with something kept. One that is not here was not started. */ months: Record<string, MonthState>;
  /** When each month that is closed now was closed. */ closedAt: Record<string, string>;
};

const base = { month };
export const commandSchema = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("settings"), ...base, settings: settingsSchema, revision: z.number().int().nonnegative() }),
  z.strictObject({ action: z.literal("task"), ...base, taskId: id, done: z.boolean() }),
  z.strictObject({ action: z.literal("choice"), ...base, taskId: id, choice: choiceSchema.nullable() }),
  z.strictObject({ action: z.literal("proof"), ...base, accountId: id, proof: z.strictObject({ amountMinor: minor, actualMinor: minor }).nullable() }),
  z.strictObject({ action: z.literal("review"), ...base, check: z.enum(REVIEWABLE), sign: z.string().min(1).max(100).nullable() }),
  z.strictObject({ action: z.literal("close"), ...base, id, snapshot: snapshotSchema, backup: z.strictObject({ policyId: id, policyName: z.string().max(300), holdsBench: z.boolean() }).nullable() }),
  z.strictObject({ action: z.literal("reopen"), ...base, id, /** Empty when the user gave none. */ reason: z.string().trim().max(500) }),
  z.strictObject({ action: z.literal("accept"), ...base, id, /** How many were accepted before, as the user saw it. */ seen: howMany, ...acceptedSchema.shape }),
  z.strictObject({ action: z.literal("backup-start"), ...base, id, attempt: id }),
  z.strictObject({ action: z.literal("backup-run"), ...base, id, attempt: id, runId: id }),
  z.strictObject({ action: z.literal("backup-end"), ...base, id, attempt: id, verified: z.boolean(), message: z.string().max(1_000).nullable() }),
]);
export type CloseCommand = z.input<typeof commandSchema>;
export { month as monthSchema };
