import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { DEFAULT_PDF_PARSER_GUIDANCE } from "@/lib/reconciliation/statement/pdf/model";
import { startDebtWrite } from "./debtTrackingRepository";
import { getAppDb, resetAppDbForTests } from "./connection";
import { getBackupCredential, listBackupCredentialMeta, upsertBackupCredential } from "@/lib/credentials/backupSecrets";
import {
  getBudgetEncryptionPassword,
  getServerCredential,
  listServerCredentialMeta,
} from "@/lib/credentials/rememberedCredentials";
import { getSyncCredential, listSyncCredentialMeta } from "@/lib/credentials/unattendedCredentials";
import { sealSecret, sealWithKey } from "@/lib/sync/vault";
import { connectionFingerprint, serverFingerprint } from "@/lib/sync/connectionRef";
import { randomBytes } from "node:crypto";
import { LATEST_SCHEMA_VERSION, runMigrations } from "./migrations";
import { applyAccountClassChanges, listAccountClasses } from "./accountClassRepository";
import { classMapsFromRecords, resolveAccountClass } from "@/lib/account-class";
import type { SqliteDatabase } from "./types";
import { getLastSnapshotAt, recordSnapshotUploaded } from "./budgetRuntimeStateRepository";
import {
  getReconciliationSession,
  listReconciliationProfiles,
  listStatementRows,
  updateReconciliationSession,
} from "./reconciliationRepository";
import {
  createPayeeCleanupSuppression,
  listPayeeCleanupSuppressions,
} from "./payeeCleanupSuppressionRepository";
import {
  claimAutomation,
  createAutomation,
  deleteAutomation,
  getAutomation,
  listAutomations,
} from "./automationRepository";
import { createAutomationRun, getAutomationRun, listAutomationRuns } from "./automationRunRepository";
import {
  createBackupArtifact,
  getBackupArtifact,
  createBackupDestination,
  listArtifactLocations,
  listBackupDestinations,
  recordArtifactLocation,
} from "./backupRepository";
import {
  deletePdfStatementLayout,
  listPdfStatementLayouts,
  savePdfStatementLayout,
} from "./pdfStatementLayoutRepository";
import { createPdfLayoutProfile, parsePdfStatementPages } from "@/lib/reconciliation/statement/pdf";
import { getSyncFlow } from "./syncFlowRepository";
import { getAllSyncMappingsForFlow } from "./syncMappingRepository";
import { listSyncFlowRuns } from "./syncRunRepository";
import { insertDebt } from "./debtRepository";
import { listDebtOffsetLinks } from "./debtOffsetLinkRepository";
import { listDebtAssumptions, replaceDebtAssumptions } from "./debtAssumptionRepository";
import { ACCOUNT_CLASS_TABLE_SQL, ACCOUNT_FLAGS_TABLE_SQL, ACCOUNT_REPORTING_TABLE_SQL, CASH_BUFFER_SETTINGS_TABLE_SQL, ASSETS_DEBT_V38_INDEX_SQL, ASSETS_DEBT_V42_INDEX_SQL, ASSETS_DEBT_V43_INDEX_SQL, ASSETS_DEBT_V44_INDEX_SQL, ASSETS_DEBT_V44_TRIGGER_SQL, DEBT_FUTURE_ASSUMPTION_TABLE_SQL, DEBT_MATCH_RULE_TABLE_SQL, DEBT_TRANSACTION_LINK_TABLE_SQL, FINANCIAL_POSTING_TABLE_SQL } from "./schema";
import { OLD_POSTING_TABLES } from "./migrations";

/**
 * Upgrading a database that already holds real work.
 *
 * Every migration so far has been additive, and the tests assert that a *fresh*
 * database ends up at the latest version — which would still pass if an upgrade
 * path dropped a table on the way. A self-hosted install has months of sessions
 * in it, so the thing worth proving is that they survive.
 */

function olderDatabase(): { root: string; path: string } {
  const root = mkdtempSync(join(tmpdir(), "actual-bench-upgrade-"));
  const path = join(root, "metadata.sqlite");

  // A v14 database, built the way v14 built it: reconciliation_sessions with no
  // `tag` column, and a session already in it.
  const db = new Database(path);
  db.exec(`
    CREATE TABLE app_meta (key text PRIMARY KEY, value text NOT NULL, updated_at text NOT NULL);
    CREATE TABLE reconciliation_sessions (
      id text PRIMARY KEY,
      budget_sync_id text NOT NULL,
      account_id text NOT NULL,
      account_name text,
      profile_id text,
      status text NOT NULL,
      statement_name text,
      statement_start text,
      statement_end text,
      candidate_start text,
      candidate_end text,
      statement_fingerprint text,
      match_config_json text,
      totals_json text,
      apply_results_json text,
      apply_config_json text,
      created_at text NOT NULL,
      updated_at text NOT NULL,
      applied_at text
    );
  `);
  db.prepare("INSERT INTO app_meta (key, value, updated_at) VALUES (?, ?, ?)").run(
    "schema_version",
    "14",
    "2026-07-31T09:00:00.000Z"
  );
  db.prepare(
    `INSERT INTO reconciliation_sessions
       (id, budget_sync_id, account_id, account_name, status, statement_name, created_at, updated_at)
     VALUES ('sess-old', 'budget-1', 'acct-1', 'Global Money Credit Card', 'completed',
             'GMCC_JUL_2026.csv', '2026-07-31T09:00:00.000Z', '2026-07-31T09:30:00.000Z')`
  ).run();
  db.close();

  return { root, path };
}

/**
 * A v15 database holding a reconciliation done under the old import model:
 * statement rows with a single `description`, a saved column mapping, and an
 * apply config that made payee and notes an either/or choice.
 */
function v15Database(): { root: string; path: string } {
  const root = mkdtempSync(join(tmpdir(), "actual-bench-upgrade-v15-"));
  const path = join(root, "metadata.sqlite");

  const db = new Database(path);
  db.exec(`
    CREATE TABLE app_meta (key text PRIMARY KEY, value text NOT NULL, updated_at text NOT NULL);
    CREATE TABLE reconciliation_profiles (
      id text PRIMARY KEY,
      budget_sync_id text NOT NULL,
      account_id text NOT NULL,
      name text NOT NULL,
      mapping_json text NOT NULL,
      match_config_json text NOT NULL,
      created_at text NOT NULL,
      updated_at text NOT NULL
    );
    CREATE TABLE reconciliation_sessions (
      id text PRIMARY KEY,
      budget_sync_id text NOT NULL,
      account_id text NOT NULL,
      account_name text,
      profile_id text,
      status text NOT NULL,
      statement_name text,
      statement_start text,
      statement_end text,
      candidate_start text,
      candidate_end text,
      statement_fingerprint text,
      match_config_json text,
      totals_json text,
      apply_results_json text,
      apply_config_json text,
      tag text,
      created_at text NOT NULL,
      updated_at text NOT NULL,
      applied_at text
    );
    CREATE TABLE reconciliation_statement_rows (
      id text PRIMARY KEY,
      session_id text NOT NULL REFERENCES reconciliation_sessions(id) ON DELETE CASCADE,
      source_row_number integer NOT NULL,
      posted_date text NOT NULL,
      amount integer NOT NULL,
      description text NOT NULL,
      reference text,
      transaction_date text,
      original_amount integer,
      original_currency text,
      fingerprint text NOT NULL,
      raw_json text NOT NULL
    );
  `);
  db.prepare("INSERT INTO app_meta (key, value, updated_at) VALUES (?, ?, ?)").run(
    "schema_version",
    "15",
    "2026-08-11T09:00:00.000Z"
  );
  db.prepare(
    `INSERT INTO reconciliation_sessions
       (id, budget_sync_id, account_id, status, apply_config_json, created_at, updated_at)
     VALUES ('sess-v15', 'budget-1', 'acct-1', 'reviewing',
             '{"descriptionTarget":"notes","clearedTarget":"created"}',
             '2026-08-11T09:00:00.000Z', '2026-08-11T09:30:00.000Z')`
  ).run();
  db.prepare(
    `INSERT INTO reconciliation_statement_rows
       (id, session_id, source_row_number, posted_date, amount, description, reference,
        original_amount, original_currency, fingerprint, raw_json)
     VALUES ('row-1', 'sess-v15', 2, '2026-08-01', -12550, 'AMZN Mktp AE*23981', '88721',
             -2450, 'USD', 'fp-1', '{"Date":"2026-08-01"}')`
  ).run();
  db.prepare(
    `INSERT INTO reconciliation_profiles
       (id, budget_sync_id, account_id, name, mapping_json, match_config_json, created_at, updated_at)
     VALUES ('prof-1', 'budget-1', 'acct-1', 'GMCC statement',
             '{"date":0,"description":1,"amount":2,"reference":3,"dateFormat":"dmy","signConvention":"signed","decimalSeparator":".","minorUnitDigits":2,"detectOriginalCurrencyAmount":true}',
             '{}', '2026-08-11T09:00:00.000Z', '2026-08-11T09:00:00.000Z')`
  ).run();
  db.close();

  return { root, path };
}

describe("upgrading an existing database", () => {
  afterEach(() => {
    resetAppDbForTests();
  });

  it("brings a v14 database to the latest schema without losing its sessions", () => {
    const { root, path } = olderDatabase();
    try {
      const db = getAppDb(path);

      const version = db
        .prepare("SELECT value FROM app_meta WHERE key = ?")
        .get<{ value: string }>("schema_version");
      expect(Number(version?.value)).toBe(LATEST_SCHEMA_VERSION);

      const session = getReconciliationSession(db, "sess-old");
      expect(session).not.toBeNull();
      expect(session?.accountName).toBe("Global Money Credit Card");
      expect(session?.statementName).toBe("GMCC_JUL_2026.csv");
      expect(session?.status).toBe("completed");
      // The column the upgrade adds: absent before, and null rather than
      // missing afterwards, so reading a pre-existing session does not throw.
      expect(session?.tag).toBeNull();
    } finally {
      resetAppDbForTests();
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("moves a v15 reconciliation onto the canonical import model (RD-072)", () => {
    const { root, path } = v15Database();
    try {
      const db = getAppDb(path);

      // The statement row keeps everything it had, under the names that say
      // where each value goes in Actual.
      const [row] = listStatementRows(db, "sess-v15");
      expect(row).toMatchObject({
        sourceRowNumber: 2,
        postedDate: "2026-08-01",
        amount: -12550,
        importedPayee: "AMZN Mktp AE*23981",
        bankReference: "88721",
        originalAmount: -2450,
        originalCurrency: "USD",
        fingerprint: "fp-1",
      });
      expect(row.bankNotes).toBeNull();
      expect(row.raw).toEqual({ Date: "2026-08-01" });

      // The either/or setting becomes the two independent strategies that mean
      // the same thing — plus the provenance write it could not express.
      const session = getReconciliationSession(db, "sess-v15");
      expect(session?.applyConfig).toEqual({
        payeeStrategy: "leave-unset",
        notesStrategy: "imported-payee",
        clearedTarget: "created",
        enrichImportedPayee: true,
      });

      const [profile] = listReconciliationProfiles(db, "budget-1", "acct-1");
      expect(profile.mapping).toMatchObject({
        format: "delimited",
        dateFormat: "dmy",
        columns: { date: 0, importedPayee: 1, amount: 2, reference: 3 },
      });
    } finally {
      resetAppDbForTests();
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("adds the payee-cleanup suppression table to an older database (v17)", () => {
    // Purely additive, so the thing worth proving is that an install carrying
    // real reconciliation work gains the table without losing any of it.
    const { root, path } = olderDatabase();
    try {
      const db = getAppDb(path);

      const created = createPayeeCleanupSuppression(db, {
        budgetSyncId: "budget-1",
        kind: "not-duplicates",
        payeeIds: ["p1", "p2"],
        normalizedNames: ["EMIRATES", "EMIRATES NBD"],
        detectorIds: ["fuzzy-similarity"],
      });
      expect(listPayeeCleanupSuppressions(db, "budget-1")).toHaveLength(1);
      expect(created.budgetSyncId).toBe("budget-1");

      // The pre-existing session is still there.
      expect(getReconciliationSession(db, "sess-old")).not.toBeNull();
    } finally {
      resetAppDbForTests();
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("adds the automation tables to an older database (v18)", () => {
    // Additive too, and nothing is migrated onto the engine yet (PR-043c does
    // that), so an upgraded install should gain empty automation storage while
    // keeping every session it already had.
    const { root, path } = olderDatabase();
    try {
      const db = getAppDb(path);

      expect(listAutomations(db)).toHaveLength(0);
      expect(listAutomationRuns(db)).toHaveLength(0);

      const automation = createAutomation(db, {
        type: "budget-file-sync",
        name: "Nightly sync",
        scheduleKind: "interval",
        intervalMinutes: 30,
        targetRef: { version: 1, data: { flowId: "flow-1" } },
        config: { version: 1, data: {} },
      });
      createAutomationRun(db, { automationId: automation.id, type: "budget-file-sync" });

      expect(listAutomations(db)).toHaveLength(1);
      expect(listAutomationRuns(db, { automationId: automation.id })).toHaveLength(1);

      // The pre-existing reconciliation work is untouched.
      expect(getReconciliationSession(db, "sess-old")).not.toBeNull();
    } finally {
      resetAppDbForTests();
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("repairs a database that reached v18 from an intermediate branch build", () => {
    // The exact shape a dev server ended up in: v18 recorded, but the
    // automation tables created before `running_since` was added to them. Every
    // engine tick then failed with "no such column: running_since".
    const root = mkdtempSync(join(tmpdir(), "actual-bench-upgrade-v18-partial-"));
    const path = join(root, "metadata.sqlite");

    const seed = new Database(path);
    seed.exec(`
      CREATE TABLE app_meta (key text PRIMARY KEY, value text NOT NULL, updated_at text NOT NULL);
      CREATE TABLE automation_definitions (
        id text PRIMARY KEY,
        type text NOT NULL,
        name text NOT NULL,
        enabled integer NOT NULL DEFAULT 1,
        execution_mode text NOT NULL DEFAULT 'server',
        schedule_kind text NOT NULL DEFAULT 'interval',
        interval_minutes integer,
        cron_expression text,
        timezone text NOT NULL DEFAULT 'UTC',
        target_ref_json text NOT NULL,
        credential_ref text,
        config_json text NOT NULL,
        failure_policy_json text,
        consecutive_failures integer NOT NULL DEFAULT 0,
        auto_paused_at text,
        auto_pause_reason text,
        last_run_at text,
        last_success_at text,
        next_run_at text,
        created_at text NOT NULL,
        updated_at text NOT NULL
      );
      CREATE TABLE automation_runs (
        id text PRIMARY KEY,
        automation_id text REFERENCES automation_definitions(id) ON DELETE CASCADE,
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
    `);
    seed.prepare("INSERT INTO app_meta (key, value, updated_at) VALUES (?, ?, ?)").run(
      "schema_version",
      "18",
      "2026-08-25T18:30:55.405Z"
    );
    seed
      .prepare(
        `INSERT INTO automation_definitions
           (id, type, name, target_ref_json, config_json, created_at, updated_at)
         VALUES ('auto-1', 'budget-file-sync', 'Test 2', '{"version":1,"data":{}}',
                 '{"version":1,"data":{"flowId":"flow-1"}}', '2026-08-25T18:30:55.405Z',
                 '2026-08-25T18:30:55.405Z')`
      )
      .run();
    seed.close();

    try {
      const db = getAppDb(path);

      // The automation survives the repair, and the claim now works instead of
      // throwing on every tick.
      const [automation] = listAutomations(db);
      expect(automation.name).toBe("Test 2");
      expect(automation.runningSince).toBeNull();
      expect(claimAutomation(db, "auto-1", "2026-08-26T18:00:00.000Z")).toBe(true);
      expect(getAutomation(db, "auto-1")?.runningSince).toBe("2026-08-26T18:00:00.000Z");
    } finally {
      resetAppDbForTests();
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("repairs automation_runs' CASCADE delete on an older database (v30)", () => {
    // The exact shape every database had before this fix: automation_id
    // cascades away its runs on delete, contradicting the column's own
    // "denormalized so a run stays readable after its definition is deleted"
    // comment. Deleting the automation should orphan the run, not erase it.
    const root = mkdtempSync(join(tmpdir(), "actual-bench-upgrade-v29-cascade-"));
    const path = join(root, "metadata.sqlite");

    const seed = new Database(path);
    seed.exec(`
      CREATE TABLE app_meta (key text PRIMARY KEY, value text NOT NULL, updated_at text NOT NULL);
      CREATE TABLE automation_definitions (
        id text PRIMARY KEY,
        type text NOT NULL,
        name text NOT NULL,
        enabled integer NOT NULL DEFAULT 1,
        execution_mode text NOT NULL DEFAULT 'server',
        schedule_kind text NOT NULL DEFAULT 'interval',
        interval_minutes integer,
        cron_expression text,
        timezone text NOT NULL DEFAULT 'UTC',
        target_ref_json text NOT NULL,
        credential_ref text,
        config_json text NOT NULL,
        failure_policy_json text,
        consecutive_failures integer NOT NULL DEFAULT 0,
        auto_paused_at text,
        auto_pause_reason text,
        running_since text,
        last_run_at text,
        last_success_at text,
        next_run_at text,
        created_at text NOT NULL,
        updated_at text NOT NULL
      );
      CREATE TABLE automation_runs (
        id text PRIMARY KEY,
        automation_id text REFERENCES automation_definitions(id) ON DELETE CASCADE,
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
    `);
    const now = "2026-08-25T18:30:55.405Z";
    seed.prepare("INSERT INTO app_meta (key, value, updated_at) VALUES (?, ?, ?)").run("schema_version", "29", now);
    seed
      .prepare(
        `INSERT INTO automation_definitions
           (id, type, name, target_ref_json, config_json, created_at, updated_at)
         VALUES ('auto-1', 'budget-file-sync', 'Nightly sync', '{"version":1,"data":{}}',
                 '{"version":1,"data":{"flowId":"flow-1"}}', ?, ?)`
      )
      .run(now, now);
    seed
      .prepare(
        `INSERT INTO automation_runs (id, automation_id, type, status, started_at)
         VALUES ('run-1', 'auto-1', 'budget-file-sync', 'succeeded', ?)`
      )
      .run(now);
    seed.close();

    try {
      const db = getAppDb(path);

      expect(getAutomationRun(db, "run-1")?.automationId).toBe("auto-1");

      deleteAutomation(db, "auto-1");

      // The run survives, orphaned rather than cascaded away.
      const run = getAutomationRun(db, "run-1");
      expect(run).not.toBeNull();
      expect(run?.automationId).toBeNull();
      expect(run?.type).toBe("budget-file-sync");
    } finally {
      resetAppDbForTests();
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("adds backup storage to an older database (v20)", () => {
    // Additive, and nothing reads these tables yet, so an install carrying real
    // work should gain them without losing any of it.
    const { root, path } = olderDatabase();
    try {
      const db = getAppDb(path);

      const destination = createBackupDestination(db, {
        name: "NAS volume",
        kind: "local",
        config: { version: 1, data: { path: "/mnt/backups" } },
      });
      const artifact = createBackupArtifact(db, {
        kind: "budget",
        checksumSha256: "c".repeat(64),
        sizeBytes: 1024,
      });
      recordArtifactLocation(db, {
        artifactId: artifact.id,
        destinationId: destination.id,
        objectKey: "/mnt/backups/a.zip",
      });

      expect(listBackupDestinations(db)).toHaveLength(1);
      expect(listArtifactLocations(db, artifact.id)).toHaveLength(1);

      // The pre-existing reconciliation work is untouched.
      expect(getReconciliationSession(db, "sess-old")).not.toBeNull();
    } finally {
      resetAppDbForTests();
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("adds sealed backup credentials to an older database (v21)", () => {
    const { root, path } = olderDatabase();
    const previousKey = process.env.ACTUAL_BENCH_VAULT_KEY;
    process.env.ACTUAL_BENCH_VAULT_KEY = "test-vault-key";
    try {
      const db = getAppDb(path);

      upsertBackupCredential(db, {
        ref: "dest-1",
        kind: "s3",
        secret: { accessKeyId: "AKIA", secretAccessKey: "shh" },
      });

      expect(getBackupCredential(db, "dest-1")).toEqual({
        accessKeyId: "AKIA",
        secretAccessKey: "shh",
      });
      expect(getReconciliationSession(db, "sess-old")).not.toBeNull();
    } finally {
      resetAppDbForTests();
      rmSync(root, { recursive: true, force: true });
      if (previousKey === undefined) delete process.env.ACTUAL_BENCH_VAULT_KEY;
      else process.env.ACTUAL_BENCH_VAULT_KEY = previousKey;
    }
  });

  it("gives encrypted backups their own key reference (v23)", () => {
    // The reference cannot be derived from the rule, because deleting a rule
    // nulls the artifact's policy link — which is exactly when an old encrypted
    // copy needs to stay openable.
    const { root, path } = olderDatabase();
    try {
      const db = getAppDb(path);
      const artifact = createBackupArtifact(db, {
        kind: "budget",
        checksumSha256: "e".repeat(64),
        sizeBytes: 2048,
        encrypted: true,
        encryptionCredentialRef: "pol-1",
      });

      expect(getBackupArtifact(db, artifact.id)?.encryptionCredentialRef).toBe("pol-1");
      expect(getReconciliationSession(db, "sess-old")).not.toBeNull();
    } finally {
      resetAppDbForTests();
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("adds the statement format to an older database (v24)", () => {
    // Additive and nullable: a session imported before the column existed has
    // no answer, and deriving one from its filename would record a guess.
    const { root, path } = olderDatabase();
    try {
      const db = getAppDb(path);

      const existing = getReconciliationSession(db, "sess-old");
      expect(existing).not.toBeNull();
      expect(existing?.statementFormat).toBeNull();

      const updated = updateReconciliationSession(db, "sess-old", { statementFormat: "ofx" });
      expect(updated?.statementFormat).toBe("ofx");
    } finally {
      resetAppDbForTests();
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("replaces the PDF detection tables with statement layouts (v29)", () => {
    const db = new Database(":memory:");
    try {
      db.pragma("foreign_keys = ON");
      // The shape before: a bank as a row of its own, layouts hanging off it,
      // and two association tables between accounts and either.
      db.exec(`
        CREATE TABLE app_meta (key text PRIMARY KEY, value text NOT NULL, updated_at text NOT NULL);
        CREATE TABLE pdf_detection_banks (
          id text PRIMARY KEY,
          name text NOT NULL,
          default_profile_id text,
          created_at text NOT NULL,
          updated_at text NOT NULL
        );
        CREATE TABLE pdf_detection_profiles (
          id text PRIMARY KEY,
          bank_id text NOT NULL REFERENCES pdf_detection_banks(id) ON DELETE CASCADE,
          name text NOT NULL,
          profile_json text NOT NULL,
          created_at text NOT NULL,
          updated_at text NOT NULL
        );
        CREATE TABLE pdf_detection_account_profiles (
          budget_sync_id text NOT NULL,
          account_id text NOT NULL,
          profile_id text NOT NULL REFERENCES pdf_detection_profiles(id) ON DELETE CASCADE,
          updated_at text NOT NULL,
          PRIMARY KEY(budget_sync_id, account_id)
        );
        INSERT INTO app_meta VALUES ('schema_version', '28', '2026-09-19T00:00:00.000Z');
        INSERT INTO pdf_detection_banks VALUES ('bank', 'HSBC Bank', NULL, '2026-09-19T00:00:00.000Z', '2026-09-19T00:00:00.000Z');
        INSERT INTO pdf_detection_profiles VALUES ('card', 'bank', 'Credit card', '{}', '2026-09-19T00:00:00.000Z', '2026-09-19T00:00:00.000Z');
        INSERT INTO pdf_detection_account_profiles VALUES ('budget-a', 'card-account', 'card', '2026-09-19T00:00:00.000Z');
      `);

      runMigrations(db);

      const tables = db.prepare(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'pdf_%' ORDER BY name"
      ).all() as { name: string }[];
      expect(tables.map((table) => table.name)).toEqual([
        "pdf_statement_layout_accounts",
        "pdf_statement_layouts",
      ]);

      // The layouts themselves do not survive: they stored a statement period
      // and page-indexed areas, and the feature is unreleased, so they are
      // saved again from a statement rather than carried across.
      expect(db.prepare("SELECT COUNT(*) AS count FROM pdf_statement_layouts").get())
        .toEqual({ count: 0 });
    } finally {
      db.close();
    }
  });

  it("takes an account's assignment with the layout it points at (v29)", () => {
    const { root, path } = olderDatabase();
    try {
      const db = getAppDb(path);
      const layout = createPdfLayoutProfile({
        id: "layout-1",
        name: "Credit card",
        result: parsePdfStatementPages([{
          pageNumber: 1,
          width: 700,
          height: 800,
          items: [
            ["Transaction Date", 20, 740], ["Description", 120, 740], ["Amount", 480, 740],
            ["08/15/2026", 20, 700], ["ANON SHOP", 120, 700], ["USD -12.50", 480, 700],
          ].map(([text, x, y], index) => ({
            id: `item-${index}`,
            str: String(text),
            transform: [10, 0, 0, 10, Number(x), Number(y)],
            width: String(text).length * 6,
            height: 10,
          })),
        }], { guidance: { ...DEFAULT_PDF_PARSER_GUIDANCE, currency: "USD", dateFormat: "mdy" } }),
      });
      savePdfStatementLayout(db, {
        budgetSyncId: "budget-1",
        accountId: "acct-1",
        bankName: "HSBC Bank",
        layoutName: "Credit card",
        layout: { kind: "pdf-layout-v3", profile: layout },
        assignToAccount: true,
      });

      const catalog = listPdfStatementLayouts(db, "budget-1", "acct-1");
      expect(catalog.layouts).toHaveLength(1);
      expect(catalog.accountLayoutId).toBe(catalog.layouts[0]?.id);
      expect(getReconciliationSession(db, "sess-old")).not.toBeNull();

      // The assignment is a foreign key, so deleting the layout takes it.
      deletePdfStatementLayout(db, catalog.layouts[0]!.id);
      expect(listPdfStatementLayouts(db, "budget-1", "acct-1")).toEqual({
        layouts: [],
        accountLayoutId: null,
      });
    } finally {
      resetAppDbForTests();
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("is safe to run twice", () => {
    const { root, path } = olderDatabase();
    try {
      getAppDb(path);
      resetAppDbForTests();
      // Reopening runs the migration check again; an additive step that is not
      // guarded would fail here with "duplicate column name".
      const db = getAppDb(path);
      expect(getReconciliationSession(db, "sess-old")?.tag).toBeNull();
    } finally {
      resetAppDbForTests();
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("collapses sync_flow_legs into sync_flows without touching mappings or run history (v31)", () => {
    // The exact shape every database had before the collapse: a flow's route
    // lived in a separate sync_flow_legs row, and sync_mappings/sync_flow_runs
    // both hold a live FK to sync_flows. This is the scenario the migration's
    // own comment warns about: naively rebuilding sync_flows by renaming it
    // would make SQLite repoint those FKs at the renamed-away table, and
    // dropping that table would then CASCADE-delete every mapping. This test
    // proves that doesn't happen.
    const root = mkdtempSync(join(tmpdir(), "actual-bench-upgrade-v29-legs-"));
    const path = join(root, "metadata.sqlite");

    const seed = new Database(path);
    seed.pragma("foreign_keys = ON");
    seed.exec(`
      CREATE TABLE app_meta (key text PRIMARY KEY, value text NOT NULL, updated_at text NOT NULL);
      CREATE TABLE sync_flows (
        id text PRIMARY KEY,
        name text NOT NULL,
        enabled integer NOT NULL DEFAULT 1,
        flow_type text NOT NULL DEFAULT 'transaction_sync',
        description text,
        created_at text NOT NULL,
        updated_at text NOT NULL
      );
      CREATE TABLE sync_flow_legs (
        id text PRIMARY KEY,
        flow_id text NOT NULL REFERENCES sync_flows(id) ON DELETE CASCADE,
        position integer NOT NULL,
        source_ref_json text NOT NULL,
        target_ref_json text NOT NULL,
        filter_json text NOT NULL,
        transform_json text NOT NULL,
        options_json text NOT NULL,
        created_at text NOT NULL,
        updated_at text NOT NULL
      );
      CREATE TABLE sync_flow_runs (
        id text PRIMARY KEY,
        flow_id text REFERENCES sync_flows(id) ON DELETE SET NULL,
        status text NOT NULL,
        started_at text NOT NULL,
        finished_at text,
        summary_json text NOT NULL,
        error_json text,
        created_by_trigger text,
        source_snapshot_summary_json text,
        target_snapshot_summary_json text,
        counts_json text
      );
      CREATE TABLE sync_flow_run_items (
        id text PRIMARY KEY,
        run_id text NOT NULL REFERENCES sync_flow_runs(id) ON DELETE CASCADE,
        leg_id text REFERENCES sync_flow_legs(id) ON DELETE SET NULL,
        source_item_ref_json text NOT NULL,
        target_item_ref_json text,
        status text NOT NULL,
        message text,
        created_at text NOT NULL,
        flow_id text
      );
      CREATE TABLE sync_mappings (
        id text PRIMARY KEY,
        flow_id text NOT NULL REFERENCES sync_flows(id) ON DELETE CASCADE,
        source_connection_fingerprint text NOT NULL,
        source_budget_id text NOT NULL,
        source_account_id text,
        source_entity_type text NOT NULL,
        source_transaction_id text,
        source_split_id text,
        source_item_key text NOT NULL,
        source_fingerprint text NOT NULL,
        target_connection_fingerprint text NOT NULL,
        target_budget_id text NOT NULL,
        target_account_id text,
        target_entity_type text NOT NULL,
        target_transaction_id text,
        target_item_key text,
        target_fingerprint text,
        target_marker text,
        created_run_id text REFERENCES sync_flow_runs(id) ON DELETE SET NULL,
        status text NOT NULL,
        last_seen_at text,
        last_applied_at text,
        created_at text NOT NULL,
        updated_at text NOT NULL,
        UNIQUE(flow_id, source_item_key)
      );
    `);
    const now = "2026-08-25T18:30:55.405Z";
    seed.prepare("INSERT INTO app_meta (key, value, updated_at) VALUES (?, ?, ?)").run("schema_version", "29", now);
    seed
      .prepare(
        `INSERT INTO sync_flows (id, name, enabled, flow_type, description, created_at, updated_at)
         VALUES ('flow-1', 'Card sync', 1, 'transaction_sync', NULL, ?, ?)`
      )
      .run(now, now);
    seed
      .prepare(
        `INSERT INTO sync_flow_legs
           (id, flow_id, position, source_ref_json, target_ref_json, filter_json, transform_json, options_json, created_at, updated_at)
         VALUES ('leg-1', 'flow-1', 0, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        '{"version":1,"data":{"accountId":"acct-src"}}',
        '{"version":1,"data":{"accountId":"acct-tgt"}}',
        '{"version":1,"data":{}}',
        '{"version":1,"data":{"amountDirection":"same"}}',
        '{"version":1,"data":{"reviewPolicy":"manual_preview_required"}}',
        now,
        now
      );
    seed
      .prepare(
        `INSERT INTO sync_flow_runs (id, flow_id, status, started_at, summary_json)
         VALUES ('run-1', 'flow-1', 'applied', ?, '{"version":1,"data":{}}')`
      )
      .run(now);
    seed
      .prepare(
        `INSERT INTO sync_mappings
           (id, flow_id, source_connection_fingerprint, source_budget_id, source_entity_type,
            source_item_key, source_fingerprint, target_connection_fingerprint, target_budget_id,
            target_entity_type, target_transaction_id, status, created_at, updated_at)
         VALUES ('map-1', 'flow-1', 'src-fp', 'budget-src', 'transaction',
                 'txn:t1', 'fp1', 'tgt-fp', 'budget-tgt',
                 'transaction', 'target-1', 'active', ?, ?)`
      )
      .run(now, now);
    seed.close();

    try {
      const db = getAppDb(path);

      // The flow's route survived, backfilled from its one leg.
      const flow = getSyncFlow(db, "flow-1");
      expect(flow?.sourceRef.data).toMatchObject({ accountId: "acct-src" });
      expect(flow?.targetRef.data).toMatchObject({ accountId: "acct-tgt" });
      expect(flow?.transform.data).toMatchObject({ amountDirection: "same" });
      expect(flow?.options.data).toMatchObject({ reviewPolicy: "manual_preview_required" });

      // The mapping and run survive intact - not cascaded away.
      const mappings = getAllSyncMappingsForFlow(db, "flow-1");
      expect(mappings).toHaveLength(1);
      expect(mappings[0]?.targetTransactionId).toBe("target-1");

      const runs = listSyncFlowRuns(db, { flowId: "flow-1" });
      expect(runs).toHaveLength(1);
      expect(runs[0]?.flowId).toBe("flow-1");

      // sync_flow_legs is gone, and nothing has a dangling FK to it or to
      // anything else.
      const tables = db
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'sync_flow_legs'")
        .all();
      expect(tables).toHaveLength(0);
      expect(db.pragma("foreign_key_check")).toEqual([]);
    } finally {
      resetAppDbForTests();
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("refuses to silently drop a flow with more than one leg (v31)", () => {
    // The UI never created a second leg, but createSyncFlow's old validation
    // never enforced that - a direct API call could have. The migration must
    // fail loudly rather than quietly keep only one and discard the other.
    const root = mkdtempSync(join(tmpdir(), "actual-bench-upgrade-v29-multileg-"));
    const path = join(root, "metadata.sqlite");

    const seed = new Database(path);
    seed.exec(`
      CREATE TABLE app_meta (key text PRIMARY KEY, value text NOT NULL, updated_at text NOT NULL);
      CREATE TABLE sync_flows (
        id text PRIMARY KEY, name text NOT NULL, enabled integer NOT NULL DEFAULT 1,
        flow_type text NOT NULL DEFAULT 'transaction_sync', description text,
        created_at text NOT NULL, updated_at text NOT NULL
      );
      CREATE TABLE sync_flow_legs (
        id text PRIMARY KEY, flow_id text NOT NULL, position integer NOT NULL,
        source_ref_json text NOT NULL, target_ref_json text NOT NULL, filter_json text NOT NULL,
        transform_json text NOT NULL, options_json text NOT NULL,
        created_at text NOT NULL, updated_at text NOT NULL
      );
      CREATE TABLE sync_flow_runs (id text PRIMARY KEY, flow_id text, status text NOT NULL, started_at text NOT NULL, summary_json text NOT NULL);
      CREATE TABLE sync_flow_run_items (id text PRIMARY KEY, run_id text NOT NULL, leg_id text, source_item_ref_json text NOT NULL, status text NOT NULL, created_at text NOT NULL);
      CREATE TABLE sync_mappings (id text PRIMARY KEY, flow_id text NOT NULL);
    `);
    const now = "2026-08-25T18:30:55.405Z";
    seed.prepare("INSERT INTO app_meta (key, value, updated_at) VALUES (?, ?, ?)").run("schema_version", "29", now);
    seed
      .prepare(`INSERT INTO sync_flows (id, name, created_at, updated_at) VALUES ('flow-1', 'Two-leg flow', ?, ?)`)
      .run(now, now);
    for (const position of [0, 1]) {
      seed
        .prepare(
          `INSERT INTO sync_flow_legs
             (id, flow_id, position, source_ref_json, target_ref_json, filter_json, transform_json, options_json, created_at, updated_at)
           VALUES (?, 'flow-1', ?, '{"version":1,"data":{}}', '{"version":1,"data":{}}', '{"version":1,"data":{}}', '{"version":1,"data":{}}', '{"version":1,"data":{}}', ?, ?)`
        )
        .run(`leg-${position}`, position, now, now);
    }
    seed.close();

    try {
      expect(() => getAppDb(path)).toThrow(/more than one leg/);
    } finally {
      resetAppDbForTests();
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("clears out the already_synced run items an install has accumulated (v33)", () => {
    // What a real install looks like after an unattended flow has been ticking
    // for a while: the overwhelming majority of run items are already_synced,
    // re-persisted every run, and nothing ever reads them back.
    const root = mkdtempSync(join(tmpdir(), "actual-bench-upgrade-v33-already-synced-"));
    const path = join(root, "metadata.sqlite");

    const seed = new Database(path);
    seed.exec(`
      CREATE TABLE app_meta (key text PRIMARY KEY, value text NOT NULL, updated_at text NOT NULL);
      CREATE TABLE sync_flows (
        id text PRIMARY KEY, name text NOT NULL, enabled integer NOT NULL DEFAULT 1,
        flow_type text NOT NULL DEFAULT 'transaction_sync', description text,
        source_ref_json text NOT NULL DEFAULT '{"version":1,"data":{}}',
        target_ref_json text NOT NULL DEFAULT '{"version":1,"data":{}}',
        filter_json text NOT NULL DEFAULT '{"version":1,"data":{}}',
        transform_json text NOT NULL DEFAULT '{"version":1,"data":{}}',
        options_json text NOT NULL DEFAULT '{"version":1,"data":{}}',
        created_at text NOT NULL, updated_at text NOT NULL
      );
      CREATE TABLE sync_flow_runs (
        id text PRIMARY KEY, flow_id text REFERENCES sync_flows(id) ON DELETE SET NULL,
        status text NOT NULL, started_at text NOT NULL, finished_at text,
        summary_json text NOT NULL, error_json text, created_by_trigger text,
        source_snapshot_summary_json text, target_snapshot_summary_json text, counts_json text
      );
      CREATE TABLE sync_flow_run_items (
        id text PRIMARY KEY,
        run_id text NOT NULL REFERENCES sync_flow_runs(id) ON DELETE CASCADE,
        source_item_ref_json text NOT NULL, target_item_ref_json text,
        status text NOT NULL, message text, created_at text NOT NULL,
        flow_id text, classification text
      );
    `);
    const now = "2026-09-01T00:00:00.000Z";
    seed.prepare("INSERT INTO app_meta (key, value, updated_at) VALUES (?, ?, ?)").run("schema_version", "32", now);
    seed
      .prepare(`INSERT INTO sync_flows (id, name, created_at, updated_at) VALUES ('flow-1', 'Card sync', ?, ?)`)
      .run(now, now);
    seed
      .prepare(
        `INSERT INTO sync_flow_runs (id, flow_id, status, started_at, summary_json)
         VALUES ('run-1', 'flow-1', 'applied', ?, '{"version":1,"data":{}}')`
      )
      .run(now);
    const insertItem = seed.prepare(
      `INSERT INTO sync_flow_run_items (id, run_id, flow_id, source_item_ref_json, status, created_at, classification)
       VALUES (?, 'run-1', 'flow-1', '{}', 'planned', ?, ?)`
    );
    for (let i = 0; i < 50; i += 1) insertItem.run(`synced-${i}`, now, "already_synced");
    insertItem.run("new-1", now, "new");
    insertItem.run("blocked-1", now, "blocked");
    seed.close();

    try {
      const db = getAppDb(path);

      const remaining = db
        .prepare("SELECT classification FROM sync_flow_run_items ORDER BY id")
        .all() as Array<{ classification: string }>;
      // Only the already_synced backlog goes; everything someone might still
      // act on or look at stays exactly where it was.
      expect(remaining.map((row) => row.classification)).toEqual(["blocked", "new"]);
      // The run itself is untouched - its counts envelope, not these rows, is
      // what the UI reports.
      expect(db.prepare("SELECT COUNT(*) AS n FROM sync_flow_runs").get<{ n: number }>()?.n).toBe(1);
    } finally {
      resetAppDbForTests();
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("accepts the indeterminate run status after v36, keeping earlier runs as they were", () => {
    const root = mkdtempSync(join(tmpdir(), "actual-bench-upgrade-v36-"));
    const path = join(root, "metadata.sqlite");
    const now = "2026-09-24T00:00:00.000Z";

    const seed = new Database(path);
    seed.exec(`
      CREATE TABLE app_meta (key text PRIMARY KEY, value text NOT NULL, updated_at text NOT NULL);
      CREATE TABLE automation_runs (
        id text PRIMARY KEY, automation_id text, type text NOT NULL, status text NOT NULL,
        started_at text NOT NULL, finished_at text, trigger text NOT NULL DEFAULT 'schedule',
        attempt integer NOT NULL DEFAULT 1, execution_mode text NOT NULL DEFAULT 'server',
        result_json text, rollup_json text, error_json text, input_json text
      );
    `);
    seed.prepare("INSERT INTO app_meta (key, value, updated_at) VALUES ('schema_version', '35', ?)").run(now);
    seed
      .prepare("INSERT INTO automation_runs (id, type, status, started_at, finished_at) VALUES ('run-old', 'backup', 'succeeded', ?, ?)")
      .run(now, now);
    seed.close();

    try {
      const db = getAppDb(path);
      expect(runMigrations(db).schemaVersion).toBe(LATEST_SCHEMA_VERSION);
      expect(getAutomationRun(db, "run-old")).toMatchObject({ status: "succeeded" });
      const run = createAutomationRun(db, { type: "backup", status: "indeterminate" });
      expect(getAutomationRun(db, run.id)?.status).toBe("indeterminate");
    } finally {
      resetAppDbForTests();
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("adds the budget snapshot record to a v36 database (v37)", () => {
    const root = mkdtempSync(join(tmpdir(), "actual-bench-upgrade-v37-"));
    const path = join(root, "metadata.sqlite");
    const now = "2026-09-24T00:00:00.000Z";

    const seed = new Database(path);
    seed.exec("CREATE TABLE app_meta (key text PRIMARY KEY, value text NOT NULL, updated_at text NOT NULL);");
    seed.prepare("INSERT INTO app_meta (key, value, updated_at) VALUES ('schema_version', '36', ?)").run(now);
    seed.close();

    try {
      const db = getAppDb(path);
      expect(runMigrations(db).schemaVersion).toBe(LATEST_SCHEMA_VERSION);
      const key = { serverFingerprint: "srv", budgetSyncId: "budget-1" };
      expect(getLastSnapshotAt(db, key)).toBeNull();
      recordSnapshotUploaded(db, key, now);
      recordSnapshotUploaded(db, key, "2026-10-01T00:00:00.000Z");
      expect(getLastSnapshotAt(db, key)).toBe("2026-10-01T00:00:00.000Z");
      expect(getLastSnapshotAt(db, { ...key, budgetSyncId: "budget-2" })).toBeNull();
    } finally {
      resetAppDbForTests();
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("moves every secret into the credential store without decrypting, each still opening with its own key (v35)", () => {
    const root = mkdtempSync(join(tmpdir(), "actual-bench-upgrade-v35-"));
    const path = join(root, "metadata.sqlite");
    const previousVaultKey = process.env.ACTUAL_BENCH_VAULT_KEY;
    const userKey = randomBytes(32);
    const now = "2026-09-20T00:00:00.000Z";

    // Sealed the way v34 sealed them: remembered secrets with the user's key,
    // unattended and backup secrets with the operator key.
    process.env.ACTUAL_BENCH_VAULT_KEY = "operator-key";
    const operatorSealed = (value: unknown) => sealSecret(JSON.stringify(value));
    const serverSealed = sealWithKey(JSON.stringify({ serverPassword: "remembered-pw" }), userKey);
    const budgetSealed = sealWithKey("remembered-enc", userKey);
    const syncSealed = operatorSealed({ apiKey: "unattended-key", encryptionPassword: "unattended-enc" });
    const s3Sealed = operatorSealed({ accessKeyId: "AKIA", secretAccessKey: "s3-secret" });
    const passphraseSealed = operatorSealed({ passphrase: "backup-pass" });
    // The migration must not need the key.
    delete process.env.ACTUAL_BENCH_VAULT_KEY;

    const remembered = { mode: "browser-api" as const, baseUrl: "https://actual.example.com" };
    const rememberedFp = serverFingerprint(remembered);
    const unattended = { mode: "http-api" as const, baseUrl: "https://api.example.com", budgetSyncId: "budget-9" };
    const unattendedFp = connectionFingerprint(unattended);

    const seed = new Database(path);
    seed.exec(`
      CREATE TABLE app_meta (key text PRIMARY KEY, value text NOT NULL, updated_at text NOT NULL);
      CREATE TABLE server_credentials (server_fingerprint text PRIMARY KEY, mode text NOT NULL, base_url text NOT NULL,
        label text NOT NULL DEFAULT '', ciphertext text NOT NULL, iv text NOT NULL, auth_tag text NOT NULL,
        created_at text NOT NULL, updated_at text NOT NULL);
      CREATE TABLE budget_encryption_credentials (server_fingerprint text NOT NULL, budget_sync_id text NOT NULL,
        label text NOT NULL DEFAULT '', ciphertext text NOT NULL, iv text NOT NULL, auth_tag text NOT NULL,
        created_at text NOT NULL, updated_at text NOT NULL, PRIMARY KEY (server_fingerprint, budget_sync_id));
      CREATE TABLE remembered_budgets (server_fingerprint text NOT NULL, budget_sync_id text NOT NULL,
        name text NOT NULL DEFAULT '', created_at text NOT NULL, last_opened_at text NOT NULL,
        PRIMARY KEY (server_fingerprint, budget_sync_id));
      CREATE TABLE sync_credentials (connection_fingerprint text PRIMARY KEY, mode text NOT NULL, base_url text NOT NULL,
        budget_sync_id text NOT NULL, label text NOT NULL DEFAULT '', ciphertext text NOT NULL, iv text NOT NULL,
        auth_tag text NOT NULL, created_at text NOT NULL, updated_at text NOT NULL);
      CREATE TABLE backup_credentials (ref text PRIMARY KEY, kind text NOT NULL, label text NOT NULL DEFAULT '',
        ciphertext text NOT NULL, iv text NOT NULL, auth_tag text NOT NULL, created_at text NOT NULL, updated_at text NOT NULL);
    `);
    seed.prepare("INSERT INTO app_meta (key, value, updated_at) VALUES ('schema_version', '34', ?)").run(now);
    const sealedArgs = (sealed: { ciphertext: string; iv: string; authTag: string }) => [sealed.ciphertext, sealed.iv, sealed.authTag];
    seed
      .prepare("INSERT INTO server_credentials VALUES (?, ?, ?, 'Home Actual', ?, ?, ?, ?, ?)")
      .run(rememberedFp, remembered.mode, remembered.baseUrl, ...sealedArgs(serverSealed), now, now);
    seed
      .prepare("INSERT INTO budget_encryption_credentials VALUES (?, 'budget-1', '', ?, ?, ?, ?, ?)")
      .run(rememberedFp, ...sealedArgs(budgetSealed), now, now);
    seed.prepare("INSERT INTO remembered_budgets VALUES (?, 'budget-1', 'Household', ?, ?)").run(rememberedFp, now, now);
    seed
      .prepare("INSERT INTO sync_credentials VALUES (?, ?, ?, ?, 'Joint', ?, ?, ?, ?, ?)")
      .run(unattendedFp, unattended.mode, unattended.baseUrl, unattended.budgetSyncId, ...sealedArgs(syncSealed), now, now);
    seed.prepare("INSERT INTO backup_credentials VALUES ('dest-1', 's3', 'NAS', ?, ?, ?, ?, ?)").run(...sealedArgs(s3Sealed), now, now);
    seed
      .prepare("INSERT INTO backup_credentials VALUES ('policy-1', 'passphrase', '', ?, ?, ?, ?, ?)")
      .run(...sealedArgs(passphraseSealed), now, now);
    seed.close();

    try {
      const db = getAppDb(path);

      const tables = (db.prepare("SELECT name FROM sqlite_schema WHERE type = 'table'").all() as Array<{ name: string }>).map(
        (row) => row.name
      );
      for (const gone of ["server_credentials", "budget_encryption_credentials", "sync_credentials", "backup_credentials"]) {
        expect(tables).not.toContain(gone);
      }
      // Metadata is readable, and identical, without any key.
      expect(listServerCredentialMeta(db)).toEqual([
        expect.objectContaining({ serverFingerprint: rememberedFp, baseUrl: remembered.baseUrl, label: "Home Actual" }),
      ]);
      expect(listSyncCredentialMeta(db)).toEqual([
        expect.objectContaining({ connectionFingerprint: unattendedFp, budgetSyncId: "budget-9", label: "Joint" }),
      ]);
      expect(listBackupCredentialMeta(db).map((meta) => [meta.ref, meta.kind]).sort()).toEqual([
        ["dest-1", "s3"],
        ["policy-1", "passphrase"],
      ]);

      // Remembered secrets open with the user's key.
      expect(getServerCredential(db, rememberedFp, userKey)?.secret).toEqual({ serverPassword: "remembered-pw" });
      expect(getBudgetEncryptionPassword(db, rememberedFp, "budget-1", userKey)).toBe("remembered-enc");

      // Operator secrets open once the operator key is back - the unattended
      // one split on first use into its server and budget parts.
      process.env.ACTUAL_BENCH_VAULT_KEY = "operator-key";
      expect(getSyncCredential(db, unattendedFp)?.secret).toEqual({
        apiKey: "unattended-key",
        encryptionPassword: "unattended-enc",
      });
      expect(
        db.prepare("SELECT COUNT(*) AS n FROM credentials WHERE kind = 'legacy-http-connection'").get<{ n: number }>()?.n
      ).toBe(0);
      expect(getBackupCredential(db, "dest-1")).toEqual({ accessKeyId: "AKIA", secretAccessKey: "s3-secret" });
      expect(getBackupCredential(db, "policy-1")).toEqual({ passphrase: "backup-pass" });

      // The remembered secrets stayed in the passphrase domain.
      const domains = db
        .prepare("SELECT domain, COUNT(*) AS n FROM credentials GROUP BY domain ORDER BY domain")
        .all() as Array<{ domain: string; n: number }>;
      expect(domains).toEqual([
        { domain: "operator", n: 4 },
        { domain: "passphrase", n: 2 },
      ]);
    } finally {
      resetAppDbForTests();
      rmSync(root, { recursive: true, force: true });
      if (previousVaultKey === undefined) delete process.env.ACTUAL_BENCH_VAULT_KEY;
      else process.env.ACTUAL_BENCH_VAULT_KEY = previousVaultKey;
    }
  });

  it("adds per-server request leases and run input to a v33 database, keeping its run history (v34)", () => {
    const root = mkdtempSync(join(tmpdir(), "actual-bench-upgrade-v34-"));
    const path = join(root, "metadata.sqlite");

    const seed = new Database(path);
    seed.exec(`
      CREATE TABLE app_meta (key text PRIMARY KEY, value text NOT NULL, updated_at text NOT NULL);
      CREATE TABLE automation_runs (
        id text PRIMARY KEY, automation_id text, type text NOT NULL, status text NOT NULL,
        started_at text NOT NULL, finished_at text, trigger text NOT NULL DEFAULT 'schedule',
        attempt integer NOT NULL DEFAULT 1, execution_mode text NOT NULL DEFAULT 'server',
        result_json text, rollup_json text, error_json text
      );
    `);
    const now = "2026-09-20T00:00:00.000Z";
    seed.prepare("INSERT INTO app_meta (key, value, updated_at) VALUES (?, ?, ?)").run("schema_version", "33", now);
    seed
      .prepare(
        `INSERT INTO automation_runs (id, automation_id, type, status, started_at, finished_at)
         VALUES ('run-old', NULL, 'backup', 'succeeded', ?, ?)`
      )
      .run(now, now);
    seed.close();

    try {
      const db = getAppDb(path);

      // The run from before the upgrade reads back unchanged, with no input.
      expect(getAutomationRun(db, "run-old")).toMatchObject({ status: "succeeded", input: null });
      // A new run can carry one.
      const run = createAutomationRun(db, {
        type: "backup",
        input: { version: 1, data: { eventId: "evt-1" } },
      });
      expect(getAutomationRun(db, run.id)?.input).toEqual({ version: 1, data: { eventId: "evt-1" } });
      // The lease table exists and works.
      db.prepare(
        "INSERT INTO server_request_leases (server_key, holder, acquired_at, expires_at_ms) VALUES (?, ?, ?, ?)"
      ).run("http://api.test", "holder", now, 1);
      expect(db.prepare("SELECT COUNT(*) AS n FROM server_request_leases").get<{ n: number }>()?.n).toBe(1);

      // Idempotent: running the migrations again changes nothing.
      expect(runMigrations(db).schemaVersion).toBe(LATEST_SCHEMA_VERSION);
    } finally {
      resetAppDbForTests();
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("repairs a database an earlier v31 build left with a dangling leg_id FK (v32)", () => {
    // Reproduces a real bad state: an earlier build of the legs-collapse
    // migration dropped sync_flow_legs before also dropping
    // sync_flow_run_items.leg_id, then recorded schema_version 31. That
    // database is stuck forever with a column whose FK target table doesn't
    // exist, which SQLite rejects inserting into (even NULL) once
    // foreign_keys is on - this is exactly the "no such table: sync_flow_legs"
    // error a real sync run hit.
    const root = mkdtempSync(join(tmpdir(), "actual-bench-upgrade-v31-dangling-leg-"));
    const path = join(root, "metadata.sqlite");

    const seed = new Database(path);
    seed.exec(`
      CREATE TABLE app_meta (key text PRIMARY KEY, value text NOT NULL, updated_at text NOT NULL);
      CREATE TABLE sync_flows (
        id text PRIMARY KEY, name text NOT NULL, enabled integer NOT NULL DEFAULT 1,
        flow_type text NOT NULL DEFAULT 'transaction_sync', description text,
        source_ref_json text NOT NULL DEFAULT '{"version":1,"data":{}}',
        target_ref_json text NOT NULL DEFAULT '{"version":1,"data":{}}',
        filter_json text NOT NULL DEFAULT '{"version":1,"data":{}}',
        transform_json text NOT NULL DEFAULT '{"version":1,"data":{}}',
        options_json text NOT NULL DEFAULT '{"version":1,"data":{}}',
        created_at text NOT NULL, updated_at text NOT NULL
      );
      CREATE TABLE sync_flow_runs (
        id text PRIMARY KEY, flow_id text REFERENCES sync_flows(id) ON DELETE SET NULL,
        status text NOT NULL, started_at text NOT NULL, finished_at text,
        summary_json text NOT NULL, error_json text,
        created_by_trigger text, source_snapshot_summary_json text,
        target_snapshot_summary_json text, counts_json text
      );
      CREATE TABLE sync_flow_run_items (
        id text PRIMARY KEY,
        run_id text NOT NULL REFERENCES sync_flow_runs(id) ON DELETE CASCADE,
        leg_id text REFERENCES sync_flow_legs(id) ON DELETE SET NULL,
        source_item_ref_json text NOT NULL,
        target_item_ref_json text,
        status text NOT NULL,
        message text,
        created_at text NOT NULL,
        flow_id text
      );
    `);
    const now = "2026-08-25T18:30:55.405Z";
    // sync_flow_legs was already dropped by the buggy build - never recreated here.
    seed.prepare("INSERT INTO app_meta (key, value, updated_at) VALUES (?, ?, ?)").run("schema_version", "31", now);
    seed
      .prepare(
        `INSERT INTO sync_flows (id, name, created_at, updated_at) VALUES ('flow-1', 'Card sync', ?, ?)`
      )
      .run(now, now);
    seed
      .prepare(
        `INSERT INTO sync_flow_runs (id, flow_id, status, started_at, summary_json)
         VALUES ('run-1', 'flow-1', 'applied', ?, '{"version":1,"data":{}}')`
      )
      .run(now);
    seed.close();

    try {
      const db = getAppDb(path);

      expect(db.pragma("table_info(sync_flow_run_items)")).not.toContainEqual(
        expect.objectContaining({ name: "leg_id" })
      );
      expect(db.pragma("foreign_key_check")).toEqual([]);

      // The exact failure mode this reproduces: inserting a new run item
      // (even with no leg_id ever set) used to throw "no such table:
      // sync_flow_legs" once the referenced table was gone.
      db.pragma("foreign_keys = ON");
      expect(() =>
        db
          .prepare(
            `INSERT INTO sync_flow_run_items (id, run_id, source_item_ref_json, status, created_at)
             VALUES ('item-1', 'run-1', '{}', 'planned', ?)`
          )
          .run(now)
      ).not.toThrow();
    } finally {
      resetAppDbForTests();
      rmSync(root, { recursive: true, force: true });
    }
  });
});

/*
 * v38: Assets & Debt configuration (RD-084 P1.3, gate G1). A v37 database is
 * built by running every migration and removing only what v38 adds, which v38
 * can do because it is purely additive.
 */
const V38_TABLES = ["debt_future_assumptions", "debt_offset_links", "debt_rate_periods", "debts", "model_revisions"];
const V38_INDEXES = [
  "idx_debt_future_assumptions_debt",
  "idx_debt_offset_links_account",
  "idx_debt_offset_links_debt",
  "idx_debt_rate_periods_debt_accrual",
  "idx_debts_budget_status",
  "idx_debts_live_liability_account",
];
const V38_TRIGGERS = ["debts_delete_revisions", "model_revisions_immutable"];
/** The Assets & Debt tables v43 made that the latest schema still has (v60 dropped the old matching tables). */
const V43_TABLES = [
  "debt_anchors",
  "debt_future_assumptions",
  "debt_observations",
  "debt_offset_links",
  "debt_rate_periods",
  "debts",
  "model_revisions",
];
const V43_INDEXES = [...V38_INDEXES, ASSETS_DEBT_V42_INDEX_SQL[0], ...ASSETS_DEBT_V43_INDEX_SQL].map((sql) => sql.match(/INDEX IF NOT EXISTS (\S+)/)?.[1] ?? sql).sort();

/**
 * Put back the old repayment tables a database recorded at `version` still had (v60 drops them), so a database
 * seeded from the latest schema looks like that version again.
 */
function restoreOldTables(db: { exec(sql: string): unknown }, version: number): void {
  if (version >= 42) {
    db.exec(DEBT_MATCH_RULE_TABLE_SQL);
    db.exec(DEBT_TRANSACTION_LINK_TABLE_SQL);
    for (const sql of ASSETS_DEBT_V42_INDEX_SQL.slice(1)) db.exec(sql);
  }
  if (version >= 44) {
    db.exec(FINANCIAL_POSTING_TABLE_SQL);
    for (const sql of [...ASSETS_DEBT_V44_INDEX_SQL, ...ASSETS_DEBT_V44_TRIGGER_SQL]) db.exec(sql);
    db.exec("ALTER TABLE debt_transaction_links ADD COLUMN posting_id text REFERENCES financial_postings(id) ON DELETE RESTRICT");
  }
  if (version >= 45) db.exec("CREATE TABLE debt_posting_leases (posting_id text PRIMARY KEY REFERENCES financial_postings(id) ON DELETE CASCADE, token text NOT NULL, expires_at text NOT NULL)");
}

function v37Database(): { root: string; path: string } {
  const root = mkdtempSync(join(tmpdir(), "actual-bench-upgrade-v38-"));
  const path = join(root, "metadata.sqlite");
  getAppDb(path);
  resetAppDbForTests();
  const db = new Database(path);
  for (const trigger of V38_TRIGGERS) db.exec(`DROP TRIGGER ${trigger}`);
  for (const table of ["debt_writes", "debt_payment_rules", "debt_ledger_entries", "debt_anchors", "debt_observations", "model_revisions", "debt_future_assumptions", "debt_offset_links", "debt_rate_periods", "debts"]) db.exec(`DROP TABLE ${table}`);
  db.prepare("UPDATE app_meta SET value = '37' WHERE key = 'schema_version'").run();
  // Real work already in the database.
  db.prepare("INSERT INTO saved_queries (id, name, query, is_favorite, created_at, updated_at) VALUES ('q1', 'Uncategorized', '{}', 1, 't', 't')").run();
  db.prepare("INSERT INTO budget_runtime_state (server_fingerprint, budget_sync_id, last_snapshot_at) VALUES ('srv', 'b1', 't')").run();
  db.close();
  return { root, path };
}

function objectNames(db: SqliteDatabase, type: "table" | "index" | "trigger"): string[] {
  return db
    .prepare("SELECT name FROM sqlite_master WHERE type = ? AND name NOT LIKE 'sqlite_%' ORDER BY name")
    .all<{ name: string }>(type)
    .map((r) => r.name);
}

function dumpTables(db: SqliteDatabase, tables: string[]): Record<string, unknown[]> {
  return Object.fromEntries(tables.map((t) => [t, db.prepare(`SELECT * FROM "${t}" ORDER BY rowid`).all()]));
}

it("v82 gives the skills there are room for a group and leaves them as they were", () => {
  const root = mkdtempSync(join(tmpdir(), "actual-bench-v82-"));
  try {
    const db = getAppDb(join(root, "metadata.sqlite"));
    db.exec("ALTER TABLE ai_skills DROP COLUMN group_name"); db.exec("UPDATE app_meta SET value = '81' WHERE key = 'schema_version'");
    db.exec("INSERT INTO ai_skills (budget_sync_id, name, title, description, text, updated_at) VALUES ('b1', 'mine', 'Mine', 'It looks', 'Look.', '2026-12-01T00:00:00.000Z')");
    expect(runMigrations(db).schemaVersion).toBe(LATEST_SCHEMA_VERSION);
    expect(db.prepare("SELECT name, text, group_name FROM ai_skills").all()).toEqual([{ name: "mine", text: "Look.", group_name: null }]);
  } finally {
    resetAppDbForTests();
    rmSync(root, { recursive: true, force: true });
  }
});

it("v86 widens the loan decisions and the write journal, keeping every row, index and rule", () => {
  const root = mkdtempSync(join(tmpdir(), "actual-bench-v86-"));
  try {
    const db = getAppDb(join(root, "metadata.sqlite"));
    const sqlOf = (type: string) => db.prepare("SELECT name, sql FROM sqlite_master WHERE type = ? AND tbl_name IN ('debt_ledger_entries','debt_writes') AND sql IS NOT NULL ORDER BY name").all<{ name: string; sql: string }>(type);
    const indexes = sqlOf("index"), widened = sqlOf("table");
    // Back to the lists as v60 shipped them, with a loan that has a decision and a write.
    db.exec("PRAGMA foreign_keys = OFF");
    for (const { name, sql } of widened) { db.exec(`DROP TABLE ${name}`); db.exec(sql.replace(",'interest-payment'", "").replace(",'interest','undo-interest'", "")); }
    for (const { sql } of indexes) db.exec(sql);
    const now = "'2026-12-01T00:00:00.000Z'";
    insertDebt(db, {
      id: "d1", budgetSyncId: "b1", name: "Home", debtType: "mortgage", behaviorClass: "term-loan", currency: "USD", currencyMinorDigits: 2, liabilityAccountId: "loan", paymentAccountId: null, signConvention: "negative-is-debt",
      lenderPattern: "embedded-interest", executionStrategy: "bench-daily", lenderChargeGraceDays: 0, onboardingDate: null, loanPaymentCategoryId: null, drawCategoryId: null, expectedObservationIntervalDays: null, currentConfigJson: "{}", status: "active", currentRevision: 1,
    });
    db.exec(`INSERT INTO debt_ledger_entries (budget_sync_id, actual_transaction_id, debt_id, actual_account_id, entry_type, installment_due_date, revision, updated_at) VALUES ('b1','t1','d1','loan','principal-repayment','2026-02-01',3,${now})`);
    db.exec("PRAGMA foreign_keys = ON");
    startDebtWrite(db, "d1", { kind: "split", targetIds: ["t1"], before: {}, after: {} });
    const rows = ["debt_ledger_entries", "debt_writes"].map((t) => db.prepare(`SELECT * FROM ${t}`).all());
    db.exec("UPDATE app_meta SET value = '85' WHERE key = 'schema_version'");

    expect(runMigrations(db).schemaVersion).toBe(LATEST_SCHEMA_VERSION);
    expect(["debt_ledger_entries", "debt_writes"].map((t) => db.prepare(`SELECT * FROM ${t}`).all())).toEqual(rows);
    expect(sqlOf("index")).toEqual(indexes);
    expect(sqlOf("table").every((t) => /'interest/.test(t.sql))).toBe(true);
    // One write at a time still holds, and removing the loan still removes both.
    expect(() => startDebtWrite(db, "d1", { kind: "interest", targetIds: ["t1"], before: {}, after: {} })).toThrow();
    db.exec("DELETE FROM debts WHERE id = 'd1'");
    expect(db.prepare("SELECT (SELECT COUNT(*) FROM debt_ledger_entries) + (SELECT COUNT(*) FROM debt_writes) AS n").get()).toEqual({ n: 0 });
  } finally {
    resetAppDbForTests();
    rmSync(root, { recursive: true, force: true });
  }
});

describe("v38 Assets & Debt configuration through v43 observations", () => {
  afterEach(() => {
    resetAppDbForTests();
  });

  it("a fresh database reaches the latest schema with exactly the five Assets & Debt tables, indexes, triggers and foreign keys", () => {
    const root = mkdtempSync(join(tmpdir(), "actual-bench-fresh-v42-"));
    try {
      const db = getAppDb(join(root, "metadata.sqlite"));
      expect(LATEST_SCHEMA_VERSION).toBe(88);
      expect(runMigrations(db).schemaVersion).toBe(LATEST_SCHEMA_VERSION);
      const tables = objectNames(db, "table");
      for (const t of V43_TABLES) expect(tables).toContain(t);
      expect(tables.filter((t) => t.startsWith("debt") || t === "model_revisions")).toEqual([...V43_TABLES, "debt_ledger_entries", "debt_payment_rules", "debt_writes"].sort());
      for (const t of OLD_POSTING_TABLES) expect(tables).not.toContain(t);
      expect(objectNames(db, "index").filter((i) => V43_INDEXES.includes(i))).toEqual(V43_INDEXES);
      expect(objectNames(db, "trigger")).toEqual(expect.arrayContaining(V38_TRIGGERS));
      for (const child of ["debt_rate_periods", "debt_offset_links", "debt_future_assumptions"]) {
        expect(db.prepare(`PRAGMA foreign_key_list(${child})`).all()).toEqual([
          expect.objectContaining({ table: "debts", from: "debt_id", to: "id", on_delete: "CASCADE" }),
        ]);
      }
      expect(db.prepare("PRAGMA foreign_key_list(model_revisions)").all()).toEqual([]);
      const assumptionColumns = db.prepare("PRAGMA table_info(debt_future_assumptions)").all<{ name: string }>().map((c) => c.name);
      expect(assumptionColumns).toEqual(["id", "debt_id", "assumption_kind", "effective_from", "recurrence_json", "amount_minor", "fee_treatment", "offset_account_id", "note", "created_at", "updated_at", "enabled"]);
      expect(assumptionColumns).not.toContain("rate_decimal");
      expect(db.prepare("PRAGMA table_info(debt_offset_links)").all<{ name: string }>().map((c) => c.name)).toEqual(expect.arrayContaining(["fund_scheduled_repayments", "fund_scheduled_repayments_from", "use_actual_balance"]));
      const partial = db.prepare("SELECT sql FROM sqlite_master WHERE name = 'idx_debts_live_liability_account'").get<{ sql: string }>();
      expect(partial?.sql).toMatch(/UNIQUE INDEX .* WHERE status <> 'archived'/);
    } finally {
      resetAppDbForTests();
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("upgrades a v37 database: existing rows are unchanged, the new tables are empty, and a second run changes nothing", () => {
    const { root, path } = v37Database();
    try {
      const before = new Database(path);
      const existing = before.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name <> 'app_meta'").all() as { name: string }[];
      const snapshot = dumpTables(before as unknown as SqliteDatabase, existing.map((t) => t.name));
      before.close();

      const db = getAppDb(path);
      const meta = runMigrations(db);
      expect(meta.schemaVersion).toBe(LATEST_SCHEMA_VERSION);
      expect(dumpTables(db, existing.map((t) => t.name))).toEqual(snapshot);
      for (const t of V38_TABLES) expect(db.prepare(`SELECT count(*) AS n FROM ${t}`).get<{ n: number }>()?.n).toBe(0);

      const again = runMigrations(db);
      expect(again).toEqual(meta);
    } finally {
      resetAppDbForTests();
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("upgrades v38 to v39 without changing existing assumptions and accepts the two new stored kinds", () => {
    const root = mkdtempSync(join(tmpdir(), "actual-bench-upgrade-v39-"));
    const path = join(root, "metadata.sqlite");
    try {
      const latest = getAppDb(path);
      insertDebt(latest, {
        id: "debt-v39",
        budgetSyncId: "budget-v39",
        name: "Existing debt",
        debtType: "mortgage",
        behaviorClass: "term-loan",
        currency: "AED",
        currencyMinorDigits: 2,
        liabilityAccountId: "liability-v39",
        paymentAccountId: "payment-v39",
        signConvention: "negative-is-debt",
        lenderPattern: "embedded-interest",
        executionStrategy: "bench-daily",
        lenderChargeGraceDays: 0,
        onboardingDate: null,
        loanPaymentCategoryId: null,
        drawCategoryId: null,
        expectedObservationIntervalDays: null,
        currentConfigJson: "{}",
        status: "active",
        currentRevision: 1,
      }, "2026-10-01T00:00:00.000Z");
      replaceDebtAssumptions(latest, "debt-v39", [{
        id: "snapshot-v38",
        kind: "offset-balance",
        effectiveFrom: "2026-01-01",
        recurrence: null,
        amountMinor: 125_000,
        feeTreatment: null,
        offsetAccountId: "offset-v39",
        note: "Existing v38 row",
      }], "2026-10-01T00:00:00.000Z");
      const existingAssumptions = listDebtAssumptions(latest, "debt-v39");
      resetAppDbForTests();

      const seed = new Database(path);
      seed.exec("DROP INDEX idx_debt_future_assumptions_debt");
      seed.exec("ALTER TABLE debt_future_assumptions RENAME TO debt_future_assumptions_latest");
      seed.exec(DEBT_FUTURE_ASSUMPTION_TABLE_SQL
        .replace("CREATE TABLE IF NOT EXISTS debt_future_assumptions", "CREATE TABLE debt_future_assumptions")
        .replace(
          "assumption_kind IN ('offset-balance', 'offset-deposit', 'offset-withdrawal')",
          "assumption_kind IS 'offset-balance'"
        ));
      seed.exec(`INSERT INTO debt_future_assumptions SELECT id, debt_id, assumption_kind, effective_from, recurrence_json, amount_minor, fee_treatment, offset_account_id, note, created_at, updated_at FROM debt_future_assumptions_latest`);
      seed.exec("DROP TABLE debt_future_assumptions_latest");
      seed.exec(ASSETS_DEBT_V38_INDEX_SQL.find((sql) => sql.includes("idx_debt_future_assumptions_debt"))!);
      seed.prepare("UPDATE app_meta SET value = '38' WHERE key = 'schema_version'").run();
      seed.close();

      const upgraded = getAppDb(path);
      expect(runMigrations(upgraded).schemaVersion).toBe(LATEST_SCHEMA_VERSION);
      expect(listDebtAssumptions(upgraded, "debt-v39")).toEqual(existingAssumptions);
      replaceDebtAssumptions(upgraded, "debt-v39", [
        { kind: "offset-deposit", effectiveFrom: "2026-02-01", recurrence: null, amountMinor: 10_000, feeTreatment: null, offsetAccountId: "offset-v39", note: null },
        { kind: "offset-withdrawal", effectiveFrom: "2026-03-01", recurrence: null, amountMinor: 2_500, feeTreatment: null, offsetAccountId: "offset-v39", note: null },
      ]);
      expect(listDebtAssumptions(upgraded, "debt-v39").map((row) => row.assumptionKind)).toEqual([
        "offset-deposit",
        "offset-withdrawal",
      ]);
    } finally {
      resetAppDbForTests();
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("upgrades v39 to v40 with existing offset links disabled by default", () => {
    const root = mkdtempSync(join(tmpdir(), "actual-bench-upgrade-v40-"));
    const path = join(root, "metadata.sqlite");
    try {
      const latest = getAppDb(path);
      insertDebt(latest, {
        id: "debt-v40", budgetSyncId: "budget-v40", name: "Existing debt", debtType: "mortgage",
        behaviorClass: "term-loan", currency: "AED", currencyMinorDigits: 2,
        liabilityAccountId: "liability-v40", paymentAccountId: "payment-v40",
        signConvention: "negative-is-debt", lenderPattern: "embedded-interest",
        executionStrategy: "bench-daily", lenderChargeGraceDays: 0, onboardingDate: null,
        loanPaymentCategoryId: null, drawCategoryId: null, expectedObservationIntervalDays: null,
        currentConfigJson: "{}", status: "active", currentRevision: 1,
      }, "2026-10-02T00:00:00.000Z");
      latest.prepare(`INSERT INTO debt_offset_links
        (id, debt_id, actual_account_id, effective_from, effective_to, offset_percentage_bps,
         balance_basis, cap_minor, fund_scheduled_repayments, created_at, updated_at)
        VALUES ('offset-v40', 'debt-v40', 'cash-v40', '2026-01-01', NULL, 10000,
                'total', NULL, 0, '2026-10-02T00:00:00.000Z', '2026-10-02T00:00:00.000Z')`).run();
      resetAppDbForTests();

      const seed = new Database(path);
      seed.exec("ALTER TABLE debt_offset_links DROP COLUMN fund_scheduled_repayments_from");
      seed.exec("ALTER TABLE debt_offset_links DROP COLUMN fund_scheduled_repayments");
      seed.prepare("UPDATE app_meta SET value = '39' WHERE key = 'schema_version'").run();
      seed.close();

      const upgraded = getAppDb(path);
      expect(runMigrations(upgraded).schemaVersion).toBe(LATEST_SCHEMA_VERSION);
      expect(listDebtOffsetLinks(upgraded, "debt-v40")).toEqual([
        expect.objectContaining({ id: "offset-v40", fundScheduledRepayments: false, fundScheduledRepaymentsFrom: null }),
      ]);
    } finally {
      resetAppDbForTests();
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("upgrades an applied v40 database to v41 with immediate funding preserved", () => {
    const root = mkdtempSync(join(tmpdir(), "actual-bench-upgrade-v41-"));
    const path = join(root, "metadata.sqlite");
    try {
      const latest = getAppDb(path);
      insertDebt(latest, {
        id: "debt-v41", budgetSyncId: "budget-v41", name: "Existing debt", debtType: "mortgage",
        behaviorClass: "term-loan", currency: "AED", currencyMinorDigits: 2,
        liabilityAccountId: "liability-v41", paymentAccountId: "payment-v41",
        signConvention: "negative-is-debt", lenderPattern: "embedded-interest",
        executionStrategy: "bench-daily", lenderChargeGraceDays: 0, onboardingDate: null,
        loanPaymentCategoryId: null, drawCategoryId: null, expectedObservationIntervalDays: null,
        currentConfigJson: "{}", status: "active", currentRevision: 1,
      }, "2026-10-02T00:00:00.000Z");
      latest.prepare(`INSERT INTO debt_offset_links
        (id, debt_id, actual_account_id, effective_from, effective_to, offset_percentage_bps,
         balance_basis, cap_minor, fund_scheduled_repayments, created_at, updated_at)
        VALUES ('offset-v41', 'debt-v41', 'cash-v41', '2026-01-01', NULL, 10000,
                'total', NULL, 1, '2026-10-02T00:00:00.000Z', '2026-10-02T00:00:00.000Z')`).run();
      resetAppDbForTests();

      const seed = new Database(path);
      seed.exec("ALTER TABLE debt_offset_links DROP COLUMN fund_scheduled_repayments_from");
      seed.prepare("UPDATE app_meta SET value = '40' WHERE key = 'schema_version'").run();
      seed.close();

      const upgraded = getAppDb(path);
      expect(runMigrations(upgraded).schemaVersion).toBe(LATEST_SCHEMA_VERSION);
      expect(listDebtOffsetLinks(upgraded, "debt-v41")).toEqual([
        expect.objectContaining({ id: "offset-v41", fundScheduledRepayments: true, fundScheduledRepaymentsFrom: null }),
      ]);
    } finally {
      resetAppDbForTests();
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("upgrades an applied v41 database to v42 without changing existing debt configuration", () => {
    const root = mkdtempSync(join(tmpdir(), "actual-bench-upgrade-v42-"));
    const path = join(root, "metadata.sqlite");
    try {
      const latest = getAppDb(path);
      insertDebt(latest, {
        id: "debt-v42", budgetSyncId: "budget-v42", name: "Existing debt", debtType: "mortgage",
        behaviorClass: "term-loan", currency: "AED", currencyMinorDigits: 2,
        liabilityAccountId: "liability-v42", paymentAccountId: "payment-v42",
        signConvention: "negative-is-debt", lenderPattern: "embedded-interest",
        executionStrategy: "bench-daily", lenderChargeGraceDays: 0, onboardingDate: null,
        loanPaymentCategoryId: null, drawCategoryId: null, expectedObservationIntervalDays: null,
        currentConfigJson: "{}", status: "active", currentRevision: 1,
      }, "2026-10-03T00:00:00.000Z");
      const before = latest.prepare("SELECT * FROM debts WHERE id = 'debt-v42'").get();
      resetAppDbForTests();

      const seed = new Database(path);
      seed.exec("DROP INDEX idx_debts_id_budget");
      seed.prepare("UPDATE app_meta SET value = '41' WHERE key = 'schema_version'").run();
      seed.close();

      const upgraded = getAppDb(path);
      expect(runMigrations(upgraded).schemaVersion).toBe(LATEST_SCHEMA_VERSION);
      expect(upgraded.prepare("SELECT * FROM debts WHERE id = 'debt-v42'").get()).toEqual(before);
      for (const t of OLD_POSTING_TABLES) expect(objectNames(upgraded, "table")).not.toContain(t);
      expect(upgraded.pragma("foreign_key_check")).toEqual([]);
    } finally {
      resetAppDbForTests();
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("upgrades an applied v42 database to v43 with Actual-linked offsets disabled", () => {
    const root = mkdtempSync(join(tmpdir(), "actual-bench-upgrade-v43-"));
    const path = join(root, "metadata.sqlite");
    try {
      const latest = getAppDb(path);
      insertDebt(latest, {
        id: "debt-v43", budgetSyncId: "budget-v43", name: "Existing debt", debtType: "mortgage",
        behaviorClass: "term-loan", currency: "AED", currencyMinorDigits: 2,
        liabilityAccountId: "liability-v43", paymentAccountId: "payment-v43",
        signConvention: "negative-is-debt", lenderPattern: "embedded-interest",
        executionStrategy: "bench-daily", lenderChargeGraceDays: 0, onboardingDate: null,
        loanPaymentCategoryId: null, drawCategoryId: null, expectedObservationIntervalDays: null,
        currentConfigJson: "{}", status: "active", currentRevision: 1,
      }, "2026-10-03T00:00:00.000Z");
      latest.prepare(`INSERT INTO debt_offset_links
        (id, debt_id, actual_account_id, effective_from, effective_to, offset_percentage_bps,
         balance_basis, cap_minor, fund_scheduled_repayments, fund_scheduled_repayments_from,
         use_actual_balance, created_at, updated_at)
        VALUES ('offset-v43', 'debt-v43', 'cash-v43', '2026-01-01', NULL, 10000,
                'total', NULL, 0, NULL, 0, '2026-10-03T00:00:00.000Z', '2026-10-03T00:00:00.000Z')`).run();
      resetAppDbForTests();
      const seed = new Database(path);
      restoreOldTables(seed, 42);
      seed.exec("DROP TABLE debt_anchors");
      seed.exec("DROP TABLE debt_observations");
      seed.exec("ALTER TABLE debt_offset_links DROP COLUMN use_actual_balance");
      seed.exec("ALTER TABLE debts DROP COLUMN drift_accepted_fingerprint");
      seed.prepare("UPDATE app_meta SET value = '42' WHERE key = 'schema_version'").run();
      seed.close();

      const upgraded = getAppDb(path);
      expect(runMigrations(upgraded).schemaVersion).toBe(LATEST_SCHEMA_VERSION);
      expect(listDebtOffsetLinks(upgraded, "debt-v43")[0]).toMatchObject({ useActualBalance: false });
      expect(upgraded.prepare("SELECT drift_accepted_fingerprint FROM debts WHERE id = 'debt-v43'").get()).toEqual({ drift_accepted_fingerprint: null });
      expect(upgraded.prepare("SELECT count(*) AS n FROM debt_observations").get()).toEqual({ n: 0 });
      expect(upgraded.prepare("SELECT count(*) AS n FROM debt_anchors").get()).toEqual({ n: 0 });
    } finally {
      resetAppDbForTests();
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("upgrades an applied v43 database with old repayment links: the old tables go, the debts stay unchanged", () => {
    const root = mkdtempSync(join(tmpdir(), "actual-bench-upgrade-v44-"));
    const path = join(root, "metadata.sqlite");
    try {
      const latest = getAppDb(path);
      insertDebt(latest, {
        id: "debt-v44", budgetSyncId: "budget-v44", name: "Existing debt", debtType: "mortgage",
        behaviorClass: "term-loan", currency: "AED", currencyMinorDigits: 2,
        liabilityAccountId: "liability-v44", paymentAccountId: "payment-v44",
        signConvention: "negative-is-debt", lenderPattern: "embedded-interest",
        executionStrategy: "bench-daily", lenderChargeGraceDays: 0, onboardingDate: null,
        loanPaymentCategoryId: null, drawCategoryId: null, expectedObservationIntervalDays: null,
        currentConfigJson: "{}", status: "active", currentRevision: 1,
      }, "2026-10-04T00:00:00.000Z");
      resetAppDbForTests();
      const seed = new Database(path);
      restoreOldTables(seed, 43);
      seed.prepare(`INSERT INTO debt_transaction_links (id, debt_id, budget_sync_id, actual_transaction_id, actual_parent_id, role, period_key, link_source, linked_at)
        VALUES ('link-v44', 'debt-v44', 'budget-v44', 'txn-1', NULL, 'repayment', '2026-09-01', 'match-rule', 't')`).run();
      seed.prepare("UPDATE app_meta SET value = '43' WHERE key = 'schema_version'").run();
      seed.close();

      const upgraded = getAppDb(path);
      expect(runMigrations(upgraded).schemaVersion).toBe(LATEST_SCHEMA_VERSION);
      for (const t of OLD_POSTING_TABLES) expect(objectNames(upgraded, "table")).not.toContain(t);
      expect(upgraded.prepare("SELECT auto_apply_enabled FROM debts WHERE id = 'debt-v44'").get()).toEqual({ auto_apply_enabled: 0 });
      expect(upgraded.pragma("foreign_key_check")).toEqual([]);
    } finally {
      resetAppDbForTests();
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("repairs a database that recorded v43 or v44 without debts.drift_accepted_fingerprint (column added to v43 after it ran)", () => {
    for (const recorded of ["43", "44"]) {
      const root = mkdtempSync(join(tmpdir(), `actual-bench-drift-repair-${recorded}-`));
      const path = join(root, "metadata.sqlite");
      try {
        getAppDb(path);
        resetAppDbForTests();
        const seed = new Database(path);
        seed.exec("ALTER TABLE debts DROP COLUMN drift_accepted_fingerprint");
        restoreOldTables(seed, Number(recorded));
        seed.prepare("UPDATE app_meta SET value = ? WHERE key = 'schema_version'").run(recorded);
        seed.close();

        const repaired = getAppDb(path);
        expect(runMigrations(repaired).schemaVersion).toBe(LATEST_SCHEMA_VERSION);
        expect(repaired.prepare("PRAGMA table_info(debts)").all<{ name: string }>().map((c) => c.name)).toContain("drift_accepted_fingerprint");
        insertDebt(repaired, {
          id: `debt-repair-${recorded}`, budgetSyncId: "budget-repair", name: "Repaired", debtType: "mortgage", behaviorClass: "term-loan",
          currency: "AED", currencyMinorDigits: 2, liabilityAccountId: `loan-${recorded}`, paymentAccountId: "cash", signConvention: "negative-is-debt",
          lenderPattern: "embedded-interest", executionStrategy: "bench-daily", lenderChargeGraceDays: 0, onboardingDate: null,
          loanPaymentCategoryId: null, drawCategoryId: null, expectedObservationIntervalDays: null, currentConfigJson: "{}", status: "active", currentRevision: 1,
        }, "2026-10-04T00:00:00.000Z");
        expect(runMigrations(repaired).schemaVersion).toBe(LATEST_SCHEMA_VERSION);
      } finally {
        resetAppDbForTests();
        rmSync(root, { recursive: true, force: true });
      }
    }
  });

  it("rolls back entirely when v38 fails: the database stays at v37 with no Assets & Debt objects", () => {
    const { root, path } = v37Database();
    try {
      const seed = new Database(path);
      // A view in the way of the third table makes that CREATE TABLE fail mid-migration.
      seed.exec("CREATE VIEW debt_offset_links AS SELECT 1 AS x");
      seed.close();
      expect(() => getAppDb(path)).toThrow();
      resetAppDbForTests();
      const db = new Database(path);
      expect(db.prepare("SELECT value FROM app_meta WHERE key = 'schema_version'").get()).toEqual({ value: "37" });
      const names = (db.prepare("SELECT name, type FROM sqlite_master WHERE name LIKE 'debt%' OR name LIKE 'model_revisions%' OR name LIKE 'idx_debt%'").all() as { name: string; type: string }[]);
      expect(names).toEqual([{ name: "debt_offset_links", type: "view" }]);
      db.close();
    } finally {
      resetAppDbForTests();
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("an older build refuses a database newer than it supports", () => {
    const root = mkdtempSync(join(tmpdir(), "actual-bench-newer-v38-"));
    const path = join(root, "metadata.sqlite");
    try {
      getAppDb(path);
      resetAppDbForTests();
      const seed = new Database(path);
      seed.prepare("UPDATE app_meta SET value = ? WHERE key = 'schema_version'").run(String(LATEST_SCHEMA_VERSION + 1));
      seed.close();
      const raw = new Database(path);
      expect(() => runMigrations(raw as unknown as SqliteDatabase)).toThrow(/newer than this app supports/);
      raw.close();
    } finally {
      resetAppDbForTests();
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("v48 credit-card metadata", () => {
  afterEach(() => {
    resetAppDbForTests();
  });

  const CREDIT_CARD_TABLES = [
    "credit_card_limit_changes", "credit_card_plan_accounts", "credit_card_plan_entries", "credit_card_plans", "credit_card_statement_decisions",
    "credit_card_statements", "credit_card_transaction_types", "credit_cards",
  ];

  it("upgrades an applied v47 database with empty credit-card tables, other data unchanged, and a second run changes nothing", () => {
    const root = mkdtempSync(join(tmpdir(), "actual-bench-upgrade-v48-"));
    const path = join(root, "metadata.sqlite");
    try {
      getAppDb(path);
      resetAppDbForTests();
      const seed = new Database(path);
      for (const { name } of seed.prepare("SELECT name FROM sqlite_master WHERE type = 'trigger' AND name LIKE 'credit_card%'").all() as { name: string }[]) {
        seed.exec(`DROP TRIGGER ${name}`);
      }
      for (const table of ["credit_card_limit_changes", "credit_card_plan_entries", "credit_card_plans", "credit_card_statement_decisions", "credit_card_transaction_types", "credit_card_statements", "credit_card_plan_accounts", "credit_cards"]) {
        seed.exec(`DROP TABLE ${table}`);
      }
      seed.prepare("UPDATE app_meta SET value = '47' WHERE key = 'schema_version'").run();
      const existing = (seed.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name <> 'app_meta'").all() as { name: string }[]).map((t) => t.name);
      const snapshot = dumpTables(seed as unknown as SqliteDatabase, existing);
      seed.close();

      const upgraded = getAppDb(path);
      const meta = runMigrations(upgraded);
      expect(meta.schemaVersion).toBe(LATEST_SCHEMA_VERSION);
      expect(objectNames(upgraded, "table").filter((t) => t.startsWith("credit_card"))).toEqual(CREDIT_CARD_TABLES);
      for (const t of CREDIT_CARD_TABLES) expect(upgraded.prepare(`SELECT count(*) AS n FROM ${t}`).get<{ n: number }>()?.n).toBe(0);
      expect(objectNames(upgraded, "trigger").filter((t) => t.startsWith("credit_card"))).toHaveLength(3);
      expect(dumpTables(upgraded, existing)).toEqual(snapshot);
      expect(upgraded.pragma("foreign_key_check")).toEqual([]);
      expect(runMigrations(upgraded)).toEqual(meta);
    } finally {
      resetAppDbForTests();
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("v49 credit-limit changes", () => {
  afterEach(() => {
    resetAppDbForTests();
  });

  it("adds an empty limit-change table to a v48 database, keeps every existing row, and a second run changes nothing", () => {
    const root = mkdtempSync(join(tmpdir(), "actual-bench-upgrade-v49-"));
    const path = join(root, "metadata.sqlite");
    try {
      getAppDb(path);
      resetAppDbForTests();
      const seed = new Database(path);
      seed.exec("DROP TABLE credit_card_limit_changes");
      seed.prepare("UPDATE app_meta SET value = '48' WHERE key = 'schema_version'").run();
      const existing = (seed.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name <> 'app_meta'").all() as { name: string }[]).map((t) => t.name);
      const snapshot = dumpTables(seed as unknown as SqliteDatabase, existing);
      seed.close();

      const upgraded = getAppDb(path);
      const meta = runMigrations(upgraded);
      expect(meta.schemaVersion).toBe(LATEST_SCHEMA_VERSION);
      expect(upgraded.prepare("SELECT count(*) AS n FROM credit_card_limit_changes").get<{ n: number }>()?.n).toBe(0);
      expect(dumpTables(upgraded, existing)).toEqual(snapshot);
      expect(upgraded.pragma("foreign_key_check")).toEqual([]);
      expect(runMigrations(upgraded)).toEqual(meta);
    } finally {
      resetAppDbForTests();
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("v50 reconciliation card-statement link", () => {
  afterEach(() => {
    resetAppDbForTests();
  });

  it("adds a nullable card_statement_id to existing reconciliation sessions, keeps them, and a second run changes nothing", () => {
    const root = mkdtempSync(join(tmpdir(), "actual-bench-upgrade-v50-"));
    const path = join(root, "metadata.sqlite");
    try {
      getAppDb(path);
      resetAppDbForTests();
      const seed = new Database(path);
      seed.exec("ALTER TABLE reconciliation_sessions DROP COLUMN card_statement_id");
      seed.prepare(`INSERT INTO reconciliation_sessions (id, budget_sync_id, account_id, account_name, status, tag, created_at, updated_at)
        VALUES ('s1', 'budget', 'card', 'Visa', 'draft', 'October', 'now', 'now')`).run();
      seed.prepare("UPDATE app_meta SET value = '49' WHERE key = 'schema_version'").run();
      seed.close();

      const upgraded = getAppDb(path);
      const meta = runMigrations(upgraded);
      expect(meta.schemaVersion).toBe(LATEST_SCHEMA_VERSION);
      expect(upgraded.prepare("SELECT id, account_name, tag, card_statement_id FROM reconciliation_sessions").all())
        .toEqual([{ id: "s1", account_name: "Visa", tag: "October", card_statement_id: null }]);
      expect(runMigrations(upgraded)).toEqual(meta);
    } finally {
      resetAppDbForTests();
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("v59 asset ledger simplification", () => {
  afterEach(() => resetAppDbForTests());
  it("turns legacy CapEx rows into Added Capital, unlinks CapEx income and expenses, and keeps everything else", () => {
    const root = mkdtempSync(join(tmpdir(), "actual-bench-upgrade-v59-"));
    try {
      const db = getAppDb(join(root, "metadata.sqlite"));
      db.prepare("INSERT INTO assets (id,budget_sync_id,actual_account_id,name,asset_type,status,revision,created_at,updated_at) VALUES ('a','b','acc','Flat','real-estate','active',1,'t','t')").run();
      const row = (id: string, role: string, classification: string | null, extra = "NULL") => db.prepare("INSERT INTO asset_transaction_metadata (budget_sync_id,actual_transaction_id,actual_account_id,role,asset_id,classification,revision,created_at,updated_at,capitalized_from_transaction_id) VALUES ('b',?,?,?,'a',?,1,'t','t',?)").run(id, role === "book" ? "acc" : "bank", role, classification, extra === "NULL" ? null : extra);
      row("capex-book", "book", "capital-expenditure", "expense-1"); row("capex-book-2", "book", "capital-expenditure"); row("reval", "book", "revaluation");
      row("capex-link", "cashflow", "capital-expenditure"); row("rent", "cashflow", null); row("sale", "cashflow", "disposal-proceeds");
      // Back to the state before v59: the old schema version, and the link rules' type column.
      db.exec("ALTER TABLE asset_link_rules ADD COLUMN classification TEXT");
      db.prepare("UPDATE app_meta SET value='58' WHERE key='schema_version'").run();
      runMigrations(db);
      const rows = db.prepare("SELECT actual_transaction_id AS id, classification, capitalized_from_transaction_id AS from_id FROM asset_transaction_metadata ORDER BY actual_transaction_id").all<{ id: string; classification: string | null; from_id: string | null }>();
      expect(rows).toEqual([
        { id: "capex-book", classification: "added-capital", from_id: null }, { id: "capex-book-2", classification: "added-capital", from_id: null },
        { id: "rent", classification: null, from_id: null }, { id: "reval", classification: "revaluation", from_id: null }, { id: "sale", classification: "disposal-proceeds", from_id: null },
      ]);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
});

describe("v60 loan tracking", () => {
  afterEach(() => resetAppDbForTests());
  it("adds the tracking columns and tables, drops extra payments recorded from Actual, carries an account-and-payee rule over and drops the old tables", () => {
    const root = mkdtempSync(join(tmpdir(), "actual-bench-upgrade-v60-"));
    try {
      const db = getAppDb(join(root, "metadata.sqlite"));
      db.prepare(`INSERT INTO debts (id,budget_sync_id,name,debt_type,behavior_class,currency,currency_minor_digits,liability_account_id,sign_convention,execution_strategy,drift_tolerance_minor,lender_charge_grace_days,current_revision,current_config_json,status,created_at,updated_at)
        VALUES ('d','b','Home','mortgage','term-loan','USD',2,'loan','negative-is-debt','bench-daily',100,3,1,'{}','active','t','t')`).run();
      const assumption = (id: string, note: string | null) => db.prepare("INSERT INTO debt_future_assumptions (id,debt_id,assumption_kind,effective_from,amount_minor,note,created_at,updated_at) VALUES (?,'d','extra-repayment','2025-06-20',2000000,?,'t','t')").run(id, note);
      assumption("from-actual", "Extra payment recorded from Actual"); assumption("planned", "Bonus");
      restoreOldTables(db, 59);
      const posting = db.prepare(`INSERT INTO financial_postings
        (id,budget_sync_id,subject_kind,subject_id,posting_kind,period_key,generation,config_revision,input_format_version,input_snapshot_json,input_hash,engine_versions_json,output_snapshot_json,classification,classification_reasons_json,status,reversal_of,created_at,updated_at)
        VALUES (?,'b','debt','d','repayment',?,1,1,1,'{}',?,'{}','{}','safe','[]','proposed',?,'t','t')`);
      posting.run("original", "2025-01", "hash-original", null);
      posting.run("reversal", "2025-02", "hash-reversal", "original");
      db.prepare("INSERT INTO debt_posting_leases (posting_id,token,expires_at) VALUES ('original','lease','t')").run();
      db.prepare("INSERT INTO saved_queries (id,name,query,is_favorite,created_at,updated_at) VALUES ('keep','Keep','{}',0,'t','t')").run();
      const rule = (id: string, items: object[]) => db.prepare("INSERT INTO debt_match_rules (id,debt_id,purpose,rule_format_version,conditions_json,actions_json,enabled,created_at,updated_at) VALUES (?,'d','repayment',1,?,'{}',1,'t','t')").run(id, JSON.stringify({ items }));
      rule("r1", [{ kind: "source-account", accountId: "checking" }, { kind: "payee", operator: "exact", payeeId: "bank" }, { kind: "amount", operator: "approximately" }]);
      rule("r2", [{ kind: "source-account", accountId: "checking" }, { kind: "payee", operator: "exact", payeeId: "bank" }]);
      rule("r3", [{ kind: "source-account", accountId: "savings" }, { kind: "payee", operator: "exact", payeeId: "landlord" }]);
      db.prepare("UPDATE app_meta SET value='59' WHERE key='schema_version'").run();
      expect(runMigrations(db).schemaVersion).toBe(LATEST_SCHEMA_VERSION);
      runMigrations(db); // idempotent
      const debt = db.prepare("SELECT tracking_start_due_date AS start, principal_note_suffix AS p, interest_note_suffix AS i, missing_grace_days AS g FROM debts").get();
      expect(debt).toEqual({ start: null, p: "", i: "#interest", g: 5 });
      expect(db.prepare("SELECT id, enabled FROM debt_future_assumptions").all()).toEqual([{ id: "planned", enabled: 1 }]);
      // r1 limited the amount, which a payment rule cannot, so it is not carried over; r2 and r3 each keep their own rule.
      const rules = db.prepare("SELECT id, name, match, conditions FROM debt_payment_rules ORDER BY id").all<{ id: string; name: string; match: string; conditions: string }>();
      expect(rules.map((r) => r.id)).toEqual(["migrated-r2", "migrated-r3"]);
      expect(JSON.parse(rules[0].conditions)).toEqual([{ field: "account", operator: "equals", value: "checking" }, { field: "payee", operator: "equals", value: "bank" }]);
      for (const t of OLD_POSTING_TABLES) expect(objectNames(db, "table")).not.toContain(t);
      expect(db.prepare("SELECT name FROM saved_queries WHERE id = 'keep'").get()).toEqual({ name: "Keep" });
      expect(db.pragma("foreign_key_check")).toEqual([]);
      expect(() => db.prepare("INSERT INTO debt_writes (id,debt_id,budget_sync_id,kind,target_ids_json,before_json,after_json,status,started_at) VALUES (?,'d','b','split','[]','{}','{}','applying','t')").run("w2")).not.toThrow();
      expect(() => db.prepare("INSERT INTO debt_writes (id,debt_id,budget_sync_id,kind,target_ids_json,before_json,after_json,status,started_at) VALUES (?,'d','b','split','[]','{}','{}','applying','t')").run("w3")).toThrow(/UNIQUE/);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  it("moves the Excluded class to the excluded flag and drops current / non-current choices (v65), and a second run changes nothing", () => {
    const root = mkdtempSync(join(tmpdir(), "actual-bench-upgrade-v65-"));
    const path = join(root, "metadata.sqlite");
    const seed = new Database(path);
    seed.exec(`CREATE TABLE app_meta (key text PRIMARY KEY, value text NOT NULL, updated_at text NOT NULL);${ACCOUNT_CLASS_TABLE_SQL}${ACCOUNT_REPORTING_TABLE_SQL}`);
    seed.prepare("INSERT INTO app_meta (key, value, updated_at) VALUES ('schema_version', '64', ?)").run("2026-11-01T00:00:00.000Z");
    const cls = seed.prepare("INSERT INTO account_classes (budget_sync_id, scope, account_id, account_class, updated_at) VALUES (?,?,?,?,?)");
    cls.run("b1", "account", "acc-excluded", "excluded", "2026-11-02T00:00:00.000Z");
    cls.run("b1", "group", "grp-excluded", "excluded", "2026-11-03T00:00:00.000Z");
    cls.run("b2", "account", "acc-other-budget", "excluded", "2026-11-04T00:00:00.000Z");
    cls.run("b1", "account", "acc-bank", "bank", "2026-11-05T00:00:00.000Z");
    cls.run("b1", "group", "grp-loans", "loan", "2026-11-06T00:00:00.000Z");
    const reporting = seed.prepare("INSERT INTO account_reporting (budget_sync_id, account_id, treatment, updated_at) VALUES (?,?,?,?)");
    for (const [id, treatment] of [["inv-c", "current-investment"], ["inv-n", "non-current-investment"], ["oa-c", "current-asset"], ["oa-n", "non-current-asset"], ["ol-c", "current-liability"], ["ol-n", "non-current-liability"], ["gold", "fixed-asset"], ["deposit", "fixed-deposit"]]) {
      reporting.run("b1", id, treatment, "2026-11-07T00:00:00.000Z");
    }
    seed.close();

    try {
      const db = getAppDb(path);
      expect(runMigrations(db).schemaVersion).toBe(LATEST_SCHEMA_VERSION);
      const read = () => ({
        flags: db.prepare("SELECT budget_sync_id AS b, scope, target_id AS id, flag, updated_at AS at FROM account_flags ORDER BY b, scope, id").all(),
        classes: db.prepare("SELECT budget_sync_id AS b, scope, account_id AS id, account_class AS cls FROM account_classes ORDER BY b, scope, id").all(),
        treatments: db.prepare("SELECT account_id AS id, treatment FROM account_reporting ORDER BY id").all(),
      });
      const first = read();
      // Both scopes (and every budget) move over as they were, keeping the date they were saved.
      expect(first.flags).toEqual([
        { b: "b1", scope: "account", id: "acc-excluded", flag: "excluded", at: "2026-11-02T00:00:00.000Z" },
        { b: "b1", scope: "group", id: "grp-excluded", flag: "excluded", at: "2026-11-03T00:00:00.000Z" },
        { b: "b2", scope: "account", id: "acc-other-budget", flag: "excluded", at: "2026-11-04T00:00:00.000Z" },
      ]);
      // The Excluded class is gone; every other class stays (v68 then turns the two remaining treatments into classes).
      expect(first.classes).toEqual([
        { b: "b1", scope: "account", id: "acc-bank", cls: "bank" }, { b: "b1", scope: "account", id: "deposit", cls: "fixed-deposit" },
        { b: "b1", scope: "account", id: "gold", cls: "fixed-asset" }, { b: "b1", scope: "group", id: "grp-loans", cls: "loan" },
      ]);
      // Current / non-current choices are gone; Fixed asset and Fixed / restricted deposit stay.
      expect(first.treatments).toEqual([{ id: "deposit", treatment: "fixed-deposit" }, { id: "gold", treatment: "fixed-asset" }]);

      expect(runMigrations(db).schemaVersion).toBe(LATEST_SCHEMA_VERSION);
      expect(read()).toEqual(first);
    } finally {
      resetAppDbForTests();
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("turns treatments into classes and the off-budget income flag into Savings, and adds the cash basis (v68); a second run changes nothing", () => {
    const root = mkdtempSync(join(tmpdir(), "actual-bench-upgrade-v68-"));
    const path = join(root, "metadata.sqlite");
    const seed = new Database(path);
    seed.exec(`CREATE TABLE app_meta (key text PRIMARY KEY, value text NOT NULL, updated_at text NOT NULL);${ACCOUNT_CLASS_TABLE_SQL}${ACCOUNT_REPORTING_TABLE_SQL}${ACCOUNT_FLAGS_TABLE_SQL}${CASH_BUFFER_SETTINGS_TABLE_SQL}`);
    seed.prepare("INSERT INTO app_meta (key, value, updated_at) VALUES ('schema_version', '67', ?)").run("2026-11-01T00:00:00.000Z");
    const cls = seed.prepare("INSERT INTO account_classes (budget_sync_id, scope, account_id, account_class, updated_at) VALUES (?,?,?,?,?)");
    for (const [id, c] of [["deposit", "bank"], ["gold", "other-asset"], ["saver", "bank"], ["wallet", "cash"], ["inv", "investment"], ["dormant", "cash"], ["combo", "cash"]]) cls.run("b1", "account", id, c, "2026-11-02T00:00:00.000Z");
    cls.run("b1", "group", "grp", "bank", "2026-11-02T00:00:00.000Z");
    const reporting = seed.prepare("INSERT INTO account_reporting (budget_sync_id, account_id, treatment, updated_at) VALUES (?,?,?,?)");
    // "dormant" is a Cash account with a Bank treatment that never applied; "member" has no own class (its group's applied).
    for (const [id, t] of [["deposit", "fixed-deposit"], ["gold", "fixed-asset"], ["dormant", "fixed-deposit"], ["member", "fixed-deposit"], ["combo", "fixed-deposit"]]) reporting.run("b1", id, t, "2026-11-02T00:00:00.000Z");
    const flag = seed.prepare("INSERT INTO account_flags (budget_sync_id, scope, target_id, flag, updated_at) VALUES (?,?,?,?,?)");
    for (const id of ["saver", "wallet", "inv", "deposit", "combo"]) flag.run("b1", "account", id, "offbudget-income", "2026-11-02T00:00:00.000Z");
    seed.prepare("INSERT INTO cash_buffer_settings (budget_sync_id, goal_months, average_months, method, updated_at) VALUES ('b1', 6, 12, 'average', 'x')").run();
    seed.close();

    try {
      const db = getAppDb(path);
      expect(runMigrations(db).schemaVersion).toBe(LATEST_SCHEMA_VERSION);
      const read = () => ({
        classes: db.prepare("SELECT scope, account_id AS id, account_class AS cls FROM account_classes ORDER BY scope, id").all(),
        basis: db.prepare("SELECT cash_basis AS basis FROM cash_buffer_settings").all(),
      });
      const first = read();
      expect(first.classes).toEqual([
        { scope: "account", id: "combo", cls: "savings" },
        { scope: "account", id: "deposit", cls: "fixed-deposit" },
        { scope: "account", id: "dormant", cls: "cash" },
        { scope: "account", id: "gold", cls: "fixed-asset" },
        { scope: "account", id: "inv", cls: "investment" },
        { scope: "account", id: "member", cls: "fixed-deposit" },
        { scope: "account", id: "saver", cls: "savings" },
        { scope: "account", id: "wallet", cls: "savings" },
        { scope: "group", id: "grp", cls: "bank" },
      ]);
      // An existing row reads as the default basis.
      expect(first.basis).toEqual([{ basis: null }]);
      // "dormant" kept its own class (Cash), which only applied outside a group: inside the Bank group "grp" its Fixed deposit choice
      // applied, and still does, through the kept narrower class. Outside a group it is still Cash.
      const maps = classMapsFromRecords(listAccountClasses(db, "b1"));
      expect(resolveAccountClass("dormant", "grp", maps)).toEqual({ accountClass: "fixed-deposit", source: "account" });
      expect(resolveAccountClass("dormant", null, maps)).toEqual({ accountClass: "cash", source: "account" });
      expect(resolveAccountClass("member", "grp", maps)).toEqual({ accountClass: "fixed-deposit", source: "account" });
      // Own class Cash with the income flag became Savings, but inside the Bank group its Fixed deposit choice still applies first.
      expect(resolveAccountClass("combo", "grp", maps)).toEqual({ accountClass: "fixed-deposit", source: "account" });
      expect(resolveAccountClass("combo", null, maps)).toEqual({ accountClass: "savings", source: "account" });
      expect(runMigrations(db).schemaVersion).toBe(LATEST_SCHEMA_VERSION);
      expect(read()).toEqual(first);
      // Choosing the account's own class replaces the kept choice, so it cannot outlive the user's decision.
      applyAccountClassChanges(db, { budgetSyncId: "b1", changes: [{ scope: "account", id: "dormant", accountClass: "bank" }] });
      expect(resolveAccountClass("dormant", "grp", classMapsFromRecords(listAccountClasses(db, "b1")))).toEqual({ accountClass: "bank", source: "group" });
    } finally {
      resetAppDbForTests();
      rmSync(root, { recursive: true, force: true });
    }
  });
});
