import type { RowState, TransactionPreflight } from "@/lib/actual/transactionStructure";
import type { Proposal } from "@/lib/assets-debt/tracking/proposals";
import type { ScheduleWriteInput } from "@/lib/actual/transport";
import type { Rule } from "@/types/entities";

/**
 * A change an AI prepared. It is made of steps small enough to be checked one by one: each says what must be true before it, what it
 * does, and so also how it is undone. Nothing here writes; `apply.ts` does, after somebody who may has said yes.
 */

export type EntityKind = "account" | "accountGroup" | "payee" | "category" | "categoryGroup" | "tag" | "rule" | "schedule" | "dashboard" | "dashboardCard";
export type Values = Record<string, unknown>;

/** Hundredths; negative is money out. */
export type EntryValues = { date: string; amount: number; payeeId: string | null; categoryId: string | null; notes: string | null; cleared: boolean };
export type SplitLine = { amount: number; categoryId: string | null; notes: string | null; /** The same as the whole entry's when left out. */ payeeId?: string | null; /** The other side of this transfer is marked as cleared once Actual has made it. */ cleared?: true };
/** A split as it is: the entry and its lines. */
export type SplitState = { parent: TransactionPreflight; children: TransactionPreflight[] };
/** Months in which a flag is no longer what it was the month before, with what it is from then on. */
export type Turns = [month: string, on: boolean][];

/** What Bench itself keeps about a budget, by the page it belongs to. */
export const BENCH_KINDS = ["accountType", "accountFlag", "buffer", "query", "cards", "plan", "planPart", "asset", "assetEntry", "loan", "fact", "skill", "automation", "automationRun", "automationTiming", "bankSyncRule"] as const;
export type BenchKind = (typeof BENCH_KINDS)[number];
/**
 * One record of Bench's own, as a whole, before and after; null is a record that is not there. Its shape is the owner's (see
 * `bench.ts`), and it is written through the page's own route, which checks it like anything else. `of`: the plan it is a part of; `at`: the place it had
 * in its list, for one that is put back.
 */
export type BenchStep = { do: "bench"; kind: BenchKind; id: string; of?: string; at?: number; before: unknown; after: unknown };

export type Step =
  | { do: "budget"; month: string; categoryId: string; before: number; after: number }
  /** Both sides at once, so money is never missing in between. */
  | { do: "move"; month: string; from: string; to: string; amount: number; before: [from: number, to: number] }
  /** Actual sets it from the month on, so what later months had is kept with it. */
  | { do: "carryover"; month: string; categoryId: string; before: boolean; after: boolean; later: { before: Turns; after: Turns } }
  | { do: "hold"; month: string; before: number; after: number }
  /** `ref` stands for the id until there is one: a later step can use it. */
  | { do: "create"; kind: EntityKind; ref: string; values: Values }
  | { do: "update"; kind: EntityKind; id: string; before: Values; after: Values }
  /** `moveTo`: the category that takes what a category or group held. `uses`: refused when more transactions than this use it by now. `inside`: the categories a group is to be deleted with. `noRule`: refused when a rule names it by now. */
  | { do: "delete"; kind: EntityKind; id: string; before: Values; moveTo?: string | null; uses?: number; inside?: string[]; noRule?: true }
  | { do: "merge"; into: string; ids: string[] }
  | { do: "close"; id: string; balance: number; moveTo: string | null; categoryId: string | null }
  | { do: "note"; on: "account" | "category" | "month"; id: string; before: string; after: string }
  /** `balance`: refused when the account holds something else by now, because the amount was worked out from it. */
  | { do: "addEntry"; ref: string; accountId: string; values: EntryValues; split?: SplitLine[]; /** It takes none: off budget, or a transfer between two accounts of one kind. */ noCategory?: true; balance?: number; /** What is cleared in the account up to a day, with some matched entries after it, just before this one: it is the rest that was worked out from that. */ cleared?: { to: string; late: string[]; total: number }; /** From a statement: the bank's own text, and the entries of this amount the account had between two days when it was compared. Another one since then may be this entry, so it is refused. */ bank?: { text: string; from: string; to: string; seen: string[]; /** The bank's own number, which another import may have used. */ id?: string } }
  | { do: "editEntry"; id: string; accountId: string; before: EntryValues; after: Partial<EntryValues> }
  /** `lines` are those of a split. `again`: it can be made again on undo. */
  | { do: "deleteEntry"; id: string; accountId: string; before: EntryValues; lines?: SplitLine[]; again: boolean; /** It came from a bank or a file. */ imported?: true }
  | { do: "split"; id: string; accountId: string; before: RowState; lines: SplitLine[] }
  /** The way back from a split. `counterparts`: accounts that hold the other side of a line that is a transfer. `again`: a person took it apart, so the way back is the split it was. `cleared`: lines whose other side was cleared, which that split gets again. */
  | { do: "unsplit"; id: string; accountId: string; before: SplitState; restoreTo: RowState; counterparts?: string[]; again?: true; cleared?: string[] }
  /** `to`: the other account, `payeeId` its transfer payee. `ref` stands for the entry Actual makes there. */
  | { do: "toTransfer"; ref: string; id: string; accountId: string; to: string; payeeId: string; before: RowState }
  /** Only ever the way back from that. `other` is the entry in the other account. */
  | { do: "fromTransfer"; id: string; accountId: string; before: RowState; other: RowState; restoreTo: RowState; /** The loan it was a repayment of. */ debtId?: string }
  /** Two entries of one account that are the same payment. `before` has null for one that is made in this same change. */
  | { do: "mergeEntries"; accountId: string; ids: [string, string]; before: [RowState | null, RowState | null] }
  | { do: "bankSync"; accountId: string | null }
  /** A payment of a loan, split into principal and interest or made a transfer, or put back, as the loan's own page writes it. `payees`: the transfer payees it needs, by account. `offBudget`: which of its accounts are. `revision`: the loan's, when the amounts were worked out from its terms. */
  | { do: "loanRepayment"; debtId: string; revision?: number; loanAccountId: string; payees: Record<string, string>; offBudget: string[]; proposal: Proposal }
  | BenchStep;

export type RuleValues = Omit<Rule, "id">;
export type ScheduleValues = ScheduleWriteInput;

/** One line of what is shown before it is applied. All its steps are done, or the line is reported as failed. */
export type ChangeItem = {
  what: string;
  now: string | null;
  next: string | null;
  /** Why it is suggested, or what else comes with it. */
  note?: string;
  steps: Step[];
};

export const CHANGE_SUBJECTS = ["budget", "transactions", "names", "schedules", "rules", "settings", "cards", "plans", "assets", "loans", "dashboards", "tidy"] as const;
export type ChangeSubject = (typeof CHANGE_SUBJECTS)[number];

export type ChangePlan = {
  title: string;
  items: ChangeItem[];
  /** What a person should know before saying yes. */
  warnings: string[];
  /** Worked out from a bank statement that went through the model or an app. */
  statement?: true;
  /** Lines the user left out when they applied it, by the place they had, and the title it had with them. */
  left?: { title: string; items: { at: number; item: ChangeItem }[] };
  /** Lines as they were prepared, where what the user chose made them different. */
  was?: { at: number; item: ChangeItem }[];
};

export type ItemOutcome = { ok: true } | { ok: false; reason: string; /** Looked at again after a write that failed: the budget is as it was, so the same can be done again. */ unchanged?: true };
export type ChangeOutcome = {
  items: ItemOutcome[];
  /** The way back, in the order to do it. Empty when nothing can be undone. */
  undo: ChangeItem[];
  /** Something was written, or may have been. */
  wrote: boolean;
  /** The server did not confirm what was written. */
  unsent?: boolean;
  notes: string[];
};

/** How far a change has come while it is being carried out: kept as it goes, so it can still be taken back when Bench is interrupted. */
export type ChangeProgress = Pick<ChangeOutcome, "items" | "undo"> & { /** Lines that are written count as done only once the server has them, and it does not yet. */ unsent?: boolean };

/** Where the way back starts from. */
export const UNDO_FROM: readonly string[] = ["applied", "partly"];

/** Items a single change may hold: more than this nobody reads before saying yes. */
export const MAX_ITEMS = 200;

/** Where a change stands. */
export const CHANGE_STATES = ["waiting", "applying", "applied", "partly", "failed", "declined", "replaced", "undoing", "undone"] as const;
export type ChangeState = (typeof CHANGE_STATES)[number];

export type ChangeRecord = {
  id: string;
  budgetSyncId: string;
  /** The app that asked, by its name; null for the AI Assistant. */
  app: string | null;
  state: ChangeState;
  plan: ChangePlan;
  outcome: ChangeOutcome | null;
  createdAt: string;
  decidedAt: string | null;
};

/** What can be made again as it was after it is deleted. */
export const REMADE: ReadonlySet<EntityKind> = new Set<EntityKind>(["tag", "rule", "schedule", "dashboard", "dashboardCard"]);
/** Whether every step of it can be taken back. What cannot is only ever applied by a person, in Bench. */
export const isReversible = (plan: Pick<ChangePlan, "items">): boolean => plan.items.every((i) => i.steps.every((s) =>
  s.do === "delete" ? REMADE.has(s.kind) : s.do === "merge" || s.do === "mergeEntries" || s.do === "bankSync" ? false : s.do === "unsplit" ? !!s.again : s.do === "close" ? !s.moveTo : s.do === "deleteEntry" ? s.again : s.do !== "bench" || s.kind !== "automationRun"));

const PERSONAL: readonly BenchKind[] = ["fact", "skill", "automation", "automationTiming", "bankSyncRule"];
/** Lines of a change that an app is shown. */
export const SHOWN_TO_APPS = 40;
/** A statement's rows went through the app, so somebody has to be able to compare all of them. */
const hasUnseenRows = ({ items, statement }: ChangePlan) => items.length > SHOWN_TO_APPS && (!!statement || items.some((i) => i.steps.some((s) => s.do === "addEntry" && s.bank)));
/** An account on or off budget changes what every month of the budget says. A loan's payments are only ever written from a person's own Apply, as on the Loans page. */
const movesBudget = (s: Step) => s.do === "update" && s.kind === "account" && "offBudget" in s.after;
/** Some things are only ever approved by a person: an app must not write what later conversations go by, or decide what runs by itself. */
export const waitsForPerson = (plan: ChangePlan): boolean => !isReversible(plan) || hasUnseenRows(plan) || plan.items.some((i) => i.steps.some((s) => (s.do === "bench" && PERSONAL.includes(s.kind)) || movesBudget(s) || s.do === "loanRepayment"));

export const canUndo = (r: Pick<ChangeRecord, "state" | "outcome">) => (r.state === "applied" || r.state === "partly") && !!r.outcome?.undo.length;
