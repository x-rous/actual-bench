import { z } from "zod";
import { AI_TOOLS, isAiToolName, readInput, type AiToolName } from "./tools/definitions";

/** What somebody pinned to Overview: which lookup, with which options. The figures are looked up again each time, without a model. */

export const MAX_PINS = 8;
export type AiPin = { id: string; title: string; tool: AiToolName; input: Record<string, unknown>; createdAt: string };

/** An attached file is not kept with a pin, and a sum or a guide page says nothing new tomorrow. */
const NOT_PINNED = new Set<AiToolName>(["check_statement", "calculate", "read_guide"]);
export const canPin = (tool: string): tool is AiToolName => isAiToolName(tool) && !NOT_PINNED.has(tool);

/** The options to pin a lookup with, drawn as it is now; null when it cannot be looked up again. */
export function pinInput(tool: string, input: unknown, show?: "chart" | "table"): Record<string, unknown> | null {
  if (!canPin(tool)) return null;
  const given = readInput(tool, input);
  if (!given.ok) return null;
  return show && Object.hasOwn(AI_TOOLS[tool].input.shape, "show") ? { ...given.data, show } : given.data;
}

/** Whether a pinned lookup moves on with the calendar; one for a fixed month or year always shows the same time. */
export const isFixedPeriod = (input: Record<string, unknown>): boolean => typeof input.period === "string" && /^\d{4}/.test(input.period.trim());

export const pinRequest = z.strictObject({ title: z.string().trim().min(1).max(500), tool: z.string().max(100), input: z.record(z.string(), z.unknown()) });
