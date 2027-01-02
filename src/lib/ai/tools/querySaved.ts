import { conditionsPreview } from "@/features/rules/utils/rulePreview";
import { parseQuery } from "@/features/query/lib/queryValidation";
import type { ActualQLExpression } from "@/features/query/types";
import { escapeLike } from "@/lib/actual/like";
import { lastDayOf } from "@/lib/financial-insights/period";
import { shiftDate } from "@/lib/reconciliation/match/matcher";
import type { ConditionOrAction } from "@/types/entities";
import type { AiToolInput, ToolResult } from "./definitions";
import { entityMaps } from "./detailTools";
import { fits, notFound } from "./names";
import { fold, shorten } from "./shared";
import { ToolError, type ToolSource } from "./source";
import { STORED_NAMES } from "./storedNames";
import type { Expression } from "./querySafety";

/** Filters saved in Actual, and queries saved under ActualQL Queries, by their name. */

type Json = Record<string, unknown>;
type Condition = Pick<ConditionOrAction, "field" | "op"> & { value?: unknown; options?: ConditionOrAction["options"] };
const IDS = ["payee", "category", "account", "category_group", "account_group"], TEXTS = ["notes", "imported_payee"], COMPARE: Record<string, string> = { gt: "$gt", gte: "$gte", lt: "$lt", lte: "$lte" };
const NOTHING: Json = { id: null };

const firstDay = (date: string) => (date.length === 4 ? `${date}-01-01` : date.length === 7 ? `${date}-01` : date);
const lastDay = (date: string) => (date.length === 4 ? `${date}-12-31` : date.length === 7 ? lastDayOf(date) : date);
const tagPatterns = (value: string) => [...new Set([...value.matchAll(/#*([^#\s]+)/g)].map((m) => m[1]))].map((tag) => `(^|[^#])#${tag.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\\\$/g, "[$]").replace(/:/g, "[:]")}([\\s#]|$)`);

/** The note of the whole split an entry is a line of. Actual knows it since 27.1.0. */
const SPLIT_NOTE: Json = { $parentNotes: "$" };
/**
 * A condition on the note, which a line of a split also meets with the note of the whole split. What is to be left out may be in
 * neither of the two. An older Actual cannot look at the other note, so there only the line's own counts.
 */
function onNotes(test: Json, splitNotes: boolean, leavesOut = false): Json {
  const { $transform, ...compared } = test, own = { notes: test };
  if (!splitNotes) return own;
  const whole = { notes: { $transform: $transform ? { [$transform as string]: SPLIT_NOTE } : SPLIT_NOTE, ...compared } };
  return leavesOut ? { $and: [own, whole] } : { $or: [own, { $and: [{ parent_id: { $ne: null } }, whole] }] };
}

/** One condition of a saved filter as Actual's own filter reads it (`conditionsToAQL`; `querySaved.test.ts` compares the two). */
function conditionFilter(condition: Condition, splitNotes: boolean): Json {
  const { op, value, options } = condition, field = STORED_NAMES[condition.field ?? ""] ?? condition.field ?? "";
  const unknown = () => new ToolError(`This filter has a condition that only Actual can use (${field || "?"} ${op}). Open it in Actual, or write the filter yourself.`);
  const path = field === "category_group" ? "category.group" : field === "account_group" ? "account.account_group_id" : field;
  if (op === "onBudget" || op === "offBudget") return { "account.offbudget": op === "offBudget" };
  if (field === "transfer" && op === "is") return { transfer_id: value ? { $ne: null } : { $eq: null } };
  if (field === "parent" && op === "is") return { is_parent: !!value };
  if ((field === "cleared" || field === "reconciled") && op === "is") return { [path]: !!value };
  if (field === "date") {
    if (op === "isbetween") {
      const { num1, num2 } = (value ?? {}) as { num1?: unknown; num2?: unknown };
      if (typeof num1 !== "string" || typeof num2 !== "string") throw unknown();
      const [low, high] = [num1, num2].sort();
      return { date: [{ $gte: firstDay(low) }, { $lte: lastDay(high) }] };
    }
    if (typeof value !== "string" || !/^\d{4}(-\d{2}(-\d{2})?)?$/.test(value)) throw unknown();
    if (op === "is") return { date: [{ $gte: firstDay(value) }, { $lte: lastDay(value) }] };
    if (value.length < 10) throw unknown();
    if (op === "isapprox") return { date: [{ $gte: shiftDate(value, -2) }, { $lte: shiftDate(value, 2) }] };
    if (COMPARE[op]) return { date: { [COMPARE[op]]: value } };
    throw unknown();
  }
  if (field === "amount") {
    const way = options?.outflow ? { sign: "$lt", out: true } : options?.inflow ? { sign: "$gt", out: false } : null;
    const each = (limits: Json[]): Json => (way ? { $and: [{ amount: { [limits.length > 1 && op === "isbetween" ? `${way.sign}e` : way.sign]: 0 } }, ...limits.map((l) => ({ amount: { ...(way.out ? { $transform: "$neg" } : {}), ...l } }))] } : { $and: limits.map((l) => ({ amount: l })) });
    if (op === "isbetween") {
      const { num1, num2 } = (value ?? {}) as { num1?: unknown; num2?: unknown };
      if (typeof num1 !== "number" || typeof num2 !== "number") throw unknown();
      return each([{ $gte: Math.min(num1, num2) }, { $lte: Math.max(num1, num2) }]);
    }
    if (typeof value !== "number") throw unknown();
    if (op === "isapprox") { const near = Math.round(Math.abs(value) * 0.075); return each([{ $gte: value - near }, { $lte: value + near }]); }
    if (op === "is") return each([{ $eq: value }]);
    if (COMPARE[op]) return each([{ [COMPARE[op]]: value }]);
    throw unknown();
  }
  const isText = TEXTS.includes(field);
  if (!isText && !IDS.includes(field)) throw unknown();
  if (op === "oneOf" || op === "notOneOf") {
    if (!Array.isArray(value)) throw unknown();
    const all = isText ? value.filter(Boolean).map((v) => String(v).toLowerCase()) : value;
    if (!all.length) return NOTHING;
    const parts = all.map((v) => ({ [path]: { ...(isText ? { $transform: "$lower" } : {}), [op === "oneOf" ? "$eq" : "$ne"]: v } }));
    return op === "oneOf" ? { $or: parts } : { $and: parts };
  }
  const isNotes = field === "notes";
  if (op === "hasTags" || op === "hasAnyTag" || op === "hasNoneOfTags") {
    if (typeof value !== "string" || !isNotes) throw unknown();
    const without = op === "hasNoneOfTags", parts = tagPatterns(value).map((pattern) => onNotes({ [without ? "$notregexp" : "$regexp"]: pattern }, splitNotes, without));
    // Of a split the lines are looked at: its own note can be without a tag that all of them have.
    if (without && parts.length) return { $and: [{ is_parent: false }, ...parts] };
    return !parts.length ? NOTHING : op === "hasTags" ? { $and: parts } : { $or: parts };
  }
  if (op === "contains" || op === "doesNotContain" || op === "matches") {
    if (typeof value !== "string" || !value) throw unknown();
    const text = isText ? value.toLowerCase() : value, to = isText || field === "account_group" ? path : `${path}.name`, lower = isText ? { $transform: "$lower" } : {};
    const test = { ...lower, ...(op === "matches" ? { $regexp: text } : { [op === "contains" ? "$like" : "$notlike"]: `%${escapeLike(text)}%` }) };
    return isNotes ? onNotes(test, splitNotes, op === "doesNotContain") : { [to]: test };
  }
  if (op !== "is" && op !== "isNot") throw unknown();
  const equals = op === "is" ? "$eq" : "$ne";
  if (isText) {
    if (typeof value !== "string") throw unknown();
    if (op === "is" && value === "") return { $or: [{ [path]: null }, { [path]: "" }] };
    const test = { $transform: "$lower", [equals]: value.toLowerCase() };
    return isNotes && op === "is" ? onNotes(test, splitNotes) : { [path]: test };
  }
  // Without a category: a transfer has none for a good reason, and neither has a split.
  if (field === "category" && value === null) return { $and: [{ category: { [equals]: null } }, ...(op === "is" ? [{ transfer_id: null }] : []), { is_parent: false }] };
  return { [path]: { [equals]: value ?? null } };
}

/** `splitNotes`: whether the Actual that runs it can look at the note of a whole split. */
export const savedFilter = (conditions: readonly Condition[], op: string, splitNotes = true): Json => ({ [op === "or" ? "$or" : "$and"]: conditions.map((c) => conditionFilter(c, splitNotes)) });
const looksAtNotes = ({ field, op }: Condition) => field === "notes" && op !== "isNot";

type QueryInput = AiToolInput<"run_query">;
/** What a saved filter or query stands for, ready to run. `limit`: how many rows the query itself is for. */
export type SavedAsked = Omit<QueryInput, "table" | "saved"> & { table: string; splits?: "all"; title: string; said: string[] };

/** The filter without its limits on the date, which another period replaces. */
function withoutDates(filter: unknown): unknown {
  if (Array.isArray(filter)) return filter.map(withoutDates).filter((f) => !f || typeof f !== "object" || Object.keys(f).length);
  if (!filter || typeof filter !== "object") return filter;
  return Object.fromEntries(Object.entries(filter).flatMap(([key, value]): [string, unknown][] => {
    if (key === "date" || key === "month") return [];
    if (key === "$or" && /"(?:date|month)":/.test(JSON.stringify(value))) throw new ToolError("The dates of this query are part of an either-or condition, so another period cannot take their place. Run it as it is, or write the query yourself.");
    if (key !== "$and") return [[key, value]];
    const rest = withoutDates(value);
    return Array.isArray(rest) && !rest.length ? [] : [[key, rest]];
  }));
}

const list = (value: ActualQLExpression | ActualQLExpression[] | undefined): Expression[] | undefined => (value === undefined ? undefined : Array.isArray(value) ? value : [value]);

function fromQuery(name: string, text: string, input: QueryInput): SavedAsked {
  const parsed = parseQuery(text);
  if (parsed instanceof Error) throw new ToolError(`The saved query "${name}" cannot be read: ${parsed.message}`);
  const q = parsed.inner, splits = q.options?.splits, odd = (["raw", "withDead", "unfilter", "withoutValidatedRefs"] as const).find((key) => q[key]);
  if (odd || splits === "grouped") throw new ToolError(`The saved query "${name}" uses ${odd ?? "grouped splits"}, which only the ActualQL Queries page runs.`);
  const other = !!input.period?.trim(), filter = other ? withoutDates(q.filter) : q.filter;
  return {
    table: q.table, period: input.period, account_types: input.account_types, whole_splits: splits === "none", ...(splits === "all" ? { splits } : {}),
    filter: (Array.isArray(filter) ? (filter.length ? { $and: filter } : undefined) : filter && Object.keys(filter).length ? filter : undefined) as Json | undefined,
    select: q.calculate ? [{ result: q.calculate }] : q.select === undefined ? ["*"] : list(q.select), group_by: list(q.groupBy), order_by: list(q.orderBy),
    limit: Math.min(input.limit, q.limit ?? input.limit), skip: (q.offset ?? 0) + (input.skip ?? 0), show: input.show, title: `Saved query "${name}"`,
    said: [
      ...(other && JSON.stringify(filter) !== JSON.stringify(q.filter) ? ["The dates saved with it were replaced by the period asked for."] : []),
      ...(splits === "all" ? ["Splits are in it as a whole and as their parts, so a total counts them twice."] : []),
      "Saved queries are shared by all budgets of this Bench. One made for another budget may find nothing here.",
    ],
  };
}

const COLUMNS = ["date", "payee.name", "amount", "category.name", "account.name", "notes"];
type Filter = { name: string; conditions: Condition[] | null; conditions_op: string };
async function fromFilter(source: ToolSource, { name, conditions, conditions_op }: Filter, input: QueryInput): Promise<SavedAsked> {
  const all = conditions ?? [], other = !!input.period?.trim(), kept = other ? all.filter((c) => c.field !== "date") : all;
  if (input.table && input.table !== "transactions") throw new ToolError("A filter saved in Actual is for the transactions table.");
  if (other && kept.length < all.length && conditions_op === "or") throw new ToolError("The dates of this filter are part of an either-or condition, so another period cannot take their place. Run it without a period.");
  // Asked of Actual itself: an HTTP API server runs its own version, which can be older than the one in Bench.
  // It may refuse with no more than a general error, so the same question without that part tells an old server from a lost connection.
  const ask = (test: Json) => source.query({ table: "transactions", filter: { notes: { ...test, $eq: "-" } }, select: ["id"], limit: 1 });
  const splitNotes = !kept.some(looksAtNotes) || await ask({ $transform: SPLIT_NOTE }).then(() => true, () => ask({}).then(() => false));
  const filter = kept.length ? savedFilter(kept, conditions_op, splitNotes) : undefined;
  return {
    ...input, table: "transactions", filter: filter && input.filter ? { $and: [filter, input.filter] } : filter ?? input.filter,
    ...(input.select?.length ? {} : { select: COLUMNS, order_by: input.order_by ?? [{ date: "desc" }] }), title: `Saved filter "${name}"`,
    said: [
      ...(kept.length < all.length ? ["The dates saved with it were replaced by the period asked for."] : []),
      ...(!input.whole_splits && !splitNotes ? ["The note of a whole split is not looked at here, only those of its parts: that needs Actual 27.1.0 on the server Bench is connected to."] : []),
    ],
  };
}

/** The filter or query of this name, or the list of all. An app has no `savedQueries`, and is never told of them. */
export async function openSaved(source: ToolSource, input: QueryInput): Promise<ToolResult | SavedAsked> {
  const wanted = input.saved!.trim();
  const [filters, queries] = await Promise.all([source.query<Filter>({ table: "transaction_filters", select: ["name", "conditions", "conditions_op"] }), source.savedQueries?.() ?? []]);
  const all = [...filters.map((f) => ({ name: f.name, what: "a filter in Actual", open: () => fromFilter(source, f, input) })), ...queries.map((q) => ({ name: q.name, what: "a query in Bench", open: () => {
    if (input.table || input.filter || input.select?.length || input.group_by?.length || input.order_by?.length || input.whole_splits) throw new ToolError(`"${q.name}" is a whole query: beside its name only period, account_types, limit and skip can be given.`);
    return fromQuery(q.name, q.query, input);
  } }))];
  const same = all.filter((s) => fold(s.name) === fold(wanted));
  if (!same.length && fold(wanted) === "all") {
    const maps = filters.length ? await entityMaps(source) : null;
    // The conditions of a filter hold cents; those of a rule, which the words are made for, whole units.
    const units = (value: unknown): unknown => (typeof value === "number" ? value / 100 : value && typeof value === "object" && "num1" in value && "num2" in value ? { num1: Number(value.num1) / 100, num2: Number(value.num2) / 100 } : value);
    const words = ({ conditions, conditions_op }: Filter) => conditionsPreview((conditions ?? []).map((c) => { const field = STORED_NAMES[c.field ?? ""] ?? c.field; return { ...c, field, value: field === "amount" ? units(c.value) : c.value } as ConditionOrAction; }), conditions_op === "or" ? "or" : "and", maps!);
    return {
      title: source.savedQueries ? "Saved filters and queries" : "Filters saved in Actual", columns: ["name", "kind", "what it finds"],
      rows: [...filters.map((f) => [f.name, "filter in Actual", shorten(words(f), 400)]), ...queries.map((q) => [q.name, "query in Bench", null])],
      notes: all.length ? [] : ["Nothing is saved."],
    };
  }
  const found = same.length ? same : all.filter((s) => fits(s.name, wanted));
  if (!found.length) throw notFound(source.savedQueries ? "saved filter or query" : "saved filter", wanted, all.map((s) => s.name));
  if (same.length > 1) throw new ToolError(`More than one is called "${wanted}": ${same.map((s) => s.what).join(" and ")}. One of them has to be renamed before it can be opened by name.`);
  if (found.length > 1) throw new ToolError(`More than one fits "${wanted}": ${found.slice(0, 10).map((s) => s.name).join("; ")}. Give the whole name.`);
  return found[0].open();
}
