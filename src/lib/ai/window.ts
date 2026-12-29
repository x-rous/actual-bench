import { money } from "@/features/financial-insights/format";
import { isChangeTool } from "./changes/tools";
import { MAX_SKILL_TEXT, SKILL_PART, type SkillRun } from "./skills/skill";
import { spanOf, STATEMENT_PART, type StatementFile } from "./statement";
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

/** An attached file as the model hears of it: that it is there, and what it covers. Its entries only travel when a lookup lists them. A skill is told in full. */
function heardOf(part: Part): Part {
  // The skill itself, after its name and what the user added. Twice its longest text leaves room for what was filled in.
  if (part.type === SKILL_PART) return { type: "text", text: String((part as unknown as { data?: Partial<SkillRun> }).data?.request ?? "").slice(0, 2 * MAX_SKILL_TEXT) } as Part;
  if (part.type !== STATEMENT_PART) return part;
  const { name, entries } = (part as unknown as { data: StatementFile }).data, { from, to } = spanOf(entries), side = (sign: number) => money(entries.reduce((n, e) => n + (Math.sign(e.minor) === sign ? e.minor : 0), 0));
  return { type: "text", text: `[The user attached a bank statement: "${name.replace(/["\]\r\n]/g, " ")}", ${entries.length} entries from ${from} to ${to}, negative ${side(-1)}, positive ${side(1)}. Compare it with an account with check_statement; if the account is not clear from the file's name or the question, ask which one.]` } as Part;
}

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
    .map((m) => ({ ...m, parts: m.role === "user" ? m.parts.map(heardOf) : m.parts }))
    .map((m, i) => ({ ...m, parts: m.parts.filter((p) => isKnownPart(p.type) && (i >= lookupsFrom || p.type === "text")).map((p) => (i > current ? p : shortened(p))) }))
    .filter((m) => m.parts.some((p) => p.type !== "step-start"));
}
