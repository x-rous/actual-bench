import { isChangeTool } from "./changes/tools";
import { AI_TOOLS, type ToolResult } from "./tools/definitions";

/**
 * How much of a conversation goes to the model. The page cuts it to this before posting it, so a long conversation does not travel
 * again with every step, and the chat route does it once more because it cannot rely on what it is sent. Doing it twice changes nothing.
 */

/** Questions whose lookups are still sent along. Older answers stay, without the tables behind them. */
const QUESTIONS_WITH_LOOKUPS = 3;
/** Of those, the ones before the current question keep their totals and this many rows (ten, and the one that adds up the rest): enough for "and the second one?". */
const ROWS_OF_EARLIER_LOOKUPS = 11;
const MAX_MESSAGES = 60;

type Part = { type: string };
type Message = { role: string; parts: Part[] };

/** What may be sent on: text, lookups and the model's own reasoning. A file part would make the server fetch whatever address it names. */
const isKnownPart = (type: string) => type === "text" || type === "reasoning" || type === "step-start" || /* a call the model got wrong, with its error */ type === "dynamic-tool" || (type.startsWith("tool-") && (Object.hasOwn(AI_TOOLS, type.slice(5)) || isChangeTool(type.slice(5))));

function shortened(part: Part): Part {
  const output = (part as { output?: ToolResult }).output;
  if (!part.type.startsWith("tool-") || !Array.isArray(output?.rows) || output.rows.length <= ROWS_OF_EARLIER_LOOKUPS) return part;
  return { ...part, output: { ...output, rows: output.rows.slice(0, ROWS_OF_EARLIER_LOOKUPS), listed: { shown: ROWS_OF_EARLIER_LOOKUPS, of: output.listed?.of ?? output.rows.length } } } as Part;
}

export function messagesToSend<M extends Message>(messages: readonly M[]): M[] {
  const recent = messages.slice(-MAX_MESSAGES);
  // A conversation starts with a question: some providers refuse one that starts with an answer.
  const start = recent.findIndex((m) => m.role === "user");
  const kept = start < 0 ? [] : recent.slice(start);
  const questions = kept.flatMap((m, i) => (m.role === "user" ? [i] : []));
  const lookupsFrom = questions[Math.max(0, questions.length - QUESTIONS_WITH_LOOKUPS)] ?? 0;
  const current = questions[questions.length - 1] ?? 0;
  return kept
    .map((m, i) => ({ ...m, parts: m.parts.filter((p) => isKnownPart(p.type) && (i >= lookupsFrom || p.type === "text")).map((p) => (i > current ? p : shortened(p))) }))
    .filter((m) => m.parts.some((p) => p.type !== "step-start"));
}
