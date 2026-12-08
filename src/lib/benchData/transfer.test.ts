import Database from "better-sqlite3";
import { existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getAppDb, resetAppDbForTests } from "@/lib/app-db/connection";
import { AppDbConflictError, AppDbValidationError } from "@/lib/app-db/errors";
import type { SqliteDatabase } from "@/lib/app-db/types";
import { createSession, hasSession } from "@/lib/connectionVault/session";
import { getSecret, putSecret } from "@/lib/credentials/store";
import { encryptArchive } from "@/lib/backup/encryption";
import { logger } from "@/lib/logger";
import { exportBenchData, importBenchData, readBenchDataFile } from "./transfer";

const NOW = "2026-12-06T10:00:00.000Z";
const PASSPHRASE = "moving-day-passphrase";

function addAutomation(db: SqliteDatabase, id: string, name: string, options: { running?: boolean } = {}): void {
  db.prepare(
    `INSERT INTO automation_definitions (id, type, name, enabled, target_ref_json, config_json, running_since, created_at, updated_at)
     VALUES (?, 'budget-backup', ?, 1, '{"version":1,"data":{}}', '{"version":1,"data":{}}', ?, ?, ?)`
  ).run(id, name, options.running ? NOW : null, NOW, NOW);
}

function addServer(db: SqliteDatabase, fingerprint: string, baseUrl: string, label: string): void {
  db.prepare(
    "INSERT INTO remembered_servers (server_fingerprint, mode, base_url, label, created_at, updated_at) VALUES (?, 'direct', ?, ?, ?, ?)"
  ).run(fingerprint, baseUrl, label, NOW, NOW);
}

function addLocalBackupFolder(db: SqliteDatabase, name: string, path: string): void {
  db.prepare(
    `INSERT INTO backup_destinations (id, name, kind, enabled, config_json, created_at, updated_at)
     VALUES ('dest-1', ?, 'local', 1, ?, ?, ?)`
  ).run(name, JSON.stringify({ version: 1, data: { path } }), NOW, NOW);
}

describe("moving Bench's data to another install in one file (#513)", () => {
  let root: string;
  const originalKey = process.env.ACTUAL_BENCH_VAULT_KEY;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "bench-data-transfer-"));
    jest.spyOn(logger, "warn").mockImplementation(() => undefined);
    jest.spyOn(logger, "info").mockImplementation(() => undefined);
  });

  afterEach(() => {
    resetAppDbForTests();
    rmSync(root, { recursive: true, force: true });
    if (originalKey === undefined) delete process.env.ACTUAL_BENCH_VAULT_KEY;
    else process.env.ACTUAL_BENCH_VAULT_KEY = originalKey;
    jest.restoreAllMocks();
  });

  /** The old install: a saved server, an enrolled secret, an automation that is on. */
  function exportFromOldInstall(setup?: (db: SqliteDatabase) => void): Buffer {
    process.env.ACTUAL_BENCH_VAULT_KEY = "old-install-vault-key";
    const db = getAppDb(join(root, "old.sqlite"));
    addServer(db, "fp-old", "https://actual.example.com", "Home");
    putSecret(db, { domain: "operator" }, { ref: "server:fp-old", kind: "server-login", plaintext: "server-password" });
    addAutomation(db, "auto-1", "Nightly backup");
    db.prepare("INSERT INTO app_meta (key, value, updated_at) VALUES ('connection_vault_verifier', 'old-verifier', ?)").run(NOW);
    setup?.(db);
    const { bytes, fileName, manifest } = exportBenchData(db, { passphrase: PASSPHRASE, now: new Date(NOW) });
    expect(fileName).toBe("actual-bench-data-2026-12-06.benchdata");
    expect(manifest.includesVaultKey).toBe(true);
    resetAppDbForTests();
    return bytes;
  }

  function newInstall(): SqliteDatabase {
    process.env.ACTUAL_BENCH_VAULT_KEY = "new-install-vault-key";
    const db = getAppDb(join(root, "new.sqlite"));
    addServer(db, "fp-new", "https://other.example.com", "Replaced");
    return db;
  }

  it("replaces the new install's data, keeps secrets working under its own key, and switches automations off", () => {
    const bytes = exportFromOldInstall();
    const db = newInstall();
    const schemaBefore = db.prepare("SELECT value FROM app_meta WHERE key = 'schema_version'").get<{ value: string }>();
    const token = createSession(Buffer.alloc(32, 1));

    const summary = importBenchData(db, { bytes, passphrase: PASSPHRASE, now: new Date(NOW), safetyCopyDir: root });

    expect(summary).toMatchObject({ exportedAt: NOW, automationsPaused: 1, rememberedServers: 1, checks: [] });
    expect(db.prepare("SELECT label FROM remembered_servers").all()).toEqual([{ label: "Home" }]);
    expect(db.prepare("SELECT enabled, running_since FROM automation_definitions").all()).toEqual([
      { enabled: 0, running_since: null },
    ]);
    // Sealed again with this install's key, which is what the vault now opens.
    expect(getSecret(db, { domain: "operator" }, "server:fp-old")?.plaintext).toBe("server-password");
    // The password travels; this file's own schema records stay.
    expect(db.prepare("SELECT value FROM app_meta WHERE key = 'connection_vault_verifier'").get()).toEqual({
      value: "old-verifier",
    });
    expect(db.prepare("SELECT value FROM app_meta WHERE key = 'schema_version'").get()).toEqual(schemaBefore);
    expect(hasSession(token)).toBe(false);
    expect(summary.safetyCopyPath && existsSync(summary.safetyCopyPath)).toBe(true);
    const kept = new Database(summary.safetyCopyPath!, { readonly: true });
    expect(kept.prepare("SELECT label FROM remembered_servers").all()).toEqual([{ label: "Replaced" }]);
    kept.close();
  });

  it("brings linked rows across whole, whatever order their tables come in", () => {
    const bytes = exportFromOldInstall((db) => {
      db.prepare(
        "INSERT INTO automation_runs (id, automation_id, type, status, started_at) VALUES ('run-1', 'auto-1', 'budget-backup', 'succeeded', ?)"
      ).run(NOW);
    });
    const db = newInstall();
    addAutomation(db, "auto-here", "Bank sync");
    db.prepare(
      "INSERT INTO automation_runs (id, automation_id, type, status, started_at) VALUES ('run-here', 'auto-here', 'bank-sync', 'succeeded', ?)"
    ).run(NOW);

    importBenchData(db, { bytes, passphrase: PASSPHRASE, safetyCopyDir: root });

    expect(db.prepare("SELECT id, automation_id FROM automation_runs").all()).toEqual([{ id: "run-1", automation_id: "auto-1" }]);
    expect(db.prepare("SELECT COUNT(*) AS n FROM pragma_foreign_key_check").get()).toEqual({ n: 0 });
    expect(db.pragma("foreign_keys")).toEqual([{ foreign_keys: 1 }]);
  });

  it("lists settings that only made sense on the old machine", () => {
    const bytes = exportFromOldInstall((db) => {
      addServer(db, "fp-docker", "http://actual-server:5006", "Docker network");
      addServer(db, "fp-local", "http://localhost:5006", "This computer");
      addLocalBackupFolder(db, "NAS folder", "/backups");
    });
    const db = newInstall();

    const summary = importBenchData(db, { bytes, passphrase: PASSPHRASE, safetyCopyDir: root });

    expect(summary.checks).toEqual([
      { kind: "server-address", label: "Docker network", value: "http://actual-server:5006" },
      { kind: "backup-folder", label: "NAS folder", value: "/backups" },
    ]);
  });

  it("refuses a wrong passphrase and a file that isn't an export, changing nothing", () => {
    const bytes = exportFromOldInstall();
    const db = newInstall();

    expect(() => importBenchData(db, { bytes, passphrase: "not-the-passphrase", safetyCopyDir: root })).toThrow(
      "The passphrase doesn't open this file"
    );
    expect(() =>
      importBenchData(db, { bytes: Buffer.from("SQLite format 3\0"), passphrase: PASSPHRASE, safetyCopyDir: root })
    ).toThrow("not an Actual Bench data export");
    // An encrypted backup is the same envelope, but not an export.
    const backup = encryptArchive(Buffer.from("not a zip"), PASSPHRASE).bytes;
    expect(() => importBenchData(db, { bytes: backup, passphrase: PASSPHRASE, safetyCopyDir: root })).toThrow(
      AppDbValidationError
    );
    expect(db.prepare("SELECT label FROM remembered_servers").all()).toEqual([{ label: "Replaced" }]);
    expect(readdirSync(root).filter((name) => name.includes("before-import"))).toEqual([]);
  });

  it("waits for a running automation rather than replacing the data under it", () => {
    const bytes = exportFromOldInstall();
    const db = newInstall();
    addAutomation(db, "auto-here", "Bank sync", { running: true });

    expect(() => importBenchData(db, { bytes, passphrase: PASSPHRASE, safetyCopyDir: root })).toThrow(AppDbConflictError);
    expect(db.prepare("SELECT label FROM remembered_servers").all()).toEqual([{ label: "Replaced" }]);
  });

  it("waits for an enrolment still being checked, which would write into the replaced data", () => {
    const bytes = exportFromOldInstall();
    const db = newInstall();

    expect(() =>
      importBenchData(db, { bytes, passphrase: PASSPHRASE, safetyCopyDir: root, enrolmentInProgress: () => true })
    ).toThrow(AppDbConflictError);
    expect(db.prepare("SELECT label FROM remembered_servers").all()).toEqual([{ label: "Replaced" }]);
  });

  it("replaces nothing when it can't keep a copy of the data first", () => {
    const bytes = exportFromOldInstall();
    const db = newInstall();

    expect(() =>
      importBenchData(db, { bytes, passphrase: PASSPHRASE, safetyCopyDir: join(root, "missing", "folder") })
    ).toThrow(AppDbValidationError);
    expect(db.prepare("SELECT label FROM remembered_servers").all()).toEqual([{ label: "Replaced" }]);
  });

  it("asks for a real passphrase and won't export while the vault is locked", () => {
    process.env.ACTUAL_BENCH_VAULT_KEY = "old-install-vault-key";
    const db = getAppDb(join(root, "old.sqlite"));
    expect(() => exportBenchData(db, { passphrase: "short" })).toThrow("at least 8 characters");

    putSecret(db, { domain: "operator" }, { ref: "server:fp", kind: "server-login", plaintext: "secret" });
    process.env.ACTUAL_BENCH_VAULT_KEY = "a-different-key";
    expect(() => exportBenchData(db, { passphrase: PASSPHRASE })).toThrow("The vault is locked");
  });

  it("refuses an export from a newer Bench", () => {
    const bytes = exportFromOldInstall();
    const { manifest } = readBenchDataFile(bytes, PASSPHRASE);
    expect(manifest.schemaVersion).toBeGreaterThan(0);

    const { zipSync, strToU8 } = jest.requireActual<typeof import("fflate")>("fflate");
    const newer = encryptArchive(
      zipSync({
        "manifest.json": strToU8(JSON.stringify({ ...manifest, schemaVersion: manifest.schemaVersion + 1 })),
        "actual-bench.sqlite": strToU8("x"),
      }),
      PASSPHRASE
    ).bytes;
    expect(() => readBenchDataFile(newer, PASSPHRASE)).toThrow("made by a newer Actual Bench");
  });
});
