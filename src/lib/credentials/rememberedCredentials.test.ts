import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { randomBytes } from "node:crypto";
import { deriveKeyFromPassphrase } from "@/lib/sync/vault";
import { serverFingerprint, connectionFingerprint } from "@/lib/sync/connectionRef";
import { getAppDb, resetAppDbForTests } from "@/lib/app-db/connection";
import { getOrCreateConnectionVaultSalt } from "./passphraseVaultKey";
import {
  deleteAllServerVaultCredentials,
  deleteBudgetEncryptionCredential,
  deleteRememberedBudget,
  deleteServerCredential,
  getBudgetEncryptionPassword,
  getServerCredential,
  hasServerCredential,
  listRememberedBudgets,
  listServerCredentialMeta,
  resealServerVault,
  upsertBudgetEncryptionCredential,
  upsertRememberedBudget,
  upsertServerCredential,
} from "./rememberedCredentials";
import type { ServerCredentialInput, SqliteDatabase } from "@/lib/app-db/types";

// scrypt at the OWASP floor is intentionally slow; give derive-heavy tests room.
jest.setTimeout(30000);

function tempDb(): { root: string; db: SqliteDatabase } {
  const root = mkdtempSync(join(tmpdir(), "actual-bench-servercred-"));
  return { root, db: getAppDb(join(root, "metadata.sqlite")) };
}

const httpServer = { mode: "http-api" as const, baseUrl: "https://api.example.com", label: "Family API", secret: { apiKey: "k-abc" } } satisfies ServerCredentialInput;
const directServer = { mode: "browser-api" as const, baseUrl: "https://actual.example.com", label: "Home", secret: { serverPassword: "pw" } } satisfies ServerCredentialInput;

function key(db: SqliteDatabase, pass = "unlock-me"): Buffer {
  return deriveKeyFromPassphrase(pass, getOrCreateConnectionVaultSalt(db));
}

describe("serverFingerprint (RD-063)", () => {
  it("is server-scoped — same for different budgets on one server, differs across servers/modes", () => {
    const a = { mode: "http-api" as const, baseUrl: "https://api.example.com" };
    expect(serverFingerprint(a)).toBe(serverFingerprint({ ...a, baseUrl: "https://api.example.com/" }));
    // Independent of budget: connectionFingerprint varies by budget, serverFingerprint doesn't.
    expect(connectionFingerprint({ ...a, budgetSyncId: "b1" })).not.toBe(connectionFingerprint({ ...a, budgetSyncId: "b2" }));
    expect(serverFingerprint(a)).not.toBe(serverFingerprint({ ...a, baseUrl: "https://other.example.com" }));
    expect(serverFingerprint(a)).not.toBe(serverFingerprint({ ...a, mode: "browser-api" }));
  });
});

describe("serverCredentialRepository (RD-063 / PR-028a)", () => {
  let root: string;
  let db: SqliteDatabase;

  beforeEach(() => {
    ({ root, db } = tempDb());
  });
  afterEach(() => {
    resetAppDbForTests();
    rmSync(root, { recursive: true, force: true });
  });

  it("keeps remembered servers and their secrets in their own tables", () => {
    for (const name of ["remembered_servers", "remembered_budgets", "credentials"]) {
      const row = db.prepare("SELECT COUNT(*) AS c FROM sqlite_schema WHERE type='table' AND name=?").get<{ c: number }>(name);
      expect(row?.c).toBe(1);
    }
  });

  it("seals + decrypts a server credential; one server serves any budget", () => {
    const k = key(db);
    const meta = upsertServerCredential(db, httpServer, k);
    expect(meta.serverFingerprint).toBe(serverFingerprint(httpServer));
    expect(hasServerCredential(db, meta.serverFingerprint)).toBe(true);
    expect(getServerCredential(db, meta.serverFingerprint, k)?.secret).toEqual({ apiKey: "k-abc" });
    // No budgetSyncId anywhere on the record — it's server-scoped - and the
    // secret is sealed in the passphrase domain, never readable unattended.
    const raw = db.prepare("SELECT * FROM remembered_servers WHERE server_fingerprint=?").get(meta.serverFingerprint);
    expect(JSON.stringify(raw)).not.toContain("k-abc");
    expect(JSON.stringify(raw)).not.toContain("budget");
    const sealed = db
      .prepare("SELECT domain, kind, ciphertext FROM credentials WHERE ref = ?")
      .all<{ domain: string; kind: string; ciphertext: string }>(`server:${meta.serverFingerprint}`);
    expect(sealed).toEqual([expect.objectContaining({ domain: "passphrase", kind: "server-login" })]);
    expect(sealed[0].ciphertext).not.toContain("k-abc");
  });

  it("lists metadata only and forgets a server (cascading its budget encryption passwords)", () => {
    const k = key(db);
    const s = upsertServerCredential(db, directServer, k);
    upsertBudgetEncryptionCredential(db, { serverFingerprint: s.serverFingerprint, budgetSyncId: "b1", encryptionPassword: "enc1" }, k);

    const meta = listServerCredentialMeta(db);
    expect(meta).toHaveLength(1);
    expect(JSON.stringify(meta)).not.toContain("pw");

    deleteServerCredential(db, s.serverFingerprint);
    expect(hasServerCredential(db, s.serverFingerprint)).toBe(false);
    expect(getBudgetEncryptionPassword(db, s.serverFingerprint, "b1", k)).toBeNull();
  });

  it("keeps a Direct API key for its own budget, so saving another budget's key never replaces it", () => {
    const k = key(db);
    const keyFor = (budgetSyncId: string, apiKey: string) => {
      const meta = upsertServerCredential(db, { ...directServer, secret: { serverPassword: apiKey }, budgetSyncId }, k);
      upsertRememberedBudget(db, { serverFingerprint: meta.serverFingerprint, budgetSyncId, name: budgetSyncId });
      return meta;
    };
    const s = keyFor("b1", "actual_key-one");
    keyFor("b2", "actual_key-two");

    expect(getServerCredential(db, s.serverFingerprint, k, "b1")?.secret).toEqual({ serverPassword: "actual_key-one" });
    expect(getServerCredential(db, s.serverFingerprint, k, "b2")?.secret).toEqual({ serverPassword: "actual_key-two" });
    // No shared sign-in: listing the server's budgets uses a saved key, never a copy of one.
    expect(hasServerCredential(db, s.serverFingerprint)).toBe(true);
    expect(getServerCredential(db, s.serverFingerprint, k)?.secret.serverPassword).toMatch(/^actual_key-/);
    expect(db.prepare("SELECT COUNT(*) AS n FROM credentials WHERE ref = ?").get(`server:${s.serverFingerprint}`)).toEqual({ n: 0 });
  });

  it("forgets a budget's key everywhere, so it is never used again", () => {
    const k = key(db);
    const s = upsertServerCredential(db, { ...directServer, secret: { serverPassword: "actual_key-one" }, budgetSyncId: "b1" }, k);
    upsertRememberedBudget(db, { serverFingerprint: s.serverFingerprint, budgetSyncId: "b1", name: "One" });
    upsertServerCredential(db, { ...directServer, secret: { serverPassword: "actual_key-two" }, budgetSyncId: "b2" }, k);
    upsertRememberedBudget(db, { serverFingerprint: s.serverFingerprint, budgetSyncId: "b2", name: "Two" });

    deleteRememberedBudget(db, s.serverFingerprint, "b1");
    // Nothing opens b1 any more; b2's key still lists the server.
    expect(getServerCredential(db, s.serverFingerprint, k, "b1")).toBeNull();
    expect(getServerCredential(db, s.serverFingerprint, k)?.secret).toEqual({ serverPassword: "actual_key-two" });
    expect(JSON.stringify(db.prepare("SELECT ref FROM credentials").all())).not.toContain(":b1");
  });

  it("lists with a replaced key, and a password saved for a budget replaces that budget's key", () => {
    const k = key(db);
    const save = (budgetSyncId: string, serverPassword: string) =>
      upsertServerCredential(db, { ...directServer, secret: { serverPassword }, budgetSyncId }, k);
    const s = save("b1", "actual_revoked");
    upsertRememberedBudget(db, { serverFingerprint: s.serverFingerprint, budgetSyncId: "b1", name: "One" });
    save("b1", "actual_replacement");
    expect(getServerCredential(db, s.serverFingerprint, k)?.secret).toEqual({ serverPassword: "actual_replacement" });

    save("b1", "pw");
    expect(getServerCredential(db, s.serverFingerprint, k, "b1")?.secret).toEqual({ serverPassword: "pw" });
    expect(getServerCredential(db, s.serverFingerprint, k)?.secret).toEqual({ serverPassword: "pw" });

    // Another budget's key is left alone, and a real server password still opens the rest.
    save("b2", "actual_key-two");
    save("b3", "pw2");
    expect(getServerCredential(db, s.serverFingerprint, k, "b2")?.secret).toEqual({ serverPassword: "actual_key-two" });
    expect(getServerCredential(db, s.serverFingerprint, k)?.secret).toEqual({ serverPassword: "pw2" });

    deleteServerCredential(db, s.serverFingerprint);
    expect(db.prepare("SELECT COUNT(*) AS n FROM credentials WHERE ref LIKE 'budget-login:%'").get()).toEqual({ n: 0 });
  });

  it("stores + reveals per-budget encryption passwords, and deletes them", () => {
    const k = key(db);
    const s = upsertServerCredential(db, httpServer, k);
    upsertBudgetEncryptionCredential(db, { serverFingerprint: s.serverFingerprint, budgetSyncId: "b1", encryptionPassword: "enc1" }, k);
    expect(getBudgetEncryptionPassword(db, s.serverFingerprint, "b1", k)).toBe("enc1");
    expect(getBudgetEncryptionPassword(db, s.serverFingerprint, "b2", k)).toBeNull();
    deleteBudgetEncryptionCredential(db, s.serverFingerprint, "b1");
    expect(getBudgetEncryptionPassword(db, s.serverFingerprint, "b1", k)).toBeNull();
  });

  it("fails to decrypt under a wrong key", () => {
    const k = key(db);
    const s = upsertServerCredential(db, httpServer, k);
    expect(() => getServerCredential(db, s.serverFingerprint, randomBytes(32))).toThrow();
  });

  it("re-seals server + budget credentials on passphrase change; rolls back on a bad old key", () => {
    const oldKey = key(db, "old-pass");
    const s = upsertServerCredential(db, httpServer, oldKey);
    upsertBudgetEncryptionCredential(db, { serverFingerprint: s.serverFingerprint, budgetSyncId: "b1", encryptionPassword: "enc1" }, oldKey);
    const newKey = deriveKeyFromPassphrase("new-pass", getOrCreateConnectionVaultSalt(db));

    expect(resealServerVault(db, oldKey, newKey)).toBe(2);
    expect(getServerCredential(db, s.serverFingerprint, newKey)?.secret).toEqual({ apiKey: "k-abc" });
    expect(getBudgetEncryptionPassword(db, s.serverFingerprint, "b1", newKey)).toBe("enc1");
    expect(() => getServerCredential(db, s.serverFingerprint, oldKey)).toThrow();

    // A wrong old key rolls the whole re-seal back.
    expect(() => resealServerVault(db, randomBytes(32), randomBytes(32))).toThrow();
    expect(getServerCredential(db, s.serverFingerprint, newKey)?.secret).toEqual({ apiKey: "k-abc" });
  });

  it("clears the whole server vault on reset", () => {
    const k = key(db);
    const s = upsertServerCredential(db, httpServer, k);
    upsertBudgetEncryptionCredential(db, { serverFingerprint: s.serverFingerprint, budgetSyncId: "b1", encryptionPassword: "enc1" }, k);
    upsertRememberedBudget(db, { serverFingerprint: s.serverFingerprint, budgetSyncId: "b1", name: "Main" });
    deleteAllServerVaultCredentials(db);
    expect(listServerCredentialMeta(db)).toHaveLength(0);
    expect(listRememberedBudgets(db)).toHaveLength(0);
    expect(getBudgetEncryptionPassword(db, s.serverFingerprint, "b1", k)).toBeNull();
  });

  it("records remembered budgets (non-secret) for one-click reconnect", () => {
    const k = key(db);
    const s = upsertServerCredential(db, httpServer, k);
    upsertRememberedBudget(db, { serverFingerprint: s.serverFingerprint, budgetSyncId: "b1", name: "Main" });
    upsertRememberedBudget(db, { serverFingerprint: s.serverFingerprint, budgetSyncId: "b2", name: "Travel" });

    const budgets = listRememberedBudgets(db);
    expect(budgets).toHaveLength(2);
    expect(budgets.map((b) => b.budgetSyncId).sort()).toEqual(["b1", "b2"]);
    expect(budgets.find((b) => b.budgetSyncId === "b1")?.name).toBe("Main");

    // Forgetting a budget also drops its remembered encryption password.
    upsertBudgetEncryptionCredential(db, { serverFingerprint: s.serverFingerprint, budgetSyncId: "b1", encryptionPassword: "enc1" }, k);
    deleteRememberedBudget(db, s.serverFingerprint, "b1");
    expect(listRememberedBudgets(db).map((b) => b.budgetSyncId)).toEqual(["b2"]);
    expect(getBudgetEncryptionPassword(db, s.serverFingerprint, "b1", k)).toBeNull();
  });

  it("forgetting a server cascades its remembered budgets", () => {
    const k = key(db);
    const s = upsertServerCredential(db, directServer, k);
    upsertRememberedBudget(db, { serverFingerprint: s.serverFingerprint, budgetSyncId: "b1", name: "Main" });
    deleteServerCredential(db, s.serverFingerprint);
    expect(listRememberedBudgets(db)).toHaveLength(0);
  });
});
