import { listAutomations } from "@/lib/app-db/automationRepository";
import { listAutomationRuns } from "@/lib/app-db/automationRunRepository";
import { getVaultSummary } from "@/lib/credentials/vaultState";
import type { VaultSummary } from "@/lib/credentials/vaultSummary";
import { getAutomationJobType } from "./registry";
import { isAutomationRunning, runningAutomationIds } from "./engine";
import { isStale, statusFor } from "./judgement";
import { describeSchedule } from "./schedule";

export { isStale, staleGraceMs, STALE_GRACE_FACTOR } from "./judgement";
import type { AutomationDefinition, AutomationRun, SqliteDatabase } from "@/lib/app-db/types";

/**
 * Health for one automation, and for all of them (RD-079 / PR-043e).
 *
 * Shaped for RD-086 to consume directly: one typed accessor, no scraping of the
 * UI and no decoding of a global snapshot blob. The judgement it encodes, which
 * RD-086 asked for explicitly, is that **staleness is a warning in its own
 * right**. An automation whose last run succeeded three weeks ago on an hourly
 * schedule is not healthy just because nothing failed — most likely nothing ran
 * at all, which is the failure mode a "last run: succeeded" badge hides.
 */

export type AutomationHealthStatus = "ok" | "warning" | "failing" | "paused" | "idle";

export type AutomationHealth = {
  id: string;
  name: string;
  type: string;
  typeLabel: string;
  status: AutomationHealthStatus;
  /** One plain sentence a person can act on. */
  summary: string;
  enabled: boolean;
  executionMode: AutomationDefinition["executionMode"];
  schedule: string;
  running: boolean;
  lastRunAt: string | null;
  lastRunStatus: AutomationRun["status"] | null;
  lastSuccessAt: string | null;
  nextRunAt: string | null;
  consecutiveFailures: number;
  autoPausedAt: string | null;
  autoPauseReason: string | null;
  /** Overdue by more than the grace factor below. */
  stale: boolean;
};

export type AutomationHealthReport = {
  checkedAt: string;
  /** In-process, single-instance — stated, not implied. */
  singleInstance: true;
  vault: VaultSummary;
  runningIds: string[];
  automations: AutomationHealth[];
  counts: Record<AutomationHealthStatus, number>;
};

export function buildAutomationHealth(
  db: SqliteDatabase,
  options: { nowMs?: number } = {}
): AutomationHealthReport {
  const nowMs = options.nowMs ?? Date.now();
  const counts: Record<AutomationHealthStatus, number> = {
    ok: 0,
    warning: 0,
    failing: 0,
    paused: 0,
    idle: 0,
  };

  const automations = listAutomations(db).map((automation) => {
    const [lastRun] = listAutomationRuns(db, { automationId: automation.id, limit: 1 });
    const stale = isStale(automation, nowMs);
    const { status, summary } = statusFor(automation, lastRun ?? null, stale);
    counts[status] += 1;

    return {
      id: automation.id,
      name: automation.name,
      type: automation.type,
      typeLabel: getAutomationJobType(automation.type)?.label ?? automation.type,
      status,
      summary,
      enabled: automation.enabled,
      executionMode: automation.executionMode,
      schedule: describeSchedule(automation),
      running: isAutomationRunning(automation),
      lastRunAt: automation.lastRunAt,
      lastRunStatus: lastRun?.status ?? null,
      lastSuccessAt: automation.lastSuccessAt,
      nextRunAt: automation.nextRunAt,
      consecutiveFailures: automation.consecutiveFailures,
      autoPausedAt: automation.autoPausedAt,
      autoPauseReason: automation.autoPauseReason,
      stale,
    } satisfies AutomationHealth;
  });

  return {
    checkedAt: new Date(nowMs).toISOString(),
    singleInstance: true,
    vault: getVaultSummary(db),
    runningIds: runningAutomationIds(),
    automations,
    counts,
  };
}

/** Worst status across all automations, for a single roll-up badge. */
export function overallAutomationStatus(report: AutomationHealthReport): AutomationHealthStatus {
  if (report.counts.failing > 0) return "failing";
  if (report.counts.paused > 0) return "paused";
  if (report.counts.warning > 0) return "warning";
  if (report.counts.ok > 0) return "ok";
  return "idle";
}
