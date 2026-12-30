import { daysPeriod } from "./periods";
import type { Expression } from "./querySafety";
import { withNames } from "./queryTable";
import { ToolError } from "./source";

/** Puts what a model wrote into the form Actual takes. */

const AGGREGATES = ["$sum", "$count"];
export const isFunction = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value) && Object.keys(value)[0]?.startsWith("$") === true;
export const addsUp = (value: unknown): boolean => Array.isArray(value) ? value.some(addsUp) : isFunction(value) && Object.entries(value).some(([k, v]) => AGGREGATES.includes(k) || addsUp(v));
/** A field a function works on: `$amount`, also when it was written as `amount`, and the id where every row is meant. */
export const operand = (value: unknown): unknown => (value === "*" || value === "$*" || value === 1 ? "$id" : typeof value === "string" && /^[a-z_]+(\.[a-z_]+)*$/.test(value) ? `$${value}` : value);
/** `count`, `count(*)` or `sum(amount)`, as in SQL. */
export function writtenFunction(text: string): Record<string, unknown> | null {
  const m = /^\$?(count|sum)(?:\s*\(\s*(\*|\$?[\w.]+)?\s*\))?$/i.exec(text.trim());
  if (!m) return null;
  const name = m[1].toLowerCase();
  return name === "count" ? { $count: operand(m[2] ?? "*") } : m[2] && m[2] !== "*" ? { $sum: operand(m[2]) } : null;
}
export const repaired = (value: Record<string, unknown>) => Object.fromEntries(Object.entries(value).map(([k, v]) => [k, AGGREGATES.includes(k) ? operand(v) : v]));

/**
 * The parts of a query as Actual takes them. Models know SQL better than ActualQL: they write `count(*)`, group or sort by the name they
 * gave a column, which Actual does not know, leave a field out of the grouping, which Actual answers with a wrong single row, or forget the count.
 * `said`: what was changed in more than its form.
 */
export function readyQuery({ table, select, group_by, order_by }: { table: string; select: Expression[]; group_by?: Expression[]; order_by?: Expression[] }) {
  const named = new Map<string, Record<string, unknown>>(), /** Fields that got another name, which Actual cannot group or sort by. */ aliases = new Map<string, string>();
  const ready = select.flatMap((item): Expression[] => {
    if (typeof item === "string") {
      const [, text, alias] = /^(.*?)(?:\s+as\s+(\w+))?$/i.exec(item.trim())!, fn = writtenFunction(text);
      if (!fn) return [item];
      const name = alias ?? Object.keys(fn)[0].slice(1);
      named.set(name, fn);
      return [{ [name]: fn }];
    }
    if (isFunction(item)) { const name = Object.keys(item)[0].slice(1), fn = repaired(item); named.set(name, fn); return [{ [name]: fn }]; }
    return Object.entries(item).map(([name, given]) => {
      // A field under another name is written without the sign that it has inside a function.
      const value = typeof given === "string" && /^\$[a-z_][\w.]*$/i.test(given) && !writtenFunction(given) ? given.slice(1) : given;
      if (typeof value === "string" && !writtenFunction(value)) aliases.set(name, value);
      const fn = typeof value === "string" ? writtenFunction(value) : isFunction(value) ? repaired(value) : null;
      if (fn) named.set(name, fn);
      return { [name]: fn ?? value };
    });
  });
  // Grouped with nothing added up is a count that was forgotten; without it, a model makes the numbers up.
  const said: string[] = [], labelOf = (item: Expression) => (typeof item === "string" ? item : Object.keys(item)[0]);
  if (group_by?.length && ![...named.values()].some(addsUp)) { said.push("Nothing was added up, so a count was added."); named.set("count", { $count: "$id" }); ready.push({ count: { $count: "$id" } }); }
  const adds = [...named.values()].some(addsUp);
  const known = (item: Expression): Expression => (typeof item === "string" ? named.get(item) ?? aliases.get(item) ?? item : isFunction(item) ? repaired(item) : item);
  const wanted = (group_by ?? []).map(known), groups = wanted.filter((g) => !addsUp(g)), more: string[] = [];
  if (groups.length < wanted.length) said.push("A total cannot be grouped by, so it was left out of the grouping.");
  if (adds) for (const item of ready) {
    const part = typeof item === "string" ? item : Object.values(item)[0];
    const group = typeof part === "string" ? part.replace(/^\$/, "") : (part as Record<string, unknown>);
    if (!addsUp(group) && !groups.some((g) => JSON.stringify(g) === JSON.stringify(group))) { groups.push(group); more.push(labelOf(item)); }
  }
  if (more.length) said.push(`Grouped by ${more.join(", ")}${wanted.length ? " as well" : ""}, because it stands beside a total.`);
  // Grouped by the entry itself, shown by its name: an id means nothing to a person. Asked for beside the name, it is the id that is wanted.
  const link = (item: Expression) => table === "transactions" && (item === "account" || item === "category" || item === "payee") && !ready.includes(`${item}.name`);
  const { select: shown, added } = withNames(table, ready.map((item) => (link(item) ? `${item as string}.name` : item)).filter((item, i, all) => typeof item !== "string" || all.indexOf(item) === i));
  if (groups.length) for (const item of [...shown, ...added]) if (typeof item === "string" && !groups.includes(item)) groups.push(item);
  const orders = (order_by ?? []).map((item): Expression => {
    if (typeof item !== "string" && isFunction(item)) return repaired(item);
    const [name, dir] = typeof item === "string" ? item.trim().split(/\s+/) : (Object.entries(item)[0] as [string, unknown]);
    const fn = named.get(name) ?? writtenFunction(name), way = typeof dir === "string" ? dir.toLowerCase() : undefined;
    return fn ? { ...fn, ...(way ? { $dir: way } : {}) } : way ? { [aliases.get(name) ?? name]: way } : aliases.get(name) ?? name;
  });
  return { select: shown, groupBy: groups, orderBy: orders, said };
}

const DATE_FIELDS = new Set(["date", "next_date"]);
/** One condition on a date, with periods as people and models write them ("this-year", "2026", "2026-03%") turned into days. */
function dateConditions(value: unknown, today: string, firstDayOfWeek: number): unknown[] {
  if (Array.isArray(value)) return value.flatMap((v) => dateConditions(v, today, firstDayOfWeek));
  if (typeof value === "string") return dateConditions({ $eq: value }, today, firstDayOfWeek);
  if (!value || typeof value !== "object" || "$transform" in value) return [value];
  return Object.entries(value as Record<string, unknown>).flatMap(([operator, given]): unknown[] => {
    const text = typeof given === "number" ? String(given) : given;
    if (typeof text !== "string" || !["$eq", "$gte", "$gt", "$lte", "$lt", "$like"].includes(operator)) return [{ [operator]: given }];
    const days = daysPeriod(text.replace(/[-%]+$/, ""), today, firstDayOfWeek);
    if (!days) return [];
    if (operator === "$gte") return [{ $gte: days.from }];
    if (operator === "$gt") return [{ $gt: days.to }];
    if (operator === "$lte") return [{ $lte: days.to }];
    if (operator === "$lt") return [{ $lt: days.from }];
    return days.from === days.to ? [{ $eq: days.from }] : [{ $gte: days.from }, { $lte: days.to }];
  });
}

export function readyFilter(filter: Record<string, unknown>, today: string, firstDayOfWeek = 0): Record<string, unknown> {
  // Actual compares the values of $oneof as text, so a list of numbers would silently match nothing.
  const lists: Record<string, unknown>[] = [];
  const rest = Object.fromEntries(Object.entries(filter).flatMap(([key, value]): [string, unknown][] => {
    const list = value && typeof value === "object" ? (value as { $oneof?: unknown }).$oneof : null;
    const isDate = DATE_FIELDS.has(key);
    if (Array.isArray(list) && list.length && (isDate || list.some((v) => typeof v === "number"))) {
      const { $transform } = value as { $transform?: unknown };
      lists.push({ $or: list.map((v) => { const wanted = isDate && typeof v === "number" ? String(v) : v; return readyFilter({ [key]: $transform ? { $transform, $eq: wanted } : wanted }, today, firstDayOfWeek); }) });
      return [];
    }
    if ((key === "$and" || key === "$or") && Array.isArray(value)) return [[key, value.map((v) => (v && typeof v === "object" && !Array.isArray(v) ? readyFilter(v as Record<string, unknown>, today, firstDayOfWeek) : v))]];
    if (!DATE_FIELDS.has(key) || value === null) return [[key, value]];
    const conditions = dateConditions(value, today, firstDayOfWeek);
    return conditions.length ? [[key, conditions.length === 1 ? conditions[0] : conditions]] : [];
  }));
  return lists.length ? { $and: [...(Object.keys(rest).length ? [rest] : []), ...lists] } : rest;
}

/** In Actual's budget tables a month is a number: 2026-05 is 202605. */
export const monthNumber = (day: string) => Number(day.slice(0, 7).replace("-", ""));
/** Conditions on a month as people write them: "2026-05", "this-year" or 202605. What cannot be read is refused: left out, it would count every month. */
export function budgetMonths(filter: unknown, today: string): Record<string, unknown> {
  const refused = (given: unknown) => new ToolError(`${JSON.stringify(given)} is not a month condition. Write {"month":"2026-05"}, {"month":{"$gte":"2026-01","$lte":"2026-06"}} or {"month":{"$oneof":["2026-05","2026-06"]}}, or use period.`);
  const monthsOf = (given: unknown): { from: number; to: number } => {
    const text = String(given).trim().replace(/[-%]+$/, "").replace(/^(\d{4})(\d{2})$/, "$1-$2");
    const days = text && ["string", "number"].includes(typeof given) ? daysPeriod(text, today) : null;
    if (!days) throw refused(given);
    return { from: monthNumber(days.from), to: monthNumber(days.to) };
  };
  const eachMonth = (given: unknown): number[] => {
    const { from, to } = monthsOf(given), all: number[] = [];
    for (let month = from; month <= to; month += month % 100 === 12 ? 89 : 1) all.push(month);
    return all;
  };
  const conditions = (value: unknown): Record<string, unknown>[] => {
    if (Array.isArray(value)) return value.flatMap(conditions);
    if (value === null) throw refused(value);
    return Object.entries(typeof value === "object" ? value as Record<string, unknown> : { $eq: value }).flatMap(([operator, given]): Record<string, unknown>[] => {
      if (operator === "$oneof" && Array.isArray(given)) return [{ $oneof: given.flatMap(eachMonth) }];
      if (!["$eq", "$like", "$ne", "$gt", "$gte", "$lt", "$lte"].includes(operator)) throw refused(value);
      const { from, to } = monthsOf(given);
      if (operator === "$gte" || operator === "$lt") return [{ [operator]: from }];
      if (operator === "$gt" || operator === "$lte") return [{ [operator]: to }];
      if (operator === "$ne") { if (from !== to) throw refused(value); return [{ $ne: from }]; }
      return from === to ? [{ $eq: from }] : [{ $gte: from }, { $lte: to }];
    });
  };
  return Object.fromEntries(Object.entries(filter as Record<string, unknown>).map(([key, value]): [string, unknown] => {
    if (key === "$and" || key === "$or") return [key, Array.isArray(value) ? value.map((v) => budgetMonths(v, today)) : budgetMonths(value, today)];
    return [key, key === "month" ? conditions(value) : value];
  }));
}
