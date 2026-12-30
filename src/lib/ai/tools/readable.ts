import { formatDay, monthLabel } from "@/lib/financial-insights/period";
import type { ToolCell, ToolResult } from "./definitions";

/** How a result is written out: the same words for the model and for the sources a person opens, so the two can be compared. */

/** Dates and months as people write them. A `#2026-03` tag is a name, so it is left alone. */
export function readableDates(text: string): string {
  return text.replace(/(?<![\w#./-])(\d{4}-(?:0[1-9]|1[0-2]))(-\d{2})?(?![\w/]|-\d)/g, (whole, month: string, day?: string) => (day ? formatDay(whole) : monthLabel(month)));
}

export const readableCell = (cell: ToolCell | undefined): string => (cell === null || cell === undefined || cell === "" ? "-" : typeof cell === "string" && /^\d{4}-\d{2}(-\d{2})?$/.test(cell) ? readableDates(cell) : String(cell));

export const readableLabel = (key: string) => readableDates(key.replace(/(_id)?\.name$/, "").replace(/(?<=[a-z])\.(?=[a-z])/g, " ").replaceAll("_", " ").replace(/ percent$/, " %").replace(/ id$/, " ID")).replace(/^./, (c) => c.toUpperCase());

/** One line, with nothing in it that could look like the end of a cell or a row. */
const flat = (text: string) => text.replace(/\s*[\r\n]+\s*/g, " ").replaceAll("|", "/");

/**
 * A result as the model reads it: short plain text. The same table as JSON costs about half as much again, on every step that repeats it.
 */
export function resultText(result: ToolResult, { withLinks = false }: { /** For an app, which shows them itself. Bench draws them under the answer, so its model is not given any to write. */ withLinks?: boolean } = {}): string {
  if (result.text) return [flat(result.title), result.text, ...(withLinks && result.links ? [`Read more: ${result.links.map((l) => `${l.label}: ${l.href}`).join("; ")}`] : [])].join("\n");
  const lines = [flat(readableDates(result.title))];
  if (result.period) lines.push(`Period: ${readableDates(result.period.from)} to ${readableDates(result.period.to)}${result.period.partial ? " (not over yet)" : ""}`);
  if (result.currency) lines.push(`Currency: ${result.currency}`);
  for (const [key, value] of Object.entries(result.totals ?? {})) if (value !== null) lines.push(`${readableLabel(key)}: ${flat(readableCell(value))}`);
  const rows = result.rows ?? [];
  if (result.columns && rows.length) {
    lines.push(result.columns.map(readableLabel).join(" | "), ...rows.map((row) => row.map((cell) => flat(readableCell(cell))).join(" | ")));
    const left = (result.listed?.of ?? rows.length) - rows.length;
    if (left > 0) lines.push(`(${left} more rows not listed${result.totals ? "; the totals cover all of them" : ""})`);
  }
  for (const note of result.notes ?? []) lines.push(`Note: ${flat(readableDates(note))}`);
  for (const hint of result.hints ?? []) lines.push(`For you: ${hint}`);
  return lines.join("\n");
}
