import type { AutomationHealthStatus } from "@/lib/automation/health";

/** How what runs by itself is doing, for one budget. Times are ISO. */
export type AutomationStatus = {
  id: string; name: string; type: string; /** Runs by its schedule. */ on: boolean; /** Runs only while Bench is open in a browser. */ inBrowser: boolean;
  status: AutomationHealthStatus; summary: string; schedule: string; lastRunAt: string | null; lastSuccessAt: string | null; nextRunAt: string | null;
  /** Entries of a sync that need a person. */
  waiting: number;
};
export type BenchStatus = {
  automations: AutomationStatus[];
  backups: { rules: number; copies: number; newestAt: string | null; newestCheck: string | null };
  /** Reconciliations that were started and not finished. */
  reconciliations: { account: string | null; statement: string | null; from: string | null; to: string | null; status: string }[];
  credentialsLocked: boolean;
  /** Entries that need a person, over all syncs of this budget and each sync once, whether or not an automation runs it. */
  waiting: number;
};
