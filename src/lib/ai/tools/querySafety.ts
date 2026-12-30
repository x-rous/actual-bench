import { ToolError } from "./source";

/**
 * What happens to a model's query before Actual runs it. It is not there to limit what the user may ask: names, ids, notes and every other
 * field are theirs to see. It does two things:
 *
 * 1. Keeps two fields out of what goes to an AI provider: the bank's raw record of an entry, and the bank's own number for the account.
 * 2. Has Actual do what the query says. Actual pastes some values into its SQL as they are, which breaks on "Joe's" and lets SQL in a
 *    value read any table, those two fields included; and it silently reads some filters differently from how they are written.
 */

/** Unique to `transactions` and `accounts`, so the name is enough at the end of any path. */
const BANK_FIELDS: ReadonlySet<string> = new Set(["raw_synced_data", "account_id"]);

const BANK_FIELD_HELP = "raw_synced_data and account_id hold what the bank sent and its own number for the account. Bench does not send these two to an AI; the ActualQL Queries page shows them. For the id of an account in Actual use id or account.id, for whether it is linked to a bank account_sync_source, for the bank's text imported_payee.";

type Json = Record<string, unknown>;
export type Expression = string | Json;

const isObject = (value: unknown): value is Json => !!value && typeof value === "object" && !Array.isArray(value);
const hasQuote = (value: unknown): value is string => typeof value === "string" && value.includes("'");

/** Whether a column of a result, or a path in a query, ends in one of the two bank fields. */
export const isBankField = (path: string) => BANK_FIELDS.has(path.trim().split(".").at(-1)!);

function checkedPath(path: string): string {
  if (isBankField(path)) throw new ToolError(BANK_FIELD_HELP);
  return path;
}

/** Text as the result of a function, which Actual always escapes. It does not escape text compared with an id. The length has to be given. */
const escapedText = (text: string): Json => ({ $substr: [text, 1, text.length] });

/** What a function is given, or what a field is compared with: `$field`, a plain value, or another function. */
function safeValue(value: unknown): unknown {
  if (typeof value === "string") {
    if (value.startsWith("$")) checkedPath(value.slice(1));
    return value;
  }
  // Actual pastes a list into its SQL as it is.
  if (Array.isArray(value)) throw new ToolError("A list can only be used with $oneof, or as what a function is given.");
  return isObject(value) ? safeFunction(value) : value;
}

function safeFunction(call: Json): Json {
  return Object.fromEntries(Object.entries(call).map(([name, given]) => {
    if (name === "$condition") return [name, safeFilter(given)];
    if (name === "$literal" && hasQuote(given)) return Object.entries(escapedText(given))[0];
    return [name, Array.isArray(given) ? given.map(safeValue) : safeValue(given)];
  }));
}

function safeComparison(operator: string, value: unknown): Json {
  if (operator !== "$oneof") return { [operator]: hasQuote(value) && !value.startsWith("$") ? escapedText(value) : safeValue(value) };
  if (!Array.isArray(value) || value.some((v) => v !== null && typeof v === "object")) throw new ToolError("$oneof takes a list of plain values.");
  return { $oneof: value };
}

/** The conditions on one field, each on its own: of several in one object Actual only reads the first. */
function safeConditions(field: string, given: unknown): Json[] {
  if (Array.isArray(given)) return given.flatMap((one) => safeConditions(field, one));
  if (!isObject(given)) return [{ [field]: hasQuote(given) ? safeComparison("$eq", given) : safeValue(given) }];
  const { $transform, ...operators } = given;
  const transform = $transform === undefined ? {} : { $transform: safeValue($transform) };
  return Object.entries(operators).map(([operator, value]): Json => {
    const comparison = safeComparison(operator, value);
    // Actual does not escape what is in a list, so what has an apostrophe gets a condition of its own.
    if (operator === "$oneof" && (value as unknown[]).some(hasQuote)) {
      const plain = (value as unknown[]).filter((v) => !hasQuote(v)), quoted = (value as unknown[]).filter(hasQuote);
      return { $or: [...(plain.length ? [{ [field]: { ...transform, $oneof: plain } }] : []), ...quoted.map((v) => ({ [field]: { ...transform, ...safeComparison("$eq", v) } }))] };
    }
    return { [field]: { ...transform, ...comparison } };
  });
}

/** Several conditions as one object, in the short form where every field has just one. */
function together(conditions: Json[]): Json {
  const names = conditions.flatMap(Object.keys);
  return new Set(names).size === names.length ? Object.assign({}, ...conditions) as Json : { $and: conditions };
}

/** A filter that means in Actual what it says. */
export function safeFilter(filter: unknown): Json {
  if (Array.isArray(filter)) return together(filter.map(safeFilter));
  if (!isObject(filter)) throw new ToolError("A filter is an object such as {\"cleared\":true}.");
  return together(Object.entries(filter).flatMap(([field, given]): Json[] => {
    if (field === "$and" || field === "$or") return [{ [field]: safeGroup(field, given) }];
    return safeConditions(checkedPath(field), given);
  }));
}

function safeGroup(kind: "$and" | "$or", given: unknown): Json[] {
  // The short form {"$or":{"a":1,"b":2}} means a or b.
  if (!Array.isArray(given) && !isObject(given)) throw new ToolError(`${kind} takes a list of conditions.`);
  // An empty list filters nothing, as in Actual.
  const parts = Array.isArray(given) ? given : Object.entries(given).map(([k, v]) => ({ [k]: v }));
  return parts.map((part) => {
    const safe = safeFilter(part);
    // Of {"$or":[{"a":1,"b":2}, ...]} Actual makes "a or b", where "a and b" is written.
    return kind === "$or" && Object.keys(safe).length > 1 ? { $and: Object.entries(safe).map(([k, v]) => ({ [k]: v })) } : safe;
  });
}

const safeExpression = (item: Expression): Expression => (typeof item === "string" ? checkedPath(item) : safeFunction(item));

function safeOrder(item: Expression): Expression {
  if (typeof item === "string") return checkedPath(item);
  if (Object.keys(item)[0]?.startsWith("$")) return safeFunction(item);
  Object.keys(item).forEach(checkedPath);
  return item;
}

const PLAIN_NAME = /^[\p{L}_][\p{L}\p{N}_]*$/u;

/**
 * Selected fields, grouping and order. A column may have any name, but Actual pastes names into its SQL as they are, so one that is not
 * plain ("total spent") goes out under another: `names` turns the columns of the result back. So does one called like a bank field, which
 * `safeRows` would take out, and "id", which Actual puts the id of the entry in.
 */
export function safeParts({ select, groupBy, orderBy }: { select: Expression[]; groupBy: Expression[]; orderBy: Expression[] }) {
  const names = new Map<string, string>(), taken = new Set(select.flatMap((item) => (typeof item === "string" ? [item] : Object.keys(item))));
  const another = (n: number): string => { let name = `column_${n}`; while (taken.has(name)) name = `${name}_`; taken.add(name); return name; };
  const columns = select.map((item, i): Expression => {
    if (typeof item === "string") return checkedPath(item);
    return Object.fromEntries(Object.entries(item).map(([name, value]) => {
      const sent = name.startsWith("$") || (PLAIN_NAME.test(name) && !isBankField(name) && (name !== "id" || value === "id")) ? name : another(i + 1);
      if (sent !== name) names.set(sent, name);
      return [sent, typeof value === "string" ? checkedPath(value) : safeValue(value)];
    }));
  });
  return { select: columns, groupBy: groupBy.map(safeExpression), orderBy: orderBy.map(safeOrder), names };
}

/** The rows with the columns named as they were asked for, and without the two bank fields, which `*` brings along. */
export function safeRows(rows: Json[], names: ReadonlyMap<string, string>): Json[] {
  // What Actual adds by itself gives way to a column that was asked for under the same name.
  const asked = new Set(names.values());
  return rows.map((row) => Object.fromEntries(Object.entries(row).filter(([column]) => names.has(column) || (!isBankField(column) && !asked.has(column))).map(([column, value]) => [names.get(column) ?? column, value])));
}
