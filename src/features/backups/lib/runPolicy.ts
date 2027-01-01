import { exportBrowserApiBudgetZip } from "@/lib/actual/browser/runtime";
import type { BackupPolicy } from "@/lib/app-db/backupRepository";
import { connectionFingerprint } from "@/lib/sync/connectionRef";
import { isBrowserApiConnection, type ConnectionInstance } from "@/store/connection";
import { backUpNow, type ManualBackupOutcome } from "./backupsApi";

/**
 * Runs a backup rule now, wherever its budget is.
 *
 * A manual rule is backed up from here, not from the server. Its budget lives in this browser, so the export has to happen in this
 * browser: `exportBrowserApiBudgetZip` syncs first and then asks Actual for the same archive the server would have fetched over HTTP. The
 * bytes go up with the request and the server does the rest, so a direct copy lands in the same inventory, under the same retention,
 * verified the same way.
 */
export async function runPolicyNow(policy: BackupPolicy, connections: readonly ConnectionInstance[], onStarted?: (runId: string) => void): Promise<ManualBackupOutcome> {
  // A rule that backs up only Bench's own database has no budget to export: the server makes that copy itself, straight from the file it
  // is already holding, so it needs no connection either.
  if (policy.scheduleKind !== "manual" || policy.contents === "app-db") return onStarted ? backUpNow(policy.id, undefined, onStarted) : backUpNow(policy.id);
  const connection = connections.find((entry) => connectionFingerprint(entry) === policy.sourceRef.data.connectionFingerprint);
  if (!connection || !isBrowserApiConnection(connection)) throw new Error("This rule's budget is not open in this browser. Connect to it, then back up.");
  return backUpNow(policy.id, { bytes: await exportBrowserApiBudgetZip(connection), budgetId: connection.budgetSyncId, budgetName: connection.label }, onStarted);
}
