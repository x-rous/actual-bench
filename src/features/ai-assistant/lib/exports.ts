import type { ToolResult } from "@/lib/ai/tools/definitions";
import { readableDates, readableLabel } from "@/lib/ai/tools/readable";
import { checkFigures, lookupsOf, textOf, type AssistantMessage } from "./session";
import { visualsOf, visualText, withoutDrawnRows } from "./visuals";

/** A conversation and its results as files, made in the browser from what is on the screen: nothing is sent anywhere. */

/** Safe on every system, and short enough for all of them. */
export const fileName = (title: string, today: string, ending: "md" | "csv") => `${title.normalize("NFKD").replace(/[^\p{L}\p{N}]+/gu, "-").replace(/^-+|-+$/g, "").slice(0, 60) || "assistant"}-${today}.${ending}`;

/** The rows of a result, with amounts as plain numbers and dates as 2026-05-31, so a spreadsheet can count with them. */
export function resultCsv({ columns = [], rows = [] }: ToolResult): (string | number | null)[][] {
  return [columns.map(readableLabel), ...rows.map((row) => row.map((cell) => (typeof cell === "string" && /^-?\d{1,3}(,\d{3})+(\.\d+)?$/.test(cell) ? cell.replaceAll(",", "") : cell)))];
}

/** The whole conversation as Markdown: questions, answers with their tables, what each was based on, and the warnings about it. */
export function conversationText(title: string, budgetName: string, today: string, messages: readonly AssistantMessage[], /** Where to begin. The figures are still checked against everything looked up before. */ from = 0): string {
  const unmatched = checkFigures(messages);
  const parts = messages.slice(from).flatMap((m) => {
    if (m.role === "user") return [`## ${textOf(m).replace(/\s+/g, " ").trim()}`];
    const sources = lookupsOf(m).filter((p) => p.state === "output-available").map((p) => readableDates((p.output as ToolResult).title));
    const missing = unmatched.get(m.id), visuals = visualsOf(m), model = m.metadata?.model;
    return [
      withoutDrawnRows(textOf(m), visuals), ...visuals.map(visualText),
      ...(missing ? [`> Not found in the data that was looked up: ${missing.join(", ")}`] : []), ...(m.metadata?.cutShort ? ["> This answer is not complete."] : []),
      [sources.length ? `Sources: ${[...new Set(sources)].join("; ")}` : "Nothing was looked up for this answer.", ...(model ? [`Model: ${model}`] : [])].join("  \n"),
    ].filter(Boolean);
  });
  return `${[`# ${title}`, `Budget: ${budgetName}. Saved from Actual Bench on ${readableDates(today)}. Written by AI: check the figures before you rely on them.`, ...parts].join("\n\n")}\n`;
}

/** One answer with its question, as a file of its own. */
export function answerText(budgetName: string, today: string, messages: readonly AssistantMessage[], answerId: string): string {
  const upTo = messages.slice(0, messages.findIndex((m) => m.id === answerId) + 1), from = Math.max(0, upTo.findLastIndex((m) => m.role === "user"));
  return conversationText("AI Assistant", budgetName, today, upTo, from);
}

export const downloadText = (name: string, text: string): void => download(name, new Blob([text], { type: "text/markdown;charset=utf-8" }));

export function download(name: string, content: Blob): void {
  const url = URL.createObjectURL(content);
  const link = document.createElement("a");
  link.href = url; link.download = name; link.click();
  URL.revokeObjectURL(url);
}
