import type { AutomationDefinition } from "@/lib/app-db/types";
import type { AutomationHealthStatus } from "@/lib/automation/health";

/** When something runs by itself. */
export type Timing = Pick<AutomationDefinition, "scheduleKind" | "intervalMinutes" | "cronExpression" | "timezone">;

/** How what runs by itself is doing, for one budget. Times are ISO. */
export type AutomationStatus = {
  id: string; name: string; type: string; /** Runs by its schedule. */ on: boolean; /** Runs only while Bench is open in a browser. */ inBrowser: boolean;
  status: AutomationHealthStatus; summary: string; schedule: string; lastRunAt: string | null; lastSuccessAt: string | null; nextRunAt: string | null;
  /** Entries of a sync that need a person. */
  waiting: number;
  /** Only where the schedule is the automation's own: a backup's is kept with its rule and a sync's with its flow. */
  timing: Timing | null;
};
export type BenchStatus = {
  automations: AutomationStatus[];
  backups: { rules: number; copies: number; newestAt: string | null; newestCheck: string | null; /** The latest copies, newest first. */ recent?: { at: string; check: string }[] };
  /** Reconciliations that were started and not finished. */
  reconciliations: { account: string | null; statement: string | null; from: string | null; to: string | null; status: string }[];
  credentialsLocked: boolean;
  /** The connection Bench may use for this budget with nobody there; null when there is none. A name, not a secret. */
  enrolled: string | null;
  /** Entries that need a person, over all syncs of this budget and each sync once, whether or not an automation runs it. */
  waiting: number;
};
