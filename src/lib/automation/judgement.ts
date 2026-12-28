import type { AutomationDefinition, AutomationRun } from "@/lib/app-db/types";
import type { AutomationHealthStatus } from "./health";
import { MIN_INTERVAL_MINUTES, isKnownScheduleKind, nextCronRun } from "./schedule";

/** Whether one automation is well, apart from the engine that runs it: a worker thread can ask this without loading the engine. */

/**
 * How late a run may be before it is called stale: three missed occurrences,
 * floored at an hour so a 15-minute automation is not flagged the moment a
 * deploy restarts the process.
 *
 * The factor genuinely applies — a flat hour would call a daily backup overdue
 * at 01:00 the same night, which is noise, and would never distinguish a weekly
 * job that is an hour late from one that has not run in a month.
 */
export const STALE_GRACE_FACTOR = 3;
const MIN_STALE_GRACE_MS = 60 * 60_000;
/**
 * Upper bound on the grace. Three missed occurrences of a monthly schedule is a
 * quarter of silence; past a week, "it has not run" is worth saying whatever the
 * cadence, and a warning nobody sees for three months is not a warning.
 */
const MAX_STALE_GRACE_MS = 7 * 24 * 60 * 60_000;
/** Only used when a cron expression cannot be read at all. */
const FALLBACK_CRON_INTERVAL_MINUTES = 24 * 60;

type StaleInput = Pick<
  AutomationDefinition,
  | "enabled"
  | "autoPausedAt"
  | "nextRunAt"
  | "scheduleKind"
  | "intervalMinutes"
  | "cronExpression"
  | "timezone"
>;

type ScheduleShape = Pick<
  StaleInput,
  "scheduleKind" | "intervalMinutes" | "cronExpression" | "timezone" | "nextRunAt"
>;

/**
 * The gap between two consecutive occurrences, in minutes.
 *
 * Measured from the schedule itself rather than assumed. Treating every cron as
 * daily called a monthly job overdue after three days, when it had missed
 * nothing at all.
 */
function occurrenceMinutes(automation: ScheduleShape): number {
  if (automation.scheduleKind !== "cron") {
    return Math.max(automation.intervalMinutes ?? 0, MIN_INTERVAL_MINUTES);
  }
  if (!automation.cronExpression) return FALLBACK_CRON_INTERVAL_MINUTES;

  const parsed = automation.nextRunAt ? Date.parse(automation.nextRunAt) : Date.now();
  const base = Number.isNaN(parsed) ? Date.now() : parsed;

  try {
    // Two *consecutive* occurrences. Measuring from `nextRunAt` to the following
    // occurrence measures whatever is left of the current gap instead of the
    // cadence: for `0 */12 * * *` anchored at 03:00 that is nine hours, not
    // twelve, which would under-grace a schedule the whole point is to respect.
    const first = nextCronRun(automation.cronExpression, automation.timezone, base);
    if (first === null) return FALLBACK_CRON_INTERVAL_MINUTES;
    const second = nextCronRun(automation.cronExpression, automation.timezone, first);
    if (second === null) return FALLBACK_CRON_INTERVAL_MINUTES;
    return Math.max(Math.round((second - first) / 60_000), 1);
  } catch {
    return FALLBACK_CRON_INTERVAL_MINUTES;
  }
}

export function staleGraceMs(automation: ScheduleShape): number {
  const graceMs = occurrenceMinutes(automation) * STALE_GRACE_FACTOR * 60_000;
  return Math.min(Math.max(graceMs, MIN_STALE_GRACE_MS), MAX_STALE_GRACE_MS);
}

export function isStale(automation: StaleInput, nowMs: number): boolean {
  if (!automation.enabled || automation.autoPausedAt) return false;
  // A schedule this version cannot run is unsupported, not overdue: it will
  // never run here, so an old `nextRunAt` written by a newer version is not a
  // missed occurrence (F-192).
  if (!isKnownScheduleKind(automation.scheduleKind)) return false;
  if (!automation.nextRunAt) return false;

  const due = Date.parse(automation.nextRunAt);
  if (Number.isNaN(due)) return false;

  return nowMs - due > staleGraceMs(automation);
}

export function statusFor(
  automation: AutomationDefinition,
  lastRun: AutomationRun | null,
  stale: boolean
): { status: AutomationHealthStatus; summary: string } {
  if (automation.autoPausedAt) {
    return {
      status: "paused",
      summary: automation.autoPauseReason ?? "Paused automatically after repeated failures.",
    };
  }

  if (!automation.enabled) {
    return { status: "idle", summary: "Turned off. It will not run until you enable it." };
  }

  // Written by a newer Actual Bench. It will not run here, and must not read as
  // overdue or healthy either (F-192).
  if (!isKnownScheduleKind(automation.scheduleKind)) {
    return {
      status: "warning",
      summary: "Its schedule needs a newer version of Actual Bench, so it will not run until you update.",
    };
  }

  if (automation.consecutiveFailures > 0) {
    const attempts = automation.consecutiveFailures === 1 ? "attempt" : "attempts";
    return {
      status: "failing",
      summary: `Last ${automation.consecutiveFailures} ${attempts} failed${
        lastRun?.rollup?.message ? `: ${lastRun.rollup.message}` : "."
      }`,
    };
  }

  if (stale) {
    return {
      status: "warning",
      summary: automation.nextRunAt
        ? `Overdue - it was due to run at ${automation.nextRunAt} and has not. Check that the server is running.`
        : "Overdue - no run has happened when one was expected.",
    };
  }

  if (!lastRun) {
    return { status: "idle", summary: "Has not run yet." };
  }

  if (lastRun.status === "partial") {
    return {
      status: "warning",
      summary: lastRun.rollup?.message ?? "Last run finished with some items unfinished.",
    };
  }

  // A cancelled run is neither success nor failure — the engine deliberately
  // keeps it out of the failure streak — so health must not fall through to
  // "finished successfully" and report something that did not happen.
  if (lastRun.status === "cancelled") {
    return { status: "idle", summary: "Last run was cancelled." };
  }

  // Stopped after it may have written. Neither a success nor a failure - the
  // engine keeps it out of the failure streak - but not something to wave
  // through either: someone should look before relying on what it touched.
  if (lastRun.status === "indeterminate") {
    return {
      status: "warning",
      summary:
        lastRun.rollup?.message ??
        "The last run stopped after it may have made changes. Check before relying on it.",
    };
  }

  if (lastRun.status === "failed") {
    return {
      status: "failing",
      summary: lastRun.rollup?.message ?? "Last run failed.",
    };
  }

  return {
    status: "ok",
    summary: lastRun.rollup?.message ?? "Last run finished successfully.",
  };
}
