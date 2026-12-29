import { CHANGE_SUBJECTS, type ChangeSubject } from "@/lib/ai/changes/types";
import { CHANGE_TOOLS } from "@/lib/ai/changes/tools";
import { AI_TOOLS } from "@/lib/ai/tools/definitions";
import type { ToolResult } from "@/lib/ai/tools/definitions";

/**
 * Bench's advice in the words of an app. The lookups and changes are the AI Assistant's own and name its tools; an app may have fewer of
 * them, and has one tool for most changes. Advice about a tool that is not there only leads to a call that fails.
 */

/** These changes have a tool of their own in an app as well. The forms of the others are long and seldom needed, so they share one. */
export const IN_FULL: readonly ChangeSubject[] = ["budget", "transactions"];
export const ON_REQUEST = CHANGE_SUBJECTS.filter((subject) => !IN_FULL.includes(subject));

/** Names that are not also ordinary words. */
const TOOL_NAMES = [...Object.keys(AI_TOOLS).filter((name) => name.includes("_")), ...CHANGE_SUBJECTS.map((s) => CHANGE_TOOLS[s].name), "prepare_change", "get_change", "apply_change", "undo_change"];
const NAMED = new RegExp(`\\b(?:${TOOL_NAMES.join("|")})\\b`, "g");

/** One sentence for an app with these tools: names it lacks leave a list of tools, and a sentence with no other tool in it goes. */
function sentenceFor(sentence: string, has: ReadonlySet<string>): string {
  const named = sentence.match(NAMED) ?? [], missing = named.filter((name) => !has.has(name));
  if (!missing.length) return sentence;
  if (missing.length === named.length) return "";
  const list = new RegExp(`\\b(?:${TOOL_NAMES.join("|")})\\b(?:(?:, | or | and )(?:${TOOL_NAMES.join("|")})\\b)+`, "g");
  const shorter = sentence.replace(list, (names) => {
    const left = (names.match(NAMED) ?? []).filter((name) => has.has(name)), joint = names.includes(" and ") ? " and " : " or ";
    return left.length < 2 ? left[0] ?? "" : `${left.slice(0, -1).join(", ")}${joint}${left.at(-1)}`;
  });
  return (shorter.match(NAMED) ?? []).some((name) => !has.has(name)) ? "" : shorter;
}

export function wordsFor(text: string, tools: Iterable<string>): string {
  const has = new Set(tools);
  const own = has.has("prepare_change") ? text.replace(/\bchange_([a-z]+)\b/g, (tool, subject: ChangeSubject) => (ON_REQUEST.includes(subject) ? `prepare_change (subject ${subject})` : tool)) : text;
  return own.split(/(?<=[.!?])(?= )/).map((sentence) => sentenceFor(sentence, has)).join("").trim();
}

/** Only what Bench says about a result. Its rows and title hold the budget's own names. */
export function resultFor(result: ToolResult, tools: Iterable<string>): ToolResult {
  const said = (lines: string[] | undefined) => lines?.map((line) => wordsFor(line, tools)).filter(Boolean);
  return { ...result, notes: said(result.notes), hints: said(result.hints) };
}
