/** @jest-environment node */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createAutomation } from "@/lib/app-db/automationRepository";
import { createBackupPolicy } from "@/lib/app-db/backupRepository";
import { getAppDb, resetAppDbForTests } from "@/lib/app-db/connection";
import { createSyncFlow } from "@/lib/app-db/syncFlowRepository";
import { createSyncFlowRun, createSyncFlowRunItem } from "@/lib/app-db/syncRunRepository";
import type { JsonEnvelope, JsonObject } from "@/lib/app-db/types";
import { benchStatus } from "./benchStatus";

let root: string;
beforeEach(() => { root = mkdtempSync(join(tmpdir(), "bench-status-")); process.env.ACTUAL_BENCH_DB_PATH = join(root, "db.sqlite"); resetAppDbForTests(); });
afterEach(() => { resetAppDbForTests(); delete process.env.ACTUAL_BENCH_DB_PATH; rmSync(root, { recursive: true, force: true }); });

const ref = (data: JsonObject = {}): JsonEnvelope => ({ version: 1, data });

it("counts what waits in each sync of this budget once, however many automations run it", () => {
  const db = getAppDb();
  const flow = (name: string, budgetId: string, automations: number) => {
    const { id } = createSyncFlow(db, { name, legs: [{ sourceRef: ref({ budgetId }), targetRef: ref({ budgetId: "other" }), filter: ref(), transform: ref() }] }), run = createSyncFlowRun(db, { flowId: id });
    createSyncFlowRunItem(db, { runId: run.id, flowId: id, sourceItemRef: ref(), sourceItemKey: "a", classification: "weak_duplicate", applyState: "pending" });
    for (let i = 0; i < automations; i += 1) createAutomation(db, { type: "budget-file-sync", name: `${name} ${i}`, scheduleKind: "interval", intervalMinutes: 1440, timezone: "UTC", targetRef: ref({ flowId: id }), config: ref() });
  };
  flow("Twice", "mine", 2); flow("By hand", "mine", 0); flow("Elsewhere", "theirs", 1);
  const status = benchStatus(db, "mine");
  expect(status.automations.map((a) => [a.name, a.waiting]).sort()).toEqual([["Twice 0", 1], ["Twice 1", 1]]);
  expect(status.waiting).toBe(2);
});

it("knows a backup rule made for a connection Bench has no access of its own to, and only for that one", () => {
  const db = getAppDb();
  createBackupPolicy(db, { name: "By hand", scheduleKind: "manual", sourceRef: ref({ connectionFingerprint: "open-one", sourceKind: "direct" }) });
  expect([benchStatus(db, "mine", "open-one"), benchStatus(db, "mine", "another"), benchStatus(db, "mine")].map((s) => s.backups.rules)).toEqual([1, 0, 0]);
});
