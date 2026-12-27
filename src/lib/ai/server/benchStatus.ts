import type { BenchStatus } from "@/lib/ai/status";
import { listAutomations } from "@/lib/app-db/automationRepository";
import { listAutomationRuns } from "@/lib/app-db/automationRunRepository";
import { getBackupPolicy, listBackupArtifacts, listBackupPolicies, listLocationsByArtifact } from "@/lib/app-db/backupRepository";
import { listReconciliationSessions } from "@/lib/app-db/reconciliationRepository";
import { getSyncFlow, listSyncFlows } from "@/lib/app-db/syncFlowRepository";
import { listSyncFlowAttention } from "@/lib/app-db/syncRunRepository";
import type { AutomationDefinition, SqliteDatabase } from "@/lib/app-db/types";
import { BACKUP_JOB_TYPE, BACKUP_SCRUB_JOB_TYPE } from "@/lib/automation/jobs/backupType";
import { BANK_SYNC_JOB_TYPE } from "@/lib/automation/jobs/bankSyncType";
import { BUDGET_FILE_SYNC_JOB_TYPE } from "@/lib/automation/jobs/budgetFileSyncType";
import { isStale, statusFor } from "@/lib/automation/judgement";
import { describeSchedule } from "@/lib/automation/schedule";
import { listSyncCredentialMeta } from "@/lib/credentials/unattendedCredentials";
import { getVaultSummary } from "@/lib/credentials/vaultState";
import { isVaultReady } from "@/lib/credentials/vaultSummary";

/**
 * How what runs by itself is doing, for one budget: its automations, backups, syncs and unfinished reconciliations. Only what is about
 * this budget: an app is connected to one budget and must not hear of the others. Nothing here is a secret or an address.
 */

const TYPES: Record<string, string> = { [BACKUP_JOB_TYPE]: "Backup", [BACKUP_SCRUB_JOB_TYPE]: "Verify backups", [BANK_SYNC_JOB_TYPE]: "Bank sync", [BUDGET_FILE_SYNC_JOB_TYPE]: "Cross Budget Sync" };
const flowId = (a: AutomationDefinition) => (a.type === BUDGET_FILE_SYNC_JOB_TYPE && typeof a.targetRef.data.flowId === "string" ? a.targetRef.data.flowId : null);

/** `connection` is the one the user has open. Bench may hold no access of its own to it, and a backup rule for it is known by nothing else. */
export function benchStatus(db: SqliteDatabase, budgetSyncId: string, connection: string | null = null, nowMs = Date.now()): BenchStatus {
  const enrolled = new Set(listSyncCredentialMeta(db).filter((m) => m.budgetSyncId === budgetSyncId).map((m) => m.connectionFingerprint));
  const isOurs = (ref: Record<string, unknown> | null | undefined) => ref?.budgetId === budgetSyncId || (typeof ref?.connectionFingerprint === "string" && enrolled.has(ref.connectionFingerprint));
  const about = (a: AutomationDefinition): boolean => {
    if (a.type === BANK_SYNC_JOB_TYPE) return isOurs({ connectionFingerprint: a.config.data.connectionFingerprint ?? a.credentialRef });
    if (a.type === BACKUP_JOB_TYPE) return typeof a.targetRef.data.policyId === "string" && isOurs(getBackupPolicy(db, a.targetRef.data.policyId)?.sourceRef.data);
    const flow = flowId(a) && getSyncFlow(db, flowId(a)!);
    return !!flow && (isOurs(flow.sourceRef.data) || isOurs(flow.targetRef.data));
  };
  const waiting = new Map(listSyncFlowAttention(db).map((f) => [f.flowId, f.failed + f.waitingForRate + f.blocked + f.review]));
  const automations = listAutomations(db).filter(about).map((a) => {
    const [last] = listAutomationRuns(db, { automationId: a.id, limit: 1 }), { status, summary } = statusFor(a, last ?? null, isStale(a, nowMs)), open = waiting.get(flowId(a) ?? "") ?? 0;
    return {
      id: a.id, name: a.name, type: TYPES[a.type] ?? a.type, on: a.enabled && !a.autoPausedAt, inBrowser: a.executionMode !== "server", status, summary, schedule: describeSchedule(a),
      lastRunAt: a.lastRunAt, lastSuccessAt: a.lastSuccessAt, nextRunAt: a.enabled && !a.autoPausedAt ? a.nextRunAt : null, waiting: open,
      timing: a.type === BANK_SYNC_JOB_TYPE ? { scheduleKind: a.scheduleKind, intervalMinutes: a.intervalMinutes, cronExpression: a.cronExpression, timezone: a.timezone } : null,
    };
  });
  const places = listLocationsByArtifact(db), copies = listBackupArtifacts(db, { sourceBudgetId: budgetSyncId, limit: "all" }).filter((c) => places.get(c.id)?.some((l) => l.status === "stored"));
  return {
    automations,
    backups: { rules: listBackupPolicies(db).filter((p) => isOurs(p.sourceRef.data) || (!!connection && p.sourceRef.data.connectionFingerprint === connection)).length, copies: copies.length, newestAt: copies[0]?.createdAt ?? null, newestCheck: copies[0]?.verificationStatus ?? null, recent: copies.slice(0, 10).map((c) => ({ at: c.createdAt, check: c.verificationStatus })) },
    reconciliations: listReconciliationSessions(db, budgetSyncId).filter((s) => s.status !== "completed").map((s) => ({ account: s.accountName, statement: s.statementName, from: s.statementStart, to: s.statementEnd, status: s.status.replace(/_/g, " ") })),
    credentialsLocked: !isVaultReady(getVaultSummary(db)),
    enrolled: [...enrolled][0] ?? null,
    waiting: listSyncFlows(db).filter((f) => isOurs(f.sourceRef.data) || isOurs(f.targetRef.data)).reduce((n, f) => n + (waiting.get(f.id) ?? 0), 0),
  };
}
