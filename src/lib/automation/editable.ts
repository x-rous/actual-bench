import type { AutomationDefinition } from "@/lib/app-db/types";

/**
 * What a person can change in an automation. Its runs, failures and pauses are
 * the engine's own and left out, so a normal run is not taken for an edit. One
 * the engine paused after failures still counts as switched on.
 */
export function editableAutomation(a: AutomationDefinition) {
  return {
    name: a.name,
    enabled: a.enabled || !!a.autoPausedAt,
    executionMode: a.executionMode,
    scheduleKind: a.scheduleKind,
    intervalMinutes: a.intervalMinutes,
    cronExpression: a.cronExpression,
    timezone: a.timezone,
    credentialRef: a.credentialRef,
    targetRef: a.targetRef,
    config: a.config,
    failurePolicy: a.failurePolicy,
  };
}
export type EditableAutomation = ReturnType<typeof editableAutomation>;

/** Whether an automation still holds everything in `expected`, which may be only some of its fields. Both come from the same saved JSON, so its order says nothing new. */
export function stillHolds(automation: AutomationDefinition, expected: unknown): boolean {
  if (typeof expected !== "object" || expected === null) return false;
  const now: Record<string, unknown> = editableAutomation(automation);
  return Object.entries(expected).every(([key, value]) => JSON.stringify(now[key]) === JSON.stringify(value));
}
