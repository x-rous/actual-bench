import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { plainView } from "@/features/transactions/lib/startingViews";
import { missingIn, sameView } from "@/lib/transactions/views";
import { getAppDb, resetAppDbForTests } from "./connection";
import { decideTransactionFinding, deleteTransactionView, listTransactionDecisions, listTransactionViews, reopenTransactionFindings, saveTransactionView } from "./transactionWorkspaceRepository";
import { LATEST_SCHEMA_VERSION, runMigrations } from "./migrations";
import type { SqliteDatabase } from "./types";

let root: string, db: SqliteDatabase;
beforeEach(() => { root = mkdtempSync(join(tmpdir(), "actual-bench-ledger-")); db = getAppDb(join(root, "metadata.sqlite")); });
afterEach(() => { resetAppDbForTests(); rmSync(root, { recursive: true, force: true }); });

it("keeps a view with its relative dates, columns and density, for its own budget only", () => {
  const definition = plainView({ columns: ["amount", "date", "payee"], density: "comfortable" });
  definition.filter.base.date = { preset: "30d" };
  const { id } = saveTransactionView(db, "b1", null, { name: "Holiday", pinned: true, definition });
  const [view] = listTransactionViews(db, "b1");
  expect(view).toMatchObject({ id, name: "Holiday", pinned: true });
  expect(sameView(view.definition, definition)).toBe(true);
  expect(listTransactionViews(db, "b2")).toEqual([]);
  expect(() => saveTransactionView(db, "b1", null, { name: "holiday", pinned: false, definition })).toThrow(/already/);
  expect(() => saveTransactionView(db, "b2", id, { name: "Mine", pinned: false, definition })).toThrow(/deleted/);
  saveTransactionView(db, "b1", id, { name: "Trips", pinned: false, definition: plainView() });
  expect(listTransactionViews(db, "b1").map((v) => [v.name, v.pinned])).toEqual([["Trips", false]]);
  expect(() => saveTransactionView(db, "b1", null, { name: "x", pinned: false, definition: { ...definition, columns: [] } })).toThrow(/not valid/);
  expect(deleteTransactionView(db, "b1", id)).toEqual([]);
});

it("compares a view while a condition of it is still being typed", () => {
  const typing = plainView(); typing.filter.base.advanced = { match: "all", conditions: [{ field: "", operator: "", value: "" }] } as never;
  expect([sameView(plainView(), typing), sameView(typing, structuredClone(typing))]).toEqual([false, true]);
});

it("names what a view needs that is gone", () => {
  const view = plainView(); view.filter.base.categories = { ids: ["a", "b"], not: false, uncategorized: false }; view.filter.base.accounts = { ids: ["x"], not: true };
  const there = { accounts: new Set(["x"]), categories: new Set(["a"]), payees: new Set<string>() };
  expect(missingIn(view, there)).toEqual(["1 category"]);
});

it("keeps one decision for a finding, and opens it again", () => {
  decideTransactionFinding(db, "b1", { key: "duplicate:1+2", state: "dismissed", fingerprint: "f", until: null });
  decideTransactionFinding(db, "b1", { key: "duplicate:1+2", state: "deferred", fingerprint: "f", until: "2026-12-31" });
  expect(listTransactionDecisions(db, "b1")).toEqual([{ key: "duplicate:1+2", state: "deferred", fingerprint: "f", until: "2026-12-31" }]);
  expect(() => decideTransactionFinding(db, "b1", { key: "x", state: "deferred", fingerprint: "f", until: null })).toThrow(/not valid/);
  expect(reopenTransactionFindings(db, "b1", "duplicate:1+2")).toEqual([]);
});

it("drops the change history of the first version, and keeps views and decisions", () => {
  saveTransactionView(db, "b1", null, { name: "Trips", pinned: true, definition: plainView() });
  decideTransactionFinding(db, "b1", { key: "duplicate:1+2", state: "dismissed", fingerprint: "f", until: null });
  db.exec("CREATE TABLE transaction_history (id text PRIMARY KEY); INSERT INTO transaction_history VALUES ('h')");
  db.prepare("UPDATE app_meta SET value = '84' WHERE key = 'schema_version'").run();
  expect(runMigrations(db).schemaVersion).toBe(LATEST_SCHEMA_VERSION);
  expect(db.prepare("SELECT name FROM sqlite_master WHERE name LIKE 'transaction_history%'").all()).toEqual([]);
  expect([listTransactionViews(db, "b1").length, listTransactionDecisions(db, "b1").length]).toEqual([1, 1]);
});
