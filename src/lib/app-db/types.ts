import type { ConnectionMode } from "@/store/connection";

export type JsonPrimitive = string | number | boolean | null;
export type JsonObject = { [key: string]: JsonValue };
export type JsonValue = JsonPrimitive | JsonObject | JsonValue[];

export type JsonEnvelope = {
  version: number;
  data: JsonObject;
};

export type SqliteStatement = {
  run(...params: unknown[]): { changes: number; lastInsertRowid: number | bigint };
  get<T = unknown>(...params: unknown[]): T | undefined;
  all<T = unknown>(...params: unknown[]): T[];
};

export type SqliteDatabase = {
  readonly name: string;
  readonly open: boolean;
  prepare(source: string): SqliteStatement;
  exec(source: string): unknown;
  pragma(source: string): unknown;
  transaction<T extends (...args: unknown[]) => unknown>(fn: T): T;
  close(): void;
};

export type AppDbHealth = {
  status: "ready" | "unavailable";
  ready: boolean;
  configuredPath: string;
  defaultPath: string;
  envOverride: boolean;
  writable: boolean;
  runtime: "node" | "vercel";
  durable: boolean;
  schemaVersion: number | null;
  latestSchemaVersion: number;
  createdAt: string | null;
  lastMigratedAt: string | null;
  checkedAt: string;
  error?: string;
};

export type SyncDomain =
  | "transaction_sync"
  | "payee_sync"
  | "category_sync"
  | "master_data_sync"
  | "consolidation_sync";

export type SyncEntityType = "transaction" | "split_line" | "payee" | "category" | "category_group";

export type SyncRunStatus =
  | "draft_preview"
  | "applying"
  | "applied"
  | "partial"
  | "failed"
  | "cancelled"
  /** An automated safe-sync that completed with nothing safe to apply. Distinct
   * from `draft_preview` so history doesn't mislabel a background run "Preview". */
  | "no_changes";

export type SyncRunTrigger =
  | "manual_preview"
  | "manual_apply"
  /**
   * A safe-only automated run (RD-054 / PR-020): the "Run safe sync now" action
   * or the client-side interval timer. Stamped on the run so history can
   * distinguish automated from hand-applied runs. (Client-side only — there is
   * no unattended server daemon; that is RD-058.)
   */
  | "interval_safe_only"
  /**
   * A safe-only run driven by the server-side scheduler with no browser open
   * (RD-058 / PR-024). Same executor as `interval_safe_only`; the distinct
   * trigger lets history/health show it ran unattended.
   */
  | "scheduled_unattended";

/**
 * Per-flow automation policy (RD-054 / PR-020). Gates how much of a run is
 * applied without a human:
 * - `manual_preview_required`: preview only; the human selects and applies (RD-053 default).
 * - `auto_sync_on_interval`: a client-side interval re-runs safe sync while the app is
 *   open and the connection is unlocked (Tier 1; not a server daemon — see PR-020).
 *
 * Uncertain items are never auto-applied under any policy; they go to the review queue.
 */
export type SyncReviewPolicy =
  | "manual_preview_required"
  | "auto_sync_on_interval"
  /**
   * Safe-only sync on a server-side schedule with no browser open (RD-058 /
   * PR-024). HTTP-API flows only; requires an enrolled vault credential. Same
   * safe-only application as `auto_sync_on_interval`.
   */
  | "auto_sync_unattended";

/**
 * Primary, mutually-exclusive lifecycle/dedupe state persisted for each run
 * item. Non-exclusive annotations (missing payee/category, "rules may modify",
 * split fallback key, etc.) are carried as flags in the run item's warnings
 * envelope rather than crammed into this enum — see `SyncPlanFlag`.
 */
export type SyncItemClassification =
  | "new"
  | "already_synced"
  | "target_marker_match"
  /**
   * Marker-less analogue of target_marker_match for master-data entities
   * (RD-055): no DB mapping, but a target entity matches by normalized name, so
   * apply records a mapping to it instead of creating a duplicate.
   */
  | "target_name_match"
  | "source_changed_since_sync"
  | "exact_duplicate"
  | "strong_duplicate"
  | "weak_duplicate"
  | "source_missing"
  /** Mapped, but the target transaction no longer exists; waits for a decision. */
  | "target_missing"
  | "blocked"
  | "warning";

export type SyncDuplicateConfidence = "none" | "exact" | "strong" | "weak";

export type SyncApplyState = "pending" | "applied" | "failed" | "skipped";

export type SyncMappingStatus = "active" | "source_missing" | "target_missing" | "disabled";

export type SyncCapabilitySet = {
  listBudgets: boolean;
  listAccounts: boolean;
  listTransactions: boolean;
  readSplitLines: boolean;
  createPayee: boolean;
  createTransaction: boolean;
  /**
   * Can create a NEW target transaction that carries a durable imported/sync
   * marker (Actual `imported_id`). This is not the ability to mutate an
   * existing transaction — that would be `updateTransaction`.
   */
  createTransactionWithImportedId: boolean;
  /** Can create a target transaction whose notes carry the visible sync marker. */
  createTransactionWithNotesMarker: boolean;
  /** Can explode source split lines into separate normal target transactions. */
  createSplitLinesAsSeparateTransactions: boolean;
  /** Can create a grouped split target (parent + child lines) in one write. */
  createTargetSplitTransaction: boolean;
  /**
   * Whether source and target budgets can be held open simultaneously in
   * isolated runtimes (Pattern B). When false, cross-budget sync must switch
   * budgets sequentially through a single runtime (Pattern A).
   */
  supportsMultiRuntimeBudgetAccess: boolean;
  updateTransaction: boolean;
  deleteTransaction: boolean;
  /**
   * Can ask Actual to pull from the connected banks (RD-080).
   *
   * True for both transports, with a difference the UI must respect: Direct
   * awaits the import and can report what arrived, while the HTTP endpoint
   * answers "started" and Bench does not claim to know.
   */
  runBankSync: boolean;
  /** Can hand over the whole budget as Actual's archive (`transport.exportBudget()`). */
  canExportBudget: boolean;
};

export type SyncCapabilityReport = {
  mode: "http-api" | "browser-api";
  supported: boolean;
  reason: string | null;
  capabilities: SyncCapabilitySet;
};

export type SyncConnectionReference = {
  mode: "http-api" | "browser-api";
  fingerprint: string;
  label?: string;
  budgetSyncId?: string;
  budgetName?: string;
  accountId?: string;
  accountName?: string;
};

export type SyncFlow = {
  id: string;
  name: string;
  enabled: boolean;
  flowType: SyncDomain;
  description: string | null;
  createdAt: string;
  updatedAt: string;
  sourceRef: JsonEnvelope;
  targetRef: JsonEnvelope;
  filter: JsonEnvelope;
  transform: JsonEnvelope;
  options: JsonEnvelope;
};

export type SyncFlowRun = {
  id: string;
  flowId: string | null;
  status: string;
  startedAt: string;
  finishedAt: string | null;
  summary: JsonEnvelope;
  error: JsonEnvelope | null;
  createdByTrigger: SyncRunTrigger;
  sourceSnapshotSummary: JsonEnvelope | null;
  targetSnapshotSummary: JsonEnvelope | null;
  counts: JsonEnvelope | null;
};

export type SyncFlowRunItem = {
  id: string;
  runId: string;
  flowId: string | null;
  /** Stable render order within a run (planner output order); null on legacy rows. */
  sequence: number | null;
  sourceItemRef: JsonEnvelope;
  targetItemRef: JsonEnvelope | null;
  status: string;
  message: string | null;
  sourceEntityType: SyncEntityType | null;
  sourceItemKey: string | null;
  sourceTransactionId: string | null;
  sourceSplitId: string | null;
  sourceFingerprint: string | null;
  plannedAction: string | null;
  plannedTargetPayload: JsonEnvelope | null;
  classification: SyncItemClassification | null;
  duplicateConfidence: SyncDuplicateConfidence | null;
  warnings: JsonEnvelope | null;
  errors: JsonEnvelope | null;
  selectedForApply: boolean;
  applyState: SyncApplyState | null;
  createdTargetTransactionId: string | null;
  createdTargetMarker: string | null;
  createdAt: string;
  updatedAt: string | null;
};

export type SyncMapping = {
  id: string;
  flowId: string;
  sourceConnectionFingerprint: string;
  sourceBudgetId: string;
  sourceAccountId: string | null;
  sourceEntityType: SyncEntityType;
  sourceTransactionId: string | null;
  sourceSplitId: string | null;
  sourceItemKey: string;
  sourceFingerprint: string;
  targetConnectionFingerprint: string;
  targetBudgetId: string;
  targetAccountId: string | null;
  targetEntityType: SyncEntityType;
  targetTransactionId: string | null;
  targetItemKey: string | null;
  targetFingerprint: string | null;
  targetMarker: string | null;
  /**
   * The target is a transfer whose other leg this sync created (Actual adds it for
   * a transfer payee). Deleting it removes both legs, which only then is the sync's to do.
   */
  ownsTransferLeg?: boolean;
  createdRunId: string | null;
  status: SyncMappingStatus;
  lastSeenAt: string | null;
  lastAppliedAt: string | null;
  createdAt: string;
  updatedAt: string;
};

export type SyncMappingInput = Omit<SyncMapping, "id" | "createdAt" | "updatedAt" | "status" | "lastSeenAt" | "lastAppliedAt"> & {
  id?: string;
  status?: SyncMappingStatus;
  lastSeenAt?: string | null;
  lastAppliedAt?: string | null;
};

export type SyncMappingPatch = Partial<
  Pick<
    SyncMapping,
    | "sourceFingerprint"
    | "targetTransactionId"
    | "targetItemKey"
    | "targetFingerprint"
    | "targetMarker"
    | "ownsTransferLeg"
    | "createdRunId"
    | "status"
    | "lastSeenAt"
    | "lastAppliedAt"
  >
>;

// ─── Credential vault (RD-058 / PR-024a) ────────────────────────────────────

/** The plaintext secret sealed in the vault for an unattended-sync connection. */
/**
 * An enrolled connection's secrets, flattened. Exactly one of `apiKey` (HTTP
 * API) or `serverPassword` (Direct) is set, matching the enrolment's `mode`.
 */
export type SyncCredentialSecret = {
  apiKey?: string;
  serverPassword?: string;
  encryptionPassword?: string;
};

/** Non-secret credential metadata - safe to return to the client. */
export type SyncCredentialMeta = {
  connectionFingerprint: string;
  mode: string;
  baseUrl: string;
  budgetSyncId: string;
  label: string;
  createdAt: string;
  updatedAt: string;
};

/** Full credential (metadata + decrypted secret) - server-only, never sent to the client. */
export type SyncCredential = SyncCredentialMeta & { secret: SyncCredentialSecret };

export type SyncCredentialInput = {
  connectionFingerprint: string;
  mode: string;
  baseUrl: string;
  budgetSyncId: string;
  label?: string;
  secret: SyncCredentialSecret;
};

// ── Server-scoped remembered credentials (RD-063 / PR-028a) ──────────────────

/** The sealed secret for a server: an API key (HTTP) or server password (Direct). */
export type ServerCredentialSecret = {
  apiKey?: string;
  serverPassword?: string;
};

/** Non-secret server-credential metadata - safe to return to the client. */
export type ServerCredentialMeta = {
  serverFingerprint: string;
  mode: ConnectionMode;
  baseUrl: string;
  label: string;
  createdAt: string;
  updatedAt: string;
};

/** Full server credential (metadata + decrypted secret) - server-only. */
export type ServerCredential = ServerCredentialMeta & { secret: ServerCredentialSecret };

export type ServerCredentialInput = {
  mode: ConnectionMode;
  baseUrl: string;
  label?: string;
  secret: ServerCredentialSecret;
  /**
   * The budget this sign-in was used for. A Direct Actual API key opens that one budget only, so it is kept
   * for that budget and never replaces the sign-in other budgets on the server use.
   */
  budgetSyncId?: string;
};

/** A remembered per-budget encryption password (opt-in), keyed under its server. */
export type BudgetEncryptionCredentialInput = {
  serverFingerprint: string;
  budgetSyncId: string;
  label?: string;
  encryptionPassword: string;
};

/** Non-secret record of a budget opened on a remembered server (one-click reconnect). */
export type RememberedBudget = {
  serverFingerprint: string;
  budgetSyncId: string;
  name: string;
  createdAt: string;
  lastOpenedAt: string;
};

export type RememberedBudgetInput = {
  serverFingerprint: string;
  budgetSyncId: string;
  name?: string;
};

// ── Saved ActualQL queries (RD-064 / PR-029) ─────────────────────────────────
// Global (not budget-scoped). `isFavorite` is stored as an integer column and
// normalized to boolean by the repository. Shape is structurally compatible
// with the query feature's client-side `SavedQuery` type.
/**
 * A "these are not duplicates" decision, or a rejected learned affix
 * (RD-078 §14 / PR-041d).
 *
 * Suppression is a property of the *relationship*, not of a payee: marking
 * `EMIRATES` and `EMIRATES NBD` as unrelated must not hide either of them from
 * a different, well-evidenced cluster.
 */
export type PayeeCleanupSuppressionRecord = {
  id: string;
  budgetSyncId: string;
  kind: "not-duplicates" | "rejected-affix" | "rule-not-needed";
  /** Precise, but gone once the payees are merged or deleted. */
  payeeIds: string[];
  /** Outlives the ids; for an affix, the affix tokens. */
  normalizedNames: string[];
  /** Which detector or reducer produced the rejected proposal, when known. */
  detectorIds: string[];
  note?: string;
  createdAt: string;
};

/**
 * A "not a problem" decision about a Rule Diagnostics finding (F-103 / PR-049).
 *
 * Two identity keys, matched on either, because neither survives alone. Rule
 * ids die the moment rules are merged — which mints a new id and deletes the
 * originals, and is this page's own primary fix — while a content signature
 * survives that and survives a save reassigning a staged rule's id. A
 * signature, in turn, changes whenever the rule is edited at all, which an id
 * rides out.
 */
export type RuleDiagnosticsDismissalRecord = {
  id: string;
  budgetSyncId: string;
  /** The finding code the decision was made about. */
  code: string;
  /** Precise, but gone once the rules are merged or deleted. */
  ruleIds: string[];
  /** `ruleSignature()` per participant at the time of the decision. */
  signatures: string[];
  /**
   * The evidence the decision was about, for codes where the evidence is the
   * point — the matched value, the missing entity, the derived stem. Absent for
   * codes describing a rule's structural state.
   */
  discriminator?: string;
  note?: string;
  createdAt: string;
};

export type SavedQueryRecord = {
  id: string;
  name: string;
  /** Raw ActualQL JSON string as the user wrote it. */
  query: string;
  isFavorite: boolean;
  createdAt: string;
  updatedAt: string;
};

// ── Automation engine (RD-079 / PR-043a) ─────────────────────────────────────

/**
 * Where an automation actually executes.
 *
 * `server` is unattended: the in-process scheduler runs it with an enrolled
 * vault credential whether or not anyone has Bench open. `browser` runs only
 * while Bench is open, which is a convenience, not automation — the UI has to
 * say so rather than implying a Direct-mode connection can run unattended.
 */
export type AutomationExecutionMode = "browser" | "server";

export type AutomationScheduleKind = "interval" | "cron";

export type AutomationRunStatus =
  | "running"
  | "succeeded"
  /** Completed, but part of the work failed (e.g. one account of several). */
  | "partial"
  | "failed"
  | "cancelled"
  /** Ran, nothing to do. Distinct from `succeeded` so history is honest. */
  | "no_changes"
  /**
   * Stopped - by its deadline, a cancel that had to be forced, or its worker
   * dying - after it may already have changed something (RD-095). Not a
   * failure: retrying could repeat a write. Never retried by backoff, never
   * counted toward auto-pause; someone should check before relying on it.
   */
  | "indeterminate";

export type AutomationRunTrigger = "schedule" | "manual" | "retry";

/**
 * Engine-derived, cross-type summary of a run — the only thing list views may
 * read. Anything richer belongs in the type-owned `result` payload, rendered by
 * the job type itself.
 */
export type AutomationRunRollup = {
  outcome: "ok" | "partial" | "failed" | "no_changes";
  /** Units of work the type processed (accounts, items, files); type-defined. */
  itemCount: number;
  /** One plain-language line for the run list. Never contains secrets. */
  message?: string;
  /**
   * Whether a **partial** run should count against the failure streak that
   * eventually auto-pauses the automation.
   *
   * This is the job type's call, not the engine's, because the same word means
   * different things: for Cross Budget Sync a partial apply means writes failed
   * and RD-058 rightly counted it as a failure; for a bank sync one unreachable
   * account out of twelve is a normal Tuesday, and pausing the whole automation
   * over it would be wrong. Defaults to false — reported honestly as partial,
   * but not held against the automation's health.
   */
  countsAsFailure?: boolean;
};

export type AutomationFailurePolicy = {
  /**
   * How long to wait after a failure before the schedule may fire again. The
   * delay doubles with each consecutive failure up to `backoffCeilingMinutes`,
   * so a broken automation stops hammering a provider it cannot reach.
   *
   * There is deliberately no `maxAttempts`: the engine does not retry *within*
   * one occurrence. A failed run ends, and the next scheduled occurrence — once
   * the backoff has elapsed — is the retry. Anything else would need a
   * mid-occurrence retry loop that does not exist, and a policy field that
   * describes behaviour the code does not have is worse than no field.
   */
  backoffMinutes: number;
  backoffCeilingMinutes: number;
  /** Consecutive failed runs before the automation auto-pauses. */
  pauseAfterConsecutiveFailures: number;
};

export type AutomationDefinition = {
  id: string;
  type: string;
  name: string;
  enabled: boolean;
  executionMode: AutomationExecutionMode;
  scheduleKind: AutomationScheduleKind;
  intervalMinutes: number | null;
  cronExpression: string | null;
  /** IANA timezone name. */
  timezone: string;
  targetRef: JsonEnvelope;
  /** Vault reference (RD-063 server fingerprint) — never a secret. */
  credentialRef: string | null;
  config: JsonEnvelope;
  failurePolicy: AutomationFailurePolicy;
  consecutiveFailures: number;
  autoPausedAt: string | null;
  autoPauseReason: string | null;
  lastRunAt: string | null;
  lastSuccessAt: string | null;
  nextRunAt: string | null;
  /** Set while a run holds the execution claim; null when free. */
  runningSince: string | null;
  createdAt: string;
  updatedAt: string;
};

export type AutomationRun = {
  id: string;
  automationId: string | null;
  type: string;
  status: AutomationRunStatus;
  startedAt: string;
  finishedAt: string | null;
  trigger: AutomationRunTrigger;
  attempt: number;
  executionMode: AutomationExecutionMode;
  /** Type-owned payload. The engine stores and returns it without inspecting it. */
  result: JsonEnvelope | null;
  rollup: AutomationRunRollup | null;
  error: JsonEnvelope | null;
  /** What the run was started for (an event id, say); `null` for ordinary runs. */
  input: JsonEnvelope | null;
};

// ── Assets & Debt configuration (RD-084 P1.3, v38) ───────────────────────────
//
// Relational enum columns are text with no CHECK (AGENTS.md). A value this build
// does not know is read as `{ unknown: raw }`, never cast: the record it sits on
// is Blocked ("configured by a newer version of Actual Bench") rather than
// misread. Decimal quantities are exact strings; amounts are integer minor units.

/** A stored enum value: known to this build, or kept raw so the record can be Blocked. */
export type StoredEnum<T extends string> = T | { unknown: string };

export function readStoredEnum<T extends string>(values: readonly T[], raw: string): StoredEnum<T> {
  return (values as readonly string[]).includes(raw) ? (raw as T) : { unknown: raw };
}

export function isKnownEnum<T extends string>(value: StoredEnum<T>): value is T {
  return typeof value === "string";
}

/** FR-020 user-facing type. `heloc` is shown as "HELOC / revolving credit". */
export const DEBT_TYPES = ["mortgage", "personal-loan", "car-loan", "student-loan", "heloc", "loan-receivable", "other"] as const;
export type DebtType = (typeof DEBT_TYPES)[number];
export const BEHAVIOR_CLASSES = ["term-loan", "revolving-credit", "receivable-loan"] as const;
export type BehaviorClass = (typeof BEHAVIOR_CLASSES)[number];
export const LENDER_PATTERNS = ["embedded-interest", "separate-interest"] as const;
export type LenderPattern = (typeof LENDER_PATTERNS)[number];
export const EXECUTION_STRATEGIES = ["actual-formula-rule", "bench-periodic", "bench-daily"] as const;
export type ExecutionStrategyId = (typeof EXECUTION_STRATEGIES)[number];
export const SIGN_CONVENTIONS = ["negative-is-debt", "positive-is-debt"] as const;
export type SignConvention = (typeof SIGN_CONVENTIONS)[number];
export const DEBT_STATUSES = ["draft", "active", "archived"] as const;
export type DebtStatus = (typeof DEBT_STATUSES)[number];
/** When a tracked loan's projection assumes a Missing installment is paid. */
export const OVERDUE_CATCH_UPS = ["next-installment", "right-away"] as const;
export type OverdueCatchUp = (typeof OVERDUE_CATCH_UPS)[number];
export const MODEL_REVISION_SUBJECT_KINDS = ["debt", "asset", "balance-link"] as const;
export type ModelRevisionSubjectKind = (typeof MODEL_REVISION_SUBJECT_KINDS)[number];
export const DEBT_ASSUMPTION_KINDS = ["extra-repayment", "draw", "fee", "payment-change", "offset-balance", "offset-deposit", "offset-withdrawal"] as const;
export type DebtAssumptionKind = (typeof DEBT_ASSUMPTION_KINDS)[number];
export const OFFSET_ASSUMPTION_KINDS: readonly DebtAssumptionKind[] = ["offset-balance", "offset-deposit", "offset-withdrawal"];
export const OFFSET_BALANCE_BASES = ["cleared", "total"] as const;
export type OffsetBalanceBasis = (typeof OFFSET_BALANCE_BASES)[number];
export const PAYMENT_CAP_KINDS = ["absolute", "previous-payment-factor"] as const;
export type PaymentCapKind = (typeof PAYMENT_CAP_KINDS)[number];
/** Per-rate payment recalculation overrides (G1): contract-level policies are not per-rate. */
export const PER_RATE_RECAST_POLICIES = ["never", "on-rate-change", "lender-provided"] as const;
export type PerRateRecastPolicy = (typeof PER_RATE_RECAST_POLICIES)[number];
export const FEE_TREATMENT_VALUES = ["cash-paid", "capitalized"] as const;
export type FeeTreatmentValue = (typeof FEE_TREATMENT_VALUES)[number];

export type DebtRecord = {
  id: string;
  budgetSyncId: string;
  name: string;
  debtType: StoredEnum<DebtType>;
  behaviorClass: StoredEnum<BehaviorClass>;
  currency: string;
  currencyMinorDigits: number;
  liabilityAccountId: string | null;
  paymentAccountId: string | null;
  signConvention: StoredEnum<SignConvention>;
  lenderPattern: StoredEnum<LenderPattern> | null;
  executionStrategy: StoredEnum<ExecutionStrategyId>;
  driftToleranceMinor: number;
  lenderChargeGraceDays: number;
  onboardingDate: string | null;
  loanPaymentCategoryId: string | null;
  drawCategoryId: string | null;
  expectedObservationIntervalDays: number | null;
  /** The first tracked installment's due date; null while the loan is not tracked in Actual. */
  trackingStartDueDate: string | null;
  /** A lender statement used as the opening position instead of the calculation. */
  openingObservationId: string | null;
  /** Text added to the Notes of a split's principal and interest lines (after the payment's own Notes). */
  principalNoteSuffix: string;
  interestNoteSuffix: string;
  /** Days after a due date before an installment without a payment counts as missing. */
  missingGraceDays: number;
  /** When the projection assumes a Missing installment is paid: with the next installment, or right away. */
  overdueCatchUp: OverdueCatchUp;
  autoApplyEnabled: boolean;
  driftAcceptedRevision: number | null;
  driftAcceptedFingerprint: string | null;
  currentRevision: number;
  /** Raw `rd084.debt-config` JSON; the service parses it (an unsupported version Blocks only this debt). */
  currentConfigJson: string;
  status: StoredEnum<DebtStatus>;
  createdAt: string;
  updatedAt: string;
  archivedAt: string | null;
  /** Relational enum columns holding a value this build does not know. Non-empty means Blocked. */
  unknownValues: string[];
};

export type DebtPaymentCap =
  | { kind: "absolute"; amountMinor: number }
  | { kind: "previous-payment-factor"; factor: string }
  | { kind: { unknown: string } };

export type DebtRatePeriodRecord = {
  id: string;
  debtId: string;
  announcedAt: string | null;
  accrualEffectiveFrom: string;
  annualRateDecimal: string;
  paymentRecalcPolicy: StoredEnum<PerRateRecastPolicy> | null;
  paymentEffectiveFrom: string | null;
  rateCapDecimal: string | null;
  rateFloorDecimal: string | null;
  paymentCap: DebtPaymentCap | null;
  source: string | null;
  note: string | null;
  createdAt: string;
  updatedAt: string;
};

export type DebtOffsetLinkRecord = {
  id: string;
  debtId: string;
  actualAccountId: string;
  effectiveFrom: string;
  effectiveTo: string | null;
  offsetPercentageBps: number;
  balanceBasis: StoredEnum<OffsetBalanceBasis>;
  capMinor: number | null;
  /** Added in schema v40; absent in historical revision JSON means false. */
  fundScheduledRepayments?: boolean;
  /** Added in schema v41; absent in historical revision JSON means immediate funding. */
  fundScheduledRepaymentsFrom?: string | null;
  /** Added in schema v43; absent in historical revision JSON means false. */
  useActualBalance?: boolean;
  createdAt: string;
  updatedAt: string;
};

export type DebtAssumptionRecurrence = { frequency: string; until: string };

export type DebtAssumptionRecord = {
  id: string;
  debtId: string;
  assumptionKind: StoredEnum<DebtAssumptionKind>;
  effectiveFrom: string;
  /** Null when absent; `{ unknown }` when the stored envelope has a version this build cannot read. */
  recurrence: DebtAssumptionRecurrence | { unknown: string } | null;
  amountMinor: number | null;
  feeTreatment: StoredEnum<FeeTreatmentValue> | null;
  offsetAccountId: string | null;
  note: string | null;
  /** False for a what-if the user switched off: kept, but left out of the projection. */
  enabled: boolean;
  createdAt: string;
  updatedAt: string;
};

export type ModelRevisionRecord = {
  subjectKind: StoredEnum<ModelRevisionSubjectKind>;
  subjectId: string;
  revision: number;
  configFormat: string;
  configVersion: number;
  /** The canonical snapshot exactly as stored and hashed. Parsed by its owner, never assumed to be v1. */
  configJson: string;
  configHash: string;
  changeSummary: string;
  createdAt: string;
};

// ── Assets & Debt matching (RD-084 P1.4, v42) ───────────────────────────────

export const DEBT_MATCH_PURPOSES = ["repayment", "interest-charge", "lender-repayment-row"] as const;
export type DebtMatchPurpose = (typeof DEBT_MATCH_PURPOSES)[number];
export const DEBT_TRANSACTION_LINK_ROLES = [
  "repayment",
  /** The user's choice of the payment for a due date (owner decision 2026-10-07); not a claim. */
  "repayment-choice",
  /** The user said a payment into the loan is not an extra payment (it is not counted automatically). */
  "not-extra",
  "lender-repayment-row",
  "lender-interest-charge",
  "extra-repayment",
  "draw",
  "fee",
  "evidence-only",
] as const;
export type DebtTransactionLinkRole = (typeof DEBT_TRANSACTION_LINK_ROLES)[number];
export const DEBT_TRANSACTION_LINK_SOURCES = ["match-rule", "user", "posting"] as const;
export type DebtTransactionLinkSource = (typeof DEBT_TRANSACTION_LINK_SOURCES)[number];

export type DebtMatchRuleRecord = {
  id: string;
  debtId: string;
  purpose: StoredEnum<DebtMatchPurpose>;
  ruleFormatVersion: number;
  conditionsJson: string;
  actionsJson: string;
  enabled: boolean;
  lastBacktestJson: string | null;
  lastBacktestAt: string | null;
  createdAt: string;
  updatedAt: string;
};

export type DebtTransactionLinkRecord = {
  id: string;
  debtId: string;
  budgetSyncId: string;
  actualTransactionId: string;
  actualParentId: string | null;
  role: StoredEnum<DebtTransactionLinkRole>;
  periodKey: string;
  linkSource: StoredEnum<DebtTransactionLinkSource>;
  linkedAt: string;
  /** v44: the posting that created this link, when `linkSource` is `posting`. */
  postingId: string | null;
};

// ── Assets & Debt postings (RD-084 P1.6, v44) ───────────────────────────────

/** v44 registers `debt`; v45 (Phase 3) registers `asset`. `balance-link` is deferred. */
export const POSTING_SUBJECT_KINDS = ["debt"] as const;
export type PostingSubjectKind = (typeof POSTING_SUBJECT_KINDS)[number];

/** Phase 1 posting kinds, including P1.9's (owner decision D8: P1.9 has no migration). */
export const POSTING_KINDS = [
  "repayment-split",
  "repayment-link",
  "interest-charge",
  "interest-link",
  "opening-adjustment",
  "reconciliation-adjustment",
  "fee-charge",
  "reversal",
  "receivable-split",
  "revolving-interest",
  "anchor-only",
] as const;
export type PostingKind = (typeof POSTING_KINDS)[number];

/** Persisted vocabulary, unchanged by the scope revision (owner clarification 3). */
export const POSTING_CLASSIFICATIONS = ["safe", "review", "blocked"] as const;
export type PostingClassification = (typeof POSTING_CLASSIFICATIONS)[number];

export const POSTING_STATUSES = [
  "proposed",
  "approved",
  "applying",
  "applied",
  "failed",
  "indeterminate",
  "declined",
  "superseded",
  "reversed",
] as const;
export type PostingStatus = (typeof POSTING_STATUSES)[number];

export type PostingReason = { code: string; text: string };

export type FinancialPostingRecord = {
  id: string;
  budgetSyncId: string;
  subjectKind: StoredEnum<PostingSubjectKind>;
  subjectId: string;
  postingKind: StoredEnum<PostingKind>;
  periodKey: string;
  generation: number;
  configRevision: number;
  inputFormatVersion: number;
  /** Canonical JSON exactly as hashed; parsed by the snapshot module. */
  inputSnapshotJson: string;
  inputHash: string;
  engineVersions: Record<string, string>;
  outputSnapshotJson: string;
  classification: StoredEnum<PostingClassification>;
  reasons: PostingReason[];
  idempotencyMarker: string | null;
  status: StoredEnum<PostingStatus>;
  decidedAt: string | null;
  appliedAt: string | null;
  actualIds: string[] | null;
  reversalOf: string | null;
  error: Record<string, unknown> | null;
  createdAt: string;
  updatedAt: string;
};

/** A Bench-owned account class for one Actual account or account group (scoped to one budget). */
export type AccountClassRecord = {
  budgetSyncId: string;
  /** "refinement": a narrower class kept from a pre-schema-68 Financial Reporting choice (read-only; see `AccountClassMaps.refinements`). */
  scope: "account" | "group" | "refinement";
  /** Actual account id, or the account group id when scope is "group". */
  accountId: string;
  accountClass: import("@/lib/account-class").AccountClass;
  updatedAt: string;
};

/** A saved cash buffer scenario for one budget: Bench-owned, never written to Actual. */
export type CashBufferScenarioRecord = {
  budgetSyncId: string;
  id: string;
  name: string;
  adjustments: import("@/lib/financial-insights/bufferScenario").BufferAdjustments;
  /** What it came to when it was last saved. */
  result: import("@/lib/financial-insights/bufferScenario").ScenarioResult | null;
  createdAt: string;
  updatedAt: string;
};

/** A Bench-owned yes/no choice about one Actual account or account group (scoped to one budget). A record means the flag is on. */
export type AccountFlagRecord = {
  budgetSyncId: string;
  scope: "account" | "group";
  /** Actual account id, or the account group id when scope is "group". */
  targetId: string;
  flag: import("@/lib/account-class/flags").AccountFlag;
  updatedAt: string;
};

