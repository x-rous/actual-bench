import { decisionSignature } from "../reconciliation/session/signature";
import { DEFAULT_APPLY_CONFIG } from "../reconciliation/session/plan";
import { mkdtempSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { getAppDb, resetAppDbForTests } from "./connection";
import { AppDbValidationError } from "./errors";
import {
  claimReconciliationApply,
  completeReconciliationWithoutWrites,
  finishReconciliationApply,
  saveReconciliationWork,
  createReconciliationSession,
  deleteReconciliationProfile,
  deleteReconciliationSession,
  getReconciliationSession,
  listReconciliationItems,
  listReconciliationProfiles,
  listReconciliationSessions,
  listStatementRows,
  replaceReconciliationItems,
  replaceStatementRows,
  saveReconciliationProfile,
  updateReconciliationItem,
  updateReconciliationSession,
} from "./reconciliationRepository";
import type { SqliteDatabase } from "./types";

function tempDb(): SqliteDatabase {
  const root = mkdtempSync(join(tmpdir(), "actual-bench-reconciliation-db-"));
  return getAppDb(join(root, "metadata.sqlite"));
}

function newSession(db: SqliteDatabase) {
  return createReconciliationSession(db, {
    budgetSyncId: "budget-1",
    accountId: "acct-1",
    accountName: "Global Money Credit Card",
    statementName: "GMCC_JUL_2026.csv",
  });
}

const ROW = {
  id: "srow-1",
  sourceRowNumber: 2,
  postedDate: "2026-07-01",
  amount: -34285,
  importedPayee: "CARREFOUR MARKET",
  fingerprint: "abc12345",
  raw: { Date: "2026-07-01", Amount: "-342.85" },
};

describe("reconciliation sessions", () => {
  afterEach(() => {
    resetAppDbForTests();
  });

  it("creates a session in draft and reads it back", () => {
    const db = tempDb();
    const session = newSession(db);

    expect(session.status).toBe("draft");
    expect(session.accountName).toBe("Global Money Credit Card");
    expect(getReconciliationSession(db, session.id)).toEqual(session);
  });

  it("lists sessions for a budget, most recently updated first", () => {
    const db = tempDb();
    const first = newSession(db);
    const second = newSession(db);
    updateReconciliationSession(db, first.id, { status: "parsed" });

    const listed = listReconciliationSessions(db, "budget-1");
    expect(listed.map((s) => s.id)).toEqual([first.id, second.id]);
  });

  it("does not leak sessions across budgets", () => {
    const db = tempDb();
    newSession(db);
    createReconciliationSession(db, { budgetSyncId: "budget-2", accountId: "acct-9" });

    expect(listReconciliationSessions(db, "budget-1")).toHaveLength(1);
    expect(listReconciliationSessions(db, "budget-2")).toHaveLength(1);
  });

  it("updates only the supplied fields", () => {
    const db = tempDb();
    const session = newSession(db);

    const updated = updateReconciliationSession(db, session.id, {
      status: "needs_review",
      statementStart: "2026-07-01",
      statementEnd: "2026-07-31",
      totals: { debits: -47085, credits: 500000, net: 452915, rowCount: 3 },
    });

    expect(updated?.status).toBe("needs_review");
    expect(updated?.statementStart).toBe("2026-07-01");
    // Untouched fields survive.
    expect(updated?.accountName).toBe("Global Money Credit Card");
    expect(updated?.totals).toEqual({
      debits: -47085,
      credits: 500000,
      net: 452915,
      rowCount: 3,
    });
  });

  it("round-trips apply results, so a partial apply can be resumed", () => {
    // Persisted as each write happens. Losing them would mean a retry could not
    // tell what already ran, and would write it again.
    const db = tempDb();
    const session = newSession(db);

    const results = [
      { operationId: "create:i1", status: "applied", transactionId: "new-1" },
      { operationId: "update:i2", status: "failed", error: "server said no" },
    ];
    const updated = updateReconciliationSession(db, session.id, {
      applyResults: results,
      status: "partial",
      appliedAt: "2026-08-10T10:00:00.000Z",
    });

    expect(updated?.applyResults).toEqual(results);
    expect(updated?.status).toBe("partial");
    expect(getReconciliationSession(db, session.id)?.applyResults).toEqual(results);
  });

  it("round-trips the tag it was created with", () => {
    // The rule this feature learned the hard way: a field the UI reads has to
    // survive persistence, or it fails silently on a resumed session.
    const db = tempDb();
    const session = createReconciliationSession(db, {
      budgetSyncId: "budget-1",
      accountId: "account-1",
      accountName: "Global Money Credit Card",
      tag: "July close",
    });

    expect(session.tag).toBe("July close");
    expect(getReconciliationSession(db, session.id)?.tag).toBe("July close");
  });

  it("leaves the tag null when none was given", () => {
    const db = tempDb();
    expect(newSession(db).tag).toBeNull();
  });

  it("lets a tag be changed or removed later", () => {
    const db = tempDb();
    const session = newSession(db);

    expect(updateReconciliationSession(db, session.id, { tag: "Q3 audit" })?.tag).toBe("Q3 audit");
    // `null` clears it; leaving the key out entirely would leave it alone.
    expect(updateReconciliationSession(db, session.id, { tag: null })?.tag).toBeNull();
  });

  it("rejects an unknown status rather than persisting it", () => {
    const db = tempDb();
    const session = newSession(db);
    expect(() =>
      updateReconciliationSession(db, session.id, {
        status: "whatever" as never,
      })
    ).toThrow(AppDbValidationError);
  });

  it("supports the partial state so a half-applied session stays resumable", () => {
    const db = tempDb();
    const session = newSession(db);
    expect(updateReconciliationSession(db, session.id, { status: "partial" })?.status).toBe(
      "partial"
    );
  });

  it("returns null when updating a session that does not exist", () => {
    const db = tempDb();
    expect(updateReconciliationSession(db, "missing", { status: "ready" })).toBeNull();
  });
});

describe("statement format on a session (F-136)", () => {
  afterEach(() => {
    resetAppDbForTests();
  });

  it("is null on a new session, because nothing has been parsed yet", () => {
    const db = tempDb();
    expect(newSession(db).statementFormat).toBeNull();
  });

  it.each(["delimited", "ofx", "qif", "pdf"] as const)("stores and reads back %s", (format) => {
    const db = tempDb();
    const session = newSession(db);

    const updated = updateReconciliationSession(db, session.id, { statementFormat: format });

    expect(updated?.statementFormat).toBe(format);
    expect(getReconciliationSession(db, session.id)?.statementFormat).toBe(format);
  });

  it("can be cleared back to null", () => {
    const db = tempDb();
    const session = newSession(db);
    updateReconciliationSession(db, session.id, { statementFormat: "ofx" });

    const cleared = updateReconciliationSession(db, session.id, { statementFormat: null });

    expect(cleared?.statementFormat).toBeNull();
  });

  it("updates when a different file is imported into the same session", () => {
    const db = tempDb();
    const session = newSession(db);
    updateReconciliationSession(db, session.id, { statementFormat: "delimited" });

    const reimported = updateReconciliationSession(db, session.id, { statementFormat: "ofx" });

    expect(reimported?.statementFormat).toBe("ofx");
  });

  it("rejects a value the parser could never produce", () => {
    const db = tempDb();
    const session = newSession(db);

    expect(() =>
      updateReconciliationSession(db, session.id, {
        // Deliberately outside the union: a bad value belongs in an error, not
        // in the column, where every later read would have to second-guess it.
        statementFormat: "camt" as never,
      })
    ).toThrow(AppDbValidationError);
  });

  it("leaves the format alone when the patch does not mention it", () => {
    const db = tempDb();
    const session = newSession(db);
    updateReconciliationSession(db, session.id, { statementFormat: "qif" });

    const updated = updateReconciliationSession(db, session.id, { status: "parsed" });

    expect(updated?.statementFormat).toBe("qif");
  });
});

describe("statement rows", () => {
  afterEach(() => {
    resetAppDbForTests();
  });

  it("stores rows with the raw source intact", () => {
    const db = tempDb();
    const session = newSession(db);
    replaceStatementRows(db, session.id, [ROW]);

    const [stored] = listStatementRows(db, session.id);
    expect(stored.raw).toEqual({ Date: "2026-07-01", Amount: "-342.85" });
    expect(stored.amount).toBe(-34285);
    expect(stored.fingerprint).toBe("abc12345");
    expect(stored.bankReference).toBeNull();
  });

  it("round-trips every field the matcher reads", () => {
    // A field the matcher uses but persistence drops does not fail loudly: the
    // session simply matches worse after being resumed. The original-currency
    // amount was lost exactly this way, and foreign purchases silently stopped
    // matching on re-run.
    const db = tempDb();
    const session = newSession(db);

    const full = {
      ...ROW,
      bankReference: "88721",
      transactionDate: "2026-06-30",
      originalAmount: -22570,
      originalCurrency: "SAR",
    };
    replaceStatementRows(db, session.id, [full]);

    const [stored] = listStatementRows(db, session.id);
    expect(stored).toMatchObject({
      sourceRowNumber: full.sourceRowNumber,
      postedDate: full.postedDate,
      amount: full.amount,
      importedPayee: full.importedPayee,
      bankReference: "88721",
      transactionDate: "2026-06-30",
      originalAmount: -22570,
      originalCurrency: "SAR",
      fingerprint: full.fingerprint,
    });
    expect(stored.raw).toEqual(full.raw);
  });

  it("rejects a non-integer original amount", () => {
    const db = tempDb();
    const session = newSession(db);
    expect(() =>
      replaceStatementRows(db, session.id, [{ ...ROW, originalAmount: -225.7 }])
    ).toThrow(AppDbValidationError);
  });

  it("replaces rather than appends, so a re-import leaves nothing behind", () => {
    const db = tempDb();
    const session = newSession(db);

    replaceStatementRows(db, session.id, [ROW, { ...ROW, id: "srow-2", sourceRowNumber: 3 }]);
    replaceStatementRows(db, session.id, [{ ...ROW, id: "srow-9", sourceRowNumber: 2 }]);

    const rows = listStatementRows(db, session.id);
    expect(rows.map((r) => r.id)).toEqual(["srow-9"]);
  });

  it("orders by source row number", () => {
    const db = tempDb();
    const session = newSession(db);
    replaceStatementRows(db, session.id, [
      { ...ROW, id: "b", sourceRowNumber: 9 },
      { ...ROW, id: "a", sourceRowNumber: 2 },
    ]);
    expect(listStatementRows(db, session.id).map((r) => r.id)).toEqual(["a", "b"]);
  });

  it("rejects a non-integer amount instead of persisting a float", () => {
    const db = tempDb();
    const session = newSession(db);
    expect(() =>
      replaceStatementRows(db, session.id, [{ ...ROW, amount: -342.85 }])
    ).toThrow(AppDbValidationError);
  });

  it("leaves the previous rows untouched when a batch fails mid-write", () => {
    const db = tempDb();
    const session = newSession(db);
    replaceStatementRows(db, session.id, [ROW]);

    expect(() =>
      replaceStatementRows(db, session.id, [
        { ...ROW, id: "good", sourceRowNumber: 5 },
        { ...ROW, id: "bad", sourceRowNumber: 6, amount: 1.5 },
      ])
    ).toThrow(AppDbValidationError);

    // The transaction rolled back: the original row is still there.
    expect(listStatementRows(db, session.id).map((r) => r.id)).toEqual(["srow-1"]);
  });

  it("cascades away when the session is deleted", () => {
    const db = tempDb();
    const session = newSession(db);
    replaceStatementRows(db, session.id, [ROW]);

    expect(deleteReconciliationSession(db, session.id)).toBe(true);
    expect(listStatementRows(db, session.id)).toEqual([]);
  });
});

describe("reconciliation items", () => {
  afterEach(() => {
    resetAppDbForTests();
  });

  it("round-trips the match, guards, snapshot, and staged changes", () => {
    const db = tempDb();
    const session = newSession(db);

    replaceReconciliationItems(db, session.id, [
      {
        id: "item-1",
        statementRowIds: ["srow-1"],
        actualTransactionIds: ["t1"],
        disposition: "matched",
        match: {
          type: "suggested",
          evidenceSource: "bench",
          confidence: 94,
          label: "high",
          reasons: [{ kind: "amount", verdict: "exact" }],
        },
        guards: { protectedReconciled: false, splitParent: false, transfer: "no" },
        actualSnapshot: { id: "t1", notes: "Imported #One" },
        stagedChanges: {
          notes: { original: "Imported #One", staged: "Imported #Two", source: "transform" },
        },
      },
    ]);

    const [item] = listReconciliationItems(db, session.id);
    expect(item.statementRowIds).toEqual(["srow-1"]);
    expect(item.actualTransactionIds).toEqual(["t1"]);
    expect(item.guards).toEqual({ protectedReconciled: false, splitParent: false, transfer: "no" });
    expect(item.stagedChanges).toEqual({
      notes: { original: "Imported #One", staged: "Imported #Two", source: "transform" },
    });
  });

  it("stores id arrays so a grouped relationship needs no migration", () => {
    const db = tempDb();
    const session = newSession(db);

    replaceReconciliationItems(db, session.id, [
      {
        id: "grouped",
        statementRowIds: ["srow-1"],
        actualTransactionIds: ["t1", "t2"],
        disposition: "matched",
      },
    ]);

    expect(listReconciliationItems(db, session.id)[0].actualTransactionIds).toEqual(["t1", "t2"]);
  });

  it("defaults empty id arrays for an Actual-only item", () => {
    const db = tempDb();
    const session = newSession(db);
    replaceReconciliationItems(db, session.id, [
      { id: "actual-only", actualTransactionIds: ["t9"], disposition: "keep" },
    ]);

    const [item] = listReconciliationItems(db, session.id);
    expect(item.statementRowIds).toEqual([]);
    expect(item.actualTransactionIds).toEqual(["t9"]);
  });

  it("updates one item without disturbing the others", () => {
    const db = tempDb();
    const session = newSession(db);
    replaceReconciliationItems(db, session.id, [
      { id: "a", disposition: "unresolved" },
      { id: "b", disposition: "unresolved" },
    ]);

    const updated = updateReconciliationItem(db, "a", {
      disposition: "delete",
      reasonCode: "erroneous-automation",
    });

    expect(updated?.disposition).toBe("delete");
    expect(updated?.reasonCode).toBe("erroneous-automation");
    expect(listReconciliationItems(db, session.id).find((i) => i.id === "b")?.disposition).toBe(
      "unresolved"
    );
  });

  it("returns null when updating an item that does not exist", () => {
    const db = tempDb();
    expect(updateReconciliationItem(db, "missing", { disposition: "keep" })).toBeNull();
  });

  it("cascades away when the session is deleted", () => {
    const db = tempDb();
    const session = newSession(db);
    replaceReconciliationItems(db, session.id, [{ id: "a", disposition: "matched" }]);

    deleteReconciliationSession(db, session.id);
    expect(listReconciliationItems(db, session.id)).toEqual([]);
  });
});

describe("import profiles", () => {
  afterEach(() => {
    resetAppDbForTests();
  });

  const profile = {
    budgetSyncId: "budget-1",
    accountId: "acct-1",
    name: "Global Money Credit Card Statement",
    mapping: { date: 0, importedPayee: 1, amount: 2, dateFormat: "dmy" },
    matchConfig: { dateToleranceDays: 7, text: { combine: "best-of" } },
  };

  it("saves and lists a profile for an account", () => {
    const db = tempDb();
    const saved = saveReconciliationProfile(db, profile);

    expect(saved.name).toBe(profile.name);
    expect(saved.matchConfig).toEqual(profile.matchConfig);
    expect(listReconciliationProfiles(db, "budget-1", "acct-1")).toHaveLength(1);
  });

  it("upserts on re-save rather than failing the unique constraint", () => {
    const db = tempDb();
    const first = saveReconciliationProfile(db, profile);
    const second = saveReconciliationProfile(db, {
      ...profile,
      mapping: { date: 1, importedPayee: 2, amount: 3, dateFormat: "iso" },
    });

    expect(second.id).toBe(first.id);
    expect(second.mapping).toEqual({ date: 1, importedPayee: 2, amount: 3, dateFormat: "iso" });
    expect(listReconciliationProfiles(db, "budget-1", "acct-1")).toHaveLength(1);
  });

  it("keeps profiles for different accounts separate", () => {
    const db = tempDb();
    saveReconciliationProfile(db, profile);
    saveReconciliationProfile(db, { ...profile, accountId: "acct-2" });

    expect(listReconciliationProfiles(db, "budget-1", "acct-1")).toHaveLength(1);
    expect(listReconciliationProfiles(db, "budget-1")).toHaveLength(2);
  });

  it("requires a name", () => {
    const db = tempDb();
    expect(() => saveReconciliationProfile(db, { ...profile, name: "  " })).toThrow(
      AppDbValidationError
    );
  });

  it("deletes a profile without deleting sessions that referenced it", () => {
    const db = tempDb();
    const saved = saveReconciliationProfile(db, profile);
    const session = createReconciliationSession(db, {
      budgetSyncId: "budget-1",
      accountId: "acct-1",
      profileId: saved.id,
    });

    expect(deleteReconciliationProfile(db, saved.id)).toBe(true);
    // ON DELETE SET NULL: the session survives with no profile.
    expect(getReconciliationSession(db, session.id)?.profileId).toBeNull();
  });
});

describe("atomic work and Apply ownership", () => {
  afterEach(() => resetAppDbForTests());

  it("rolls back rows, decisions and metadata together on a late failure", () => {
    const db = tempDb(); const session = newSession(db);
    replaceStatementRows(db, session.id, [ROW]);
    replaceReconciliationItems(db, session.id, [{ id: "i1", disposition: "unresolved" }]);
    expect(() => saveReconciliationWork(db, session.id, {
      statementRows: [{ ...ROW, amount: -100 }],
      items: [{ id: "i2", disposition: "create" }], patch: { status: "invalid" as never },
    })).toThrow();
    expect(listStatementRows(db, session.id)[0].amount).toBe(ROW.amount);
    expect(listReconciliationItems(db, session.id).map((item) => item.id)).toEqual(["i1"]);
    expect(getReconciliationSession(db, session.id)?.status).toBe("draft");
  });

  it("compares saved decisions, claims once and prevents writes until explicit recovery", () => {
    const db = tempDb(); const session = newSession(db);
    replaceReconciliationItems(db, session.id, [{ id: "i1", disposition: "create", statementRowIds: ["s1"] }]);
    const signature = () => decisionSignature(listReconciliationItems(db, session.id), DEFAULT_APPLY_CONFIG);
    const stale = signature();
    updateReconciliationItem(db, "i1", { disposition: "ignored" });
    expect(() => claimReconciliationApply(db, session.id, stale)).toThrow("saved decisions changed");
    claimReconciliationApply(db, session.id, signature());
    // The settings the Apply uses are kept with it, so recovery plans with the same ones.
    expect(getReconciliationSession(db, session.id)?.applyConfig).toEqual(DEFAULT_APPLY_CONFIG);
    expect(() => claimReconciliationApply(db, session.id, signature())).toThrow("applying");
    expect(() => updateReconciliationItem(db, "i1", { disposition: "create" })).toThrow("applying");
    expect(() => replaceStatementRows(db, session.id, [ROW])).toThrow("applying");
    expect(() => updateReconciliationSession(db, session.id, { status: "ready" })).toThrow("applying");
    expect(() => deleteReconciliationSession(db, session.id)).toThrow("applying");
    updateReconciliationSession(db, session.id, { applyResults: [] });
    finishReconciliationApply(db, session.id, { status: "needs_review", applyResults: [], appliedAt: null });
    updateReconciliationItem(db, "i1", { disposition: "create" });
    expect(listReconciliationItems(db, session.id)[0].disposition).toBe("create");
  });

  it("fixes successful rows while allowing remaining decisions and rejects cross-session patches", () => {
    const db = tempDb(); const session = newSession(db); const other = newSession(db);
    replaceReconciliationItems(db, session.id, [{ id: "i1", disposition: "create" }, { id: "i2", disposition: "unresolved" }]);
    replaceReconciliationItems(db, other.id, [{ id: "other", disposition: "ignored" }]);
    updateReconciliationSession(db, session.id, { status: "partial", appliedAt: "2026-10-17", applyResults: [{ operationId: "create:i1", status: "applied" }] });
    expect(() => updateReconciliationItem(db, "i1", { disposition: "ignored" })).toThrow("already been applied");
    expect(() => replaceReconciliationItems(db, session.id, [{ id: "i2", disposition: "keep" }])).toThrow("retained");
    replaceReconciliationItems(db, session.id, [{ id: "i1", disposition: "delete" }, { id: "i2", disposition: "keep" }]);
    expect(listReconciliationItems(db, session.id).map((item) => item.disposition)).toEqual(["create", "keep"]);
    expect(() => saveReconciliationWork(db, session.id, { itemPatches: [{ id: "other", patch: { disposition: "create" } }] })).toThrow("does not belong");
    expect(() => replaceStatementRows(db, session.id, [ROW])).toThrow("cannot be replaced");
  });
});


describe("an Apply claimed before its settings were saved (#507)", () => {
  afterEach(() => resetAppDbForTests());

  it("keeps the settings it ran with after recovery, so the work left clears the same way", () => {
    const db = tempDb(); const session = newSession(db);
    db.prepare("UPDATE reconciliation_sessions SET status = 'applying', apply_config_json = NULL WHERE id = ?").run(session.id);
    finishReconciliationApply(db, session.id, {
      status: "needs_review", appliedAt: null,
      applyResults: [{ operationId: "create:s1", status: "skipped", skippedBecause: "Confirmed in Actual during recovery." }],
    });
    expect(getReconciliationSession(db, session.id)?.applyConfig).toMatchObject({ clearedTarget: "none" });
  });
});

describe("finishing without writes", () => {
  afterEach(() => resetAppDbForTests());

  it.each(["decision", "patch", "config"])("rejects a stale Finish when another tab changes the %s", (change) => {
    const db = tempDb(); const session = newSession(db);
    replaceReconciliationItems(db, session.id, [{ id: "i1", disposition: "ignored", statementRowIds: ["s1"] }]);
    const expected = decisionSignature(listReconciliationItems(db, session.id), DEFAULT_APPLY_CONFIG);
    if (change === "decision") updateReconciliationItem(db, "i1", { disposition: "create" });
    if (change === "patch") updateReconciliationItem(db, "i1", { stagedChanges: { notes: { original: null, staged: "New edit", source: "manual" } } });
    if (change === "config") updateReconciliationSession(db, session.id, { applyConfig: { ...DEFAULT_APPLY_CONFIG, clearedTarget: "none" } });
    expect(() => completeReconciliationWithoutWrites(db, session.id, expected)).toThrow("saved decisions changed");
    expect(getReconciliationSession(db, session.id)?.status).toBe("draft");
    if (change === "decision") expect(listReconciliationItems(db, session.id)[0].disposition).toBe("create");
  });

  it("completes atomically and retains successful Apply history and its timestamp", () => {
    const db = tempDb(); const session = newSession(db);
    replaceReconciliationItems(db, session.id, [{ id: "i1", disposition: "ignored" }]);
    const history = [{ operationId: "update:old", status: "applied" }];
    // An Apply saves the settings it used when it starts.
    updateReconciliationSession(db, session.id, { status: "partial", appliedAt: "2026-10-18", applyConfig: DEFAULT_APPLY_CONFIG, applyResults: [...history, { operationId: "update:ignored", status: "failed" }] });
    const expected = decisionSignature(listReconciliationItems(db, session.id), DEFAULT_APPLY_CONFIG);
    const result = completeReconciliationWithoutWrites(db, session.id, expected);
    expect(result).toMatchObject({ status: "completed", applyResults: history, appliedAt: "2026-10-18" });
  });

  it("refuses unresolved decisions and a running Apply", () => {
    const db = tempDb(); const session = newSession(db);
    replaceReconciliationItems(db, session.id, [{ id: "i1", disposition: "unresolved" }]);
    const expected = decisionSignature(listReconciliationItems(db, session.id), DEFAULT_APPLY_CONFIG);
    expect(() => completeReconciliationWithoutWrites(db, session.id, expected)).toThrow("remaining rows");
    claimReconciliationApply(db, session.id, expected);
    expect(() => completeReconciliationWithoutWrites(db, session.id, expected)).toThrow("applying");
  });
});

describe("credit-card statement link on a session (PR-128)", () => {
  afterEach(() => {
    resetAppDbForTests();
  });

  it("starts empty, stores and reads back the linked statement, and can be cleared", () => {
    const db = tempDb();
    const session = newSession(db);
    expect(session.cardStatementId).toBeNull();

    updateReconciliationSession(db, session.id, { cardStatementId: "statement-1" });
    expect(getReconciliationSession(db, session.id)?.cardStatementId).toBe("statement-1");

    expect(updateReconciliationSession(db, session.id, { cardStatementId: null })?.cardStatementId).toBeNull();
  });

  it("leaves the link alone when other fields change", () => {
    const db = tempDb();
    const session = newSession(db);
    updateReconciliationSession(db, session.id, { cardStatementId: "statement-1" });
    expect(updateReconciliationSession(db, session.id, { tag: "October" })?.cardStatementId).toBe("statement-1");
  });
});

describe("saving a decision as a diff (2026-11-16 review)", () => {
  afterEach(() => resetAppDbForTests());

  it("patches, adds and removes items without rewriting the rest", () => {
    const db = tempDb();
    const session = newSession(db);
    replaceReconciliationItems(db, session.id, [
      { id: "keep", disposition: "unresolved", statementRowIds: ["s1"] },
      { id: "pair", disposition: "unresolved", statementRowIds: ["s2"], actualTransactionIds: ["t1", "t2"] },
      { id: "gone", disposition: "unresolved", actualTransactionIds: ["t3"] },
    ]);
    const untouched = listReconciliationItems(db, session.id).find((item) => item.id === "keep")!.updatedAt;

    saveReconciliationWork(db, session.id, {
      itemPatches: [{ id: "pair", patch: { disposition: "matched", actualTransactionIds: ["t1"] } }],
      addedItems: [{ id: "released", disposition: "unresolved", actualTransactionIds: ["t2"] }],
      removedItemIds: ["gone"],
    });

    const items = listReconciliationItems(db, session.id);
    expect(items.map((item) => item.id).sort()).toEqual(["keep", "pair", "released"]);
    expect(items.find((item) => item.id === "pair")).toMatchObject({ disposition: "matched", actualTransactionIds: ["t1"] });
    expect(items.find((item) => item.id === "keep")!.updatedAt).toBe(untouched);
  });

  it("refuses to remove or patch an applied row", () => {
    const db = tempDb();
    const session = newSession(db);
    replaceReconciliationItems(db, session.id, [{ id: "done", disposition: "create", statementRowIds: ["s1"] }]);
    updateReconciliationSession(db, session.id, { status: "partial", applyResults: [{ operationId: "create:done", status: "applied" }] });

    expect(() => saveReconciliationWork(db, session.id, { removedItemIds: ["done"] })).toThrow(AppDbValidationError);
    expect(() => saveReconciliationWork(db, session.id, { itemPatches: [{ id: "done", patch: { disposition: "ignored" } }] }))
      .toThrow(AppDbValidationError);
  });
});
