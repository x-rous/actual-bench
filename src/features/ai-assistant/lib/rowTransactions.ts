import { SPECIAL_ROW } from "@/lib/financial-insights/breakdowns";
import { EACH_GROUP, fold, LIST_MARK } from "@/lib/ai/tools/names";
import type { ToolSource } from "@/lib/ai/tools/source";
import { readInput, type ToolCell, type ToolResult } from "@/lib/ai/tools/definitions";

/** From a row of an answer to the transactions behind it: what to search for. No model is asked. */

export type RowSpan = { label: string; from: string; to: string; /** As the row says. */ figure: ToolCell };
export type RowTransactions = { label: string; spans: RowSpan[]; search: Record<string, unknown>; /** The row is one account or payee, found by its name. */ one?: "account" | "payee" };

/** Whether several accounts or payees have the name of the row. The answer cannot always tell: the other one may be in "All 4 others". */
export async function sharesName({ one, search }: RowTransactions, source: Pick<ToolSource, "accounts" | "payees">): Promise<boolean> {
  if (!one) return false;
  const name = fold(String(search[one]));
  return (await (one === "account" ? source.accounts() : source.payees())).filter((p) => fold(p.name) === name).length > 1;
}
/** Whether a list of names has the whole of a group in it. */
const hasWhole = (names: string, group: string) => names.split(LIST_MARK).flatMap((n) => n.split(";")).some((n) => [`${group} > all`, `${group}${EACH_GROUP}`].some((g) => fold(g) === fold(n)));

const TOOLS = new Set(["get_spending", "compare_periods", "get_budget"]);
const FILTERS = ["category", "account", "payee", "tag", "notes", "state", "min_amount", "max_amount", "without"] as const;
/** Rows that Bench adds itself: the rest together, what a lender charged, and a loan repaid. There is no single search for them. */
const OWN_ROW = /^(All \d+ others|No payee|Unknown payee|Not tied to .*|Loan principal( repaid)?|Debts repaid)$/i;
const SPECIAL = Object.values(SPECIAL_ROW).map((r) => r.name as string);
const lastDay = (month: string) => new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0)).toISOString().slice(0, 10);

const monthsBetween = (from: string, to: string) => (Number(to.slice(0, 4)) - Number(from.slice(0, 4))) * 12 + Number(to.slice(5, 7)) - Number(from.slice(5, 7));
const monthAfter = (from: string, months: number) => new Date(Date.UTC(Number(from.slice(0, 4)), Number(from.slice(5, 7)) - 1 + months, 1)).toISOString().slice(0, 7);

export function transactionsOf(tool: string, given: unknown, result: ToolResult, row: readonly ToolCell[]): RowTransactions | null {
  if (!TOOLS.has(tool)) return null;
  const read = readInput(tool as "get_spending", given), { columns = [], period, compared } = result, by = columns[0], name = typeof row[0] === "string" ? row[0] : "";
  if (!read.ok || !name || OWN_ROW.test(name) || SPECIAL.some((s) => name.endsWith(s))) return null;
  const input = read.data as Record<string, string | undefined>, group = columns.indexOf("group", 1), inGroup = group > 0 ? row[group] : null;
  // Two accounts or payees of one name are two rows, and a search by name would list both.
  if ((result.rows ?? []).filter((r) => r[0] === name && (group < 0 || r[group] === inGroup)).length > 1) return null;
  if (typeof inGroup === "string" && OWN_ROW.test(inGroup)) return null;
  const search: Record<string, unknown> = Object.fromEntries(FILTERS.flatMap((key) => (input[key] === undefined ? [] : [[key, input[key]]])));
  const income = input.kind === "income", loose = name === "Uncategorized";
  // One payee or several compared: the row is all of them together, under their name.
  const together = tool === "compare_periods" && !!input.payee && (by === "category" || by === "group");
  if (by === "category" && !together) search.category = loose || typeof inGroup !== "string" ? name : `${inGroup} > ${name}`;
  else if (by === "group" && !together) {
    // Narrowed to some categories, a group's figure holds only those of them that are in it: one group is all that was asked for.
    if (loose) search.category = name;
    else if (!input.category || hasWhole(input.category, name)) search.category = `${name}${EACH_GROUP}`;
    else if (result.rows?.length !== 1) return null;
  }
  else if (by === "payee" || by === "account") search[by] = name;
  else if (by === "tag") search.tag = name === "No tag" ? "none" : name;
  else if (by !== "month" && !together) return null;
  // The budget as a whole counts what no search can tell apart.
  if (tool === "get_budget" && by === "month" && !search.category) return null;
  if (loose || !(search.category || search.payee)) search.direction = income ? "in" : "purchase";

  // Split by month, the columns have the names of categories or accounts, and the last one adds them up.
  const at = by === "month" && columns.at(-1) === "total" ? columns.length - 1 : columns.findIndex((c, i) => i > 0 && /^(amount$|spent|received|total$)/.test(c)), figure = row[at > 0 ? at : 1] ?? null;
  if (by === "month") {
    const whole = compared?.[0] ?? period;
    if (!/^\d{4}-\d{2}$/.test(name) || !whole) return null;
    const within = (month: string, all: { from: string; to: string }, of: ToolCell): RowSpan => { const from = `${month}-01`, to = lastDay(month); return { label: month, from: from < all.from ? all.from : from, to: to > all.to ? all.to : to, figure: of }; };
    // Compared, each month stands beside the matching one of the earlier period.
    if (compared) return { label: "", search, spans: compared.map((c, i) => within(monthAfter(c.from, monthsBetween(whole.from, name)), c, row[i + 1] ?? null)) };
    return { label: "", search, spans: [within(name, whole, figure)] };
  }
  const one = by === "account" || by === "payee" ? { one: by } as const : {};
  const label = typeof inGroup === "string" && !loose ? `${inGroup} > ${name}` : name;
  if (compared) return { label, search, ...one, spans: compared.map((c, i) => ({ ...c, figure: row[i + 1] ?? null })) };
  return period ? { label, search, ...one, spans: [{ label: "", from: period.from, to: period.to, figure }] } : null;
}
