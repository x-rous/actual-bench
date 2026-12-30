import { SPECIAL_ROW } from "@/lib/financial-insights/breakdowns";
import { readInput, type ToolCell, type ToolResult } from "@/lib/ai/tools/definitions";

/** From a row of an answer to the transactions behind it: what to search for. No model is asked. */

export type RowSpan = { label: string; from: string; to: string; /** As the row says. */ figure: ToolCell };
export type RowTransactions = { label: string; spans: RowSpan[]; search: Record<string, unknown> };

const TOOLS = new Set(["get_spending", "compare_periods", "get_budget"]);
const FILTERS = ["category", "account", "payee", "tag", "notes", "state", "min_amount", "max_amount", "without"] as const;
/** Rows that Bench adds itself: the rest together, what a lender charged, and a loan repaid. There is no single search for them. */
const OWN_ROW = /^(All \d+ others|No payee|Unknown payee|Not tied to .*|Loan principal( repaid)?|Debts repaid)$/i;
const SPECIAL = Object.values(SPECIAL_ROW).map((r) => r.name as string);
const lastDay = (month: string) => new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0)).toISOString().slice(0, 10);

export function transactionsOf(tool: string, given: unknown, result: ToolResult, row: readonly ToolCell[]): RowTransactions | null {
  if (!TOOLS.has(tool)) return null;
  const read = readInput(tool as "get_spending", given), { columns = [], period, compared } = result, by = columns[0], name = typeof row[0] === "string" ? row[0] : "";
  if (!read.ok || !name || OWN_ROW.test(name) || SPECIAL.some((s) => name.endsWith(s))) return null;
  const input = read.data as Record<string, string | undefined>, group = columns.indexOf("group", 1), inGroup = group > 0 ? row[group] : null;
  if (typeof inGroup === "string" && OWN_ROW.test(inGroup)) return null;
  const search: Record<string, unknown> = Object.fromEntries(FILTERS.flatMap((key) => (input[key] === undefined ? [] : [[key, input[key]]])));
  const income = input.kind === "income", loose = name === "Uncategorized";
  // One payee or several compared: the row is all of them together, under their name.
  const together = tool === "compare_periods" && !!input.payee && (by === "category" || by === "group");
  if (by === "category" && !together) search.category = loose || typeof inGroup !== "string" ? name : `${inGroup} > ${name}`;
  else if (by === "group" && !together) search.category = loose ? name : `${name} > all`;
  else if (by === "payee" || by === "account") search[by] = name;
  else if (by === "tag") search.tag = name === "No tag" ? "none" : name;
  else if (by !== "month" && !together) return null;
  // The budget as a whole counts what no search can tell apart.
  if (tool === "get_budget" && by === "month" && !search.category) return null;
  if (loose || !(search.category || search.payee)) search.direction = income ? "in" : "purchase";

  const at = columns.findIndex((c, i) => i > 0 && /^(amount$|spent|received|total$)/.test(c)), figure = row[at > 0 ? at : 1] ?? null;
  if (by === "month") {
    const whole = compared?.[0] ?? period;
    if (!/^\d{4}-\d{2}$/.test(name) || !whole) return null;
    const from = `${name}-01`, to = lastDay(name);
    return { label: "", search, spans: [{ label: name, from: from < whole.from ? whole.from : from, to: to > whole.to ? whole.to : to, figure }] };
  }
  const label = typeof inGroup === "string" && !loose ? `${inGroup} > ${name}` : name;
  if (compared) return { label, search, spans: compared.map((c, i) => ({ ...c, figure: row[i + 1] ?? null })) };
  return period ? { label, search, spans: [{ label: "", from: period.from, to: period.to, figure }] } : null;
}
