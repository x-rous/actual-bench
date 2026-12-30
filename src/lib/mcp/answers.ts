import type { z } from "zod";
import { logger } from "@/lib/logger";
import { keptWorkerInUse, type KeptOutcome } from "@/lib/workers/keptWorkers";

/** Apps give up on a call after about a minute, so a slow one is answered before that. The thread carries on, and the next try finds the budget open. */
const ANSWER_WITHIN_MS = 45_000;

export const words = (text: string, isError = false) => ({ content: [{ type: "text" as const, text }], ...(isError ? { isError } : {}) });

const OPENING = "The budget is still being opened, which can take a few minutes the first time. Call this again in a little while.";
const WORKING = "Bench is still working on this, or on something that was asked before it: one thing at a time is done for a budget. Call this again in a little while.";

/** What an app is told that has waited too long for this budget. */
export const waitingFor = (connectionFingerprint: string) => () => (keptWorkerInUse(connectionFingerprint) ? WORKING : OPENING);

/** The outcome of a task in the budget's thread, or what to say when there is none in time. `what` is for the log only. */
export async function inTime(task: Promise<KeptOutcome>, what: string, slowText: () => string): Promise<{ ok: true; output: unknown } | { ok: false; text: string }> {
  const waited = Symbol();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const slow = new Promise<typeof waited>((resolve) => { timer = setTimeout(() => resolve(waited), ANSWER_WITHIN_MS); });
  const outcome = await Promise.race([task, slow]);
  clearTimeout(timer);
  if (outcome === waited || outcome.status !== "done") logger.warn(`[mcp] ${what} gave no answer`, { because: outcome === waited ? "slow" : outcome.status });
  if (outcome === waited) return { ok: false, text: slowText() };
  if (outcome.status === "busy") return { ok: false, text: "Bench is busy with other budgets. Try again in a moment." };
  if (outcome.status === "failed") return { ok: false, text: `Bench could not do this: ${outcome.message}` };
  return { ok: true, output: outcome.output };
}

/**
 * The form an app is shown, without the MCP library checking against it. The library would refuse a small slip with a bare "unknown key";
 * Bench repairs what is clear and says what the tool takes for the rest. Whoever uses this has to check the input itself.
 */
export function checkedByBench(schema: z.ZodObject): z.ZodObject {
  return { "~standard": { ...schema["~standard"], validate: (value: unknown) => ({ value }) } } as unknown as z.ZodObject;
}
