import type { KeptOutcome } from "@/lib/workers/keptWorkers";

/** Apps give up on a call after about a minute, so a slow one is answered before that. The thread carries on, and the next try finds the budget open. */
const ANSWER_WITHIN_MS = 45_000;

export const words = (text: string, isError = false) => ({ content: [{ type: "text" as const, text }], ...(isError ? { isError } : {}) });

/** The outcome of a task in the budget's thread, or what to say when there is none in time. */
export async function inTime(task: Promise<KeptOutcome>, slowText = "The budget is still being opened, which can take a few minutes the first time. Call this again in a little while."): Promise<{ ok: true; output: unknown } | { ok: false; text: string }> {
  const waited = Symbol();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const slow = new Promise<typeof waited>((resolve) => { timer = setTimeout(() => resolve(waited), ANSWER_WITHIN_MS); });
  const outcome = await Promise.race([task, slow]);
  clearTimeout(timer);
  if (outcome === waited) return { ok: false, text: slowText };
  if (outcome.status === "busy") return { ok: false, text: "Bench is busy with other budgets. Try again in a moment." };
  if (outcome.status === "failed") return { ok: false, text: `Bench could not do this: ${outcome.message}` };
  return { ok: true, output: outcome.output };
}
