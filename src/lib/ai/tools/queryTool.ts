import { accountClassLabel } from "@/lib/account-class";
import { toAccountNoteId } from "@/lib/api/noteIds";
import { lastDayOf } from "@/lib/financial-insights/period";
import { failureOf } from "../failure";
import type { AiToolInput, ToolResult } from "./definitions";
import { entityMaps } from "./detailTools";
import { daysPeriod } from "./periods";
import { BUDGET_TABLES, checkFields, checkFilter, describedTable, fieldAt, tableNamed, TABLES, TABLE_NAMES } from "./queryFields";
import { addsUp, budgetMonths, monthNumber, readyFilter, readyQuery } from "./queryForm";
import { openSaved, type SavedAsked } from "./querySaved";
import { GROUP, isTime, statKinds, statNotes, SUMMED, takeStats, VALUE, workOut, type Stat } from "./queryStats";
import { queryTable, hasIdsInside, withLookedUp, withNamesInside, writtenCell, writtenTable } from "./queryTable";
import { safeFilter, safeParts, safeRows, type Expression } from "./querySafety";
import { shorten, weekStart, type Runner } from "./shared";
import { ToolError, type ToolSource } from "./source";

export const runQuery: Runner<"run_query"> = async (source, input) => {
  if (input.saved?.trim()) { const saved = await openSaved(source, input); return "said" in saved ? run(source, saved) : saved; }
  if (!input.table) throw new ToolError(`Give a table: ${TABLE_NAMES.join(", ")}. Or give saved, with the name of a saved filter, or "all" for the list.`);
  return run(source, { ...input, table: input.table });
};

type Asked = Omit<AiToolInput<"run_query">, "table" | "saved"> & { table: string } & Partial<Pick<SavedAsked, "splits" | "title" | "said">>;
async function run(source: ToolSource, input: Asked): Promise<ToolResult> {
  const table = tableNamed(input.table);
  if (!input.select?.length) {
    if (input.filter || input.group_by || input.order_by || input.period?.trim() || input.account_types) throw new ToolError(`Say in select what to show, such as ${TABLES[table].examples[0]}. With only a table, its fields are given.`);
    return { title: `Fields of ${table}`, text: describedTable(table) };
  }
  const { stats, sortBy, said: worked, ...left } = takeStats({ ...input, table, select: input.select }), form = readyQuery(left), { select, groupBy, said } = form;
  const beside = stats.some((s) => s.over === "beside" && s.fn !== "share"), ownEntries = stats.filter((s) => s.over === "entries");
  // What a row is compared with has to be the row before it, also where no order was asked for.
  const orderBy: Expression[] = beside && !form.orderBy.length ? (groupBy.length ? [groupBy[0]] : fieldAt(table, "date") ? [{ date: "asc" }] : []) : form.orderBy;
  const [first] = orderBy, direction = typeof first === "string" || !first ? "" : String("$dir" in first ? first.$dir : Object.values(first)[0]).toLowerCase();
  const backwards = direction === "desc" && isTime(table, typeof first === "object" && !("$dir" in first) ? Object.keys(first)[0] : first);
  // The groups of each row, to put it beside its entries and to tell its months from its names.
  const groups = stats.length ? groupBy.map((g, i): Expression => ({ [`${GROUP}${i}`]: g })) : [];
  const safe = safeParts({ select: [...select, ...groups], groupBy, orderBy }), operands = ownEntries.map((s, i): Expression => ({ [`${VALUE}${i}`]: typeof s.of === "string" ? s.of.replace(/^\$/, "") : s.of }));
  // A plain total beside statistics of the same entries is checked against them.
  const summed = ownEntries.length ? select.flatMap((item) => (typeof item === "string" ? [] : Object.entries(item).flatMap(([name, value]) => { const of = value && typeof value === "object" && Object.keys(value).length === 1 ? (value as Record<string, unknown>).$sum : null; return typeof of === "string" && of.startsWith("$") ? [{ name, of: of.slice(1) }] : []; }))) : [];
  const isTransactions = table === "transactions", isBudget = BUDGET_TABLES.has(table), whole = !!input.whole_splits;
  if (input.account_types && !isTransactions) throw new ToolError("account_types works with the transactions table only. list_accounts lists accounts by type.");
  if (whole && !isTransactions) throw new ToolError("whole_splits works with the transactions table only.");
  // Account types are Bench's own, so Actual cannot filter on them: they become the accounts that have them.
  const typed = input.account_types ? (await source.insights()).facts.accounts.filter((a) => input.account_types!.includes(a.accountClass)) : null;
  if (typed && typed.length === 0) throw new ToolError(`No account has the type ${input.account_types!.join(" or ")}. list_accounts shows the types in use.`);
  if (input.period?.trim() && !isTransactions && !isBudget) throw new ToolError("period works with transactions and the two budget tables only.");
  const asked = input.period?.trim() ? daysPeriod(input.period, source.today, await weekStart(source, input.period)) : null;
  // A budget is for whole months, and the period shown says so.
  const days = asked && isBudget ? { from: `${asked.from.slice(0, 7)}-01`, to: lastDayOf(asked.to.slice(0, 7)) } : asked;
  const filter = input.filter ? safeFilter(readyFilter(isBudget ? budgetMonths(input.filter, source.today) : input.filter, source.today, await weekStart(source, JSON.stringify(input.filter)))) : {};
  checkFilter(table, filter); checkFields(table, { select: [...select, ...operands], groupBy, orderBy });
  const categories = isBudget ? (await source.categories()).categories : [];
  const conditions = [...(Object.keys(filter).length ? [filter] : []), ...(days ? [isBudget ? { month: [{ $gte: monthNumber(days.from) }, { $lte: monthNumber(days.to) }] } : { date: [{ $gte: days.from }, { $lte: days.to }] }] : []), ...(typed ? [{ account: { $oneof: typed.map((a) => a.id) } }] : []),
    // Actual keeps the lines of deleted categories, which its budget page does not count.
    ...(isBudget ? [{ category: { $oneof: categories.map((c) => c.id) } }] : [])];
  const from = { table, ...(isTransactions ? { options: { splits: input.splits ?? (whole ? "none" : "inline") } } : {}), ...(conditions.length ? { filter: conditions.length === 1 ? conditions[0] : { $and: conditions } } : {}) };
  // Actual cannot count groups, so all of them are read; of other rows only those that are listed. Totals of everything are one row.
  const grouped = groupBy.length > 0, single = !grouped && select.some((item) => typeof item !== "string" && addsUp(Object.values(item))), skip = single ? 0 : input.skip ?? 0;
  const everything = !grouped && !single && stats.length > 0, most = grouped ? MOST_GROUPS : MOST_ENTRIES;
  const parts = { ...(safe.groupBy.length ? { groupBy: safe.groupBy } : {}), ...(safe.orderBy.length ? { orderBy: safe.orderBy } : {}) };
  let read: Record<string, unknown>[], count: number, entries: Record<string, unknown>[] | null = null;
  try {
    read = safeRows(await source.query<Record<string, unknown>>({
      ...from, select: safe.select, ...parts, limit: grouped || everything ? most + 1 : input.limit + 1, ...(skip && !grouped && !everything ? { offset: skip } : {}),
    }), safe.names);
    if (ownEntries.length) entries = await source.query({ ...from, select: safeParts({ select: [...groups, ...operands, ...summed.map((s, i): Expression => ({ [`${SUMMED}${i}`]: s.of }))], groupBy: [], orderBy: [] }).select, limit: MOST_ENTRIES + 1 });
    if (grouped || everything || (!skip && read.length <= input.limit)) count = read.length;
    else count = (await source.query<{ count: number }>({ ...from, select: [{ count: { $count: "$id" } }] }))[0]?.count ?? 0;
  } catch (error) {
    // Not the query's fault, so nothing about it is there to correct.
    if (failureOf(error).kind === "connection") throw error;
    throw new ToolError(`Actual could not run this query: ${shorten(error instanceof Error ? error.message.replace(/^Direct ActualQL query failed: /, "").replace(/\.$/, "") : "unknown error", 300)}. This is not a limit of Bench: correct the query and call again now, do not give up. Counting looks like this: {"table":"transactions","select":["account.name",{"count":{"$count":"$id"}}],"group_by":["account.name"]}. A query with only a table gives its fields.`);
  }
  if (count > MOST_GROUPS && grouped) throw new ToolError(`This gives more than ${MOST_GROUPS.toLocaleString("en-US")} groups. Filter it, take a shorter period, or group by less.`);
  if ((entries?.length ?? 0) > MOST_ENTRIES || (everything && count > MOST_ENTRIES)) throw new ToolError(`This would need more than ${MOST_ENTRIES.toLocaleString("en-US")} entries. Take a shorter period or filter it.`);
  const kinds = statKinds(table, stats), done = stats.length ? workOut({ table, rows: read, entries, stats, groupBy, backwards, sortBy, sums: summed.map((s, i) => ({ name: s.name, value: `${SUMMED}${i}` })) }) : { rows: read, overall: new Map() };
  const shown = (grouped || everything ? done.rows.slice(skip, skip + input.limit) : done.rows.slice(0, input.limit)).map((row) => (stats.length ? Object.fromEntries(Object.entries(row).filter(([name]) => !name.startsWith(GROUP))) : row));
  let result = queryTable(table, select, shown, kinds);
  if (table === "reflect_budgets") { const names = new Map(categories.map((c) => [c.id, c.name])); result = withLookedUp(result, "category", (c) => (c === "category" ? "category.name" : `${c}_name`), (id) => names.get(id) ?? null); }
  if (table === "notes" && result.columns.some((c) => c.path === "id")) result = withLookedUp(result, "id", () => "belongs to", await noteOwners(source));
  // Listed accounts get their type beside them, by id where there is one: two accounts can share a name.
  const own = isTransactions ? ["account", "account.name"] : table === "accounts" ? ["id", "name"] : [], typeBy = own.find((c) => shown.length && c in shown[0]);
  const types = typeBy ? new Map((await source.insights()).facts.accounts.map((a) => [typeBy === own[0] ? a.id : a.name, accountClassLabel(a.accountClass)])) : null;
  if (types) result = { columns: [...result.columns, { name: "account type", kind: "text" }], rows: result.rows.map((row, i) => [...row, types.get(String(shown[i][typeBy!])) ?? null]) };
  if (hasIdsInside(result)) result = withNamesInside(result, await entityMaps(source));
  const totals = Object.fromEntries([...done.overall].map(([name, value]) => [name, writtenCell(kinds.get(name)!, value)])), written = writtenTable(result), bare = shown.length > 0 && !written.columns.length;
  const last = skip + shown.length, part = !bare && shown.length < count;
  return {
    title: `${input.title ?? `Query on ${table}`}${input.account_types ? ` in ${input.account_types.join(", ")} accounts` : ""}`, ...(days ? { period: days } : {}), ...(done.overall.size ? { totals } : {}), ...(bare && done.overall.size ? {} : written),
    ...(part ? { listed: { shown: shown.length, of: count } } : {}),
    notes: [
      ...(part ? [shown.length ? `Rows ${skip + 1} to ${last} of ${count} are listed, so they do not add up to a total.` : `There are only ${count} rows, and the first ${skip} were left out.`] : []),
      ...(input.said ?? []), ...worked, ...said, ...(stats.length ? statNotes({ table, stats, groupBy, rows: read, today: source.today }) : []),
      ...(isBudget && (await source.budgetType() === "envelope") !== (table === "zero_budgets") ? [`This budget is ${table === "zero_budgets" ? "a tracking" : "an envelope"} budget, and this table belongs to the other kind: what is here is not in use. The one in use is ${table === "zero_budgets" ? "reflect_budgets" : "zero_budgets"}.`] : []),
      ...(whole ? ["A split counts as one entry. It has no category of its own, only its parts have, so a filter on a category leaves it out."] : []),
      ...(isTransactions ? ["Includes transfers, off-budget accounts and starting balances unless the filter leaves them out. Money out is negative."] : []),
    ],
    ...(stats.length ? { queryIsData: true as const } : {}),
    query: stats.length ? behind(from, select, ownEntries, groupBy, orderBy) : { ...from, select, ...(groupBy.length ? { groupBy } : {}), ...(orderBy.length ? { orderBy } : {}), limit: input.limit, ...(skip ? { offset: skip } : {}) },
    ...(part && last < count && shown.length ? { hints: [`For the next rows, call again with skip ${last}.`] } : {}),
  };
}

/**
 * The data statistics were worked out from, for the ActualQL Queries page: the entries with what was averaged or compared, or the rows
 * where a statistic is of those. All of them, because a statistic is of more than the rows that are listed.
 */
function behind(from: object, select: readonly Expression[], ofEntries: readonly Stat[], groupBy: Expression[], orderBy: Expression[]): Record<string, unknown> {
  if (!ofEntries.length) return { ...from, select, ...(groupBy.length ? { groupBy } : {}), ...(orderBy.length ? { orderBy } : {}) };
  const beside = select.filter((item) => typeof item === "string" || !addsUp(Object.values(item)));
  const values = ofEntries.map((s): Expression => (typeof s.of === "string" ? s.of.replace(/^\$/, "") : ({ [s.name]: s.of } as Expression))).filter((v, i, all) => typeof v !== "string" || (!beside.includes(v) && all.indexOf(v) === i));
  return { ...from, select: [...beside, ...values], ...(groupBy.length ? { orderBy: groupBy } : {}) };
}

/** The entries a statistic is worked out from: all of them, so there has to be an end. */
const MOST_ENTRIES = 50_000;

/** More than anybody reads, and what one answer of Actual easily holds. */
const MOST_GROUPS = 10_000;

/** What a note is written on, from the id Actual keeps it under. */
async function noteOwners(source: ToolSource): Promise<(id: string) => string | null> {
  const [{ groups, categories }, accounts] = await Promise.all([source.categories(), source.accounts()]);
  const names = new Map([...groups.map((g) => [g.id, `${g.name} (group)`] as const), ...categories.map((c) => [c.id, c.name] as const), ...accounts.map((a) => [toAccountNoteId(a.id), a.name] as const)]);
  return (id) => names.get(id) ?? (/^budget-\d{4}-\d{2}$/.test(id) ? `Budget of ${id.slice(7)}` : null);
}
