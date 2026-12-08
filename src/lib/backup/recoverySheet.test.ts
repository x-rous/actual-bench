import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { getAppDb, resetAppDbForTests } from "@/lib/app-db/connection";
import { createBackupArtifact, createBackupPolicy, updateBackupPolicy } from "@/lib/app-db/backupRepository";
import type { SqliteDatabase } from "@/lib/app-db/types";
import { buildRecoverySheet } from "./recoverySheet";

function tempDb(): { root: string; db: SqliteDatabase } {
  const root = mkdtempSync(join(tmpdir(), "actual-bench-recovery-sheet-"));
  return { root, db: getAppDb(join(root, "metadata.sqlite")) };
}

function encryptedCopy(policyId: string) {
  return {
    kind: "budget",
    checksumSha256: "a".repeat(64),
    sizeBytes: 2048,
    sourceBudgetId: "budget-1",
    sourceBudgetName: "Household",
    policyId,
    encrypted: true,
    encryption: { version: 1, data: { algorithm: "aes-256-gcm", salt: "c2FsdA==", iv: "aXY=" } },
  };
}

describe("recovery sheet", () => {
  afterEach(() => resetAppDbForTests());

  it("leaves out decryption when nothing is encrypted", () => {
    const { root, db } = tempDb();
    try {
      createBackupPolicy(db, { name: "Nightly" });
      expect(buildRecoverySheet(db)).not.toContain("## Encryption");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("keeps the decrypt command for a rule that stopped encrypting but still has encrypted copies", () => {
    const { root, db } = tempDb();
    try {
      const policy = createBackupPolicy(db, {
        name: "Nightly",
        encryption: "passphrase",
        encryptionCredentialRef: "backup-passphrase-1",
      });
      createBackupArtifact(db, encryptedCopy(policy.id));
      updateBackupPolicy(db, policy.id, { encryption: "none" });

      const sheet = buildRecoverySheet(db);
      expect(sheet).toContain("## Encryption");
      expect(sheet).toContain("These rules no longer encrypt, but older copies they took are encrypted: **Nightly**");
      expect(sheet).not.toContain("These rules encrypt their backups");
      expect(sheet).toContain("node decrypt.js backup.zip.enc backup.zip");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("names a rule that still encrypts only once", () => {
    const { root, db } = tempDb();
    try {
      const policy = createBackupPolicy(db, {
        name: "Nightly",
        encryption: "passphrase",
        encryptionCredentialRef: "backup-passphrase-1",
      });
      createBackupArtifact(db, encryptedCopy(policy.id));

      const sheet = buildRecoverySheet(db);
      expect(sheet).toContain("These rules encrypt their backups: **Nightly**");
      expect(sheet).not.toContain("no longer encrypt");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
