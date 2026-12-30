import type { ToolCell, ToolResult } from "@/lib/ai/tools/definitions";
import { readableCell, readableDates, readableLabel } from "@/lib/ai/tools/readable";
import { lookupName, lookupsOf, type AssistantMessage, type LookupPart } from "./session";

/** An amount as written in a result, in hundredths; null for anything else. */
export const minorOf = (cell: ToolCell | undefined): number | null => (typeof cell === "string" && /^-?[\d,]+\.\d{2}$/.test(cell) ? Number(cell.replace(/[,.]/g, "")) : null);

export type SumPart = { sign: "" | "+" | "−" | "="; label: string; value: string };
/** Spent + what was repaid = money out, where a result has it. */
export function moneyOutLine({ totals }: ToolResult): SumPart[] | null {
  if (!totals?.spent || !totals.money_out) return null;
  const repaid = totals.loan_principal ? "loan_principal" : "debts_repaid";
  return [{ sign: "", label: "Spent", value: readableCell(totals.spent) }, { sign: "+", label: readableLabel(repaid), value: readableCell(totals[repaid]) }, { sign: "=", label: "Money out", value: readableCell(totals.money_out) }];
}

/** Received − spent = kept, as on Financial Insights, with what that is in an average month. */
export function keptLine({ totals }: ToolResult): { sum: SumPart[]; average: string | null } | null {
  if (!totals?.received || !totals.spent || !totals.kept) return null;
  const months = totals.months_in_average, average = totals.average_kept_per_month;
  return {
    sum: [{ sign: "", label: "Received", value: readableCell(totals.received) }, { sign: "−", label: "Spent", value: readableCell(totals.spent) }, { sign: "=", label: "Kept", value: readableCell(totals.kept) }],
    average: average ? `${readableCell(average)} kept in an average month${months ? `, from ${months} complete ${months === 1 ? "month" : "months"}` : ""}` : null,
  };
}

/** What was saved or invested, or taken back: in neither of the two totals. */
export const putAside = ({ totals = {} }: ToolResult): string[] => ["moved_to_investments", "taken_from_investments", "moved_to_savings", "taken_from_savings"].flatMap((key) => (totals[key] ? [`${readableLabel(key).toLowerCase()} ${readableCell(totals[key])}`] : []));

const MAX_VISUALS = 4;
/** Titles leave out the period, and that of a query says only its table: neither alone tells two lookups apart. */
function sameLookup(part: LookupPart, result: ToolResult): string {
  const name = lookupName(part), asked = Object.fromEntries(Object.entries((part.input ?? {}) as Record<string, unknown>).filter(([key]) => key !== "show" && key !== "limit"));
  return JSON.stringify([name, result.title, result.period, name === "run_query" || name === "search_transactions" ? asked : null]);
}

/** What Bench draws under an answer: each result once, the latest where the same thing was looked up twice, and the same totals only once. */
export function visualsOf(message: AssistantMessage): { id: string; tool: string; input: unknown; result: ToolResult; withTotals: boolean; withKept: boolean }[] {
  const found = new Map<string, { id: string; tool: string; input: unknown; result: ToolResult }>();
  for (const part of lookupsOf(message)) {
    const result = part.state === "output-available" ? (part.output as ToolResult | undefined) : undefined;
    if (!result?.display) continue;
    const key = sameLookup(part, result);
    found.delete(key); found.set(key, { id: part.toolCallId, tool: lookupName(part), input: part.input, result });
  }
  const seen = new Set<string>();
  return [...found.values()].slice(-MAX_VISUALS).map(({ result, ...lookup }) => {
    const sum = JSON.stringify([result.period, moneyOutLine(result)]), withTotals = !seen.has(sum);
    // Two accounts can have no money out each, and still have kept different amounts.
    const line = JSON.stringify([result.period, "kept", keptLine(result)]), withKept = !seen.has(line);
    seen.add(sum); seen.add(line);
    return { ...lookup, result, withTotals, withKept };
  }).filter((v) => v.result.display !== "figures" || v.withTotals || (v.withKept && !!keptLine(v.result)));
}

const cellsIn = (line: string) => line.trim().replace(/^\||\|$/g, "").split("|").map((c) => c.trim());

/**
 * The words of an answer without rows the model copied from a table that is drawn right under it. A group of rows goes only when
 * every one of them is in that table; one with anything else in it stays. `writing`: the last line may not be complete yet.
 */
export function withoutDrawnRows(text: string, visuals: { result: ToolResult }[], writing = false): string {
  const drawn = visuals.filter((v) => v.result.display !== "figures").map(({ result }) => ({ names: (result.columns ?? []).map((c) => readableLabel(c).toLowerCase()), rows: (result.rows ?? []).map((r) => r.map(readableCell)) }));
  if (!drawn.length || !text.includes("|")) return text;
  const lines = text.split("\n"), kept: string[] = [];
  for (let i = 0; i < lines.length; i += 1) {
    if (cellsIn(lines[i]).length < 2) { kept.push(lines[i]); continue; }
    let end = i;
    while (end < lines.length && cellsIn(lines[end]).length > 1) end += 1;
    const group = lines.slice(i, end), sure = writing && end === lines.length ? group.slice(0, -1) : group;
    const copied = drawn.some(({ names, rows }) => sure.every((line) => {
      const cells = cellsIn(line), amounts = cells.filter((c) => minorOf(c) !== null);
      return /^[\s|:-]+$/.test(line) || cells.every((c) => names.includes(c.toLowerCase())) || rows.some((r) => r[0] === cells[0] && amounts.length > 0 && cells.every((c) => !c || r.includes(c)));
    }));
    if (!copied) kept.push(...group);
    i = end - 1;
  }
  return kept.join("\n").trim();
}

/** A drawn result as text, so a copied answer is complete without the page. */
export function visualText({ result }: { result: ToolResult }): string {
  const sum = moneyOutLine(result)?.map((s) => `${s.sign} ${s.label} ${s.value}`.trim()).join(" ");
  const line = (cells: string[]) => `| ${cells.map((c) => c.replaceAll("|", "/")).join(" | ")} |`;
  const table = result.display !== "figures" && result.columns && result.rows?.length
    ? [line(result.columns.map(readableLabel)), line(result.columns.map(() => "---")), ...result.rows.map((r) => line(r.map(readableCell)))].join("\n") : null;
  const kept = keptLine(result), keptText = kept && [kept.sum.map((s) => `${s.sign} ${s.label} ${s.value}`.trim()).join(" "), kept.average].filter(Boolean).join("; ");
  return [readableDates(result.title), keptText, sum, sum && putAside(result).length ? `Apart from these: ${putAside(result).join(", ")}.` : null, table].filter(Boolean).join("\n\n");
}
