import { buildSearchFilter, dateMatch, fetchAllRows, needsExactRows, parseSearchTerm, rowMatchesState, withPicks, type InsightPicks, type PickedTransaction, type PickerConstraints, type PickerFilterState } from "@/components/transactions/transactionPickerQuery";
import { runQuery } from "@/lib/api/query";
import type { ConnectionInstance } from "@/store/connection";
import type { BANK_STATES, SORT_KEYS } from "./views";

/**
 * What the Transactions page reads. A split is one entry with its lines under it: a filter is tested on the lines, never on the split
 * itself, so its whole amount and the amounts of its lines are never added up together.
 */

/** One entry, or one line of a split, as Actual has it. `amountMinor` is signed integer minor units. */
export type LedgerRow = PickedTransaction & {
  cleared: boolean; reconciled: boolean; scheduleId: string | null; importedPayee: string | null; imported: boolean;
  isParent: boolean; /** The split this is a line of. */ parentId: string | null;
  /** Whether it passes the filter itself. A split is shown for the sake of its lines. */ matched: boolean;
};
export type LedgerEntry = LedgerRow & { lines: LedgerRow[] };

export type BankState = (typeof BANK_STATES)[number];
export type AccountScope = "all" | "on" | "off";
/** What the user asked for: the shared filters, and what only this page offers. */
export type LedgerFilter = {
  base: PickerFilterState; picks: InsightPicks; bank: BankState; scope: AccountScope; /** Accounts that were closed. */ closed: boolean;
  /** Entries that need a category and have none: transfers between budget accounts and off-budget accounts do not. */ uncategorized: boolean;
  /** Only entries of a schedule. */ scheduled: boolean;
};

export type SortKey = (typeof SORT_KEYS)[number];
export type LedgerSort = { key: SortKey; direction: "asc" | "desc" };
const SORT_FIELD: Record<SortKey, string> = { date: "date", account: "account.name", payee: "payee.name", category: "category.name", notes: "notes", amount: "amount" };

/** Everything that needs a category and has none, as Actual counts it. */
export const UNCATEGORIZED = { $and: [{ category: null }, { "account.offbudget": false }, { $or: [{ "payee.transfer_acct": null }, { "payee.transfer_acct.offbudget": true }] }] };
const BANK_WHERE: Record<BankState, object | null> = { any: null, cleared: { cleared: true }, uncleared: { cleared: false }, reconciled: { reconciled: true }, unreconciled: { reconciled: false } };

export function ledgerConstraints(filter: LedgerFilter, given: PickerConstraints = {}): PickerConstraints {
  const and = [
    BANK_WHERE[filter.bank], filter.scope === "all" ? null : { "account.offbudget": filter.scope === "off" },
    // An account that was asked for by name is shown, closed or not.
    filter.closed || (filter.base.accounts.ids.length && !filter.base.accounts.not) ? null : { "account.closed": false },
    filter.uncategorized ? UNCATEGORIZED : null, filter.scheduled ? { schedule: { $ne: null } } : null, given.where ?? null,
  ].filter((c) => c !== null);
  return withPicks({ ...given, ...(and.length ? { where: and.length === 1 ? and[0] : { $and: and } } : { where: undefined }) }, filter.picks);
}

const FIELDS = ["id", "date", "amount", "account", "account.name", "payee", "payee.name", "category", "category.name", "notes", "transfer_id", "cleared", "reconciled", "schedule", "imported_payee", "imported_id", "is_parent", "parent_id"] as const;
type Raw = Record<string, unknown> & { subtransactions?: Raw[]; _unmatched?: boolean };
const text = (v: unknown) => (typeof v === "string" && v.length > 0 ? v : null);

function toRow(raw: Raw, parent: Raw | null): LedgerRow | null {
  const id = text(raw.id), date = text(raw.date), accountId = text(raw.account);
  if (!id || !date || !accountId || typeof raw.amount !== "number" || !Number.isSafeInteger(raw.amount)) return null;
  return {
    id, date, accountId, accountName: text(raw["account.name"]) ?? "Unknown account", amountMinor: raw.amount, payeeId: text(raw.payee), payeeName: text(raw["payee.name"]), categoryId: text(raw.category), categoryName: text(raw["category.name"]),
    notes: text(raw.notes), transferId: text(raw.transfer_id), scheduleId: text(raw.schedule), importedPayee: text(raw.imported_payee), imported: !!text(raw.imported_id) && !String(raw.imported_id).startsWith("actual-bench:"),
    // A line has the state of its split, as everywhere else in Bench.
    cleared: raw.cleared === true || parent?.cleared === true, reconciled: raw.reconciled === true || parent?.reconciled === true,
    isParent: raw.is_parent === true, parentId: text(raw.parent_id) ?? text(parent?.id), matched: !raw._unmatched && raw.is_parent !== true,
  };
}
export function parseLedger(response: { data?: unknown } | null | undefined): LedgerEntry[] {
  if (!response || !Array.isArray(response.data)) throw new Error("The transactions could not be read.");
  return (response.data as Raw[]).flatMap((raw) => {
    const row = toRow(raw, null);
    return row ? [{ ...row, lines: (raw.subtransactions ?? []).flatMap((l) => toRow(l, raw) ?? []) }] : [];
  });
}

const LARGE_PAGE = 2_000, MOST_SPLITS = 10_000;
const query = async (connection: ConnectionInstance, asked: object) => (await runQuery<{ data: unknown }>(connection, { ActualQLquery: asked }));
const today = () => new Date().toISOString().slice(0, 10);

/** Splits whose own payee, notes or amount has the search words: their lines have texts and amounts of their own, so they would not be found. */
export async function splitsWithText(connection: ConnectionInstance, search: string): Promise<string[]> {
  const term = search.trim();
  if (!term) return [];
  const like = `%${term}%`, { amountMinor, signed, datePrefix } = parseSearchTerm(term);
  const amounts = amountMinor === null ? [] : signed ? [{ amount: term.startsWith("-") ? -amountMinor : amountMinor }] : [{ amount: amountMinor }, { amount: -amountMinor }];
  // The query takes % and _ for any text, so a search with one is tested again as it was typed.
  const found: string[] = [], wild = /[%_]/.test(term), wanted = term.toLocaleLowerCase();
  for (let offset = 0; ; offset += LARGE_PAGE) {
    const { data } = await query(connection, { table: "transactions", options: { splits: "all" }, filter: { $and: [{ is_parent: true }, { $or: [{ "payee.name": { $like: like } }, { notes: { $like: like } }, ...amounts, ...(datePrefix ? [dateMatch(datePrefix)] : [])] }] }, select: ["id", "notes", "payee.name"], orderBy: [{ date: "desc" }, { id: "desc" }], limit: LARGE_PAGE, ...(offset ? { offset } : {}) });
    const page = data as { id: string; notes?: string | null; "payee.name"?: string | null }[];
    found.push(...page.filter((r) => !wild || [r.notes, r["payee.name"]].some((t) => t?.toLocaleLowerCase().includes(wanted))).map((r) => r.id));
    if (page.length < LARGE_PAGE) return found;
    // All of them are named in the query that follows, which can only be so long. Leaving some out would show a wrong total.
    if (offset + LARGE_PAGE >= MOST_SPLITS) throw new Error("Too many splits have this text. Type more of it.");
  }
}

export const LEDGER_PAGE = 200;
/** One page of entries, splits with all their lines. `fetched` below the page size means there are no more. */
export async function fetchLedgerPage(connection: ConnectionInstance, state: PickerFilterState, constraints: PickerConstraints, sort: LedgerSort, day: string, offset: number, limit = LEDGER_PAGE): Promise<{ entries: LedgerEntry[]; fetched: number }> {
  const by = { [SORT_FIELD[sort.key]]: sort.direction };
  const entries = parseLedger(await query(connection, {
    table: "transactions", options: { splits: "grouped" }, filter: { $and: [{ is_parent: false }, buildSearchFilter(state, constraints, day)] }, select: [...FIELDS],
    orderBy: [by, ...(sort.key === "date" ? [{ sort_order: sort.direction }] : [{ date: "desc" }, { sort_order: "desc" }]), { id: "desc" }], limit, ...(offset ? { offset } : {}),
  }));
  return { entries: needsExactRows(state) ? exactly(entries, state, constraints) : entries, fetched: entries.length };
}
/** Tags and conditions are only roughly tested by the query, so they are tested again here. */
function exactly(entries: LedgerEntry[], state: PickerFilterState, { searchParentIds }: PickerConstraints): LedgerEntry[] {
  const found = new Set(searchParentIds);
  return entries.flatMap((e) => {
    if (!e.isParent) return rowMatchesState(e, state) ? [e] : [];
    const lines = e.lines.map((l) => ({ ...l, matched: l.matched && rowMatchesState(l, state, found.has(e.id)) }));
    return lines.some((l) => l.matched) ? [{ ...e, lines }] : [];
  });
}

/** `lines` are what matched, a split counted by its lines; `entries` counts a split once. Null when there are too many to be exact. */
export type LedgerTotals = { inMinor: number; outMinor: number; lines: number; entries: number };
export async function fetchLedgerTotals(connection: ConnectionInstance, state: PickerFilterState, constraints: PickerConstraints, day: string): Promise<LedgerTotals | null> {
  if (needsExactRows(state)) {
    const { rows, truncated } = await fetchAllRows(connection, state, constraints, day);
    if (truncated) return null;
    const parents = await parentsOf(connection, { $and: [{ is_child: true }, buildSearchFilter(state, constraints, day)] });
    const ids = new Set<string>(); let children = 0;
    for (const r of rows) { const parent = parents.lineToParent.get(r.id); if (parent) { ids.add(parent); children += 1; } }
    return { ...sums(rows), lines: rows.length, entries: rows.length - children + ids.size };
  }
  const filter = buildSearchFilter(state, constraints, day);
  const side = async (amount: object) => ((await query(connection, { table: "transactions", options: { splits: "inline" }, filter: { $and: [{ amount }, filter] }, select: [{ total: { $sum: "$amount" } }, { n: { $count: "$id" } }] })).data as { total: number | null; n: number }[])[0];
  const [money, spent, splits] = await Promise.all([side({ $gte: 0 }), side({ $lt: 0 }),
    query(connection, { table: "transactions", options: { splits: "inline" }, filter: { $and: [{ is_child: true }, filter] }, groupBy: ["parent_id"], select: ["parent_id", { n: { $count: "$id" } }] })]);
  const parents = splits.data as { n: number }[], lines = (money?.n ?? 0) + (spent?.n ?? 0);
  return { inMinor: money?.total ?? 0, outMinor: spent?.total ?? 0, lines, entries: lines - parents.reduce((n, p) => n + p.n, 0) + parents.length };
}
export const sums = (rows: readonly { amountMinor: number }[]) => rows.reduce((s, r) => (r.amountMinor < 0 ? { ...s, outMinor: s.outMinor + r.amountMinor } : { ...s, inMinor: s.inMinor + r.amountMinor }), { inMinor: 0, outMinor: 0 });
async function parentsOf(connection: ConnectionInstance, filter: object) {
  const { data } = await query(connection, { table: "transactions", options: { splits: "inline" }, filter, select: ["id", "parent_id"] });
  return { lineToParent: new Map((data as { id: string; parent_id: string }[]).map((r) => [r.id, r.parent_id])) };
}

/** Every entry that fits, up to a number of them. */
export async function fetchLedger(connection: ConnectionInstance, state: PickerFilterState, constraints: PickerConstraints, sort: LedgerSort, most: number, day = today()): Promise<{ entries: LedgerEntry[]; more: boolean }> {
  const entries: LedgerEntry[] = [];
  for (let offset = 0; ; offset += LARGE_PAGE) {
    const page = await fetchLedgerPage(connection, state, constraints, sort, day, offset, LARGE_PAGE);
    entries.push(...page.entries);
    if (page.fetched < LARGE_PAGE) return { entries: entries.slice(0, most), more: entries.length > most };
    if (entries.length > most) return { entries: entries.slice(0, most), more: true };
  }
}

/** Entries by their id or the id of one of their lines, splits whole. */
export async function fetchEntries(connection: ConnectionInstance, ids: readonly string[]): Promise<LedgerEntry[]> {
  const found: LedgerEntry[] = [];
  for (let at = 0; at < ids.length; at += 300) found.push(...parseLedger(await query(connection, { table: "transactions", options: { splits: "grouped" }, filter: { id: { $oneof: ids.slice(at, at + 300) } }, select: [...FIELDS], orderBy: [{ date: "desc" }, { id: "desc" }] })));
  return found;
}

/** What an account holds, with what is cleared apart. Hundredths. */
export async function fetchBalance(connection: ConnectionInstance, accountId: string): Promise<{ total: number; cleared: number }> {
  const sum = async (more: object[]) => ((await query(connection, { table: "transactions", options: { splits: "inline" }, filter: { $and: [{ account: accountId }, ...more] }, select: [{ total: { $sum: "$amount" } }] })).data as { total: number | null }[])[0]?.total ?? 0;
  const [total, cleared] = await Promise.all([sum([]), sum([{ cleared: true }])]);
  return { total, cleared };
}
