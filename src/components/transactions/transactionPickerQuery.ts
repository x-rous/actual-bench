import { tagStyle } from "@/lib/tagColor";
import { runQuery, tagsInNote } from "@/lib/api/query";
import { escapeLike } from "@/lib/actual/like";
import { ruleConditionSchema, ruleMatches, ruleWhere, tagsOf, type ConditionSet } from "@/lib/transactions/conditions";
import type { ConnectionInstance } from "@/store/connection";

/** One Actual transaction as the picker returns it. `amountMinor` is signed integer minor units. */
export type PickedTransaction = {
  id: string; accountId: string; accountName: string; date: string; amountMinor: number;
  payeeId: string | null; payeeName: string | null; categoryId: string | null; categoryName: string | null;
  notes: string | null; /** Set when the row is one leg of a transfer. */ transferId: string | null;
};
/** Restrictions a caller imposes; the user cannot lift them. */
export type PickerConstraints = {
  /** Accounts that never appear (for example the asset book accounts). */
  excludeAccountIds?: string[];
  amountSign?: "positive" | "negative";
  excludeTransfers?: boolean;
  /** Only rows that are one leg of a transfer. */
  transfersOnly?: boolean;
  /** Only rows that carry a category. */
  requireCategory?: boolean;
  /** An extra ActualQL condition ANDed with everything else (for example a saved rule's conditions). */
  where?: object;
  /** Leave out every transaction whose payee is a transfer payee, even one with no linked counterpart (`excludeTransfers` only leaves out linked pairs). */
  excludeTransferPayees?: boolean;
  /** Leave out Actual's starting balances: rows it flagged (`starting_balance_flag`) and, for imported budgets, rows whose payee is named "Starting Balance". */
  excludeStartingBalance?: boolean;
  /** Exact transaction membership, fetched in bounded ID batches. */
  namedIds?: string[];
  /** Transactions that never appear (a few, each becomes a condition). */
  excludeIds?: string[];
  /** "Uncategorized" leaves out what needs no category: transfers inside the budget, and off-budget accounts. */
  needsCategory?: boolean;
  /** The list comes from a page where "Uncategorized" is everything without a category, so it stays that here. */
  anyWithoutCategory?: boolean;
  /** Splits whose own text has the search words: all their lines count as found. */
  searchParentIds?: string[];
};

export type DatePreset = "30d" | "90d" | "this-month" | "last-month" | "this-year" | "last-year" | "all" | "custom";
/** A set of ids with an "is" / "is not" switch. */
export type IdFilter = { ids: string[]; not: boolean };
/** What the user has chosen in the picker. Amounts are absolute integer minor units (the sign is the Type filter's job). */
export type PickerFilterState = {
  search: string;
  date: { preset: DatePreset; from?: string; to?: string };
  amount: { mode: "any" | "equals" | "between" | "more" | "less"; a?: number; b?: number };
  type: "all" | "expenses" | "income";
  transfers: "include" | "exclude" | "only";
  accounts: IdFilter;
  categories: IdFilter & { uncategorized: boolean };
  payees: IdFilter & { none: boolean };
  /** Tag names with their `#`, lower case. `match` is Any / All; `none` adds "No tags"; `not` inverts the whole tag test. */
  tags: { names: string[]; match: "any" | "all"; none: boolean; not: boolean };
  /** The Advanced conditions (Actual-style field → operation → value); incomplete ones are ignored. */
  advanced: ConditionSet | null;
};
export const emptyFilterState = (override: Partial<PickerFilterState> = {}): PickerFilterState => ({
  search: "", date: { preset: "all" }, amount: { mode: "any" }, type: "all", transfers: "include",
  accounts: { ids: [], not: false }, categories: { ids: [], not: false, uncategorized: false }, payees: { ids: [], not: false, none: false },
  tags: { names: [], match: "any", none: false, not: false }, advanced: null, ...override,
});
export const PICKER_PAGE_SIZE = 500;
const FIELDS = ["id", "date", "amount", "account", "account.name", "payee", "payee.name", "category", "category.name", "notes", "transfer_id"] as const;

const isoDay = (date: Date) => date.toISOString().slice(0, 10);
const daysBefore = (today: string, days: number) => isoDay(new Date(Date.parse(`${today}T00:00:00Z`) - days * 86_400_000));
/** The inclusive `YYYY-MM-DD` range a date filter means today; either end is absent when open. */
export function resolveDateRange(date: PickerFilterState["date"], today: string): { from?: string; to?: string } {
  const year = Number(today.slice(0, 4));
  switch (date.preset) {
    case "30d": return { from: daysBefore(today, 30), to: today };
    case "90d": return { from: daysBefore(today, 90), to: today };
    case "this-month": case "last-month": {
      const month = new Date(Date.UTC(year, Number(today.slice(5, 7)) - (date.preset === "this-month" ? 1 : 2), 1));
      return { from: isoDay(month), to: isoDay(new Date(Date.UTC(month.getUTCFullYear(), month.getUTCMonth() + 1, 0))) };
    }
    case "this-year": return { from: `${year}-01-01`, to: today };
    case "last-year": return { from: `${year - 1}-01-01`, to: `${year - 1}-12-31` };
    case "custom": return { ...(date.from ? { from: date.from } : {}), ...(date.to ? { to: date.to } : {}) };
    default: return {};
  }
}

/** What a search box term can also mean: an amount (either sign unless typed with one) or a month / day. */
export function parseSearchTerm(term: string): { amountMinor: number | null; signed: boolean; datePrefix: string | null } {
  const text = term.trim();
  const plain = text.replace(/,/g, "");
  const amount = /^[+-]?\d+(\.\d{1,2})?$/.test(plain) && (!text.includes(",") || /^[+-]?\d{1,3}(,\d{3})+(\.\d{1,2})?$/.test(text));
  return {
    amountMinor: amount ? Math.round(Math.abs(Number(plain)) * 100) : null,
    signed: amount && /^[+-]/.test(plain),
    datePrefix: /^\d{4}-\d{2}(-\d{2})?$/.test(text) ? text : null,
  };
}
/** A month (`2026-10`) or a day (`2026-10-05`) as a date condition. Actual's dates cannot be matched with LIKE, so a month is a range. */
export function dateMatch(prefix: string): object {
  if (prefix.length === 10) return { date: prefix };
  const [y, m] = prefix.split("-").map(Number);
  return { $and: [{ date: { $gte: `${prefix}-01` } }, { date: { $lte: `${prefix}-${String(new Date(Date.UTC(y, m, 0)).getUTCDate()).padStart(2, "0")}` } }] };
}
export { tagsOf };
const validConditions = (set: ConditionSet | null): ConditionSet | null => {
  if (!set) return null;
  const conditions = set.conditions.filter((c) => ruleConditionSchema.safeParse(c).success);
  return conditions.length ? { match: set.match, conditions } : null;
};
/** Everything that needs a category and has none, as Actual counts it, and the opposite. */
export const UNCATEGORIZED = { $and: [{ category: null }, { "account.offbudget": false }, { $or: [{ "payee.transfer_acct": null }, { "payee.transfer_acct.offbudget": true }] }] };
const NEEDS_NONE = { $or: [{ category: { $ne: null } }, { "account.offbudget": true }, { $and: [{ "payee.transfer_acct": { $ne: null } }, { "payee.transfer_acct.offbudget": false }] }] };
const notEqualAny = (field: string, ids: string[], nullable: boolean) => ({ $and: ids.map((id) => nullable ? { $or: [{ [field]: null }, { [field]: { $ne: id } }] } : { [field]: { $ne: id } }) });

/**
 * ActualQL filter for the picker. Everything the query language can express is pushed into it; "is not" on a payee or
 * category keeps rows that have none. Tag tests are a superset here and exact in `rowMatchesState`. Split parents are
 * never returned (`splits: "inline"` yields the real child rows), so a parent and its children can never both be picked.
 */
export function buildSearchFilter(state: PickerFilterState, constraints: PickerConstraints = {}, today = isoDay(new Date())) {
  const and: object[] = [];
  const { from, to } = resolveDateRange(state.date, today);
  if (from) and.push({ date: { $gte: from } });
  if (to) and.push({ date: { $lte: to } });
  if (state.accounts.ids.length) and.push(state.accounts.not ? notEqualAny("account", state.accounts.ids, false) : { account: { $oneof: state.accounts.ids } });
  for (const id of constraints.excludeAccountIds ?? []) and.push({ account: { $ne: id } });
  const cats = state.categories, bare = constraints.needsCategory ? UNCATEGORIZED : { category: null };
  if (cats.ids.length || cats.uncategorized) {
    if (cats.not) { if (cats.ids.length) and.push(notEqualAny("category", cats.ids, true)); if (cats.uncategorized) and.push(constraints.needsCategory ? NEEDS_NONE : { category: { $ne: null } }); }
    else if (!cats.uncategorized) and.push({ category: { $oneof: cats.ids } });
    else and.push(cats.ids.length ? { $or: [{ category: { $oneof: cats.ids } }, bare] } : bare);
  }
  const payees = state.payees;
  if (payees.ids.length || payees.none) {
    if (payees.not) { if (payees.ids.length) and.push(notEqualAny("payee", payees.ids, true)); if (payees.none) and.push({ payee: { $ne: null } }); }
    else if (!payees.none) and.push({ payee: { $oneof: payees.ids } });
    else and.push(payees.ids.length ? { $or: [{ payee: { $oneof: payees.ids } }, { payee: null }] } : { payee: null });
  }
  if (constraints.amountSign === "positive" || state.type === "income") and.push({ amount: { $gt: 0 } });
  if (constraints.amountSign === "negative" || state.type === "expenses") and.push({ amount: { $lt: 0 } });
  const { mode, a = 0, b = 0 } = state.amount;
  if (mode === "equals") and.push({ $or: [{ amount: a }, { amount: -a }] });
  if (mode === "between") and.push({ $or: [{ $and: [{ amount: { $gte: Math.min(a, b) } }, { amount: { $lte: Math.max(a, b) } }] }, { $and: [{ amount: { $lte: -Math.min(a, b) } }, { amount: { $gte: -Math.max(a, b) } }] }] });
  if (mode === "more") and.push({ $or: [{ amount: { $gt: a } }, { amount: { $lt: -a } }] });
  if (mode === "less") and.push({ $and: [{ amount: { $lt: a } }, { amount: { $gt: -a } }] });
  if (constraints.excludeTransfers || state.transfers === "exclude") and.push({ transfer_id: null });
  if (constraints.transfersOnly || state.transfers === "only") and.push({ transfer_id: { $ne: null } });
  if (constraints.requireCategory) and.push({ category: { $ne: null } });
  if (state.tags.names.length && !state.tags.not && !state.tags.none) {
    const likes = state.tags.names.map((tag) => ({ notes: { $like: `%${escapeLike(tag)}%` } }));
    and.push(state.tags.match === "all" ? { $and: likes } : { $or: likes });
  }
  const advanced = validConditions(state.advanced);
  const where = advanced ? ruleWhere(advanced) : undefined;
  if (where) and.push(where);
  if (constraints.excludeTransferPayees) and.push({ "payee.transfer_acct": null });
  if (constraints.excludeStartingBalance) {
    and.push({ $or: [{ starting_balance_flag: false }, { starting_balance_flag: null }] });
    and.push({ $or: [{ payee: null }, { "payee.name": { $ne: "Starting Balance" } }] });
  }
  for (const id of constraints.excludeIds ?? []) and.push({ id: { $ne: id } });
  if (constraints.where) and.push(constraints.where);
  const term = state.search.trim();
  if (term) {
    const like = `%${escapeLike(term)}%`; const parsed = parseSearchTerm(term);
    and.push({ $or: [{ "payee.name": { $like: like } }, { "category.name": { $like: like } }, { "account.name": { $like: like } }, { notes: { $like: like } },
      ...(parsed.amountMinor !== null ? [{ amount: parsed.amountMinor }, { amount: -parsed.amountMinor }].filter((c) => !parsed.signed || (/^-/.test(term.trim()) ? c.amount < 0 : c.amount > 0)) : []),
      ...(parsed.datePrefix ? [dateMatch(parsed.datePrefix)] : []), ...(constraints.searchParentIds?.length ? [{ parent_id: { $oneof: constraints.searchParentIds } }] : [])] });
  }
  return { $and: and };
}
/** The tests ActualQL cannot make exactly: complete tag tokens (Any / All / none / not) and the Advanced conditions. */
export function rowMatchesState(row: PickedTransaction, state: PickerFilterState, /** The search words are in the split it is a line of. */ inSplit = false): boolean {
  // A search with % or _ is checked again here against the text it should be in, so that it never counts as any text.
  const term = state.search.trim().toLocaleLowerCase();
  if (!inSplit && /[%_]/.test(term) && ![row.payeeName, row.categoryName, row.accountName, row.notes].some((field) => field?.toLocaleLowerCase().includes(term))) return false;
  const { names, match, none, not } = state.tags;
  if (names.length || none) {
    // A tag as Actual reads it runs up to the next space, so "#trip.2026" is found too.
    const have = new Set(tagsOf(row.notes)), whole = new Set([...tagsInNote(row.notes ?? "")].map((t) => `#${t.toLocaleLowerCase()}`)), carries = (n: string) => have.has(n) || whole.has(n);
    const named = names.length ? (match === "all" ? names.every(carries) : names.some(carries)) : false;
    const hit = named || (none && have.size === 0);
    if (not ? hit : !hit) return false;
  }
  const advanced = validConditions(state.advanced);
  return !advanced || ruleMatches(advanced, row);
}
export function buildPickerQuery(state: PickerFilterState, constraints: PickerConstraints = {}, today?: string, offset = 0, limit = PICKER_PAGE_SIZE) {
  return { ActualQLquery: { table: "transactions", options: { splits: "inline" }, filter: buildSearchFilter(state, constraints, today), select: [...FIELDS, ...(constraints.searchParentIds?.length ? ["parent_id"] : [])], orderBy: [{ date: "desc" }, { id: "desc" }], limit, ...(offset ? { offset } : {}) } };
}
const text = (v: unknown) => (typeof v === "string" && v.length > 0 ? v : null);
export function parsePickerRows(response: { data?: unknown } | null | undefined): PickedTransaction[] {
  if (!response || !Array.isArray(response.data)) throw new Error("The transaction query returned an invalid response");
  const rows: PickedTransaction[] = [];
  for (const raw of response.data as Record<string, unknown>[]) {
    const id = text(raw.id), date = text(raw.date), accountId = text(raw.account);
    if (!id || !date || !accountId || typeof raw.amount !== "number" || !Number.isSafeInteger(raw.amount)) continue;
    rows.push({ id, date, accountId, accountName: text(raw["account.name"]) ?? "Unknown account", amountMinor: raw.amount, payeeId: text(raw.payee), payeeName: text(raw["payee.name"]),
      categoryId: text(raw.category), categoryName: text(raw["category.name"]), notes: text(raw.notes), transferId: text(raw.transfer_id) });
  }
  return rows;
}
/** One page of matches. `fetched` is how many rows Actual returned (a full page means there may be more); `rows` are those that also pass the exact client-side tests. */
export async function fetchPickerPage(connection: ConnectionInstance, state: PickerFilterState, constraints: PickerConstraints, today: string, offset: number, limit = PICKER_PAGE_SIZE): Promise<{ rows: PickedTransaction[]; fetched: number }> {
  const response = await runQuery<{ data: unknown }>(connection, buildPickerQuery(state, constraints, today, offset, limit)), all = parsePickerRows(response);
  const splits = new Set(constraints.searchParentIds), lines = new Set(splits.size ? (response.data as { id: string; parent_id?: string }[]).flatMap((r) => (r.parent_id && splits.has(r.parent_id) ? [r.id] : [])) : []);
  return { rows: all.filter((r) => rowMatchesState(r, state, lines.has(r.id))), fetched: all.length };
}
/** The different notes that have a # in them, so that reading the tags stays small. */
async function notesWithTags(connection: ConnectionInstance): Promise<string[]> {
  const response = await runQuery<{ data: unknown }>(connection, { ActualQLquery: { table: "transactions", filter: { notes: { $like: "%#%" } }, groupBy: ["notes"], select: ["notes"], limit: 50_000 } });
  if (!response || !Array.isArray(response.data)) throw new Error("The tag query returned an invalid response");
  return (response.data as { notes?: unknown }[]).flatMap(({ notes }) => (typeof notes === "string" ? [notes] : []));
}
/** Tags as they are listed: those that start with a number, such as months, the latest first, then the words. */
export function byTag(a: string, b: string): number {
  const digits = [a, b].map((t) => /^#?\d/.test(t));
  return digits[0] && digits[1] ? b.localeCompare(a, undefined, { numeric: true }) : digits[0] ? -1 : digits[1] ? 1 : a.localeCompare(b);
}
/** The tags to choose from: those that were made, and those that are only written in notes. */
export function tagChoices(made: { id: string; name: string; color?: string | null }[], written: Iterable<string>) {
  const all = new Map(made.map((t) => [t.id, t.name])), colors = new Map(made.map((t) => [t.id, t.color ?? undefined]));
  for (const tag of written) if (!all.has(tag)) all.set(tag, tag);
  return [...all].sort((a, b) => byTag(a[1], b[1])).map(([id, name]) => ({ id, name, color: tagStyle(colors.get(id)).backgroundColor }));
}
/** Every `#tag` used in any transaction's Notes (lower case). */
export const fetchNoteTags = async (connection: ConnectionInstance): Promise<string[]> => [...new Set((await notesWithTags(connection)).flatMap((n) => tagsOf(n)))].sort();
/** The same without the #, written as they are in the notes. */
export const fetchTagNames = async (connection: ConnectionInstance): Promise<string[]> => [...new Set((await notesWithTags(connection)).flatMap((n) => [...tagsInNote(n)]))];

// ─── Charts: aggregates over the same filter ─────────────────────────────────

/** What the user picked in the charts above the list. It narrows the list and the other charts, on top of the filters. */
export type InsightPicks = { categories: string[]; uncategorized: boolean; accounts: string[]; payees: string[]; noPayee: boolean; months: string[]; /** Weeks, by their Monday (`2026-07-27`). */ weeks: string[] };
export const emptyPicks = (): InsightPicks => ({ categories: [], uncategorized: false, accounts: [], payees: [], noPayee: false, months: [], weeks: [] });
export const hasPicks = (p: InsightPicks) => !!(p.categories.length || p.uncategorized || p.accounts.length || p.payees.length || p.noPayee || p.months.length || p.weeks.length);
export type FacetDim = "category" | "account" | "payee" | "month" | "day";

/** `YYYY-MM-DD` plus a number of days, in UTC so a daylight-saving change never moves a date. */
export function addDays(day: string, days: number): string {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}
/** The Monday of the week a day falls in. */
export function weekStart(day: string): string {
  const back = (new Date(`${day}T00:00:00Z`).getUTCDay() + 6) % 7;
  return addDays(day, 0 - back);
}
const weekMatch = (monday: string): object => ({ $and: [{ date: { $gte: monday } }, { date: { $lte: addDays(monday, 6) } }] });

/** The picks as one ActualQL condition. A chart leaves out its own dimension (`skip`), so its other rows stay visible to pick. */
export function picksWhere(picks: InsightPicks, skip?: FacetDim): object | undefined {
  const and: object[] = [];
  if (skip !== "category" && (picks.categories.length || picks.uncategorized)) {
    and.push(!picks.uncategorized ? { category: { $oneof: picks.categories } } : picks.categories.length ? { $or: [{ category: { $oneof: picks.categories } }, { category: null }] } : { category: null });
  }
  if (skip !== "account" && picks.accounts.length) and.push({ account: { $oneof: picks.accounts } });
  if (skip !== "payee" && (picks.payees.length || picks.noPayee)) {
    and.push(!picks.noPayee ? { payee: { $oneof: picks.payees } } : picks.payees.length ? { $or: [{ payee: { $oneof: picks.payees } }, { payee: null }] } : { payee: null });
  }
  if (skip !== "month" && picks.months.length) and.push({ $or: picks.months.map(dateMatch) });
  if (skip !== "day" && picks.weeks.length) and.push({ $or: picks.weeks.map(weekMatch) });
  return and.length ? { $and: and } : undefined;
}
/** The caller's constraints with the picks added as one more fixed condition. */
export function withPicks(constraints: PickerConstraints, picks: InsightPicks, skip?: FacetDim): PickerConstraints {
  const extra = picksWhere(picks, skip);
  return extra ? { ...constraints, where: constraints.where ? { $and: [constraints.where, extra] } : extra } : constraints;
}

/** One total. For category, account and payee the totals are by month too (`month`), so averages can leave out a partial month. */
export type FacetRow = { key: string | null; amountMinor: number; count: number; month?: string; /** Of the entries without a category, how many are transfers, which need none. */ transfers?: number };
/** Total and number of matches by category, account, payee or month, for the same filter the list uses. */
export async function fetchFacet(connection: ConnectionInstance, state: PickerFilterState, constraints: PickerConstraints, today: string, dim: FacetDim): Promise<FacetRow[]> {
  const month = { $month: "$date" };
  const response = await runQuery<{ data: unknown }>(connection, { ActualQLquery: {
    table: "transactions", filter: buildSearchFilter(state, constraints, today),
    groupBy: dim === "month" ? [month] : dim === "day" ? ["date"] : [dim, month],
    select: [dim === "month" ? { month } : dim === "day" ? "date" : dim, ...(dim === "month" || dim === "day" ? [] : [{ month }]), { amt: { $sum: "$amount" } }, { n: { $count: "$id" } }],
  } });
  if (!response || !Array.isArray(response.data)) throw new Error("The chart query returned an invalid response");
  const rows: FacetRow[] = [], moved = new Map<string, number>();
  if (dim === "category" && (response.data as Record<string, unknown>[]).some((r) => !r.category)) {
    const only = { category: null, transfer_id: { $ne: null } }, found = await runQuery<{ data: unknown }>(connection, { ActualQLquery: { table: "transactions", filter: buildSearchFilter(state, { ...constraints, where: constraints.where ? { $and: [constraints.where, only] } : only }, today), groupBy: [month], select: [{ month }, { n: { $count: "$id" } }] } });
    for (const r of Array.isArray(found?.data) ? (found.data as Record<string, unknown>[]) : []) if (typeof r.month === "string" && typeof r.n === "number") moved.set(r.month, r.n);
  }
  for (const raw of response.data as Record<string, unknown>[]) {
    const key = raw[dim === "month" ? "month" : dim === "day" ? "date" : dim];
    if (typeof raw.amt !== "number" || typeof raw.n !== "number") continue;
    rows.push({ key: typeof key === "string" && key ? key : null, amountMinor: raw.amt, count: raw.n, ...(dim !== "month" && dim !== "day" && typeof raw.month === "string" ? { month: raw.month } : {}), ...(!key && typeof raw.month === "string" && moved.has(raw.month) ? { transfers: moved.get(raw.month) } : {}) });
  }
  return rows;
}

// ─── Charts that must be exact ───────────────────────────────────────────────

/**
 * Tags, a search containing % or _, and Advanced conditions cannot be tested exactly inside ActualQL (the query only gets close),
 * so the list checks them again on the rows. The charts must then be built from those same rows to add up to the list.
 */
export function needsExactRows(state: PickerFilterState): boolean {
  return !!(state.tags.names.length || state.tags.none || /[%_]/.test(state.search) || validConditions(state.advanced));
}

/** The most entries read to build exact charts. Beyond it the charts are not shown, because they could not be exact. */
export const EXACT_ROW_CAP = 40 * PICKER_PAGE_SIZE;

/** Every row matching the filter (after the exact tests), or `truncated` when there are more than the cap. */
export async function fetchAllRows(connection: ConnectionInstance, state: PickerFilterState, constraints: PickerConstraints, today: string): Promise<{ rows: PickedTransaction[]; truncated: boolean }> {
  const rows: PickedTransaction[] = [];
  for (let offset = 0; offset < EXACT_ROW_CAP; offset += PICKER_PAGE_SIZE) {
    const page = await fetchPickerPage(connection, state, constraints, today, offset);
    rows.push(...page.rows);
    if (page.fetched < PICKER_PAGE_SIZE) return { rows, truncated: false };
  }
  // The last page was full: it is the cap only if one more row exists, so one more page is asked for before saying there are more.
  const probe = await fetchPickerPage(connection, state, constraints, today, EXACT_ROW_CAP);
  // More rows exist past the cap only if that page matched something, or was full (and so may be followed by more); a short page whose rows
  // all fail the exact tests ends the data with nothing beyond the cap.
  return { rows, truncated: probe.rows.length > 0 || probe.fetched >= PICKER_PAGE_SIZE };
}

/** The same totals `fetchFacet` returns, computed from rows, with the chart selections applied except those of `dim`. */
export function facetFromRows(rows: readonly PickedTransaction[], picks: InsightPicks, dim: FacetDim): FacetRow[] {
  const cats = new Set(picks.categories), accs = new Set(picks.accounts), payees = new Set(picks.payees), months = new Set(picks.months), weeks = new Set(picks.weeks);
  const out = new Map<string | null, FacetRow>();
  for (const r of rows) {
    if (dim !== "category" && (cats.size || picks.uncategorized) && !(r.categoryId === null ? picks.uncategorized : cats.has(r.categoryId))) continue;
    if (dim !== "account" && accs.size && !accs.has(r.accountId)) continue;
    if (dim !== "payee" && (payees.size || picks.noPayee) && !(r.payeeId === null ? picks.noPayee : payees.has(r.payeeId))) continue;
    if (dim !== "month" && months.size && !months.has(r.date.slice(0, 7))) continue;
    if (dim !== "day" && weeks.size && !weeks.has(weekStart(r.date))) continue;
    const key = dim === "category" ? r.categoryId : dim === "account" ? r.accountId : dim === "payee" ? r.payeeId : dim === "day" ? r.date : r.date.slice(0, 7);
    const month = r.date.slice(0, 7);
    const id = dim === "month" || dim === "day" ? key : `${key}|${month}`;
    const row = out.get(id) ?? { key, amountMinor: 0, count: 0, ...(dim === "month" || dim === "day" ? {} : { month }) };
    row.amountMinor += r.amountMinor; row.count += 1; if (dim === "category" && key === null && r.transferId) row.transfers = (row.transfers ?? 0) + 1; out.set(id, row);
  }
  return [...out.values()];
}
