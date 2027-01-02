import type { SqliteDatabase } from "./types";
import type { ConnectionMode } from "@/store/connection";
import { serverFingerprint } from "@/lib/sync/connectionRef";
import {
  APP_META_TABLE_SQL,
  ASSET_REGISTRY_SQL,
  ASSETS_DEBT_V38_INDEX_SQL,
  ASSETS_DEBT_V38_TRIGGER_SQL,
  ASSETS_DEBT_V42_INDEX_SQL,
  ASSETS_DEBT_V43_INDEX_SQL,
  DEBT_ANCHOR_TABLE_SQL,
  DEBT_OBSERVATION_TABLE_SQL,
  DEBT_MATCH_RULE_TABLE_SQL,
  DEBT_TRANSACTION_LINK_TABLE_SQL,
  DEBT_FUTURE_ASSUMPTION_TABLE_SQL,
  DEBT_OFFSET_LINK_TABLE_SQL,
  DEBT_RATE_PERIOD_TABLE_SQL,
  DEBT_TABLE_SQL,
  MODEL_REVISION_TABLE_SQL,
  BACKUP_ARTIFACT_LOCATION_TABLE_SQL,
  BACKUP_ARTIFACT_TABLE_SQL,
  BACKUP_CREDENTIAL_TABLE_SQL,
  BACKUP_DESTINATION_TABLE_SQL,
  BACKUP_INDEX_SQL,
  BACKUP_POLICY_TABLE_SQL,
  AUTOMATION_DEFINITION_TABLE_SQL,
  AUTOMATION_INDEX_SQL,
  AUTOMATION_RUN_TABLE_SQL,
  BUDGET_ENCRYPTION_CREDENTIAL_TABLE_SQL,
  CONNECTION_CREDENTIAL_TABLE_SQL,
  RECONCILIATION_INDEX_SQL,
  RECONCILIATION_ITEM_TABLE_SQL,
  RECONCILIATION_PROFILE_TABLE_SQL,
  RECONCILIATION_SESSION_TABLE_SQL,
  RECONCILIATION_STATEMENT_ROW_TABLE_SQL,
  REMEMBERED_BUDGET_TABLE_SQL,
  PAYEE_CLEANUP_SUPPRESSION_INDEX_SQL,
  PAYEE_CLEANUP_SUPPRESSION_TABLE_SQL,
  PDF_DETECTION_ACCOUNT_BANK_TABLE_SQL,
  PDF_DETECTION_ACCOUNT_PROFILE_TABLE_SQL,
  PDF_DETECTION_BANK_TABLE_SQL,
  PDF_DETECTION_PROFILE_INDEX_SQL,
  PDF_DETECTION_PROFILE_TABLE_SQL,
  PDF_STATEMENT_LAYOUT_ACCOUNT_TABLE_SQL,
  PDF_STATEMENT_LAYOUT_INDEX_SQL,
  PDF_STATEMENT_LAYOUT_TABLE_SQL,
  RULE_DIAGNOSTICS_DISMISSAL_INDEX_SQL,
  RULE_DIAGNOSTICS_DISMISSAL_TABLE_SQL,
  SAVED_QUERY_TABLE_SQL,
  SERVER_CREDENTIAL_TABLE_SQL,
  FX_INDEX_SQL,
  FX_RATES_TABLE_SQL,
  FX_RATE_IMPORT_BATCH_TABLE_SQL,
  SYNC_CREDENTIAL_TABLE_SQL,
  SYNC_FLOW_INDEX_SQL,
  SYNC_FLOW_LEG_TABLE_SQL,
  SYNC_FLOW_RUN_ITEM_TABLE_SQL,
  SYNC_FLOW_RUN_TABLE_SQL,
  SYNC_FLOW_TABLE_SQL,
  SYNC_MAPPING_TABLE_SQL,
  SYNC_PLATFORM_V2_INDEX_SQL,
  SYNC_PLATFORM_V3_INDEX_SQL,
  TRANSACTION_FX_TABLE_SQL,
  FINANCIAL_POSTING_TABLE_SQL,
  ASSETS_DEBT_V44_INDEX_SQL,
  ASSETS_DEBT_V44_TRIGGER_SQL,
  ACCOUNT_CLASS_TABLE_SQL,
  ACCOUNT_FLAGS_TABLE_SQL,
  ACCOUNT_REPORTING_TABLE_SQL,
  CASH_BUFFER_SCENARIOS_TABLE_SQL,
  CASH_BUFFER_SETTINGS_TABLE_SQL,
  AI_STATEMENTS,
  AI_CHANGE_STATEMENTS,
  AI_MEMORY_STATEMENTS,
  AI_SKILL_STATEMENTS,
  AI_USAGE_AND_PIN_STATEMENTS,
  TRANSACTION_WORKSPACE_STATEMENTS,
  MCP_CALL_STATEMENTS,
  MCP_SIGN_IN_STATEMENTS,
  PERIOD_CLOSE_STATEMENTS,
  PERIOD_CLOSE_CHOICE_STATEMENTS,
  PERIOD_CLOSE_REVIEW_STATEMENTS,
  PERIOD_CLOSE_ACCEPT_STATEMENTS,
  MCP_CLIENT_STATEMENTS,
  CASHFLOW_PLANS_TABLE_SQL,
  RECONCILIATION_TRANSFORMS_TABLE_SQL,
  CREDIT_CARD_INDEX_SQL,
  CREDIT_CARD_TABLES_SQL,
  CREDIT_CARD_TRIGGER_SQL,
  CREDIT_CARD_LIMIT_CHANGES_SQL,
} from "./schema";
import { KDF_VERSION_META_KEY, SALT_META_KEY, VERIFIER_META_KEY } from "./vaultMetaKeys";
import { AppDbUnavailableError } from "./errors";

export const LATEST_SCHEMA_VERSION = 91;

type Migration = {
  version: number;
  statements?: readonly string[];
  apply?: (db: SqliteDatabase) => void;
};

export type AppDbMigrationMeta = {
  schemaVersion: number;
  createdAt: string | null;
  lastMigratedAt: string | null;
};

function columnExists(db: SqliteDatabase, tableName: string, columnName: string): boolean {
  const rows = db.pragma(`table_info(${tableName})`) as Array<{ name: string }>;
  return rows.some((row) => row.name === columnName);
}

function addColumnIfMissing(
  db: SqliteDatabase,
  tableName: string,
  columnName: string,
  definition: string
): void {
  if (!columnExists(db, tableName, columnName)) {
    db.exec(`ALTER TABLE ${tableName} ADD COLUMN ${columnName} ${definition}`);
  }
}

function applySyncPlatformV2(db: SqliteDatabase): void {
  addColumnIfMissing(db, "sync_flows", "flow_type", "text NOT NULL DEFAULT 'transaction_sync'");

  addColumnIfMissing(db, "sync_flow_runs", "created_by_trigger", "text NOT NULL DEFAULT 'manual_preview'");
  addColumnIfMissing(db, "sync_flow_runs", "source_snapshot_summary_json", "text");
  addColumnIfMissing(db, "sync_flow_runs", "target_snapshot_summary_json", "text");
  addColumnIfMissing(db, "sync_flow_runs", "counts_json", "text");

  addColumnIfMissing(db, "sync_flow_run_items", "flow_id", "text REFERENCES sync_flows(id) ON DELETE SET NULL");
  addColumnIfMissing(db, "sync_flow_run_items", "source_entity_type", "text");
  addColumnIfMissing(db, "sync_flow_run_items", "source_item_key", "text");
  addColumnIfMissing(db, "sync_flow_run_items", "source_transaction_id", "text");
  addColumnIfMissing(db, "sync_flow_run_items", "source_split_id", "text");
  addColumnIfMissing(db, "sync_flow_run_items", "source_fingerprint", "text");
  addColumnIfMissing(db, "sync_flow_run_items", "planned_action", "text");
  addColumnIfMissing(db, "sync_flow_run_items", "planned_target_payload_json", "text");
  addColumnIfMissing(db, "sync_flow_run_items", "classification", "text");
  addColumnIfMissing(db, "sync_flow_run_items", "duplicate_confidence", "text");
  addColumnIfMissing(db, "sync_flow_run_items", "warnings_json", "text");
  addColumnIfMissing(db, "sync_flow_run_items", "errors_json", "text");
  addColumnIfMissing(db, "sync_flow_run_items", "selected_for_apply", "integer NOT NULL DEFAULT 0");
  addColumnIfMissing(db, "sync_flow_run_items", "apply_state", "text");
  addColumnIfMissing(db, "sync_flow_run_items", "created_target_transaction_id", "text");
  addColumnIfMissing(db, "sync_flow_run_items", "created_target_marker", "text");
  addColumnIfMissing(db, "sync_flow_run_items", "updated_at", "text");

  db.exec(SYNC_MAPPING_TABLE_SQL);
  for (const statement of SYNC_PLATFORM_V2_INDEX_SQL) db.exec(statement);
}

function applySyncPlatformV3(db: SqliteDatabase): void {
  // Stable preview ordering: planner output order persisted per run item.
  addColumnIfMissing(db, "sync_flow_run_items", "sequence", "integer");
  for (const statement of SYNC_PLATFORM_V3_INDEX_SQL) db.exec(statement);
}

// v8 (RD-063 / PR-028e): switch remembered credentials from per-budget to
// per-server. Drop the superseded `connection_credentials` table, and wipe the
// vault (salt, KDF version, verifier, and any sealed server blobs). The
// passphrase-derived key can't be re-derived at boot to migrate old blobs, and a
// v1.2.5 KDF-versioning bug can leave the stored verifier unverifiable — so the
// user re-sets a passphrase cleanly on the server-scoped model.
function applyServerVaultCutover(db: SqliteDatabase): void {
  db.exec("DROP TABLE IF EXISTS connection_credentials");
  db.exec("DELETE FROM server_credentials");
  db.exec("DELETE FROM budget_encryption_credentials");
  for (const key of [VERIFIER_META_KEY, SALT_META_KEY, KDF_VERSION_META_KEY]) {
    db.prepare("DELETE FROM app_meta WHERE key = ?").run(key);
  }
}

const MIGRATIONS: readonly Migration[] = [
  {
    version: 1,
    statements: [
      APP_META_TABLE_SQL,
      SYNC_FLOW_TABLE_SQL,
      SYNC_FLOW_LEG_TABLE_SQL,
      SYNC_FLOW_RUN_TABLE_SQL,
      SYNC_FLOW_RUN_ITEM_TABLE_SQL,
      ...SYNC_FLOW_INDEX_SQL,
    ],
  },
  {
    version: 2,
    apply: applySyncPlatformV2,
  },
  {
    version: 3,
    apply: applySyncPlatformV3,
  },
  {
    version: 4,
    statements: [SYNC_CREDENTIAL_TABLE_SQL],
  },
  {
    version: 5,
    // FX registry (RD-056 / PR-025a). Batches first: fx_rates references it.
    statements: [FX_RATE_IMPORT_BATCH_TABLE_SQL, FX_RATES_TABLE_SQL, TRANSACTION_FX_TABLE_SQL, ...FX_INDEX_SQL],
  },
  {
    version: 6,
    // Remembered connection credentials (RD-061 / PR-026a).
    statements: [CONNECTION_CREDENTIAL_TABLE_SQL],
  },
  {
    version: 7,
    // Server-scoped remembered credentials (RD-063 / PR-028a). Additive: the
    // per-budget `connection_credentials` table + vault meta are cleared by the
    // v8 switch-over below.
    statements: [SERVER_CREDENTIAL_TABLE_SQL, BUDGET_ENCRYPTION_CREDENTIAL_TABLE_SQL],
  },
  {
    version: 8,
    apply: applyServerVaultCutover,
  },
  {
    version: 9,
    // Remembered budgets (RD-063 / PR-028f): one-click reconnect into a budget.
    statements: [REMEMBERED_BUDGET_TABLE_SQL],
  },
  {
    version: 10,
    // Persistent, cross-budget saved ActualQL queries (RD-064 / PR-029).
    statements: [SAVED_QUERY_TABLE_SQL],
  },
  {
    version: 11,
    // Bank statement reconciliation sessions (RD-071 / PR-034a).
    statements: [
      RECONCILIATION_PROFILE_TABLE_SQL,
      RECONCILIATION_SESSION_TABLE_SQL,
      RECONCILIATION_STATEMENT_ROW_TABLE_SQL,
      RECONCILIATION_ITEM_TABLE_SQL,
      ...RECONCILIATION_INDEX_SQL,
    ],
  },
  {
    version: 12,
    // Statement rows keep their original-currency amount (RD-071). Without it a
    // resumed session stops matching foreign purchases, because the converted
    // amount the statement posts never equals the amount recorded in Actual.
    apply: applyReconciliationOriginalAmounts,
  },
  {
    version: 13,
    // Per-operation apply outcomes (RD-071 / PR-034b), so a partial apply is
    // resumable without repeating writes that already succeeded.
    apply: applyReconciliationApplyResults,
  },
  {
    version: 14,
    // How writes are shaped, as distinct from how rows are matched (RD-071).
    apply: applyReconciliationApplyConfig,
  },
  {
    version: 15,
    // A user-supplied label per session (RD-071), for telling a month's reruns
    // and corrections apart in the list.
    apply: applyReconciliationSessionTag,
  },
  {
    version: 16,
    // The canonical statement model (RD-072): a statement row's two text
    // channels become the two Actual fields they belong to, and the write
    // configuration stops framing payee and notes as an either/or.
    apply: applyReconciliationImportSemantics,
  },
  {
    version: 17,
    // Payee Cleanup's "not duplicates" decisions (RD-078). Purely additive: a
    // new table and its index, nothing existing is touched.
    statements: [
      PAYEE_CLEANUP_SUPPRESSION_TABLE_SQL,
      PAYEE_CLEANUP_SUPPRESSION_INDEX_SQL,
    ],
  },
  {
    version: 18,
    // Automation engine storage (RD-079 / PR-043a). Purely additive: two new
    // tables and their indexes. No data is moved — Cross Budget Sync keeps
    // running on its own scheduler until PR-043c migrates it — so this upgrade
    // is reversible by dropping the tables.
    statements: [
      AUTOMATION_DEFINITION_TABLE_SQL,
      AUTOMATION_RUN_TABLE_SQL,
      ...AUTOMATION_INDEX_SQL,
    ],
  },
  {
    version: 19,
    // Repair for a database that reached v18 from an *intermediate* build of the
    // automation branch.
    //
    // `running_since` was added to the v18 table definition during review, while
    // v18 was still unreleased — which is safe for anyone who had never run the
    // branch, and wrong for anyone who had. A database migrated by the earlier
    // build records schema_version 18, so the corrected v18 is skipped and the
    // column never appears: every engine tick then fails with "no such column:
    // running_since", and no automation runs at all.
    //
    // `CREATE TABLE IF NOT EXISTS` cannot fix this — the table already exists —
    // so the column is added on its own, guarded, and is a no-op on a database
    // that got the corrected v18.
    apply: applyAutomationClaimColumn,
  },
  {
    version: 20,
    // Verified backup storage (RD-077 / PR-047a). Additive: four new tables and
    // their indexes, read by nothing yet, so the upgrade is reversible by
    // dropping them.
    statements: [
      BACKUP_DESTINATION_TABLE_SQL,
      BACKUP_POLICY_TABLE_SQL,
      BACKUP_ARTIFACT_TABLE_SQL,
      BACKUP_ARTIFACT_LOCATION_TABLE_SQL,
      ...BACKUP_INDEX_SQL,
    ],
  },
  {
    version: 21,
    // Sealed credentials for backup destinations and backup encryption
    // (RD-077 / PR-047b). Additive.
    statements: [BACKUP_CREDENTIAL_TABLE_SQL],
  },
  {
    version: 22,
    // A backup rule owns its own schedule (RD-077 / PR-047d): people think
    // "back up nightly at 2am" as part of the rule, not as a separate object.
    // The automation engine mirrors these into automations. Additive.
    apply(db) {
      addColumnIfMissing(db, "backup_policies", "schedule_kind", "text NOT NULL DEFAULT 'cron'");
      addColumnIfMissing(db, "backup_policies", "cron_expression", "text");
      addColumnIfMissing(db, "backup_policies", "interval_minutes", "integer");
      addColumnIfMissing(db, "backup_policies", "timezone", "text NOT NULL DEFAULT 'UTC'");
      addColumnIfMissing(db, "backup_policies", "scrub_enabled", "integer NOT NULL DEFAULT 1");
    },
  },
  {
    version: 23,
    // An encrypted artifact remembers which sealed passphrase opens it (RD-077
    // / PR-047). It cannot be derived from the rule: deleting a rule nulls the
    // artifact's policy reference by design, which is exactly the moment the
    // link matters most. Additive.
    apply(db) {
      addColumnIfMissing(db, "backup_artifacts", "encryption_credential_ref", "text");
      // Backfill from the rules that still exist, so copies taken before this
      // migration stay openable.
      db.exec(
        `UPDATE backup_artifacts
            SET encryption_credential_ref = (
              SELECT encryption_credential_ref FROM backup_policies
               WHERE backup_policies.id = backup_artifacts.policy_id
            )
          WHERE encrypted = 1 AND encryption_credential_ref IS NULL`
      );
    },
  },
  {
    version: 24,
    // Rule Diagnostics dismissals (F-103 / PR-049). Additive: one table and its
    // index, read by nothing before this release, so the upgrade is reversible
    // by dropping them.
    statements: [
      RULE_DIAGNOSTICS_DISMISSAL_TABLE_SQL,
      RULE_DIAGNOSTICS_DISMISSAL_INDEX_SQL,
    ],
  },
  {
    version: 25,
    // The statement's format on the session (F-136 / PR-052). Additive and
    // nullable: a session created before this has no answer, and deriving one
    // from the filename would record a guess as if it were read from the file.
    //
    // `CREATE TABLE IF NOT EXISTS` cannot add a column to a table that already
    // exists, so this goes through the guarded ALTER rather than the table SQL.
    apply: applyReconciliationStatementFormatColumn,
  },
  {
    version: 26,
    // PDF parser guidance belongs to a bank/layout rather than one Actual
    // account. These additive tables keep the global catalog separate from
    // account-scoped reconciliation and matching profiles.
    statements: [
      PDF_DETECTION_BANK_TABLE_SQL,
      PDF_DETECTION_PROFILE_TABLE_SQL,
      PDF_DETECTION_ACCOUNT_BANK_TABLE_SQL,
      ...PDF_DETECTION_PROFILE_INDEX_SQL,
    ],
  },
  {
    version: 27,
    // An account may prefer one layout within its bank. The bank default is a
    // fallback for accounts without an explicit preference, not a replacement
    // for the account-level credit-card/checking distinction.
    apply: applyPdfDetectionPreferredProfileColumn,
  },
  {
    version: 28,
    // Bank names group layouts but Actual accounts do not identify their bank.
    // Freeze any old bank-default association to the concrete profile it used,
    // then make all future assignments directly account-to-profile.
    apply: applyPdfDetectionDirectProfileAssignments,
  },
  {
    version: 29,
    // Layouts describe a bank's table, not one statement and not a bank
    // entity. The old shape kept a statement period, page-indexed transaction
    // areas, and a bank as a row of its own with two association tables around
    // it; none of that survives re-reading next month's statement. The feature
    // is unreleased, so the tables are replaced rather than migrated.
    apply: applyPdfStatementLayouts,
  },
  {
    version: 30,
    // The FK was CASCADE despite the column comment saying a run stays
    // readable after its definition is deleted - deleting an automation
    // silently erased all its history, the opposite of what that comment
    // promises. `automation_id` was already nullable, so this only changes
    // delete behavior; every other column is untouched.
    apply: applyAutomationRunsDeleteSetNull,
  },
  {
    version: 31,
    // A flow is one source -> one target, not a multi-leg pipeline; nothing
    // ever created more than one leg per flow, and the UI never exposed a way
    // to. The single leg's fields move onto the flow row directly.
    apply: applySyncFlowLegsCollapse,
  },
  {
    version: 32,
    // Repairs a real bad state an earlier build of v31 could leave behind: it
    // dropped `sync_flow_legs` before this file also dropped
    // `sync_flow_run_items.leg_id`, so a database that already recorded
    // schema_version 31 from that build is stuck with a column whose FK
    // target table no longer exists - which breaks every future insert into
    // sync_flow_run_items, even NULL ones, once foreign_keys is on. v31 itself
    // can't be edited to fix this (AGENTS.md: never rewrite a migration that
    // may have shipped, and it wouldn't rerun for a DB already at 31 anyway).
    apply: applySyncFlowRunItemsLegIdRepair,
  },
  {
    version: 33,
    // Clears out the `already_synced` run items real installs have already
    // accumulated - six figures of them on an unattended flow that has been
    // ticking for a while. Nothing reads them back: apply never revisits an
    // already-synced item, and the count the UI shows comes from the run's own
    // `counts` envelope, not from these rows. New runs no longer write them
    // (see buildEphemeralSyncFlowRunItem in syncRunRepository.ts); this is the
    // backlog that predates that.
    apply: applyAlreadySyncedRunItemPurge,
  },
  {
    version: 34,
    // Two additions the unattended worker platform builds on (F-189, RD-095):
    // a per-server request lease, so requests to one actual-http-api stay
    // serialized across module instances and worker threads rather than only
    // within one in-memory queue; and an optional input on each automation run,
    // so a run can say what it was started for (an event id, later) without
    // another schema change.
    apply: applyServerLeasesAndRunInput,
  },
  {
    version: 35,
    // One secret store (F-195). Four credential tables, each with its own
    // repository, become one `credentials` table whose key domain -
    // `passphrase` (remembered, opened only after the user unlocks) or
    // `operator` (unattended, opened with the vault key) - is part of every
    // row's identity. Non-secret records move to tables of their own. Every
    // ciphertext is copied byte for byte: this migration never decrypts, so it
    // runs without either key.
    apply: applyCredentialStore,
  },
  {
    version: 36,
    // No structural change. Automation runs gain a status, `indeterminate`
    // (RD-095): a run stopped after it may already have changed something.
    // The status is a plain string read back with a cast, so an older Actual
    // Bench would misread it; bumping the version is what makes an older build
    // refuse this database instead (agents/knowledge.md: a new stored enum
    // value ships with a schema-version bump).
    statements: [],
  },
  {
    version: 37,
    // When Bench last uploaded a fresh snapshot of a Direct budget it opens
    // unattended (RD-095 M3). A download replays every change since the
    // server's last snapshot, and only a client that uploads one refreshes it;
    // Actual's own clients do so weekly, a headless one never does. Without
    // this, a budget only Bench touches opens slower each week until it runs
    // out of memory (M0, Appendix B.2).
    statements: [
      `CREATE TABLE IF NOT EXISTS budget_runtime_state (
         server_fingerprint TEXT NOT NULL,
         budget_sync_id TEXT NOT NULL,
         last_snapshot_at TEXT NOT NULL,
         PRIMARY KEY (server_fingerprint, budget_sync_id)
       )`,
    ],
  },
  {
    version: 38,
    // Assets & Debt configuration (RD-084 P1.3, approved at gate G1): debts,
    // their rate periods, offset links and baseline assumptions, and immutable
    // model revisions. Configuration and provenance only; no balance of record,
    // no copy of Actual transactions. Additive: five new tables, their indexes,
    // and two triggers on the new tables.
    statements: [
      DEBT_TABLE_SQL,
      DEBT_RATE_PERIOD_TABLE_SQL,
      DEBT_OFFSET_LINK_TABLE_SQL,
      DEBT_FUTURE_ASSUMPTION_TABLE_SQL,
      MODEL_REVISION_TABLE_SQL,
      ...ASSETS_DEBT_V38_INDEX_SQL,
      ...ASSETS_DEBT_V38_TRIGGER_SQL,
    ],
  },
  {
    version: 39,
    // RD-084 P1.3f: offset deposits and withdrawals use the existing account
    // column. Rebuild only to broaden its cross-column invariant; every value
    // is copied byte for byte and no financial row is created or transformed.
    apply: applyOffsetAssumptionKinds,
  },
  {
    version: 40,
    // RD-084 P1.3g: select an effective-dated offset link as the simulated
    // source for generated scheduled repayments. Existing links remain off.
    apply: applyOffsetFundedRepayments,
  },
  {
    version: 41,
    // RD-084 P1.3h: optionally delay offset cash funding without delaying
    // the link's interest benefit. Null exactly preserves v40 behavior.
    apply: applyOffsetFundingStart,
  },
  {
    version: 42,
    // RD-084 P1.4: Bench-owned matching rules and budget-scoped links to
    // existing Actual rows. Read-only workflow state; no posting FK exists
    // until financial_postings is introduced in v44.
    statements: [
      DEBT_MATCH_RULE_TABLE_SQL,
      // SQLite requires the referenced composite parent key to be unique.
      ASSETS_DEBT_V42_INDEX_SQL[0],
      DEBT_TRANSACTION_LINK_TABLE_SQL,
      ...ASSETS_DEBT_V42_INDEX_SQL.slice(1),
    ],
  },
  {
    version: 43,
    // RD-084 P1.5: immutable lender evidence, append-only model anchors and
    // opt-in Actual-linked offset history. Existing offset links remain manual.
    apply: (db) => {
      addColumnIfMissing(
        db,
        "debt_offset_links",
        "use_actual_balance",
        "integer NOT NULL DEFAULT 0 CHECK (typeof(use_actual_balance) = 'integer' AND use_actual_balance IN (0, 1))"
      );
      addColumnIfMissing(db, "debts", "drift_accepted_fingerprint", "text");
      db.exec(DEBT_OBSERVATION_TABLE_SQL);
      db.exec(DEBT_ANCHOR_TABLE_SQL);
      for (const statement of ASSETS_DEBT_V43_INDEX_SQL) db.exec(statement);
    },
  },
  {
    version: 44,
    // RD-084 P1.6: user-approved postings (the trimmed manual-apply design) and
    // posting-backed transaction links. v38-v43 tables are untouched apart from
    // the new nullable link column; `debts.auto_apply_enabled` stays inert.
    apply: (db) => {
      db.exec(FINANCIAL_POSTING_TABLE_SQL);
      for (const statement of ASSETS_DEBT_V44_INDEX_SQL) db.exec(statement);
      for (const statement of ASSETS_DEBT_V44_TRIGGER_SQL) db.exec(statement);
      addColumnIfMissing(db, "debt_transaction_links", "posting_id", "text REFERENCES financial_postings(id) ON DELETE RESTRICT");
      // Repair: `debts.drift_accepted_fingerprint` was added to v43 after v43 had
      // already run on some databases, which recorded v43 without it.
      repairSchemaDrift(db);
    },
  },
  {
    version: 45,
    // Execution ownership is workflow metadata, separate from immutable posting snapshots.
    statements: [
      `CREATE TABLE IF NOT EXISTS debt_posting_leases (
        posting_id text PRIMARY KEY REFERENCES financial_postings(id) ON DELETE CASCADE,
        token text NOT NULL,
        expires_at text NOT NULL
      )`,
    ],
  },
  {
    version: 46,
    // Account classes: Bench-owned account/group classes. Additive; no
    // existing table is touched.
    statements: [ACCOUNT_CLASS_TABLE_SQL],
  },
  {
    version: 47,
    // Retirement is a new persisted account-class value. Stamp compatibility
    // so older builds refuse this database; no columns or existing rows change.
    statements: [],
  },
  {
    version: 48,
    // RD-098 / PR-127c: credit-card metadata (cards, statements, decisions, types, plans, plan
    // entries, plan accounts). Additive: new tables only, no existing row changes.
    statements: [...CREDIT_CARD_TABLES_SQL, ...CREDIT_CARD_INDEX_SQL, ...CREDIT_CARD_TRIGGER_SQL],
  },
  {
    version: 49,
    // Credit-limit changes over time. Additive: one new table, no existing row changes.
    statements: CREDIT_CARD_LIMIT_CHANGES_SQL,
  },
  {
    version: 50,
    // A reconciliation remembers the credit-card statement whose figures it entered. Additive: one nullable column.
    apply: applyReconciliationCardStatementColumn,
  },
  { version: 51, statements: ASSET_REGISTRY_SQL },
  // Preserve existing identities and metadata; dedicated assets no longer need a hashtag.
  { version: 52, statements: [
    "CREATE TEMP TABLE asset_tags_assets AS SELECT * FROM assets",
    "CREATE TEMP TABLE asset_tags_ownership AS SELECT * FROM asset_ownership_periods",
    "CREATE TEMP TABLE asset_tags_metadata AS SELECT * FROM asset_transaction_metadata",
    "DROP TABLE asset_transaction_metadata",
    "DROP TABLE asset_ownership_periods",
    "DROP TABLE assets",
    ...ASSET_REGISTRY_SQL.map((sql) => sql.replace("asset_tag TEXT NOT NULL CHECK(length(asset_tag) BETWEEN 8 AND 100)", "asset_tag TEXT CHECK(asset_tag IS NULL OR length(asset_tag) BETWEEN 8 AND 100)")),
    "INSERT INTO assets(id,budget_sync_id,actual_account_id,name,asset_type,asset_tag,description,status,revision,created_at,updated_at,archived_at) SELECT id,budget_sync_id,actual_account_id,name,asset_type,asset_tag,description,status,revision,created_at,updated_at,archived_at FROM asset_tags_assets",
    "INSERT INTO asset_ownership_periods SELECT * FROM asset_tags_ownership",
    "INSERT INTO asset_transaction_metadata(budget_sync_id,actual_transaction_id,actual_account_id,role,asset_id,classification,note,revision,created_at,updated_at) SELECT budget_sync_id,actual_transaction_id,actual_account_id,role,asset_id,classification,note,revision,created_at,updated_at FROM asset_tags_metadata",
    "DROP TABLE asset_tags_assets",
    "DROP TABLE asset_tags_ownership",
    "DROP TABLE asset_tags_metadata",
  ] },
  { version: 53, statements: [
    "ALTER TABLE asset_transaction_metadata ADD COLUMN capitalized_from_transaction_id TEXT CHECK(capitalized_from_transaction_id IS NULL OR (length(capitalized_from_transaction_id) BETWEEN 1 AND 200 AND role='book' AND asset_id IS NOT NULL AND classification IS 'capital-expenditure' AND capitalized_from_transaction_id<>actual_transaction_id))",
    "ALTER TABLE asset_transaction_metadata ADD COLUMN context_json TEXT CHECK(context_json IS NULL OR (json_valid(context_json) AND length(context_json)<=8192))",
    "CREATE UNIQUE INDEX idx_asset_tx_capitalized_source ON asset_transaction_metadata(budget_sync_id,capitalized_from_transaction_id) WHERE capitalized_from_transaction_id IS NOT NULL",
  ] },
  // Depreciation (PR-130c): one optional current schedule per asset and the posted-month identity on book rows.
  { version: 54, statements: [
    `CREATE TABLE IF NOT EXISTS asset_depreciation_settings (
      asset_id TEXT PRIMARY KEY REFERENCES assets(id) ON DELETE CASCADE,
      method TEXT NOT NULL CHECK(method IN ('straight-line','declining-balance')),
      basis_minor INTEGER NOT NULL CHECK(typeof(basis_minor)='integer' AND basis_minor BETWEEN 0 AND 9007199254740991),
      residual_minor INTEGER NOT NULL CHECK(typeof(residual_minor)='integer' AND residual_minor BETWEEN 0 AND 9007199254740991),
      start_date TEXT NOT NULL CHECK(length(start_date)=10),
      life_months INTEGER CHECK(life_months IS NULL OR (typeof(life_months)='integer' AND life_months BETWEEN 1 AND 1200)),
      annual_rate_bps INTEGER CHECK(annual_rate_bps IS NULL OR (typeof(annual_rate_bps)='integer' AND annual_rate_bps BETWEEN 1 AND 10000)),
      created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
      CHECK(residual_minor <= basis_minor),
      CHECK((method='straight-line' AND life_months IS NOT NULL AND annual_rate_bps IS NULL) OR (method='declining-balance' AND annual_rate_bps IS NOT NULL AND life_months IS NULL)))`,
    "ALTER TABLE asset_transaction_metadata ADD COLUMN depreciation_period TEXT CHECK(depreciation_period IS NULL OR (depreciation_period GLOB '[0-9][0-9][0-9][0-9]-[0-1][0-9]' AND role='book' AND asset_id IS NOT NULL AND classification IS 'depreciation' AND capitalized_from_transaction_id IS NULL))",
    "CREATE UNIQUE INDEX IF NOT EXISTS idx_asset_tx_depreciation_period ON asset_transaction_metadata(asset_id,depreciation_period) WHERE depreciation_period IS NOT NULL",
  ] },
  // Asset financing (PR-130d): effective-period allocations of an existing loan to an asset.
  { version: 55, statements: [
    `CREATE TABLE IF NOT EXISTS asset_debt_links (
      asset_id TEXT NOT NULL, debt_id TEXT NOT NULL, budget_sync_id TEXT NOT NULL CHECK(length(budget_sync_id) BETWEEN 1 AND 200),
      allocation_bps INTEGER NOT NULL CHECK(typeof(allocation_bps)='integer' AND allocation_bps BETWEEN 1 AND 10000),
      effective_from TEXT NOT NULL CHECK(length(effective_from)=10),
      effective_to TEXT CHECK(effective_to IS NULL OR (length(effective_to)=10 AND effective_to > effective_from)),
      note TEXT CHECK(note IS NULL OR length(note)<=2000),
      created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
      PRIMARY KEY(asset_id,debt_id,effective_from),
      FOREIGN KEY(asset_id,budget_sync_id) REFERENCES assets(id,budget_sync_id) ON DELETE RESTRICT,
      FOREIGN KEY(debt_id,budget_sync_id) REFERENCES debts(id,budget_sync_id) ON DELETE RESTRICT)`,
    "CREATE INDEX IF NOT EXISTS idx_asset_debt_links_debt ON asset_debt_links(debt_id,effective_from,effective_to)",
  ] },
  // Whether an asset is expected to generate income (rent, dividends, interest). Drives which returns are shown; existing rows default by type.
  { version: 56, statements: [
    "ALTER TABLE assets ADD COLUMN income_generating INTEGER NOT NULL DEFAULT 0 CHECK (income_generating IN (0,1))",
    "UPDATE assets SET income_generating = 1 WHERE asset_type IN ('real-estate','investment','retirement','crypto')",
  ] },
  // Saved rules that propose Actual income/expense rows to link to an asset (reviewed and confirmed each time).
  { version: 57, statements: [
    `CREATE TABLE IF NOT EXISTS asset_link_rules (
      id TEXT PRIMARY KEY NOT NULL, asset_id TEXT NOT NULL, budget_sync_id TEXT NOT NULL CHECK(length(budget_sync_id) BETWEEN 1 AND 200),
      name TEXT NOT NULL CHECK(length(name) BETWEEN 1 AND 100),
      payee_ids TEXT NOT NULL CHECK(json_valid(payee_ids)), category_ids TEXT NOT NULL CHECK(json_valid(category_ids)), account_ids TEXT NOT NULL CHECK(json_valid(account_ids)),
      notes_contains TEXT CHECK(notes_contains IS NULL OR length(notes_contains) BETWEEN 1 AND 200),
      amount_sign TEXT CHECK(amount_sign IS NULL OR amount_sign IN ('positive','negative')),
      classification TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
      FOREIGN KEY(asset_id,budget_sync_id) REFERENCES assets(id,budget_sync_id) ON DELETE RESTRICT)`,
    "CREATE INDEX IF NOT EXISTS idx_asset_link_rules_asset ON asset_link_rules(asset_id)",
  ] },
  // Link rules became field → operation → value conditions. The v57 draft shape was never released; its rules are discarded.
  { version: 58, statements: [
    "DROP TABLE IF EXISTS asset_link_rules",
    `CREATE TABLE asset_link_rules (
      id TEXT PRIMARY KEY NOT NULL, asset_id TEXT NOT NULL, budget_sync_id TEXT NOT NULL CHECK(length(budget_sync_id) BETWEEN 1 AND 200),
      name TEXT NOT NULL CHECK(length(name) BETWEEN 1 AND 100), match TEXT NOT NULL CHECK(match IN ('all','any')),
      conditions TEXT NOT NULL CHECK(json_valid(conditions) AND json_type(conditions)='array' AND json_array_length(conditions) BETWEEN 1 AND 20),
      classification TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
      FOREIGN KEY(asset_id,budget_sync_id) REFERENCES assets(id,budget_sync_id) ON DELETE RESTRICT)`,
    "CREATE INDEX idx_asset_link_rules_asset ON asset_link_rules(asset_id)",
  ] },
  // Simpler asset ledger: Ownership Adjustment is an Other Adjustment, a linked income or expense has no owner-picked type
  // (only the ones a treatment gives it), and a link rule no longer carries a type.
  { version: 59, statements: [
    "UPDATE asset_transaction_metadata SET classification='other-adjustment' WHERE role='book' AND classification='ownership-adjustment'",
    // CapEx is gone: a book row that capitalized an expense is plain Added Capital (the pairing is dropped first, because its check needs
    // the old type), and a linked expense that was marked CapEx is unlinked, so it no longer counts as an operating expense.
    "UPDATE asset_transaction_metadata SET capitalized_from_transaction_id=NULL WHERE role='book' AND classification='capital-expenditure' AND capitalized_from_transaction_id IS NOT NULL",
    "UPDATE asset_transaction_metadata SET classification='added-capital' WHERE role='book' AND classification='capital-expenditure'",
    "DELETE FROM asset_transaction_metadata WHERE role='cashflow' AND classification='capital-expenditure'",
    "UPDATE asset_transaction_metadata SET classification=NULL WHERE role='cashflow' AND classification IS NOT NULL AND classification NOT IN ('capital-expenditure','disposal-proceeds','other-excluded')",
    "ALTER TABLE asset_link_rules DROP COLUMN classification",
  ] },
  // Loan tracking redesign: a tracking start, the Loan Ledger's classifications, payment rules on the shared conditions,
  // a write journal, and an on/off switch for future events. Extra payments recorded from Actual are no longer model
  // events (the ledger provides them), and an old repayment rule's account becomes a payment rule.
  { version: 60, apply: applyLoanTracking },
  // Financial Reporting choices per account (Financial Insights). Additive; no existing table is touched.
  { version: 61, statements: [ACCOUNT_REPORTING_TABLE_SQL] },
  // The Assets module holds fixed assets only (property, vehicles, precious metal, collectibles, other tangible assets). Registered
  // investment, retirement and crypto assets are removed with everything Bench saved for them (Actual is not touched), and an Other
  // Asset account that already holds an asset is marked Fixed asset so it stays eligible.
  { version: 62, apply: applyFixedAssetsOnly },
  // Cash buffer scenarios per budget (Financial Insights). Additive; no existing table is touched.
  { version: 63, statements: [CASH_BUFFER_SCENARIOS_TABLE_SQL] },
  // Cash buffer settings per budget: the months of cover aimed for, and how a typical month is worked out. Additive.
  { version: 64, statements: [CASH_BUFFER_SETTINGS_TABLE_SQL] },
  // Account flags (Financial Insights): "Excluded" stops being a class and becomes the flag `excluded` (rows of both scopes move over as
  // they are), and the current / non-current treatments are removed. The Fixed asset and Fixed / restricted deposit treatments stay.
  { version: 65, apply: applyAccountFlags },
  // Cashflow Planning: one JSON document per plan and budget. Additive; no existing table is touched.
  { version: 66, statements: [CASHFLOW_PLANS_TABLE_SQL] },
  { version: 67, statements: [RECONCILIATION_TRANSFORMS_TABLE_SQL] },
  // Account classes say what an account is, and access says whether its money can be used now. The Financial Reporting treatments
  // become classes (a Bank marked Fixed / restricted deposit is a Fixed Deposit, an Other Asset marked Fixed asset is an Other Fixed
  // Asset), an account that counted uncategorized money in as income is a Savings account (which now does so by itself), and the
  // Financial Insights cash basis is saved per budget. `account_reporting` and the old flag rows stay in place, unread.
  { version: 68, apply: applyAccountClassAccess },
  // Sync run items gain the `target_missing` classification. No table changes;
  // the bump stops an older build from opening a database that holds the value.
  { version: 69, statements: [] },
  // A sync mapping records whether the sync created its target transfer's other
  // leg, so deleting the source may remove both legs only for those.
  { version: 70, apply: (db) => { if (tableExists(db, "sync_mappings")) addColumnIfMissing(db, "sync_mappings", "owns_transfer_leg", "integer NOT NULL DEFAULT 0"); } },
  // Loans: when the projection assumes a Missing installment is paid (with the next installment, or right away).
  // Additive; existing loans keep the default.
  { version: 71, apply: (db) => { if (tableExists(db, "debts")) addColumnIfMissing(db, "debts", "overdue_catch_up", OVERDUE_CATCH_UP_COLUMN); } },
  // Credit cards: a close that falls a set number of days before a fixed due day. Additive; existing cards keep their closing day.
  { version: 72, apply: (db) => { if (tableExists(db, "credit_cards")) addColumnIfMissing(db, "credit_cards", "closing_days_before_due", CLOSING_DAYS_BEFORE_DUE_COLUMN); } },
  // AI providers and AI Assistant conversations. New tables only.
  { version: 73, statements: AI_STATEMENTS },
  // AI providers: switched off without losing the key, and the models picked as favourites. Additive; existing providers stay on.
  { version: 74, apply: (db) => { if (tableExists(db, "ai_providers")) { addColumnIfMissing(db, "ai_providers", "enabled", "integer NOT NULL DEFAULT 1"); addColumnIfMissing(db, "ai_providers", "favourites", "text NOT NULL DEFAULT '[]'"); } } },
  // AI Assistant conversations: kept at the top of the list, and a title the user typed. Additive.
  { version: 75, apply: (db) => { if (tableExists(db, "ai_conversations")) { addColumnIfMissing(db, "ai_conversations", "pinned", "integer NOT NULL DEFAULT 0"); addColumnIfMissing(db, "ai_conversations", "renamed", "integer NOT NULL DEFAULT 0"); } } },
  // AI apps allowed to use a budget through the MCP server. New table only.
  { version: 76, statements: MCP_CLIENT_STATEMENTS },
  // Changes prepared by the AI Assistant or an AI app, and which conversations were deleted. New tables only.
  { version: 77, statements: AI_CHANGE_STATEMENTS },
  // What the AI Assistant should know about a budget, and saved questions. New table only.
  { version: 78, statements: AI_MEMORY_STATEMENTS },
  // Connected AI apps: a last day, and what each one called. Additive; the apps there are have no last day.
  { version: 79, apply: (db) => { if (tableExists(db, "mcp_clients")) { addColumnIfMissing(db, "mcp_clients", "expires_on", "text"); for (const sql of MCP_CALL_STATEMENTS) db.exec(sql); } } },
  // Connected AI apps that sign in instead of carrying a token: the address they use, and what they were given. Additive.
  { version: 80, apply: (db) => { if (tableExists(db, "mcp_clients")) { addColumnIfMissing(db, "mcp_clients", "address", "text"); for (const sql of MCP_SIGN_IN_STATEMENTS) db.exec(sql); } } },
  // The user's own skills for the AI Assistant and connected apps, and which skills are off. New tables only.
  { version: 81, statements: AI_SKILL_STATEMENTS },
  // The user's own skills: the heading each stands under. Additive; the skills there are stay under "Your own".
  { version: 82, apply: (db) => { if (tableExists(db, "ai_skills")) addColumnIfMissing(db, "ai_skills", "group_name", "text"); } },
  // What the AI Assistant used by month and model, and the lookups pinned to Overview. New tables only.
  { version: 83, statements: AI_USAGE_AND_PIN_STATEMENTS },
  // The Transactions page: saved views, decisions about findings and its change history. New tables only.
  { version: 84, statements: TRANSACTION_WORKSPACE_STATEMENTS },
  // The Transactions page takes changes back while it is open, and keeps no history of them any more. Views and decisions stay.
  { version: 85, statements: ["DROP TABLE IF EXISTS transaction_history"] },
  // Loans: a payment that is all interest is a decision of its own, with its own writes in the journal. Every row is kept.
  { version: 86, apply: applyInterestPayments },
  // Period Close: settings, what was done in each month, and the closes.
  { version: 87, statements: PERIOD_CLOSE_STATEMENTS },
  // Period Close: what was decided about a task in one month.
  { version: 88, statements: PERIOD_CLOSE_CHOICE_STATEMENTS },
  // Period Close: checks the user looked at.
  { version: 89, statements: PERIOD_CLOSE_REVIEW_STATEMENTS },
  // Monthly Close: changes to a closed month that were accepted.
  { version: 90, statements: PERIOD_CLOSE_ACCEPT_STATEMENTS },
  // Credit cards: billing days that changed from a date, and cycles the bank issued no statement for. Additive; the cards there are have neither.
  { version: 91, apply: (db) => { if (tableExists(db, "credit_cards")) { addColumnIfMissing(db, "credit_cards", "billing_changes", CARD_LIST_COLUMN); addColumnIfMissing(db, "credit_cards", "no_statement_dates", CARD_LIST_COLUMN); } } },
];

const CARD_LIST_COLUMN = "text NOT NULL DEFAULT '[]'";

const CLOSING_DAYS_BEFORE_DUE_COLUMN =
  "integer CHECK (closing_days_before_due IS NULL OR (typeof(closing_days_before_due) = 'integer' AND closing_days_before_due BETWEEN 1 AND 28))";

const OVERDUE_CATCH_UP_COLUMN = "text NOT NULL DEFAULT 'next-installment' CHECK (overdue_catch_up IN ('next-installment', 'right-away'))";

function applyAccountClassAccess(db: SqliteDatabase): void {
  const now = new Date().toISOString();
  // An account takes the new class when its own class is the one the old choice belonged to, or when it has no own class (its class
  // came from a group). Each new class is a narrower kind of the old one (`refinesClass`), so inside a group of that class it applies,
  // as the old choice did; in a group of another class the group still decides, as it did before.
  const reclass = (treatment: string, from: string, to: string) => db.prepare(`
    INSERT INTO account_classes (budget_sync_id, scope, account_id, account_class, updated_at)
    SELECT r.budget_sync_id, 'account', r.account_id, ?, ? FROM account_reporting r
    WHERE r.treatment = ? AND NOT EXISTS (SELECT 1 FROM account_classes c WHERE c.budget_sync_id = r.budget_sync_id AND c.scope = 'account' AND c.account_id = r.account_id AND c.account_class <> ?)
    ON CONFLICT(budget_sync_id, scope, account_id) DO UPDATE SET account_class = excluded.account_class, updated_at = excluded.updated_at`).run(to, now, treatment, from);
  if (tableExists(db, "account_reporting")) {
    reclass("fixed-deposit", "bank", "fixed-deposit");
    reclass("fixed-asset", "other-asset", "fixed-asset");
  }
  if (tableExists(db, "account_flags")) db.prepare(`
    INSERT INTO account_classes (budget_sync_id, scope, account_id, account_class, updated_at)
    SELECT f.budget_sync_id, 'account', f.target_id, 'savings', ? FROM account_flags f
    WHERE f.scope = 'account' AND f.flag = 'offbudget-income'
      AND NOT EXISTS (SELECT 1 FROM account_classes c WHERE c.budget_sync_id = f.budget_sync_id AND c.scope = 'account' AND c.account_id = f.target_id AND c.account_class NOT IN ('bank', 'cash'))
    ON CONFLICT(budget_sync_id, scope, account_id) DO UPDATE SET account_class = excluded.account_class, updated_at = excluded.updated_at`).run(now);
  if (tableExists(db, "cash_buffer_settings") && !columnExists(db, "cash_buffer_settings", "cash_basis")) db.exec("ALTER TABLE cash_buffer_settings ADD COLUMN cash_basis text");
}

function applyAccountFlags(db: SqliteDatabase): void {
  db.exec(ACCOUNT_FLAGS_TABLE_SQL);
  db.exec(`INSERT OR IGNORE INTO account_flags (budget_sync_id, scope, target_id, flag, updated_at)
    SELECT budget_sync_id, scope, account_id, 'excluded', updated_at FROM account_classes WHERE account_class = 'excluded'`);
  db.exec("DELETE FROM account_classes WHERE account_class = 'excluded'");
  db.exec(`DELETE FROM account_reporting WHERE treatment IN ('current-investment','non-current-investment','current-asset','non-current-asset','current-liability','non-current-liability')`);
}

function applyFixedAssetsOnly(db: SqliteDatabase): void {
  const doomed = db.prepare("SELECT id, budget_sync_id AS budget, actual_account_id AS account FROM assets WHERE asset_type IN ('investment','retirement','crypto')").all<{ id: string; budget: string; account: string }>();
  for (const asset of doomed) {
    db.prepare("DELETE FROM asset_transaction_metadata WHERE budget_sync_id=? AND asset_id=?").run(asset.budget, asset.id);
    db.prepare("DELETE FROM asset_debt_links WHERE budget_sync_id=? AND asset_id=?").run(asset.budget, asset.id);
    db.prepare("DELETE FROM asset_link_rules WHERE budget_sync_id=? AND asset_id=?").run(asset.budget, asset.id);
    db.prepare("DELETE FROM asset_depreciation_settings WHERE asset_id=?").run(asset.id);
    db.prepare("DELETE FROM asset_ownership_periods WHERE asset_id=?").run(asset.id);
    db.prepare("DELETE FROM assets WHERE id=? AND budget_sync_id=?").run(asset.id, asset.budget);
    // Rows saved for the account with no asset go with the last asset that used the account.
    const left = db.prepare("SELECT 1 AS found FROM assets WHERE budget_sync_id=? AND actual_account_id=? LIMIT 1").get(asset.budget, asset.account);
    if (!left) db.prepare("DELETE FROM asset_transaction_metadata WHERE budget_sync_id=? AND actual_account_id=?").run(asset.budget, asset.account);
  }
  const now = new Date().toISOString();
  db.prepare(`INSERT INTO account_reporting (budget_sync_id, account_id, treatment, updated_at)
    SELECT DISTINCT budget_sync_id, actual_account_id, 'fixed-asset', ? FROM assets WHERE asset_type IN ('precious-metal','collectible','other')
    ON CONFLICT(budget_sync_id, account_id) DO UPDATE SET treatment = 'fixed-asset', updated_at = excluded.updated_at`).run(now);
}

/** The tables the loan tracking redesign adds (v60). Shared with the schema tests. */
export const LOAN_TRACKING_TABLES_SQL = [
  `CREATE TABLE IF NOT EXISTS debt_ledger_entries (
    budget_sync_id TEXT NOT NULL, actual_transaction_id TEXT NOT NULL CHECK(length(actual_transaction_id) BETWEEN 1 AND 200),
    debt_id TEXT NOT NULL, actual_account_id TEXT NOT NULL CHECK(length(actual_account_id) BETWEEN 1 AND 200),
    entry_type TEXT NOT NULL CHECK(entry_type IN ('loan-received','opening-balance','principal-repayment','extra-principal','interest-charged','fee','draw','adjustment','not-repayment')),
    installment_due_date TEXT CHECK(installment_due_date IS NULL OR length(installment_due_date)=10),
    revision INTEGER NOT NULL DEFAULT 1 CHECK(typeof(revision)='integer' AND revision >= 1),
    updated_at TEXT NOT NULL,
    PRIMARY KEY(budget_sync_id, actual_transaction_id),
    FOREIGN KEY(debt_id, budget_sync_id) REFERENCES debts(id, budget_sync_id) ON DELETE CASCADE)`,
  "CREATE INDEX IF NOT EXISTS idx_debt_ledger_entries_debt ON debt_ledger_entries(debt_id)",
  `CREATE TABLE IF NOT EXISTS debt_payment_rules (
    id TEXT PRIMARY KEY NOT NULL, debt_id TEXT NOT NULL, budget_sync_id TEXT NOT NULL,
    name TEXT NOT NULL CHECK(length(name) BETWEEN 1 AND 100), match TEXT NOT NULL CHECK(match IN ('all','any')),
    conditions TEXT NOT NULL CHECK(json_valid(conditions) AND json_type(conditions)='array' AND json_array_length(conditions) BETWEEN 1 AND 20),
    created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
    FOREIGN KEY(debt_id, budget_sync_id) REFERENCES debts(id, budget_sync_id) ON DELETE CASCADE)`,
  "CREATE INDEX IF NOT EXISTS idx_debt_payment_rules_debt ON debt_payment_rules(debt_id)",
  `CREATE TABLE IF NOT EXISTS debt_writes (
    id TEXT PRIMARY KEY NOT NULL, debt_id TEXT NOT NULL, budget_sync_id TEXT NOT NULL, batch_id TEXT,
    kind TEXT NOT NULL CHECK(kind IN ('split','adjust-split','undo-split','link','create','delete','notes','convert')),
    installment_due_date TEXT CHECK(installment_due_date IS NULL OR length(installment_due_date)=10),
    target_ids_json TEXT NOT NULL CHECK(json_valid(target_ids_json)),
    before_json TEXT NOT NULL CHECK(json_valid(before_json)), after_json TEXT NOT NULL CHECK(json_valid(after_json)),
    status TEXT NOT NULL CHECK(status IN ('applying','applied','failed','uncertain')),
    marker TEXT, actual_ids_json TEXT CHECK(actual_ids_json IS NULL OR json_valid(actual_ids_json)),
    error_json TEXT CHECK(error_json IS NULL OR json_valid(error_json)),
    started_at TEXT NOT NULL, finished_at TEXT,
    FOREIGN KEY(debt_id, budget_sync_id) REFERENCES debts(id, budget_sync_id) ON DELETE CASCADE)`,
  // One write in flight per loan: writes run one at a time, and a second tab cannot start another.
  "CREATE UNIQUE INDEX IF NOT EXISTS idx_debt_writes_one_applying ON debt_writes(debt_id) WHERE status = 'applying'",
  "CREATE INDEX IF NOT EXISTS idx_debt_writes_debt ON debt_writes(debt_id, started_at)",
] as const;

/** v86: two CHECK lists take new values. SQLite cannot change a CHECK, so each table is made again with its rows and indexes. */
function applyInterestPayments(db: SqliteDatabase): void {
  const widen = (table: string, from: string, to: string) => {
    if (!tableExists(db, table)) return;
    const { sql } = db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?").get<{ sql: string }>(table)!;
    if (!sql.includes(from)) return;
    const indexes = db.prepare("SELECT sql FROM sqlite_master WHERE type = 'index' AND tbl_name = ? AND sql IS NOT NULL").all<{ sql: string }>(table);
    const columns = db.prepare(`PRAGMA table_info(${table})`).all<{ name: string }>().map((c) => c.name).join(", ");
    db.exec(sql.replace(from, to).replace(table, `${table}_v86`));
    db.exec(`INSERT INTO ${table}_v86 (${columns}) SELECT ${columns} FROM ${table}`);
    db.exec(`DROP TABLE ${table}`);
    db.exec(`ALTER TABLE ${table}_v86 RENAME TO ${table}`);
    for (const index of indexes) db.exec(index.sql);
  };
  widen("debt_ledger_entries", "'adjustment','not-repayment')", "'adjustment','not-repayment','interest-payment')");
  widen("debt_writes", "'notes','convert')", "'notes','convert','interest','undo-interest')");
}

function applyLoanTracking(db: SqliteDatabase): void {
  addColumnIfMissing(db, "debts", "tracking_start_due_date", "text CHECK (tracking_start_due_date IS NULL OR length(tracking_start_due_date) = 10)");
  addColumnIfMissing(db, "debts", "opening_observation_id", "text");
  addColumnIfMissing(db, "debts", "principal_note_suffix", "text NOT NULL DEFAULT '' CHECK (length(principal_note_suffix) <= 100)");
  addColumnIfMissing(db, "debts", "interest_note_suffix", "text NOT NULL DEFAULT '#interest' CHECK (length(interest_note_suffix) <= 100)");
  addColumnIfMissing(db, "debts", "missing_grace_days", "integer NOT NULL DEFAULT 5 CHECK (typeof(missing_grace_days) = 'integer' AND missing_grace_days BETWEEN 0 AND 60)");
  if (tableExists(db, "debt_future_assumptions")) {
    addColumnIfMissing(db, "debt_future_assumptions", "enabled", "integer NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1))");
    // Extra payments recorded from Actual were stored as events; the Loan Ledger reads them from Actual now.
    db.exec("DELETE FROM debt_future_assumptions WHERE assumption_kind = 'extra-repayment' AND recurrence_json IS NULL AND note = 'Extra payment recorded from Actual'");
  }
  for (const statement of LOAN_TRACKING_TABLES_SQL) db.exec(statement);
  if (tableExists(db, "debt_match_rules") && tableExists(db, "debts")) carryOverRepaymentRules(db);
  // The old repayment workflow's tables (postings, their leases, matching rules and transaction links) are not read any
  // more: the Loan Ledger reads Actual, and writes are journaled in debt_writes. Children first, so no foreign key fails.
  for (const table of OLD_POSTING_TABLES) db.exec(`DROP TABLE IF EXISTS ${table}`);
}

/** Dropped by v60, in this order. */
export const OLD_POSTING_TABLES = ["debt_transaction_links", "debt_posting_leases", "financial_postings", "debt_match_rules"] as const;

function carryOverRepaymentRules(db: SqliteDatabase): void {
  // An old repayment rule named the account payments come from; that becomes a payment rule ("Account is X").
  const rules = db.prepare("SELECT r.id AS ruleId, r.debt_id AS debtId, d.budget_sync_id AS budget, r.conditions_json AS json FROM debt_match_rules r JOIN debts d ON d.id = r.debt_id WHERE r.purpose = 'repayment'").all<{ ruleId: string; debtId: string; budget: string; json: string }>();
  const insert = db.prepare("INSERT OR IGNORE INTO debt_payment_rules (id, debt_id, budget_sync_id, name, match, conditions, created_at, updated_at) VALUES (?, ?, ?, ?, 'all', ?, ?, ?)");
  const now = new Date().toISOString();
  for (const rule of rules) {
    let items: Array<{ kind?: string; accountId?: string; payeeId?: string; operator?: string }> = [];
    try { items = (JSON.parse(rule.json) as { items?: typeof items }).items ?? []; } catch { continue; }
    const conditions = [
      ...items.filter((i) => i.kind === "source-account" && i.accountId).map((i) => ({ field: "account", operator: "equals", value: i.accountId })),
      ...items.filter((i) => i.kind === "payee" && i.operator === "exact" && i.payeeId).map((i) => ({ field: "payee", operator: "equals", value: i.payeeId })),
    ];
    // A rule that also limited the amount would become wider here (the new rules have no amount condition), so it is left behind.
    if (items.some((i) => i.kind === "amount")) continue;
    // An account alone would take every payment from it; only a rule that also names a payee is carried over.
    if (!conditions.some((c) => c.field === "payee")) continue;
    insert.run(`migrated-${rule.ruleId}`, rule.debtId, rule.budget, "Repayments", JSON.stringify(conditions), now, now);
  }
}

/**
 * Columns that were added to a migration after that migration had already run
 * somewhere (the v18 `running_since` case, again). Such a database records the
 * version as done and never receives the column, and the first write that
 * names it fails ("table debts has no column named ...").
 *
 * Applied by the next migration and, because that migration may itself have
 * already run on a development database built from intermediate code, also on
 * every open. Idempotent and narrow: only the listed columns, only when the
 * table exists and the column is missing.
 */
function repairSchemaDrift(db: SqliteDatabase): void {
  if (tableExists(db, "debts")) addColumnIfMissing(db, "debts", "drift_accepted_fingerprint", "text");
}

function applyOffsetFundingStart(db: SqliteDatabase): void {
  addColumnIfMissing(db, "debt_offset_links", "fund_scheduled_repayments_from", "text");
}

function applyOffsetFundedRepayments(db: SqliteDatabase): void {
  addColumnIfMissing(
    db,
    "debt_offset_links",
    "fund_scheduled_repayments",
    "integer NOT NULL DEFAULT 0 CHECK (typeof(fund_scheduled_repayments) = 'integer' AND fund_scheduled_repayments IN (0, 1))"
  );
}

function applyOffsetAssumptionKinds(db: SqliteDatabase): void {
  if (!tableExists(db, "debt_future_assumptions")) return;
  const nextSql = DEBT_FUTURE_ASSUMPTION_TABLE_SQL.replace(
    "CREATE TABLE IF NOT EXISTS debt_future_assumptions",
    "CREATE TABLE debt_future_assumptions_v39"
  );
  db.exec(nextSql);
  db.exec(`
    INSERT INTO debt_future_assumptions_v39
      (id, debt_id, assumption_kind, effective_from, recurrence_json, amount_minor,
       fee_treatment, offset_account_id, note, created_at, updated_at)
    SELECT id, debt_id, assumption_kind, effective_from, recurrence_json, amount_minor,
           fee_treatment, offset_account_id, note, created_at, updated_at
      FROM debt_future_assumptions
  `);
  db.exec("DROP TABLE debt_future_assumptions");
  db.exec("ALTER TABLE debt_future_assumptions_v39 RENAME TO debt_future_assumptions");
  const index = ASSETS_DEBT_V38_INDEX_SQL.find((statement) => statement.includes("idx_debt_future_assumptions_debt"));
  if (index) db.exec(index);
}

function applyCredentialStore(db: SqliteDatabase): void {
  db.exec(`
CREATE TABLE IF NOT EXISTS credentials (
  domain text NOT NULL CHECK (domain IN ('passphrase', 'operator')),
  ref text NOT NULL,
  kind text NOT NULL,
  label text NOT NULL DEFAULT '',
  ciphertext text NOT NULL,
  iv text NOT NULL,
  auth_tag text NOT NULL,
  key_id text NOT NULL DEFAULT 'v1',
  created_at text NOT NULL,
  updated_at text NOT NULL,
  PRIMARY KEY (domain, ref)
);
CREATE TABLE IF NOT EXISTS remembered_servers (
  server_fingerprint text PRIMARY KEY,
  mode text NOT NULL,
  base_url text NOT NULL,
  label text NOT NULL DEFAULT '',
  created_at text NOT NULL,
  updated_at text NOT NULL
);
CREATE TABLE IF NOT EXISTS unattended_connections (
  connection_fingerprint text PRIMARY KEY,
  server_fingerprint text NOT NULL,
  mode text NOT NULL,
  base_url text NOT NULL,
  budget_sync_id text NOT NULL,
  label text NOT NULL DEFAULT '',
  created_at text NOT NULL,
  updated_at text NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_unattended_connections_server ON unattended_connections(server_fingerprint);
`);

  // Remembered servers: metadata to its own table, the sealed secret to the
  // passphrase domain under the server's ref.
  if (tableExists(db, "server_credentials")) {
    db.exec(`
INSERT OR IGNORE INTO remembered_servers (server_fingerprint, mode, base_url, label, created_at, updated_at)
  SELECT server_fingerprint, mode, base_url, label, created_at, updated_at FROM server_credentials;
INSERT OR IGNORE INTO credentials (domain, ref, kind, label, ciphertext, iv, auth_tag, created_at, updated_at)
  SELECT 'passphrase', 'server:' || server_fingerprint, 'server-login', label, ciphertext, iv, auth_tag, created_at, updated_at
  FROM server_credentials;
DROP TABLE server_credentials;
`);
  }

  if (tableExists(db, "budget_encryption_credentials")) {
    db.exec(`
INSERT OR IGNORE INTO credentials (domain, ref, kind, label, ciphertext, iv, auth_tag, created_at, updated_at)
  SELECT 'passphrase', 'budget:' || server_fingerprint || ':' || budget_sync_id, 'budget-encryption-password',
         label, ciphertext, iv, auth_tag, created_at, updated_at
  FROM budget_encryption_credentials;
DROP TABLE budget_encryption_credentials;
`);
  }

  // Backup secrets keep the refs their destinations and policies point at.
  if (tableExists(db, "backup_credentials")) {
    db.exec(`
INSERT OR IGNORE INTO credentials (domain, ref, kind, label, ciphertext, iv, auth_tag, created_at, updated_at)
  SELECT 'operator', ref, CASE kind WHEN 'passphrase' THEN 'backup-passphrase' ELSE kind END,
         label, ciphertext, iv, auth_tag, created_at, updated_at
  FROM backup_credentials;
DROP TABLE backup_credentials;
`);
  }

  // Unattended connections were stored one secret per budget. Their sealed
  // `{ apiKey, encryptionPassword }` blobs are kept whole as legacy rows,
  // because splitting them into one server secret and a per-budget password
  // needs the key; `unattendedCredentials` does that once the key is present.
  // The server fingerprint is computed here, by the app's own function - it is
  // a hash, so SQL cannot derive it.
  if (tableExists(db, "sync_credentials")) {
    const rows = db
      .prepare(
        "SELECT connection_fingerprint, mode, base_url, budget_sync_id, label, ciphertext, iv, auth_tag, created_at, updated_at FROM sync_credentials"
      )
      .all<{
        connection_fingerprint: string;
        mode: string;
        base_url: string;
        budget_sync_id: string;
        label: string;
        ciphertext: string;
        iv: string;
        auth_tag: string;
        created_at: string;
        updated_at: string;
      }>();
    const insertConnection = db.prepare(
      `INSERT OR IGNORE INTO unattended_connections (
         connection_fingerprint, server_fingerprint, mode, base_url, budget_sync_id, label, created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    );
    const insertLegacySecret = db.prepare(
      `INSERT OR IGNORE INTO credentials (domain, ref, kind, label, ciphertext, iv, auth_tag, created_at, updated_at)
       VALUES ('operator', ?, 'legacy-http-connection', ?, ?, ?, ?, ?, ?)`
    );
    for (const row of rows) {
      insertConnection.run(
        row.connection_fingerprint,
        serverFingerprint({ mode: row.mode as ConnectionMode, baseUrl: row.base_url }),
        row.mode,
        row.base_url,
        row.budget_sync_id,
        row.label,
        row.created_at,
        row.updated_at
      );
      insertLegacySecret.run(
        `legacy:${row.connection_fingerprint}`,
        row.label,
        row.ciphertext,
        row.iv,
        row.auth_tag,
        row.created_at,
        row.updated_at
      );
    }
    db.exec("DROP TABLE sync_credentials");
  }
}

function applyServerLeasesAndRunInput(db: SqliteDatabase): void {
  db.exec(`
CREATE TABLE IF NOT EXISTS server_request_leases (
  server_key text PRIMARY KEY,
  holder text NOT NULL,
  acquired_at text NOT NULL,
  expires_at_ms integer NOT NULL
);
`);
  if (tableExists(db, "automation_runs")) {
    addColumnIfMissing(db, "automation_runs", "input_json", "text");
  }
}

function applyAlreadySyncedRunItemPurge(db: SqliteDatabase): void {
  if (!tableExists(db, "sync_flow_run_items")) return;
  if (!columnExists(db, "sync_flow_run_items", "classification")) return;
  db.exec("DELETE FROM sync_flow_run_items WHERE classification = 'already_synced'");
}

function applySyncFlowRunItemsLegIdRepair(db: SqliteDatabase): void {
  if (!tableExists(db, "sync_flow_run_items")) return;
  // Only unsafe to keep when the table it points to is actually gone; if
  // sync_flow_legs still exists here, v31 hasn't run yet and will handle it.
  if (tableExists(db, "sync_flow_legs")) return;
  if (columnExists(db, "sync_flow_run_items", "leg_id")) {
    db.exec("ALTER TABLE sync_flow_run_items DROP COLUMN leg_id");
  }
}

function applySyncFlowLegsCollapse(db: SqliteDatabase): void {
  if (!tableExists(db, "sync_flows")) return;

  // sync_mappings.flow_id, sync_flow_runs.flow_id, and
  // sync_flow_run_items.flow_id all hold a live FK to this table (CASCADE for
  // sync_mappings). A rename-based rebuild (the pattern used elsewhere in this
  // file) is unsafe here: SQLite rewrites every dependent's FK clause to
  // follow the rename, and then dropping the renamed-away table fires their
  // ON DELETE actions against every row as if each flow had really been
  // deleted - wiping every mapping via the CASCADE. `foreign_keys` can't be
  // toggled off mid-transaction to work around it (runMigrations runs the
  // whole chain in one), so this stays a pure ADD COLUMN + backfill instead -
  // sync_flows itself is never renamed or recreated, so nothing depending on
  // it is ever at risk.
  const defaultEnvelope = '{"version":1,"data":{}}';
  for (const column of ["source_ref_json", "target_ref_json", "filter_json", "transform_json", "options_json"]) {
    addColumnIfMissing(db, "sync_flows", column, `text NOT NULL DEFAULT '${defaultEnvelope}'`);
  }

  if (tableExists(db, "sync_flow_legs")) {
    // The UI has only ever created one leg per flow, but createSyncFlow's old
    // input validation never enforced that - a flow built by a direct API
    // call, never through the UI, could in principle have more than one.
    // Backfilling only ever reads the first (by position) either way, so
    // failing loudly here beats silently dropping a real second leg with no
    // record it ever existed.
    const multiLeg = db
      .prepare("SELECT flow_id, COUNT(*) AS n FROM sync_flow_legs GROUP BY flow_id HAVING n > 1")
      .all() as Array<{ flow_id: string; n: number }>;
    if (multiLeg.length > 0) {
      const ids = multiLeg.map((row) => row.flow_id).join(", ");
      const quoted = multiLeg.map((row) => `'${row.flow_id.replace(/'/g, "''")}'`).join(", ");
      // Refusing to open is the same posture as the "schema is newer than this
      // app" check above: a data problem nobody can see is worse than a stop.
      // But a stop has to be actionable, and the app is down at this point, so
      // the way out cannot be anywhere inside it - the statements go here.
      throw new AppDbUnavailableError(
        `Cannot collapse sync_flow_legs: flow(s) ${ids} have more than one leg, and only the first would survive. ` +
          "This was never reachable through the UI, so it means a flow was created by calling the API directly. " +
          "To resolve it, open the database with the sqlite3 CLI and inspect them:\n" +
          `  SELECT * FROM sync_flow_legs WHERE flow_id IN (${quoted}) ORDER BY flow_id, position;\n` +
          "Keep whichever leg each flow should actually use (the upgrade keeps the lowest position) and delete the rest, e.g.:\n" +
          `  DELETE FROM sync_flow_legs WHERE flow_id IN (${quoted}) AND position > 0;\n` +
          "Bench starts normally once every flow has at most one."
      );
    }

    db.exec(`
      UPDATE sync_flows
      SET (source_ref_json, target_ref_json, filter_json, transform_json, options_json) = (
        SELECT source_ref_json, target_ref_json, filter_json, transform_json, options_json
          FROM sync_flow_legs
         WHERE flow_id = sync_flows.id
         ORDER BY position ASC
         LIMIT 1
      )
      WHERE EXISTS (SELECT 1 FROM sync_flow_legs WHERE flow_id = sync_flows.id)
    `);

    // sync_flow_run_items.leg_id references sync_flow_legs and nothing has
    // ever written it (grep confirms no caller sets it) - but a FK column
    // referencing a table that no longer exists breaks every future insert
    // into sync_flow_run_items, even inserting NULL for it, once the
    // referenced table is gone. Drop the column first, then the table.
    if (columnExists(db, "sync_flow_run_items", "leg_id")) {
      db.exec("ALTER TABLE sync_flow_run_items DROP COLUMN leg_id");
    }
    db.exec("DROP TABLE sync_flow_legs");
  }
}

// The v30 shape: identical to AUTOMATION_RUN_TABLE_SQL except automation_id
// is ON DELETE SET NULL. Defined locally rather than reusing that (v18)
// constant - AGENTS.md: "Never rewrite a migration that may have shipped."
const AUTOMATION_RUN_TABLE_V30_SQL = `
CREATE TABLE automation_runs (
  id text PRIMARY KEY,
  automation_id text REFERENCES automation_definitions(id) ON DELETE SET NULL,
  type text NOT NULL,
  status text NOT NULL,
  started_at text NOT NULL,
  finished_at text,
  trigger text NOT NULL DEFAULT 'schedule',
  attempt integer NOT NULL DEFAULT 1,
  execution_mode text NOT NULL DEFAULT 'server',
  result_json text,
  rollup_json text,
  error_json text
);
`;

function applyAutomationRunsDeleteSetNull(db: SqliteDatabase): void {
  if (!tableExists(db, "automation_runs")) return;
  db.exec("ALTER TABLE automation_runs RENAME TO automation_runs_old");
  db.exec(AUTOMATION_RUN_TABLE_V30_SQL);
  db.exec(`
    INSERT INTO automation_runs
      (id, automation_id, type, status, started_at, finished_at, trigger,
       attempt, execution_mode, result_json, rollup_json, error_json)
    SELECT id, automation_id, type, status, started_at, finished_at, trigger,
           attempt, execution_mode, result_json, rollup_json, error_json
    FROM automation_runs_old
  `);
  db.exec("DROP TABLE automation_runs_old");
  // Dropping the table dropped its index; the other AUTOMATION_INDEX_SQL
  // entry (automation_definitions) is untouched and unrelated to this rebuild.
  for (const statement of AUTOMATION_INDEX_SQL) {
    if (statement.includes("ON automation_runs")) db.exec(statement);
  }
}

function applyPdfStatementLayouts(db: SqliteDatabase): void {
  for (const table of [
    "pdf_detection_account_banks",
    "pdf_detection_account_profiles",
    "pdf_detection_profiles",
    "pdf_detection_banks",
  ]) {
    db.exec(`DROP TABLE IF EXISTS ${table}`);
  }
  db.exec(PDF_STATEMENT_LAYOUT_TABLE_SQL);
  db.exec(PDF_STATEMENT_LAYOUT_ACCOUNT_TABLE_SQL);
  for (const statement of PDF_STATEMENT_LAYOUT_INDEX_SQL) db.exec(statement);
}

function applyPdfDetectionDirectProfileAssignments(db: SqliteDatabase): void {
  db.exec(PDF_DETECTION_ACCOUNT_PROFILE_TABLE_SQL);
  if (tableExists(db, "pdf_detection_account_banks")) {
    db.exec(
      `INSERT OR REPLACE INTO pdf_detection_account_profiles
         (budget_sync_id, account_id, profile_id, updated_at)
       SELECT association.budget_sync_id,
              association.account_id,
              COALESCE(association.preferred_profile_id, bank.default_profile_id),
              association.updated_at
         FROM pdf_detection_account_banks association
         JOIN pdf_detection_banks bank ON bank.id = association.bank_id
        WHERE COALESCE(association.preferred_profile_id, bank.default_profile_id) IS NOT NULL`
    );
  }
  db.exec(
    "CREATE INDEX IF NOT EXISTS idx_pdf_detection_account_profile ON pdf_detection_account_profiles(profile_id)"
  );
}

function applyPdfDetectionPreferredProfileColumn(db: SqliteDatabase): void {
  if (!tableExists(db, "pdf_detection_account_banks")) return;
  addColumnIfMissing(
    db,
    "pdf_detection_account_banks",
    "preferred_profile_id",
    "text REFERENCES pdf_detection_profiles(id) ON DELETE SET NULL"
  );
}

function applyReconciliationStatementFormatColumn(db: SqliteDatabase): void {
  // Guarded on the table, not just the column: a database stamped at a version
  // it never fully reached — the v18 branch-build case repaired above — can
  // arrive here without `reconciliation_sessions` at all, and an unguarded
  // ALTER would fail the whole upgrade. Where the table is missing, the base
  // schema creates it with this column already in place.
  if (!tableExists(db, "reconciliation_sessions")) return;
  addColumnIfMissing(db, "reconciliation_sessions", "statement_format", "text");
}

function applyReconciliationCardStatementColumn(db: SqliteDatabase): void {
  // Guarded on the table like the statement-format column: where it is missing, the base schema creates it.
  if (!tableExists(db, "reconciliation_sessions")) return;
  addColumnIfMissing(db, "reconciliation_sessions", "card_statement_id", "text");
}

function applyAutomationClaimColumn(db: SqliteDatabase): void {
  addColumnIfMissing(db, "automation_definitions", "running_since", "text");
}

/**
 * RD-072: statement rows, saved profiles and apply configs move to the
 * canonical import model.
 *
 * A table rebuild rather than added columns, because `description` was `NOT
 * NULL` and would have to go on being written forever — leaving two names for
 * the same channel and no way to tell which one a reader should trust. The
 * feature is days old with no adoption, so the honest migration is the one that
 * leaves a single correct schema behind.
 *
 * Idempotent by inspection: a database created after this change already has
 * the new shape (the table SQL in `schema.ts` is the current one), so the
 * rebuild only runs where the old columns are actually present.
 */
function applyReconciliationImportSemantics(db: SqliteDatabase): void {
  if (
    tableExists(db, "reconciliation_statement_rows") &&
    !columnExists(db, "reconciliation_statement_rows", "imported_payee")
  ) {
    db.exec(
      "ALTER TABLE reconciliation_statement_rows RENAME TO reconciliation_statement_rows_old"
    );
    db.exec(RECONCILIATION_STATEMENT_ROW_TABLE_SQL);
    db.exec(`
      INSERT INTO reconciliation_statement_rows
        (id, session_id, source_row_number, posted_date, amount, imported_payee, bank_notes,
         bank_reference, external_id, transaction_date, original_amount, original_currency,
         fingerprint, raw_json)
      SELECT id, session_id, source_row_number, posted_date, amount, description, NULL,
             reference, NULL, transaction_date, original_amount, original_currency,
             fingerprint, raw_json
      FROM reconciliation_statement_rows_old
    `);
    db.exec("DROP TABLE reconciliation_statement_rows_old");
    // Dropping the table dropped its indexes; only those are recreated, since
    // the other tables' indexes are untouched and re-running them all would
    // depend on tables this step has no business requiring.
    for (const statement of RECONCILIATION_INDEX_SQL) {
      if (statement.includes("ON reconciliation_statement_rows")) db.exec(statement);
    }
  }

  migrateReconciliationJson(
    db,
    "reconciliation_profiles",
    "mapping_json",
    migrateProfileMapping
  );
  migrateReconciliationJson(
    db,
    "reconciliation_sessions",
    "apply_config_json",
    migrateApplyConfig
  );
}

/** Rewrite one JSON column row by row, leaving anything unparseable alone. */
function migrateReconciliationJson(
  db: SqliteDatabase,
  table: string,
  column: string,
  transform: (value: Record<string, unknown>) => Record<string, unknown> | null
): void {
  if (!tableExists(db, table) || !columnExists(db, table, column)) return;

  const rows = db
    .prepare(`SELECT id, ${column} AS value FROM ${table} WHERE ${column} IS NOT NULL`)
    .all<{ id: string; value: string }>();

  const update = db.prepare(`UPDATE ${table} SET ${column} = ? WHERE id = ?`);
  for (const row of rows) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(row.value);
    } catch {
      // Not our problem to fix here: the app reads these defensively, and
      // failing the whole migration over one corrupt row would be worse.
      continue;
    }
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) continue;
    const next = transform(parsed as Record<string, unknown>);
    if (next) update.run(JSON.stringify(next), row.id);
  }
}

/** Saved column mapping → `StatementParseConfig` (RD-072 §2.5). */
function migrateProfileMapping(
  mapping: Record<string, unknown>
): Record<string, unknown> | null {
  if (mapping.columns !== undefined || mapping.format !== undefined) return null;

  const { date, description, amount, debit, credit, reference, ...rest } = mapping;
  return {
    ...rest,
    format: "delimited",
    columns: {
      date: date ?? 0,
      importedPayee: description ?? 1,
      notes: undefined,
      amount,
      debit,
      credit,
      reference,
    },
    swapPayeeAndMemo: false,
    fallbackPayeeToMemo: true,
  };
}

/**
 * `descriptionTarget` → independent payee/notes strategies (RD-072 §2.2).
 *
 * The old "notes" choice becomes "leave the payee to rules, put the bank's text
 * in the notes" — the same workflow, except the bank's text is now also
 * recorded as the imported payee, which is the point of the change.
 */
function migrateApplyConfig(config: Record<string, unknown>): Record<string, unknown> | null {
  if (config.payeeStrategy !== undefined) return null;

  const toNotes = config.descriptionTarget === "notes";
  const rest = { ...config };
  delete rest.descriptionTarget;
  return {
    ...rest,
    payeeStrategy: toNotes ? "leave-unset" : "imported-payee",
    notesStrategy: toNotes ? "imported-payee" : "bank-notes",
    enrichImportedPayee: true,
  };
}

function applyReconciliationSessionTag(db: SqliteDatabase): void {
  addColumnIfMissing(db, "reconciliation_sessions", "tag", "text");
}

function applyReconciliationApplyConfig(db: SqliteDatabase): void {
  addColumnIfMissing(db, "reconciliation_sessions", "apply_config_json", "text");
}

function applyReconciliationApplyResults(db: SqliteDatabase): void {
  addColumnIfMissing(db, "reconciliation_sessions", "apply_results_json", "text");
}

function applyReconciliationOriginalAmounts(db: SqliteDatabase): void {
  addColumnIfMissing(db, "reconciliation_statement_rows", "transaction_date", "text");
  addColumnIfMissing(db, "reconciliation_statement_rows", "original_amount", "integer");
  addColumnIfMissing(db, "reconciliation_statement_rows", "original_currency", "text");
}

function nowIso(): string {
  return new Date().toISOString();
}

function tableExists(db: SqliteDatabase, tableName: string): boolean {
  const row = db
    .prepare("SELECT COUNT(*) AS count FROM sqlite_schema WHERE type = 'table' AND name = ?")
    .get<{ count: number }>(tableName);
  return Number(row?.count ?? 0) > 0;
}

function metaValue(db: SqliteDatabase, key: string): string | null {
  if (!tableExists(db, "app_meta")) return null;
  const row = db
    .prepare("SELECT value FROM app_meta WHERE key = ?")
    .get<{ value: string }>(key);
  return row?.value ?? null;
}

function currentSchemaVersion(db: SqliteDatabase): number {
  const raw = metaValue(db, "schema_version");
  if (raw === null) return 0;

  const version = Number(raw);
  if (!Number.isInteger(version) || version < 0) {
    throw new AppDbUnavailableError(`Invalid app database schema_version: ${raw}`);
  }
  return version;
}

function upsertMeta(db: SqliteDatabase, key: string, value: string, updatedAt: string): void {
  db.prepare(
    `INSERT INTO app_meta (key, value, updated_at)
     VALUES (?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET
       value = excluded.value,
       updated_at = excluded.updated_at`
  ).run(key, value, updatedAt);
}

function insertMetaIfMissing(db: SqliteDatabase, key: string, value: string, updatedAt: string): void {
  db.prepare(
    `INSERT INTO app_meta (key, value, updated_at)
     VALUES (?, ?, ?)
     ON CONFLICT(key) DO NOTHING`
  ).run(key, value, updatedAt);
}

export function readMigrationMeta(db: SqliteDatabase): AppDbMigrationMeta {
  return {
    schemaVersion: currentSchemaVersion(db),
    createdAt: metaValue(db, "created_at"),
    lastMigratedAt: metaValue(db, "last_migrated_at"),
  };
}

export function runMigrations(db: SqliteDatabase): AppDbMigrationMeta {
  const currentVersion = currentSchemaVersion(db);
  if (currentVersion > LATEST_SCHEMA_VERSION) {
    throw new AppDbUnavailableError(
      `App database schema ${currentVersion} is newer than this app supports (${LATEST_SCHEMA_VERSION})`
    );
  }

  const pending = MIGRATIONS.filter((migration) => migration.version > currentVersion);
  if (pending.length === 0) {
    if (currentVersion >= 43) repairSchemaDrift(db);
    return readMigrationMeta(db);
  }

  const migrate = db.transaction(() => {
    for (const migration of pending) {
      // v60 drops this obsolete table, but SQLite's RESTRICT self-reference can
      // prevent the drop. Clear it only while v60 is pending, in its transaction.
      if (migration.version === 60 && tableExists(db, "financial_postings")) {
        db.exec("DROP TRIGGER IF EXISTS financial_postings_identity_immutable");
        db.exec("UPDATE financial_postings SET reversal_of = NULL WHERE reversal_of IS NOT NULL");
      }
      if (migration.apply) {
        migration.apply(db);
      } else {
        for (const statement of migration.statements ?? []) {
          db.exec(statement);
        }
      }

      const migratedAt = nowIso();
      insertMetaIfMissing(db, "created_at", migratedAt, migratedAt);
      upsertMeta(db, "schema_version", String(migration.version), migratedAt);
      upsertMeta(db, "last_migrated_at", migratedAt, migratedAt);
    }
  });

  migrate();
  return readMigrationMeta(db);
}
