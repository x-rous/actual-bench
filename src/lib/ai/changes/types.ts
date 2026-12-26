import type { RowState } from "@/lib/actual/transactionStructure";
import type { ScheduleWriteInput } from "@/lib/actual/transport";
import type { Rule } from "@/types/entities";

/**
 * A change an AI prepared. It is made of steps small enough to be checked one by one: each says what must be true before it, what it
 * does, and so also how it is undone. Nothing here writes; `apply.ts` does, after somebody who may has said yes.
 */

export type EntityKind = "account" | "accountGroup" | "payee" | "category" | "categoryGroup" | "tag" | "rule" | "schedule";
export type Values = Record<string, unknown>;

/** Hundredths; negative is money out. */
export type EntryValues = { date: string; amount: number; payeeId: string | null; categoryId: string | null; notes: string | null; cleared: boolean };
export type SplitLine = { amount: number; categoryId: string | null; notes: string | null };

/** What Bench itself keeps about a budget, by the page it belongs to. */
export const BENCH_KINDS = ["accountType", "accountFlag", "buffer", "query", "cards", "plan", "planPart", "asset", "assetEntry", "loan"] as const;
export type BenchKind = (typeof BENCH_KINDS)[number];
/**
 * One record of Bench's own, as a whole, before and after; null is a record that is not there. Its shape is the owner's (see
 * `bench.ts`), and it is written through the page's own route, which checks it like anything else. `of`: the plan it is a part of.
 */
export type BenchStep = { do: "bench"; kind: BenchKind; id: string; of?: string; before: unknown; after: unknown };

export type Step =
  | { do: "budget"; month: string; categoryId: string; before: number; after: number }
  /** Both sides at once, so money is never missing in between. */
  | { do: "move"; month: string; from: string; to: string; amount: number; before: [from: number, to: number] }
  | { do: "carryover"; month: string; categoryId: string; before: boolean; after: boolean }
  | { do: "hold"; month: string; before: number; after: number }
  /** `ref` stands for the id until there is one: a later step can use it. */
  | { do: "create"; kind: EntityKind; ref: string; values: Values }
  | { do: "update"; kind: EntityKind; id: string; before: Values; after: Values }
  /** `moveTo`: the category that takes what a category or group held. `uses`: refused when more transactions than this use it by now. */
  | { do: "delete"; kind: EntityKind; id: string; before: Values; moveTo?: string | null; uses?: number }
  | { do: "merge"; into: string; ids: string[] }
  | { do: "close"; id: string; balance: number; moveTo: string | null; categoryId: string | null }
  | { do: "note"; on: "account" | "category" | "month"; id: string; before: string; after: string }
  /** `balance`: refused when the account holds something else by now, because the amount was worked out from it. */
  | { do: "addEntry"; ref: string; accountId: string; values: EntryValues & { payeeName?: string }; split?: SplitLine[]; balance?: number }
  | { do: "editEntry"; id: string; accountId: string; before: EntryValues; after: Partial<EntryValues> & { payeeName?: string } }
  /** `again` brings it back on undo; without it, that is not possible. */
  | { do: "deleteEntry"; id: string; accountId: string; before: EntryValues; again?: { values: EntryValues; split?: SplitLine[] } }
  | { do: "split"; id: string; accountId: string; before: RowState; lines: SplitLine[] }
  /** Only ever the way back from a split. */
  | { do: "unsplit"; id: string; accountId: string; children: string[]; restoreTo: RowState }
  | { do: "bankSync"; accountId: string | null }
  | BenchStep;

export type RuleValues = Omit<Rule, "id">;
export type ScheduleValues = ScheduleWriteInput;

/** One line of what is shown before it is applied. All its steps are done, or the line is reported as failed. */
export type ChangeItem = {
  what: string;
  now: string | null;
  next: string | null;
  steps: Step[];
};

export const CHANGE_SUBJECTS = ["budget", "transactions", "names", "schedules", "rules", "settings", "cards", "plans", "assets", "loans"] as const;
export type ChangeSubject = (typeof CHANGE_SUBJECTS)[number];

export type ChangePlan = {
  title: string;
  items: ChangeItem[];
  /** What a person should know before saying yes. */
  warnings: string[];
};

export type ItemOutcome = { ok: true } | { ok: false; reason: string };
export type ChangeOutcome = {
  items: ItemOutcome[];
  /** The way back, in the order to do it. Empty when nothing can be undone. */
  undo: ChangeItem[];
  /** Something was written, or may have been. */
  wrote: boolean;
  notes: string[];
};

/** Where the way back starts from. */
export const UNDO_FROM: readonly string[] = ["applied", "partly"];

/** Items a single change may hold: more than this nobody reads before saying yes. */
export const MAX_ITEMS = 200;

/** Where a change stands. `applying` stays when Bench was closed in the middle: what happened is then not known. */
export const CHANGE_STATES = ["waiting", "applying", "applied", "partly", "failed", "declined", "undoing", "undone"] as const;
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

/** Whether every step of it can be taken back. What cannot is only ever applied by a person, in Bench. */
export const isReversible = (plan: ChangePlan): boolean => plan.items.every((i) => i.steps.every((s) =>
  s.do === "delete" ? s.kind === "tag" || s.kind === "rule" || s.kind === "schedule" : s.do === "merge" || s.do === "bankSync" || s.do === "unsplit" ? false : s.do === "close" ? !s.moveTo : s.do === "deleteEntry" ? !!s.again : true));

export const canUndo = (r: Pick<ChangeRecord, "state" | "outcome">) => (r.state === "applied" || r.state === "partly") && !!r.outcome?.undo.length;
