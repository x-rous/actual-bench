import { fieldAt, tableNamed } from "./queryFields";
import { addsUp, isFunction, operand, writtenFunction } from "./queryForm";
import type { Expression } from "./querySafety";
import { kindOf, type QueryColumn } from "./queryTable";
import { ToolError } from "./source";

/**
 * The statistics Actual does not have. Actual only adds up and counts, so the rest is worked out here, over all entries or all rows a
 * query has and never over the ones that happen to be listed:
 *
 * - $avg, $median, $min, $max of a field: over the entries of each group. Around a total ({"$avg":{"$sum":"$amount"}}): over the rows.
 * - $share, $running, $change of a total: each row against all rows, those before it, or the one before it.
 */
const STATS = {
  avg: "avg", average: "avg", mean: "avg", median: "median", min: "min", minimum: "min", smallest: "min", max: "max", maximum: "max", largest: "max",
  share: "share", share_of_total: "share", running: "running", running_total: "running", cumulative: "running", change: "change", difference: "change",
} as const;
type Fn = (typeof STATS)[keyof typeof STATS];
/** "entries": from the entries of a group. "rows": one figure over all rows. "beside": a figure for each row that depends on the others. */
export type Stat = { name: string; fn: Fn; of: unknown; over: "entries" | "rows" | "beside" };
type Row = Record<string, unknown>;
/** The statistics the rows are sorted by, the first one first. */
export type SortBy = { name: string; desc: boolean };

const statNamed = (name: string): Fn | null => (Object.hasOwn(STATS, name.toLowerCase()) ? STATS[name.toLowerCase() as keyof typeof STATS] : null);
const holdsStat = (value: unknown): boolean => (Array.isArray(value) ? value.some(holdsStat) : isFunction(value) && Object.entries(value).some(([k, v]) => !!statNamed(k.slice(1)) || holdsStat(v)));

/** The function and what it is of, from {"$avg":"$amount"} or "avg(amount)". */
function readStat(value: unknown): { fn: Fn; of: unknown } | null {
  let fn: Fn | null = null, of: unknown;
  if (typeof value === "string") {
    const m = /^\$?(\w+)\s*\(\s*(.+?)\s*\)$/.exec(value.trim());
    fn = m && statNamed(m[1]); of = m?.[2];
  } else if (isFunction(value)) {
    const [key, given] = Object.entries(value)[0];
    fn = statNamed(key.slice(1)); of = Array.isArray(given) && given.length === 1 ? given[0] : given;
    if (!fn && holdsStat(value)) throw new ToolError("$avg, $median, $min, $max, $share, $running and $change stand on their own, not inside another function. Select them under a name, and use calculate for the rest.");
  }
  if (!fn) return null;
  if (holdsStat(of) || readStat(typeof of === "string" ? of : null)) throw new ToolError("A statistic of a statistic cannot be worked out in one query.");
  of = typeof of === "string" ? writtenFunction(of) ?? operand(of) : of;
  if (of === null || of === undefined || of === "") throw new ToolError(`$${fn} needs a field, such as {"$${fn}":"$amount"}.`);
  return { fn, of };
}

type Asked = { table: string; select: Expression[]; group_by?: Expression[]; order_by?: Expression[] };
/** Takes the statistics out of a query and leaves in their place what they are worked out from, which Actual can give. */
export function takeStats({ table, select, group_by, order_by }: Asked): Asked & { select: Expression[]; stats: Stat[]; sortBy: SortBy[]; said: string[] } {
  const stats: Stat[] = [], said: string[] = [], used = new Set<string>();
  const totalled = !!group_by?.length || select.some((item) => (typeof item === "string" ? !!writtenFunction(item) : !holdsStat(Object.values(item)) && addsUp(Object.values(item))));
  const put = (name: string, { fn, of }: { fn: Fn; of: unknown }): Expression => {
    let own = name; for (let n = 2; used.has(own); n += 1) own = `${name}_${n}`;
    used.add(own);
    const beside = fn === "share" || fn === "running" || fn === "change", over = beside ? "beside" : addsUp(of) ? "rows" : "entries";
    if (over === "rows" && !group_by?.length) throw new ToolError(`$${fn} of a total needs a grouping, such as "group_by":[{"$month":"$date"}] for a figure per month.`);
    // Beside groups only a total makes sense.
    const base = beside && totalled && !addsUp(of) ? { $sum: of } : of;
    if (base !== of) said.push(`${own} is worked out from the sum of ${String(typeof of === "string" ? of.slice(1) : "it")} in each row.`);
    stats.push({ name: own, fn, of: base, over });
    if (over === "entries") return { [own]: { $count: "$id" } };
    return { [own]: typeof base === "string" ? base.replace(/^\$/, "") : base } as Expression;
  };
  const left = select.flatMap((item): Expression[] => {
    if (typeof item === "string") {
      const [, text, alias] = /^(.*?)(?:\s+as\s+(\w+))?$/i.exec(item.trim())!, stat = readStat(text);
      return [stat ? put(alias ?? stat.fn, stat) : item];
    }
    if (isFunction(item)) { const stat = readStat(item); return [stat ? put(stat.fn, stat) : item]; }
    return Object.entries(item).map(([name, value]) => { const stat = readStat(value); return stat ? put(name, stat) : { [name]: value }; });
  });
  if (!stats.length) return { table, select, group_by, order_by, stats, sortBy: [], said };
  const named = (item: Expression): { name: string; desc: boolean } | null => {
    if (typeof item === "string") { const [name, dir] = item.trim().split(/\s+/); const direct = stats.some((s) => s.name === name) ? name : readName(item); return direct ? { name: direct, desc: dir?.toLowerCase() === "desc" } : null; }
    if (isFunction(item)) { const { $dir, ...fn } = item, name = readName(fn); return name ? { name, desc: String($dir).toLowerCase() === "desc" } : null; }
    const [[name, dir]] = Object.entries(item);
    return stats.some((s) => s.name === name) ? { name, desc: String(dir).toLowerCase() === "desc" } : null;
  };
  const readName = (value: unknown): string | null => { const stat = readStat(value); if (!stat) return null; const found = stats.find((s) => s.fn === stat.fn && JSON.stringify(s.of) === JSON.stringify(stat.of)); if (!found) throw new ToolError(`To sort by $${stat.fn}, select it under a name and sort by that name.`); return found.name; };
  if (group_by?.some((item) => named(item))) throw new ToolError("A statistic cannot be grouped by. Group by a field or by {\"$month\":\"$date\"}.");
  const orders = (order_by ?? []).map((item) => ({ item, by: named(item) })), sortBy = orders.flatMap((o) => o.by ?? []);
  if (orders.slice(0, sortBy.length).some((o) => !o.by)) throw new ToolError("Sort by the statistics first, or by the other fields only.");
  const single = sortBy.find((by) => stats.find((s) => s.name === by.name)!.over === "rows");
  if (single) throw new ToolError(`${single.name} is one figure for all rows, so nothing can be sorted by it.`);
  return { table, select: left, group_by, order_by: orders.filter((o) => !o.by).map((o) => o.item), stats, sortBy, said };
}

/** Whether a grouping or an order goes by time. */
export function isTime(table: string, item: unknown): boolean {
  if (typeof item === "string") { const type = fieldAt(tableNamed(table), item)?.type; return type === "date" || type === "month"; }
  return isFunction(item) && ["$month", "$year", "$day"].includes(Object.keys(item)[0]);
}

const isNumber = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);
function summary(fn: Fn, name: string, given: readonly unknown[]): number | string | null {
  const values = given.filter((v) => v !== null && v !== undefined);
  if (!values.length) return null;
  if (fn === "min" || fn === "max") {
    if (!values.every(isNumber) && !values.every((v) => typeof v === "string")) throw new ToolError(`${name} needs numbers, dates or text.`);
    return (values as (number | string)[]).reduce((a, b) => ((fn === "min" ? b < a : b > a) ? b : a));
  }
  if (!values.every(isNumber)) throw new ToolError(`${name} needs numbers, such as $amount.`);
  if (fn === "avg") return values.reduce((a, b) => a + b, 0) / values.length;
  const sorted = [...values].sort((a, b) => a - b), middle = sorted.length >> 1;
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

/** What holds the groups of a row while the statistics are worked out. */
export const GROUP = "bench_group_", VALUE = "bench_value_", SUMMED = "bench_summed_";
const keyOf = (row: Row, names: readonly string[]) => JSON.stringify(names.map((n) => row[n] ?? null));

/** What each statistic is written as. */
export function statKinds(table: string, stats: readonly Stat[]): Map<string, QueryColumn["kind"]> {
  return new Map(stats.map((s) => [s.name, s.fn === "share" ? "percent" : kindOf(table, typeof s.of === "string" ? s.of.replace(/^\$/, "") : s.of)]));
}

/** `rows`: all rows of the query, in its order. `entries`: all it was made from, where a statistic needs them. */
export function workOut({ table, rows, entries, stats, groupBy, backwards, sortBy, sums = [] }: { table: string; rows: Row[]; entries: Row[] | null; stats: readonly Stat[]; groupBy: readonly Expression[]; /** The newest row comes first. */ backwards: boolean; sortBy: readonly SortBy[]; /** Totals of Actual beside the statistics, and where the entries hold what they add up. */ sums?: readonly { name: string; value: string }[] }): { rows: Row[]; overall: Map<string, number | string | null> } {
  const kinds = statKinds(table, stats), groups = groupBy.map((_, i) => `${GROUP}${i}`), times = groups.filter((_, i) => isTime(table, groupBy[i])), others = groups.filter((g) => !times.includes(g));
  // An average of cents is rounded when it is written; that of anything else to two decimals here.
  const rounded = (name: string, value: number | string | null) => (typeof value === "number" && kinds.get(name) !== "amount" ? Math.round(value * 100) / 100 : value);
  const out = rows.map((row) => ({ ...row })), overall = new Map<string, number | string | null>();

  const own = stats.filter((s) => s.over === "entries");
  if (own.length) {
    const of = new Map<string, Row[]>();
    for (const entry of entries ?? []) { const key = keyOf(entry, groups), list = of.get(key); if (list) list.push(entry); else of.set(key, [entry]); }
    for (const row of out) {
      const mine = of.get(keyOf(row, groups)) ?? [];
      // The entries are read after the totals: an amount changed in between would give a total and an average that do not belong together.
      for (const { name, value } of sums) if (Math.abs(Number(row[name] ?? 0) - mine.reduce((n, e) => n + Number(e[value] ?? 0), 0)) > 0.005) throw new ToolError("The budget changed while it was read. Call again.");
      for (const s of own) {
        // The count stands where the statistic comes: Actual's and that of the entries read are the same, unless something changed in between.
        if (Number(row[s.name] ?? 0) !== mine.length) throw new ToolError("The budget changed while it was read. Call again.");
        row[s.name] = rounded(s.name, summary(s.fn, s.name, mine.map((e) => e[`${VALUE}${own.indexOf(s)}`])));
      }
    }
  }
  for (const s of stats.filter((x) => x.over === "rows")) { overall.set(s.name, rounded(s.name, summary(s.fn, s.name, rows.map((r) => r[s.name])))); for (const row of out) delete row[s.name]; }

  // Months follow one another whatever the rows are sorted by, and each category or payee beside them has months of its own.
  const inTime = out.map((row, i) => ({ row, i }));
  if (times.length) inTime.sort((a, b) => { for (const t of times) { const [x, y] = [a.row[t], b.row[t]] as [string, string]; if (x !== y) return (x ?? "") < (y ?? "") ? -1 : 1; } return a.i - b.i; });
  else if (backwards) inTime.reverse();
  for (const s of stats.filter((x) => x.over === "beside")) {
    const values = rows.map((r) => { const v = r[s.name]; if (v !== null && v !== undefined && !isNumber(v)) throw new ToolError(`${s.name} needs numbers, such as {"$sum":"$amount"}.`); return v ?? null; });
    const total = values.reduce<number>((n, v) => n + (v ?? 0), 0), before = new Map<string, number | null>();
    for (const { row, i } of inTime) {
      const value = values[i], key = times.length ? keyOf(row, others) : "", last = before.get(key);
      if (s.fn === "share") row[s.name] = value === null || total === 0 ? null : (value / total) * 100;
      else if (s.fn === "running") { const sum = (last ?? 0) + (value ?? 0); row[s.name] = sum; before.set(key, sum); }
      else { row[s.name] = value === null || last === null || last === undefined ? null : value - last; before.set(key, value); }
    }
  }
  if (sortBy.length) out.sort((a, b) => {
    for (const { name, desc } of sortBy) { const way = desc ? -1 : 1, [x, y] = [a[name], b[name]] as (number | null)[]; if (x !== y) return x === null ? 1 : y === null ? -1 : x < y ? -way : way; }
    return 0;
  });
  return { rows: out, overall };
}

/** What has to be known to read the statistics right. */
export function statNotes({ table, stats, groupBy, rows, today }: { table: string; stats: readonly Stat[]; groupBy: readonly Expression[]; rows: readonly Row[]; today: string }): string[] {
  const at = groupBy.findIndex((g) => isTime(table, g)), byTime = at >= 0, has = (...fns: Fn[]) => stats.some((s) => s.over !== "entries" && fns.includes(s.fn)), notes: string[] = [];
  const others = groupBy.filter((g, i) => i !== at && typeof g === "string" && !isTime(table, g));
  if (byTime && has("avg", "median", "min", "max", "running", "change")) {
    const now = [today, today.slice(0, 7), today.slice(0, 4), Number(today.slice(0, 7).replace("-", ""))];
    notes.push("A month or year without entries has no row, so it is not in an average, and a change is from the row before it.");
    if (rows.some((r) => now.includes(r[`${GROUP}${at}`] as string))) notes.push("The latest one is not over yet, and is counted as it is now.");
  }
  if (byTime && others.length && has("running", "change")) notes.push(`Running totals and changes are for each ${others.join(" and ")} on its own.`);
  const share = stats.find((s) => s.fn === "share");
  if (share) { const values = rows.map((r) => Number(r[share.name] ?? 0)); if (values.some((v) => v > 0) && values.some((v) => v < 0)) notes.push("Money in and money out are both in the total, so shares can be negative or over 100%. Filter one of them for plain shares."); }
  return notes;
}
