import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { plainView } from "@/features/transactions/lib/startingViews";
import { MAX_HISTORY, missingIn, sameView } from "@/lib/transactions/views";
import { getAppDb, resetAppDbForTests } from "./connection";
import { addTransactionHistory, countTransactionHistory, decideTransactionFinding, deleteTransactionView, listTransactionDecisions, listTransactionHistory, listTransactionViews, markTransactionUndoStep, reopenTransactionFindings, saveTransactionView } from "./transactionWorkspaceRepository";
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

it("finds what touched an entry, undoes a change once, and keeps the latest", () => {
  const line = { what: "Shop", now: "No category", next: "Food", ok: true };
  const first = addTransactionHistory(db, "b1", { title: "Change category", lines: [line], undo: [{ what: "Shop", now: "Food", next: null, steps: [{ do: "editEntry", id: "t1" }] }], entryIds: ["t1"] });
  addTransactionHistory(db, "b1", { title: "Other", lines: [line], undo: [], entryIds: ["t2", "t11"] });
  expect(listTransactionHistory(db, "b1", "t1").map((h) => h.title)).toEqual(["Change category"]);
  expect(first.undo[0].steps).toEqual([{ do: "editEntry", id: "t1" }]);
  const step = (what: string, token = "a", at = 0) => markTransactionUndoStep(db, "b1", first.id, { at, what, token }).undoneAt;
  expect(() => step("done")).toThrow(/another window/);
  // The same window can say it twice; begun is not undone, and nobody else goes on with it.
  expect([step("claim"), step("claim")]).toEqual([null, null]);
  for (const what of ["claim", "release", "done"]) expect(() => step(what, "b")).toThrow(/another window/);
  expect([step("release"), step("claim", "b")]).toEqual([null, null]);
  expect(step("done", "b")).not.toBeNull(); expect(step("done", "b")).not.toBeNull();
  expect(() => step("claim")).toThrow(/already/);
  expect(() => step("claim", "a", 1)).toThrow(/not valid/);
  expect(() => markTransactionUndoStep(db, "b2", first.id, { at: 0, what: "claim", token: "a" })).toThrow(/not in the list/);
  expect(listTransactionHistory(db, "b2", null)).toEqual([]);
  db.transaction(() => { for (let i = 0; i < MAX_HISTORY; i++) addTransactionHistory(db, "b1", { title: `n${i}`, lines: [], undo: [], entryIds: [] }); })();
  expect(listTransactionHistory(db, "b1", null, 1_000)).toHaveLength(MAX_HISTORY);
  expect([countTransactionHistory(db, "b1"), countTransactionHistory(db, "b2")]).toEqual([MAX_HISTORY, 0]);
});
