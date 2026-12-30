import type { SyncTransactionQuery } from "./syncTransactionQuery";
import type { CategoryGroupsResponse } from "../api/categoryGroups";
import type { NotesIndex } from "../api/noteIds";
import type { SyncCapabilityReport } from "@/lib/app-db/types";
import type { BankSyncOutcome } from "./bankSync";
import type { ConnectionMode } from "@/store/connection";
import type {
  ExpectedSplitState,
  HalfLinkState,
  LinkTransferInput,
  LinkTransferResult,
  RestructureSplitInput,
  RestructureSplitResult,
  RestructureVerification,
  StructureChild,
  ConvertToTransferInput,
  ConvertToTransferResult,
  RestoreSplitInput,
  RestoreSplitResult,
  AdjustSplitInput,
  AdjustSplitResult,
  AdjustVerification,
  RevertTransferInput,
  RevertTransferResult,
  UnlinkTransferInput,
  UnlinkTransferResult,
} from "./transactionStructure";
import type {
  Account,
  AccountGroup,
  Category,
  CategoryGroup,
  Payee,
  Rule,
  Schedule,
  Tag,
} from "@/types/entities";

export type ScheduleWriteInput = Omit<
  Schedule,
  "id" | "ruleId" | "nextDate" | "completed"
>;

/** Integer minor currency units, matching Actual's cents-style amount fields. */
export type MinorUnitAmount = number;

export type { AccountCloseTransfer } from "@/types/entities";

export type TransportBudgetMonthCategory = {
  id: string;
  name: string;
  is_income: boolean;
  hidden?: boolean;
  group_id: string;
  budgeted?: MinorUnitAmount | null;
  spent?: MinorUnitAmount | null;
  balance?: MinorUnitAmount | null;
  carryover?: boolean;
  received?: MinorUnitAmount | null;
};

export type TransportBudgetMonthCategoryGroup =
  | {
      id: string;
      name: string;
      is_income: false;
      hidden: boolean;
      budgeted: MinorUnitAmount | null;
      spent: MinorUnitAmount | null;
      balance: MinorUnitAmount | null;
      categories: TransportBudgetMonthCategory[];
    }
  | {
      id: string;
      name: string;
      is_income: true;
      hidden: boolean;
      received: MinorUnitAmount | null;
      budgeted?: MinorUnitAmount | null;
      balance?: MinorUnitAmount | null;
      categories: TransportBudgetMonthCategory[];
    };

export type TransportBudgetMonth = {
  month: string;
  incomeAvailable: MinorUnitAmount;
  lastMonthOverspent: MinorUnitAmount;
  forNextMonth: MinorUnitAmount;
  totalBudgeted: MinorUnitAmount;
  toBudget: MinorUnitAmount;
  fromLastMonth: MinorUnitAmount;
  totalIncome: MinorUnitAmount;
  totalSpent: MinorUnitAmount;
  totalBalance: MinorUnitAmount;
  categoryGroups: TransportBudgetMonthCategoryGroup[];
};

export type BudgetTransferInput = {
  fromCategoryId: string;
  toCategoryId: string;
  /** Amount to move, in integer minor units. */
  amount: MinorUnitAmount;
};

// ---------------------------------------------------------------------------
// Cross Budget Sync transaction primitives (RD-053 / PR-019).
//
// These are app-level shapes for the sync engine. They intentionally do NOT
// leak `@actual-app/api` concepts (`addTransactions`, `importTransactions`,
// `imported_id`, `subtransactions`). The transport decides how to satisfy them.
// All amounts are integer minor units, matching Actual's transaction amounts.
// ---------------------------------------------------------------------------

/** A split child line read from a source transaction. */
export type SyncSourceSplitLine = {
  /** Actual subtransaction id, or null if the API did not expose a stable id. */
  id: string | null;
  amount: MinorUnitAmount;
  payeeId: string | null;
  payeeName: string | null;
  categoryId: string | null;
  categoryName: string | null;
  notes: string | null;
  /**
   * Transaction-level state resolved from the child when present, otherwise
   * inherited from its split parent. Optional keeps older/custom transports
   * distinguishable from a transport that positively reports `false`.
   */
  cleared?: boolean;
  reconciled?: boolean;
  /** Imported provenance resolved from the child, then its parent. */
  importedId?: string | null;
  importedPayee?: string | null;
  /**
   * The child's own transfer counterpart. Never inherited from the parent:
   * one child may be a transfer while its siblings are not.
   */
  transferId?: string | null;
  /** Schedule identity resolved from the child, then its parent. */
  scheduleId?: string | null;
  /** Explicit structural identity for per-child matching and claims. */
  isChild?: boolean;
  parentId?: string | null;
};

/** A source transaction with the fields Cross Budget Sync needs. */
export type SyncSourceTransaction = {
  id: string;
  accountId: string;
  /** ISO `YYYY-MM-DD`. */
  date: string;
  amount: MinorUnitAmount;
  payeeId: string | null;
  payeeName: string | null;
  categoryId: string | null;
  categoryName: string | null;
  notes: string | null;
  cleared: boolean;
  reconciled: boolean;
  /** Actual `imported_id` if the source transaction carries one. */
  importedId: string | null;
  /**
   * The raw merchant text Actual stored at import (`imported_payee`), which is
   * distinct from the user's curated payee. Null when the row was not imported
   * or the transport does not expose it.
   *
   * Optional so the existing sync engine and its fixtures are unaffected;
   * consumers normalise a missing value to null at their own boundary.
   */
  importedPayee?: string | null;
  /**
   * Non-null when this row is one leg of a transfer. Reconciliation uses it as
   * a guardrail: deleting or re-payeeing a transfer leg silently mutates the
   * counterpart in another account. Null also means "not a transfer" only if
   * the transport exposes the field at all — callers that need certainty must
   * treat an absent field conservatively.
   */
  transferId?: string | null;
  /** Non-null when the row is linked to a schedule. */
  scheduleId?: string | null;
  /** True when this transaction is a split parent that owns `splitLines`. */
  isParent: boolean;
  /** True when this transaction is itself a split child of another parent. */
  isChild: boolean;
  parentId: string | null;
  /** Inline split children when `isParent`; empty otherwise. */
  splitLines: SyncSourceSplitLine[];
};

export type ListTransactionsForSyncInput = {
  accountId: string;
  /** Inclusive ISO `YYYY-MM-DD`; omit for open-ended. */
  startDate?: string;
  endDate?: string;
  /** False for structural guards: IDs and split fields remain intact, display names are null. */
  resolveNames?: boolean;
};

/** Read-only directory reuse for one operation; never retain this reader for later work. */
export type TransactionReadSession = Pick<ActualBenchTransport, "getPayees" | "listTransactionsForSync" | "queryTransactionsForSync">;

/** A target transaction the sync engine wants created (create-only, no splits). */
export type SyncTargetTransactionInput = {
  accountId: string;
  date: string;
  amount: MinorUnitAmount;
  /** Existing target payee id; wins over `payeeName` when set. */
  payeeId?: string | null;
  /** Resolve/create a payee by name when no `payeeId` is given. */
  payeeName?: string | null;
  /**
   * The source/bank merchant text (Actual `imported_payee`).
   *
   * Distinct from both `payeeId` and `payeeName`: those decide which payee
   * entity the transaction belongs to, this records what the import source
   * called it. Actual keeps the two apart deliberately, and reconciliation
   * relies on that (RD-072 §2).
   */
  importedPayee?: string | null;
  categoryId?: string | null;
  notes?: string | null;
  cleared?: boolean;
  /**
   * Durable target-side marker (Actual `imported_id`). The sync engine's own
   * mappings remain the source of truth; this is a recovery/dedupe safety net.
   */
  importedId?: string | null;
  /**
   * Split children to create inline under this transaction (RD-057 §6). When
   * present, the transport creates a grouped split whose parent is this row.
   */
  subtransactions?: SyncTargetSplitChild[] | null;
};

/** A resolved split child line for a grouped target split (RD-057 §6). */
export type SyncTargetSplitChild = {
  amount: MinorUnitAmount;
  categoryId?: string | null;
  payeeId?: string | null;
  payeeName?: string | null;
  notes?: string | null;
};

/** One row of a batched write: an id plus only the fields that change. */
export type BatchTransactionUpdate = {
  id: string;
  date?: string;
  amount?: MinorUnitAmount;
  payeeId?: string | null;
  categoryId?: string | null;
  notes?: string | null;
  cleared?: boolean;
  /** Source/bank merchant text (Actual `imported_payee`); omit to leave alone. */
  importedPayee?: string | null;
};

/** Fields of an existing target transaction to overwrite (RD-057 §4). */
export type UpdateTransactionForSyncInput = {
  transactionId: string;
  accountId: string;
  date: string;
  amount: MinorUnitAmount;
  /** Existing target payee id; wins over `payeeName` when set. */
  payeeId?: string | null;
  /** Resolve/create a payee by name when no `payeeId` is given. */
  payeeName?: string | null;
  /** Source/bank merchant text (Actual `imported_payee`); omit to leave alone. */
  importedPayee?: string | null;
  categoryId?: string | null;
  notes?: string | null;
  cleared?: boolean;
  /**
   * Read the row back after writing and return its persisted fields.
   *
   * Defaults to true, which Cross Budget Sync relies on to refresh its mapping
   * fingerprint. A caller that ignores the result should pass false: the
   * read-back is a range query per update, and doing it for a discarded value
   * is the difference between a fast reconciliation and a ten-minute one.
   */
  returnApplied?: boolean;
};

/**
 * The persisted fields of a just-created target transaction, captured while the
 * id is recovered so callers can diff planned-vs-actual (e.g. target rules that
 * ran on create) without a second read.
 */
export type SyncAppliedSnapshot = {
  amount: number;
  date: string;
  cleared: boolean;
  categoryId: string | null;
  payeeId: string | null;
  notes: string | null;
  /**
   * Source/bank merchant text as persisted (Actual `imported_payee`).
   *
   * Optional so existing sync fixtures are unaffected; reconciliation's
   * post-apply verification reads it to confirm provenance actually landed.
   */
  importedPayee?: string | null;
};

export type SyncCreatedTransaction = {
  /** Index into the input array this result corresponds to. */
  requestIndex: number;
  /** Resolved target transaction id, or null if it could not be recovered. */
  transactionId: string | null;
  /** The marker actually written, echoed back for mapping records. */
  importedId: string | null;
  /** The payee id the transport resolved/created for this row (for diffing). */
  resolvedPayeeId?: string | null;
  /** The persisted row's fields, when recovered alongside the id. */
  applied?: SyncAppliedSnapshot | null;
};

export type CreateTransactionsForSyncResult = {
  created: SyncCreatedTransaction[];
};

export type ResolvedSyncPayee = {
  id: string;
  name: string;
  /** True when this call created the payee, false when an existing one matched. */
  created: boolean;
};

/** Minimal target transaction shape for the planner's duplicate heuristic. */
export type SyncTargetLookupTransaction = {
  id: string;
  date: string;
  amount: number;
  payeeName: string | null;
  categoryId: string | null;
  /** A split's line amounts, in order. Absent for a row that is not a split. */
  splitAmounts?: number[];
  /** The other leg, when this row is one side of a linked transfer. */
  transferId?: string | null;
};

/** Lightweight target lookup used for marker-match dedupe before applying. */
export type SyncTargetLookup = {
  payees: Payee[];
  /** Map of existing target `imported_id` -> target transaction id. */
  importedIdIndex: Map<string, string>;
  /**
   * Target transactions in range for the duplicate heuristic. Returned here so
   * a single read + payee load covers both the marker index and dedupe, instead
   * of a second full `listTransactionsForSync` (which reloads payees+categories).
   */
  transactions: SyncTargetLookupTransaction[];
};

export interface ActualBenchTransport {
  readonly mode: ConnectionMode;
  sync(): Promise<void>;
  batchBudgetUpdates<T>(operation: () => Promise<T>): Promise<T>;
  runQuery<T>(body: object): Promise<T>;

  getServerVersion(): Promise<string | null>;

  getAccounts(): Promise<Account[]>;
  /** Account balances are returned in decimal currency units for entity pages. */
  getAccountBalances(): Promise<Map<string, number>>;
  /** Account initialBalance follows Account.initialBalance: decimal currency units. */
  createAccount(input: Omit<Account, "id">): Promise<Account>;
  updateAccount(id: string, patch: Partial<Omit<Account, "id" | "initialBalance">>): Promise<void>;
  deleteAccount(id: string): Promise<void>;
  /**
   * Closes an account and moves its balance to another account (optionally
   * categorized), through Actual's own close. A close without a transfer is
   * `updateAccount({ closed: true })`: Actual's close deletes an account that
   * has no transactions and refuses one with a balance.
   */
  closeAccount(id: string, transfer: import("@/types/entities").AccountCloseTransfer): Promise<void>;

  /**
   * Account groups (Actual 26.9+). Optional like `runBankSync`: a transport or
   * server without them omits the methods or rejects, and the Accounts page
   * hides every group control. `updateAccount({ groupId })` assigns (a group
   * id) or un-assigns (`null`) an account.
   */
  getAccountGroups?(): Promise<AccountGroup[]>;
  createAccountGroup?(input: Pick<AccountGroup, "name">): Promise<AccountGroup>;
  updateAccountGroup?(id: string, patch: Partial<Pick<AccountGroup, "name">>): Promise<void>;
  /** The server leaves the group's accounts in place, ungrouped. */
  deleteAccountGroup?(id: string): Promise<void>;

  getPayees(): Promise<Payee[]>;
  createPayee(input: Pick<Payee, "name">): Promise<Payee>;
  updatePayee(id: string, patch: Partial<Pick<Payee, "name">>): Promise<void>;
  deletePayee(id: string): Promise<void>;
  mergePayees(targetId: string, mergeIds: string[]): Promise<void>;

  getCategoryGroups(): Promise<CategoryGroupsResponse>;
  createCategoryGroup(input: Pick<CategoryGroup, "name" | "isIncome" | "hidden">): Promise<string>;
  updateCategoryGroup(id: string, patch: Partial<Pick<CategoryGroup, "name" | "hidden">>): Promise<void>;
  /** `transferCategoryId` moves the group's transactions to that category, and an expense group's budget amounts too. */
  deleteCategoryGroup(id: string, transferCategoryId?: string | null): Promise<void>;
  createCategory(input: Pick<Category, "name" | "groupId" | "isIncome" | "hidden">): Promise<string>;
  /** `groupId` moves the category to another (expense) group. */
  updateCategory(id: string, patch: Partial<Pick<Category, "name" | "hidden" | "groupId">>): Promise<void>;
  /**
   * `transferCategoryId` moves the category's transactions to that category, and
   * for an expense category its budget amounts too (Actual does not move an
   * income category's budget amounts).
   */
  deleteCategory(id: string, transferCategoryId?: string | null): Promise<void>;

  getTags(): Promise<Tag[]>;
  createTag(input: Pick<Tag, "name"> & Partial<Pick<Tag, "color" | "description">>): Promise<Tag>;
  updateTag(id: string, patch: Partial<Pick<Tag, "name" | "color" | "description">>): Promise<void>;
  deleteTag(id: string): Promise<void>;

  getRules(): Promise<Rule[]>;
  createRule(input: Omit<Rule, "id">): Promise<Rule>;
  updateRule(id: string, patch: Partial<Omit<Rule, "id">>): Promise<void>;
  deleteRule(id: string): Promise<void>;

  getSchedules(): Promise<Schedule[]>;
  createSchedule(input: ScheduleWriteInput): Promise<Schedule>;
  updateSchedule(id: string, input: ScheduleWriteInput): Promise<void>;
  deleteSchedule(id: string): Promise<void>;

  getBudgetMonths(): Promise<string[]>;
  /** Budget month amount fields are integer minor units. */
  getBudgetMonth(month: string): Promise<TransportBudgetMonth>;
  setBudgetAmount(month: string, categoryId: string, amount: MinorUnitAmount): Promise<void>;
  setBudgetCarryover(month: string, categoryId: string, flag: boolean): Promise<void>;
  transferBudget(month: string, input: BudgetTransferInput): Promise<void>;
  holdBudgetForNextMonth(month: string, amount: MinorUnitAmount): Promise<void>;
  resetBudgetHold(month: string): Promise<void>;

  // --- Cross Budget Sync (RD-053 / PR-019) ---------------------------------
  /** Report which Cross Budget Sync operations this transport can perform. */
  getSyncCapabilities(): SyncCapabilityReport;
  /**
   * Ask Actual to pull from the connected banks (RD-080).
   *
   * Bench triggers Actual's own import path and reports the outcome; it does
   * not construct the transactions and does not second-guess Actual's
   * de-duplication. Accounts are synced one at a time, because the all-accounts
   * call cannot say which account failed.
   *
   * Optional: a transport that cannot do this omits it, and the capability
   * report says so, rather than the operation silently doing nothing.
   */
  runBankSync?(input?: { accountId?: string; signal?: AbortSignal }): Promise<BankSyncOutcome>;
  /**
   * Whether this connection can actually run a bank sync right now.
   *
   * The capability report is static per mode and cannot see the loaded Actual
   * build, which is what decides it in Direct mode. Callers use this to avoid
   * offering an action that could only fail.
   */
  canRunBankSync?(): Promise<boolean>;
  /**
   * The whole budget as Actual's own archive (a zip), after a sync (RD-095).
   *
   * Optional, like `runBankSync`: the capability report's `canExportBudget`
   * says whether a transport has it, so a backup never discovers mid-run that
   * it cannot read the budget.
   *
   * `signal` stops an HTTP export in flight (a backup's deadline or cancel).
   * A Direct export runs in-process and finishes once started.
   */
  exportBudget?(options?: { signal?: AbortSignal }): Promise<Uint8Array>;
  /** Writes to the dashboards of Actual's Reports page. Only Direct has it: the HTTP API server has no way to. They are read by a query. */
  dashboards?: import("@/lib/ai/dashboard").DashboardWrites;
  /** Read source transactions with split lines inline and names resolved. */
  listTransactionsForSync(
    input: ListTransactionsForSyncInput
  ): Promise<SyncSourceTransaction[]>;
  /** Share directory loads until the callback completes. The callback must not mutate directories. */
  queryTransactionsForSync?(input: SyncTransactionQuery): Promise<SyncSourceTransaction[]>;
  withTransactionReadSession?<T>(operation: (reader: TransactionReadSession) => Promise<T>): Promise<T>;
  /** Match an existing payee by normalized name, or create it if missing. */
  createOrResolvePayee(input: { name: string }): Promise<ResolvedSyncPayee>;
  /** Create target transactions (create-only; splits are pre-exploded). */
  createTransactionsForSync(
    inputs: SyncTargetTransactionInput[]
  ): Promise<CreateTransactionsForSyncResult>;
  /**
   * Update a previously-synced target transaction (RD-057 §4). Returns the
   * persisted fields after the update so the caller can refresh its mapping
   * fingerprint. Only the fields present in `patch` are changed.
   */
  updateTransactionForSync(
    input: UpdateTransactionForSyncInput
  ): Promise<SyncAppliedSnapshot | null>;
  /**
   * Read a single target transaction's syncable fields, or null if it no longer
   * exists (RD-057 §4/§5). Used to guard against overwriting manual edits and to
   * detect source-deleted mappings.
   */
  readTargetTransactionForSync(
    input: { accountId: string; transactionId: string; date?: string }
  ): Promise<SyncAppliedSnapshot | null>;
  /** Delete a previously-synced target transaction (RD-057 §5). */
  deleteTransactionForSync(input: { transactionId: string }): Promise<void>;
  /**
   * Apply many updates and deletes in one call, when the transport can.
   *
   * Each single-transaction write costs a full re-read of the row plus its own
   * mutation and undo entry, so a few hundred of them is minutes of work for
   * seconds of writing. Optional: a transport without a batch primitive simply
   * omits it and callers fall back to writing one at a time.
   */
  batchWriteTransactionsForSync?(input: {
    updated: BatchTransactionUpdate[];
    deleted: string[];
  }): Promise<void>;
  // --- Assets & Debt restructure and transfer linking (RD-084 P1.6) --------
  //
  // Optional, like `runBankSync`: a transport without them cannot restructure
  // or link, and RD-084 classifies those proposals Blocked. Both shipped
  // transports implement them through the shared `transactionStructure`
  // module, so Direct and HTTP behave identically.
  /** Re-read, refuse on any preflight difference, then `updateTransaction(id, { subtransactions })` (T121/T122). */
  restructureTransactionAsSplit?(input: RestructureSplitInput): Promise<RestructureSplitResult>;
  /** The two-call counterpart link; inserts nothing (T123). */
  linkTransferCounterpart?(input: LinkTransferInput): Promise<LinkTransferResult>;
  /** Finish a half-linked pair with the second call only (T123/T131). */
  completeTransferLink?(input: LinkTransferInput): Promise<LinkTransferResult>;
  /** Read-only half-link detection, including stray counterparts (T131). */
  inspectTransferLink?(input: LinkTransferInput): Promise<HalfLinkState>;
  /** Read-only: does the row hold exactly the expected split? (T124) */
  verifyRestructure?(input: {
    accountId: string;
    transactionId: string;
    date: string;
    expected: ExpectedSplitState;
    transferPayeeByAccount: Record<string, string>;
  }): Promise<{ result: RestructureVerification; children: StructureChild[] }>;
  /** Undo a restructure: delete the children one at a time, then restore the parent (T276). */
  restoreSplit?(input: RestoreSplitInput): Promise<RestoreSplitResult>;
  /** Change an existing split's amounts in place, keeping every id (T314); its undo is the same call with the old amounts. */
  adjustSplitAmounts?(input: AdjustSplitInput): Promise<AdjustSplitResult>;
  /** Read-only: does the split hold the new amounts, still the old ones, or neither? (T314) */
  inspectSplitAmounts?(input: { accountId: string; parentId: string; date: string; before: Array<{ id: string; amount: number }>; after: Array<{ id: string; amount: number }>; counterpart: { accountId: string; id: string; childId: string } | null }): Promise<AdjustVerification>;
  /** Undo a counterpart link: detach the counterpart, then restore the source (T276). */
  unlinkTransfer?(input: UnlinkTransferInput): Promise<UnlinkTransferResult>;
  /** Make an existing payment the loan transfer by its payee (T277). */
  /** Actual's own merge of two transactions of one account and amount; answers with the one that stays. */
  mergeTransactions?(ids: [string, string]): Promise<string>;
  convertToTransfer?(input: ConvertToTransferInput): Promise<ConvertToTransferResult>;
  /** Undo a conversion: the payment's own payee back; Actual deletes its counterpart (T277). */
  revertTransferConversion?(input: RevertTransferInput): Promise<RevertTransferResult>;
  /** Whether reads report `transfer_id`; without it a link cannot be verified and is Blocked (R-07). */
  canVerifyTransferLinks?(input: { accountId: string; sinceDate: string }): Promise<boolean>;
  /** Load target payees + existing sync markers for dedupe/apply checks. */
  getTargetLookupForSync(
    input: ListTransactionsForSyncInput
  ): Promise<SyncTargetLookup>;

  getNotesIndex(): Promise<NotesIndex>;
  getAccountNote(accountId: string): Promise<string>;
  getAllNotes(): Promise<Map<string, string>>;
  getCategoryLikeNote(id: string): Promise<string>;
  setAccountNote(accountId: string, note: string): Promise<void>;
  deleteAccountNote(accountId: string): Promise<void>;
  setCategoryNote(id: string, note: string): Promise<void>;
  deleteCategoryNote(id: string): Promise<void>;
  setBudgetMonthNote(month: string, note: string): Promise<void>;
  deleteBudgetMonthNote(month: string): Promise<void>;
}

export async function syncTransportAfterChanges(
  transport: ActualBenchTransport,
  changed: boolean
): Promise<void> {
  if (changed && transport.mode === "browser-api") await transport.sync();
}

export async function settleTransportWrites<TInput, TResult>(
  transport: ActualBenchTransport,
  inputs: TInput[],
  write: (input: TInput) => Promise<TResult>
): Promise<PromiseSettledResult<TResult>[]> {
  if (transport.mode !== "browser-api") {
    return Promise.allSettled(inputs.map(write));
  }

  const results: PromiseSettledResult<TResult>[] = [];
  for (const input of inputs) {
    try {
      results.push({ status: "fulfilled", value: await write(input) });
    } catch (reason) {
      results.push({ status: "rejected", reason });
    }
  }
  return results;
}

export function unsupportedTransportOperation(
  mode: ConnectionMode,
  operation: string
): Error {
  return new Error(
    mode === "browser-api"
      ? "Direct browser API transport does not support " + operation + " yet."
      : "Transport operation " + operation + " is not supported."
  );
}
