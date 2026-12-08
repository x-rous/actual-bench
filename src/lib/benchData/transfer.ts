import Database from "better-sqlite3";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { strFromU8, strToU8, zipSync } from "fflate";
import { resolveAppDbPath } from "@/lib/app-db/connection";
import { AppDbConflictError, AppDbValidationError, errorMessage } from "@/lib/app-db/errors";
import { LATEST_SCHEMA_VERSION, runMigrations } from "@/lib/app-db/migrations";
import type { SqliteDatabase } from "@/lib/app-db/types";
import { exportAppDbSnapshot } from "@/lib/backup/sources/appDbExport";
import { BackupDecryptionError, decryptArchive, encryptArchive, isEncryptedArchive } from "@/lib/backup/encryption";
import { UnsafeArchiveError, unzipBounded } from "@/lib/backup/verify";
import { hasOperatorSecrets, OperatorSecretsUnreadableError, resealOperatorDomain } from "@/lib/credentials/store";
import { createVaultKeyFile, findVaultKey } from "@/lib/credentials/vaultKey";
import { getVaultState } from "@/lib/credentials/vaultState";
import { clearAllSessions } from "@/lib/connectionVault/session";
import { logger } from "@/lib/logger";
import { passwordFromEnv } from "@/lib/auth/authMode";

/**
 * Move everything Actual Bench knows to another install in one file (#513):
 * from Docker to the desktop app, from one server to another, or back.
 *
 * **The file.** A zip of Bench's database (a `VACUUM INTO` copy, so it is
 * consistent while Bench runs), a manifest, and the vault key, encrypted as a
 * whole with a passphrase chosen at export (the backup format, `BENCHBK1`). The
 * vault key is what opens enrolled automations' and backups' secrets; without
 * it they would have to be entered again. The passphrase protects it, and the
 * rest of the file with it.
 *
 * **The import** replaces this install's data with the file's, inside the
 * running database and in one transaction, so every part of Bench (route
 * modules, the automation engine, worker threads) sees the old data or the new,
 * never a mix, and nothing needs a restart. Before it:
 *   - the file's database is migrated to this version's schema (a file from a
 *     newer Bench is refused, as the database itself would be);
 *   - its vault secrets are opened with the file's key and sealed again with
 *     this install's, so a key given by `ACTUAL_BENCH_VAULT_KEY` keeps working;
 *   - every automation is switched off, so two installs never run the same
 *     syncs and backups against the same budgets: the user turns them back on
 *     once the old install is stopped;
 *   - a copy of this install's database is kept beside it.
 * After it, everyone is signed out: the password is now the old install's.
 *
 * Node-only; must never be imported into client code.
 */

export const BENCH_DATA_FORMAT = "actual-bench-data";
export const BENCH_DATA_FORMAT_VERSION = 1;
export const BENCH_DATA_FILE_EXTENSION = ".benchdata";
export const MIN_EXPORT_PASSPHRASE_LENGTH = 8;

const MANIFEST_ENTRY = "manifest.json";
const DATABASE_ENTRY = "actual-bench.sqlite";
const VAULT_KEY_ENTRY = "vault-key.txt";

/** Tables whose rows belong to the running install, never to a file. */
const LOCAL_ONLY_TABLES = new Set(["server_request_leases"]);
/** `app_meta` rows describing this database file itself; the rest (the password's salt and verifier) travel. */
const LOCAL_META_KEYS = ["schema_version", "created_at", "last_migrated_at"];

export type BenchDataManifest = {
  format: typeof BENCH_DATA_FORMAT;
  version: number;
  exportedAt: string;
  benchVersion: string | null;
  schemaVersion: number;
  includesVaultKey: boolean;
};

/** Something to look at after an import: a setting that only made sense on the old install. */
export type BenchDataCheck = { kind: "server-address" | "backup-folder"; label: string; value: string };

export type BenchDataImportSummary = {
  exportedAt: string;
  benchVersion: string | null;
  automationsPaused: number;
  rememberedServers: number;
  enrolledBudgets: number;
  checks: BenchDataCheck[];
  safetyCopyPath: string;
  /** `ACTUAL_BENCH_PASSWORD` is set here: at the next restart it replaces the imported password. */
  passwordFromEnv: boolean;
};

function plural(count: number, one: string, many = `${one}s`): string {
  return `${count} ${count === 1 ? one : many}`;
}

function countOperatorSecrets(db: SqliteDatabase): number {
  return db.prepare("SELECT COUNT(*) AS n FROM credentials WHERE domain = 'operator'").get<{ n: number }>()?.n ?? 0;
}

function dateStamp(now: Date): string {
  return now.toISOString().slice(0, 10);
}

/**
 * Export this install's data as one encrypted file.
 *
 * Refused while the vault is locked: its secrets could not be opened on the
 * other side either, and a file that silently leaves them behind would fail
 * the first unattended run after the move.
 */
export function exportBenchData(
  db: SqliteDatabase,
  options: { passphrase: string; now?: Date; env?: NodeJS.ProcessEnv }
): { bytes: Buffer; fileName: string; manifest: BenchDataManifest } {
  const env = options.env ?? process.env;
  if (options.passphrase.trim().length < MIN_EXPORT_PASSPHRASE_LENGTH) {
    throw new AppDbValidationError(`Choose a passphrase of at least ${MIN_EXPORT_PASSPHRASE_LENGTH} characters.`);
  }

  let vaultKey: string | null = null;
  if (countOperatorSecrets(db) > 0) {
    const state = getVaultState(db, env);
    const lookup = findVaultKey(env);
    if (state.status !== "ready" || lookup.kind !== "found") {
      throw new AppDbConflictError(
        "The vault is locked, so the secrets of enrolled automations and backups can't be exported. Unlock or reset the vault on App Health first."
      );
    }
    vaultKey = lookup.secret;
  }

  const now = options.now ?? new Date();
  const manifest: BenchDataManifest = {
    format: BENCH_DATA_FORMAT,
    version: BENCH_DATA_FORMAT_VERSION,
    exportedAt: now.toISOString(),
    // Read directly, so Next fills it in at build time.
    benchVersion: process.env.NEXT_PUBLIC_APP_VERSION ?? null,
    schemaVersion: LATEST_SCHEMA_VERSION,
    includesVaultKey: vaultKey !== null,
  };
  const entries: Record<string, Uint8Array> = {
    [MANIFEST_ENTRY]: strToU8(JSON.stringify(manifest, null, 2)),
    [DATABASE_ENTRY]: exportAppDbSnapshot(db),
  };
  if (vaultKey) entries[VAULT_KEY_ENTRY] = strToU8(vaultKey);

  const zipped = zipSync(entries, { level: 6 });
  return {
    bytes: encryptArchive(zipped, options.passphrase).bytes,
    fileName: `actual-bench-data-${dateStamp(now)}${BENCH_DATA_FILE_EXTENSION}`,
    manifest,
  };
}

function parseManifest(bytes: Uint8Array | undefined): BenchDataManifest {
  let parsed: unknown;
  try {
    parsed = bytes ? JSON.parse(strFromU8(bytes)) : null;
  } catch {
    parsed = null;
  }
  const manifest = parsed as Partial<BenchDataManifest> | null;
  if (!manifest || manifest.format !== BENCH_DATA_FORMAT) {
    throw new AppDbValidationError("This file is not an Actual Bench data export.");
  }
  if (manifest.version !== BENCH_DATA_FORMAT_VERSION) {
    throw new AppDbValidationError("This export was made by a newer Actual Bench. Update this install, then import it.");
  }
  if (typeof manifest.schemaVersion !== "number" || typeof manifest.exportedAt !== "string") {
    throw new AppDbValidationError("This export's description is damaged.");
  }
  if (manifest.schemaVersion > LATEST_SCHEMA_VERSION) {
    throw new AppDbValidationError("This export was made by a newer Actual Bench. Update this install, then import it.");
  }
  return manifest as BenchDataManifest;
}

/** Decrypt and unpack an export. Throws a message the user can act on. */
export function readBenchDataFile(
  bytes: Uint8Array,
  passphrase: string
): { manifest: BenchDataManifest; database: Uint8Array; vaultKey: string | null } {
  if (!isEncryptedArchive(bytes)) {
    throw new AppDbValidationError("This file is not an Actual Bench data export.");
  }
  let zipped: Buffer;
  try {
    zipped = decryptArchive(bytes, passphrase);
  } catch (error) {
    if (error instanceof BackupDecryptionError) {
      throw new AppDbValidationError("The passphrase doesn't open this file. Use the one chosen when it was exported.");
    }
    throw error;
  }

  let files: Record<string, Uint8Array>;
  try {
    files = unzipBounded(zipped);
  } catch (error) {
    if (error instanceof UnsafeArchiveError) throw new AppDbValidationError(error.message);
    throw new AppDbValidationError("This file is not an Actual Bench data export.");
  }
  const manifest = parseManifest(files[MANIFEST_ENTRY]);
  const database = files[DATABASE_ENTRY];
  if (!database || database.length === 0) {
    throw new AppDbValidationError("This export holds no database.");
  }
  const vaultKey = files[VAULT_KEY_ENTRY] ? strFromU8(files[VAULT_KEY_ENTRY]).trim() : null;
  if (manifest.includesVaultKey && !vaultKey) {
    throw new AppDbValidationError("This export is missing its vault key.");
  }
  return { manifest, database, vaultKey };
}

/** This install's vault key, created when it has none yet: every secret it opens is about to be replaced. */
function targetVaultKey(env: NodeJS.ProcessEnv): string {
  const lookup = findVaultKey(env);
  if (lookup.kind === "found") return lookup.secret;
  if (lookup.kind === "unreadable") {
    throw new AppDbConflictError(
      "This install's vault key file can't be read, so the imported secrets couldn't be stored. Reset the vault on App Health first."
    );
  }
  return createVaultKeyFile(env);
}

/** Open the file's operator secrets with its key and seal them with this install's. */
function resealOperatorSecrets(staged: SqliteDatabase, sourceKey: string | null, targetKey: string): void {
  if (!hasOperatorSecrets(staged)) return;
  if (!sourceKey) throw new AppDbValidationError("This export holds saved secrets but not the key that opens them.");
  try {
    resealOperatorDomain(staged, sourceKey, targetKey);
  } catch (error) {
    if (error instanceof OperatorSecretsUnreadableError) {
      throw new AppDbValidationError("This export's saved secrets don't open with its own key. The file is damaged.");
    }
    throw error;
  }
}

function tableNames(db: SqliteDatabase, schema: "main" | "incoming"): string[] {
  return db
    .prepare(`SELECT name FROM ${schema}.sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name`)
    .all<{ name: string }>()
    .map((row) => row.name);
}

function columnNames(db: SqliteDatabase, schema: "main" | "incoming", table: string): string[] {
  return db
    .prepare(`SELECT name FROM pragma_table_info(?, ?)`)
    .all<{ name: string }>(table, schema)
    .map((row) => row.name);
}

const quote = (name: string) => `"${name.replace(/"/g, '""')}"`;

/**
 * Replace every row of `db` with the staged file's, in one transaction.
 *
 * Foreign keys are off for it: with every table emptied and refilled, the
 * order of the two would otherwise matter (RESTRICT acts at once, even when
 * deferred), and `foreign_key_check` afterwards proves the result is whole.
 * All deletes come before all inserts, because deleting a debt also deletes
 * its revisions by trigger.
 */
function replaceAllRows(db: SqliteDatabase, stagedPath: string, refuseWhileBusy: () => void): void {
  db.prepare("ATTACH DATABASE ? AS incoming").run(stagedPath);
  try {
    db.pragma("foreign_keys = OFF");
    try {
      const incoming = new Set(tableNames(db, "incoming"));
      const tables = tableNames(db, "main");
      const copy = db.transaction(() => {
        refuseWhileBusy();
        for (const table of tables) {
          if (table === "app_meta") {
            db.prepare(`DELETE FROM app_meta WHERE key NOT IN (${LOCAL_META_KEYS.map(() => "?").join(", ")})`).run(...LOCAL_META_KEYS);
          } else {
            db.exec(`DELETE FROM main.${quote(table)}`);
          }
        }
        for (const table of tables) {
          if (LOCAL_ONLY_TABLES.has(table) || !incoming.has(table)) continue;
          const theirs = new Set(columnNames(db, "incoming", table));
          const columns = columnNames(db, "main", table).filter((column) => theirs.has(column)).map(quote).join(", ");
          if (!columns) continue;
          const where =
            table === "app_meta" ? ` WHERE key NOT IN (${LOCAL_META_KEYS.map((key) => `'${key}'`).join(", ")})` : "";
          db.exec(`INSERT INTO main.${quote(table)} (${columns}) SELECT ${columns} FROM incoming.${quote(table)}${where}`);
        }
        const broken = db.prepare("SELECT \"table\" FROM pragma_foreign_key_check LIMIT 1").get<{ table: string }>();
        if (broken) {
          throw new AppDbValidationError(`This export's data is inconsistent (in ${broken.table}), so nothing was imported.`);
        }
      });
      copy();
    } finally {
      db.pragma("foreign_keys = ON");
    }
  } finally {
    db.exec("DETACH DATABASE incoming");
  }
}

/** Server addresses that only resolve inside the old install's Docker network. */
function looksMachineLocal(url: string): boolean {
  let host: string;
  try {
    host = new URL(url).hostname.toLowerCase();
  } catch {
    return false;
  }
  if (host === "host.docker.internal") return true;
  if (host === "localhost" || host.includes(".") || host.includes(":") || host.startsWith("[")) return false;
  return true;
}

function checksAfterImport(db: SqliteDatabase): BenchDataCheck[] {
  const checks: BenchDataCheck[] = [];
  const servers = db
    .prepare(
      `SELECT label, base_url FROM remembered_servers
       UNION SELECT label, base_url FROM unattended_connections`
    )
    .all<{ label: string; base_url: string }>();
  const seen = new Set<string>();
  for (const server of servers) {
    if (seen.has(server.base_url) || !looksMachineLocal(server.base_url)) continue;
    seen.add(server.base_url);
    checks.push({ kind: "server-address", label: server.label || server.base_url, value: server.base_url });
  }
  const folders = db
    .prepare("SELECT name, config_json FROM backup_destinations WHERE kind = 'local'")
    .all<{ name: string; config_json: string }>();
  for (const folder of folders) {
    let path = "";
    try {
      // A JSON envelope, `{ version, data: { path } }`.
      const config = JSON.parse(folder.config_json) as { data?: { path?: unknown } };
      path = typeof config.data?.path === "string" ? config.data.path : "";
    } catch {
      // Shown without the path.
    }
    checks.push({ kind: "backup-folder", label: folder.name, value: path });
  }
  return checks;
}

/**
 * Replace this install's data with an export's.
 *
 * Refused while an automation is running here: its run would write into the
 * data being replaced. `safetyCopyDir` is where the copy of the current data
 * goes; it defaults to the database's own folder.
 */
export function importBenchData(
  db: SqliteDatabase,
  options: {
    bytes: Uint8Array;
    passphrase: string;
    env?: NodeJS.ProcessEnv;
    now?: Date;
    safetyCopyDir?: string;
    /**
     * True while an enrolment is still being checked here: it would write its credential into the replaced data
     * when the check passes. Asked again just before the rows are replaced.
     */
    enrolmentInProgress?: () => boolean;
  }
): BenchDataImportSummary {
  const env = options.env ?? process.env;
  const { manifest, database, vaultKey } = readBenchDataFile(options.bytes, options.passphrase);

  const refuseWhileBusy = () => {
    const running = db
      .prepare("SELECT name FROM automation_definitions WHERE running_since IS NOT NULL LIMIT 1")
      .get<{ name: string }>();
    if (running) {
      throw new AppDbConflictError(`"${running.name}" is running. Wait for it to finish, then import again.`);
    }
    if (options.enrolmentInProgress?.()) {
      throw new AppDbConflictError("A budget is being enrolled for automations. Wait for it to finish, then import again.");
    }
  };
  refuseWhileBusy();

  const scratch = mkdtempSync(join(tmpdir(), "bench-data-import-"));
  try {
    const stagedPath = join(scratch, "incoming.sqlite");
    writeFileSync(stagedPath, database);
    const staged = new Database(stagedPath) as SqliteDatabase;
    let automationsPaused = 0;
    try {
      const check = staged.pragma("quick_check") as Array<{ quick_check: string }>;
      if (check[0]?.quick_check !== "ok") {
        throw new AppDbValidationError("This export's database is damaged.");
      }
      try {
        runMigrations(staged);
      } catch (error) {
        throw new AppDbValidationError(`This export's database couldn't be upgraded: ${errorMessage(error)}`);
      }
      resealOperatorSecrets(staged, vaultKey, targetVaultKey(env));
      automationsPaused =
        staged.prepare("SELECT COUNT(*) AS n FROM automation_definitions WHERE enabled = 1").get<{ n: number }>()?.n ?? 0;
      staged.prepare("UPDATE automation_definitions SET enabled = 0, running_since = NULL").run();
    } finally {
      staged.close();
    }

    const now = options.now ?? new Date();
    const safetyDir = options.safetyCopyDir ?? dirname(resolveAppDbPath(env));
    const safetyCopyPath = join(safetyDir, `actual-bench.before-import-${now.toISOString().replace(/[:.]/g, "-")}.sqlite`);
    try {
      db.prepare("VACUUM INTO ?").run(safetyCopyPath);
    } catch (error) {
      // Nothing is replaced without a copy to go back to.
      logger.warn(`[bench-data] could not keep a copy of the data being replaced: ${errorMessage(error)}`);
      throw new AppDbValidationError(
        `Couldn't keep a copy of this install's data before replacing it (${errorMessage(error)}), so nothing was imported. ` +
          "Check there is free space beside the database, then try again."
      );
    }

    // Asked again inside the transaction that replaces the rows: an automation another process claims after the
    // first check must not be overwritten under it.
    replaceAllRows(db, stagedPath, refuseWhileBusy);
    // The password, and with it every saved connection's key, is now the old install's.
    clearAllSessions();
    logger.warn(
      `[bench-data] imported data exported ${manifest.exportedAt}; ${plural(automationsPaused, "automation")} switched off, everyone signed out`
    );

    const count = (sql: string) => db.prepare(sql).get<{ n: number }>()?.n ?? 0;
    return {
      exportedAt: manifest.exportedAt,
      benchVersion: manifest.benchVersion,
      automationsPaused,
      rememberedServers: count("SELECT COUNT(*) AS n FROM remembered_servers"),
      enrolledBudgets: count("SELECT COUNT(*) AS n FROM unattended_connections"),
      checks: checksAfterImport(db),
      safetyCopyPath,
      passwordFromEnv: passwordFromEnv(env) !== null,
    };
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}
