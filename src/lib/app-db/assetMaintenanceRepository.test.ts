import { mkdtempSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { getAppDb, resetAppDbForTests } from "./connection";
import { saveAsset, saveBookMetadata, readRegistry } from "./assetRepository";
import { applyAccountClassChanges } from "./accountClassRepository";
import { saveAssetCashflows } from "./assetCashflowRepository";
import { deleteArchivedAsset, pruneStaleAssetMetadata } from "./assetMaintenanceRepository";
/** Reads that began well after the test data was saved. */
const LATER = "2999-01-01T00:00:00.000Z";
import { testAsset, testRow } from "@/lib/asset-registry/testing";
import { normalizeActivity } from "@/features/credit-cards/lib/activity";
import { sourceEvidence } from "@/lib/asset-registry/cashflows";

afterEach(() => resetAppDbForTests());
function fixture() {
  const db = getAppDb(join(mkdtempSync(join(tmpdir(), "asset-maintenance-")), "app.sqlite"));
  applyAccountClassChanges(db, { budgetSyncId: "budget", changes: [{ scope: "account", id: "vehicles", accountClass: "vehicle" }] });
  const a = testAsset("byd");
  const directory = [{ id: "vehicles", name: "Vehicles", offBudget: true, closed: false }, { id: "bank", name: "Bank", offBudget: false, closed: false }];
  const save = (status: "active" | "archived", revision: number) => saveAsset(db, { budgetSyncId: "budget", asset: { id: "byd", actualAccountId: "vehicles", assetType: "vehicle", assetTag: null, name: "byd", description: null, status, revision, ownership: a.ownership }, accountDirectory: directory });
  save("active", 0);
  const sources = sourceEvidence(normalizeActivity([testRow("rent", 500, { accountId: "bank" }), testRow("typed", 100)]).rows);
  // typed: a saved type; rent: a plain link.
  saveBookMetadata(db, { budgetSyncId: "budget", changes: [{ actualTransactionId: "typed", actualAccountId: "vehicles", assetId: null, classification: "revaluation", revision: 0 }] });
  saveAssetCashflows(db, { budgetSyncId: "budget", sources, changes: [
    { role: "cashflow", actualTransactionId: "rent", actualAccountId: "bank", assetId: "byd", classification: null, revision: 0 },
  ] });
  return { db, save, directory: directory.map((d) => d.id) };
}
const live = (accountId: string, ids: string[]) => ({ accountId, ids });

it("drops saved links to transactions Actual no longer has", () => {
  const { db, directory } = fixture();
  const { registry, dropped } = pruneStaleAssetMetadata(db, { budgetSyncId: "budget", readAt: LATER, directory, accounts: [live("vehicles", []), live("bank", [])] });
  expect(registry.metadata).toEqual([]); expect(registry.cashflows).toBeUndefined();
  expect(dropped).toBe(2);
  expect(pruneStaleAssetMetadata(db, { budgetSyncId: "budget", readAt: LATER, directory, accounts: [live("vehicles", []), live("bank", [])] }).dropped).toBe(0); // repeating changes nothing
});
it("keeps links saved after the reads began, which the reads could not have seen", () => {
  const { db, directory } = fixture();
  const before = new Date(Date.now() - 60_000).toISOString();
  expect(pruneStaleAssetMetadata(db, { budgetSyncId: "budget", readAt: before, directory, accounts: [live("vehicles", []), live("bank", [])] }).dropped).toBe(0);
});
it("never prunes an account that was not read completely, and drops links to an account Actual no longer has", () => {
  const { db, directory } = fixture();
  expect(pruneStaleAssetMetadata(db, { budgetSyncId: "budget", readAt: LATER, directory, accounts: [] }).dropped).toBe(0);
  const { registry } = pruneStaleAssetMetadata(db, { budgetSyncId: "budget", readAt: LATER, directory: directory.filter((id) => id !== "bank"), accounts: [] });
  expect(registry.cashflows).toBeUndefined();
});
it("deletes only an archived asset and everything Bench stored for it", () => {
  const { db, save } = fixture();
  expect(() => deleteArchivedAsset(db, { budgetSyncId: "budget", assetId: "byd" })).toThrow(/Archive/);
  save("archived", 1);
  expect(() => deleteArchivedAsset(db, { budgetSyncId: "budget", assetId: "byd", revision: 1 })).toThrow(/changed since/);
  const registry = deleteArchivedAsset(db, { budgetSyncId: "budget", assetId: "byd" });
  expect(registry.assets).toEqual([]); expect(registry.metadata).toEqual([]); expect(registry.cashflows).toBeUndefined();
  expect(readRegistry(db, "budget").assets).toEqual([]);
});
it("never treats an empty account directory as proof that every account is gone", () => {
  const { db } = fixture();
  expect(() => pruneStaleAssetMetadata(db, { budgetSyncId: "budget", readAt: LATER, directory: [], accounts: [] })).toThrow(/directory is empty/);
  expect(readRegistry(db, "budget").metadata).toHaveLength(1);
  expect(readRegistry(db, "budget").cashflows).toHaveLength(1);
});
