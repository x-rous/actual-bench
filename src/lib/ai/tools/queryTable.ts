import { money } from "@/features/financial-insights/format";
import type { EntityMaps } from "@/features/rules/utils/rulePreview";
import type { ToolCell } from "./definitions";
import { fieldAt, isMoneyField, nameBeside, TABLES, type FieldType } from "./queryFields";
import type { Expression } from "./querySafety";
import { readableLabel } from "./readable";
import { STORED_NAMES } from "./storedNames";
import { shorten } from "./shared";

/** The result of a query with what each column holds. The values stay as Actual gave them until `writtenTable`, so they can still be counted with. */
export type QueryColumn = { name: string; /** "other": what a function made, which is written as it comes. */ kind: FieldType | "percent" | "other"; /** The field it shows, where it shows one as it is. */ path?: string };
export type QueryTable = { columns: QueryColumn[]; rows: unknown[][] };

/** Whether an expression gives cents: a sum of amounts, or one divided by a count. Not a count, and not an amount the query itself turned into whole units. */
function holdsCents(table: string, expression: unknown): boolean {
  if (typeof expression === "string") return expression.startsWith("$") && isMoneyField(table, expression.slice(1));
  if (Array.isArray(expression)) return expression.some((e) => holdsCents(table, e));
  if (!expression || typeof expression !== "object") return false;
  const [[fn, given] = ["", null]] = Object.entries(expression);
  if (fn === "$count") return false;
  if (fn !== "$idiv" && fn !== "$div" && fn !== "$mul") return holdsCents(table, given);
  const [a, b] = Array.isArray(given) ? given : [];
  if (fn === "$mul") return holdsCents(table, a) !== holdsCents(table, b);
  return holdsCents(table, a) && !holdsCents(table, b) && Math.abs(Number(b)) !== 100;
}

/** What an expression gives: a field as it is, by its path, or what a function makes of it. */
export const kindOf = (table: string, from: unknown): QueryColumn["kind"] => (typeof from === "string" ? fieldAt(table, from)?.type ?? "other" : holdsCents(table, from) ? "amount" : "other");

/** The rows of Actual with their columns, in the order Actual gives them, which is the order they were asked for in. */
export function queryTable(table: string, select: readonly Expression[], rows: readonly Record<string, unknown>[], /** Of columns that Bench worked out. */ worked?: ReadonlyMap<string, QueryColumn["kind"]>): QueryTable {
  const named = new Map(select.flatMap((item) => (typeof item === "string" ? [] : Object.entries(item))));
  // Actual adds the id to every row that is not grouped; it is only listed when it was asked for. A note says nothing without it.
  const hidden = !select.includes("id") && !named.has("id") && !(table === "notes" && select.includes("*"));
  const given = Object.keys(rows[0] ?? {}).filter((name) => name !== "id" || !hidden);
  // Of everything ("*") the names come last, away from their ids.
  const names = select.includes("*") ? given.filter((name) => !given.includes(name.replace(/\.name$/, "")) || !name.endsWith(".name")).flatMap((name) => (given.includes(`${name}.name`) ? [name, `${name}.name`] : [name])) : given;
  const columns = names.map((name): QueryColumn => {
    const from = named.has(name) ? named.get(name) : name;
    return { name, kind: worked?.get(name) ?? kindOf(table, from), ...(typeof from === "string" && !worked?.has(name) ? { path: from } : {}) };
  });
  return { columns, rows: rows.map((row) => names.map((name) => row[name])) };
}

/** Adds a column with names beside one with ids, where Actual cannot do it. */
export function withLookedUp(result: QueryTable, path: string, called: (column: string) => string, nameOf: (id: string) => string | null): QueryTable {
  const at = result.columns.findIndex((c) => c.path === path);
  if (at < 0) return result;
  const put = <T,>(row: T[], value: T) => [...row.slice(0, at + 1), value, ...row.slice(at + 1)];
  return { columns: put(result.columns, { name: called(result.columns[at].name), kind: "text" }), rows: result.rows.map((row) => put(row, nameOf(String(row[at])))) };
}

/**
 * The fields to select so that a name stands beside every id: an id means nothing to a person. `added` are the paths that came with it,
 * for the grouping.
 */
export function withNames(table: string, select: readonly Expression[]): { select: Expression[]; added: string[] } {
  const there = new Set(select.flatMap((item) => (typeof item === "string" ? [item] : Object.values(item).filter((v): v is string => typeof v === "string")))), added: string[] = [];
  const beside = (path: string): string[] => { const name = nameBeside(table, path); if (!name || there.has(name)) return []; there.add(name); added.push(name); return [name]; };
  const all = select.flatMap((item): Expression[] => {
    if (item === "*") return [item, ...Object.entries(TABLES[table].fields).flatMap(([field, { ref }]) => (ref ? beside(field) : []))];
    if (typeof item === "string") return [item, ...beside(item)];
    return [item, ...Object.entries(item).flatMap(([alias, path]) => (typeof path === "string" ? beside(path).map((name) => ({ [`${alias}_name`]: name })) : []))];
  });
  return { select: all, added };
}

/** Whether there is anything in conditions or settings to put a name to: reading all names for nothing takes time. */
export const hasIdsInside = ({ columns, rows }: QueryTable): boolean => columns.some((c, i) => c.kind === "json" && rows.some((row) => row[i] !== null && /"field":|[\da-f]{8}-[\da-f]{4}-/.test(JSON.stringify(row[i]) ?? "")));

/** Puts the name before every id inside conditions, actions and settings, and the usual name on the fields that Actual stores under an old one. */
export function withNamesInside(result: QueryTable, maps: EntityMaps): QueryTable {
  const named = (id: string) => [maps.payees, maps.categories, maps.accounts, maps.categoryGroups, maps.accountGroups ?? {}, maps.schedules ?? {}].map((m) => (Object.hasOwn(m, id) ? m[id].entity.name : undefined)).find((n) => n !== undefined);
  const read = (value: unknown, key?: string): unknown => {
    if (typeof value === "string") { if (key === "field") return STORED_NAMES[value] ?? value; const name = named(value); return name ? `${name} [${value}]` : value; }
    if (Array.isArray(value)) return value.map((v) => read(v));
    return value && typeof value === "object" ? Object.fromEntries(Object.entries(value).map(([k, v]) => [k, read(v, k)])) : value;
  };
  return { ...result, rows: result.rows.map((row) => row.map((value, i) => (result.columns[i].kind === "json" ? read(value) : value))) };
}

export function writtenCell(kind: QueryColumn["kind"], value: unknown): ToolCell {
  if (value === null || value === undefined) return null;
  if (kind === "month" && typeof value === "number") return `${Math.floor(value / 100)}-${String(value % 100).padStart(2, "0")}`;
  // A schedule can have a range instead of one amount.
  if (kind === "amount" && typeof value === "object" && "num1" in value && "num2" in value) return `${money(Number(value.num1))} to ${money(Number(value.num2))}`;
  if (kind === "percent" && typeof value === "number") return `${(Math.round(value * 10) / 10 + 0).toFixed(1)}%`;
  if (typeof value === "number") return kind === "amount" ? money(Math.round(value)) : value;
  return typeof value === "string" ? shorten(value) : shorten(JSON.stringify(value), 400);
}

/** What an id beside its name is headed: both would read "Category" otherwise. One that says it is an id stays, and no two columns get the same name. */
function headings(columns: readonly QueryColumn[]): string[] {
  const read = (name: string) => readableLabel(name).toLowerCase(), names = columns.map((c) => c.name);
  return columns.map(({ name, kind }) => {
    if (kind !== "id" || !names.includes(`${name}.name`) || /_id$/.test(name)) return name;
    let called = `${name} id`;
    for (let n = 2; names.some((other) => read(other) === read(called)); n++) called = `${name} id ${n}`;
    return called;
  });
}

/** The table as text, the last thing that happens to it. */
export const writtenTable = (table: QueryTable): { columns: string[]; rows: ToolCell[][] } => ({ columns: headings(table.columns), rows: table.rows.map((row) => row.map((value, i) => writtenCell(table.columns[i].kind, value))) });
