import { safeFilter } from "@/lib/ai/tools/querySafety";
import type { RowState, TransactionPreflight } from "@/lib/actual/transactionStructure";
import type { ActualBenchTransport, SyncSourceTransaction, TransportBudgetMonth, TransportBudgetMonthCategory } from "@/lib/actual/transport";
import { hasActual271, since271 } from "@/lib/actual/version";
import type { ConnectionInstance } from "@/store/connection";
import { readDashboards, readFlags, readReports } from "@/lib/ai/dashboard";
import { toAccountNoteId, toBudgetNoteId } from "@/lib/api/noteIds";
import type { BaseEntity } from "@/types/entities";
import type { EntityKind, EntryValues, SplitLine, SplitState, Step, Turns, Values } from "./types";

/**
 * The budget as it is now, as far as the steps of a change need it. Each thing is read once, when first needed, and forgotten after a
 * write that touched it, so every check compares with what is really there.
 */

const plain = (value: unknown): unknown => (value === undefined || value === "" ? null : value);
/** Whether what is there still is what was shown. A field left empty and one that is not there are the same. */
export const same = (a: unknown, b: unknown): boolean => {
  const left = plain(a), right = plain(b);
  if (left === right) return true;
  if (!left || !right || typeof left !== "object" || typeof right !== "object" || Array.isArray(left) !== Array.isArray(right)) return false;
  const keys = new Set([...Object.keys(left), ...Object.keys(right)]);
  return [...keys].every((k) => same((left as Values)[k], (right as Values)[k]));
};
export const holdsValues = (now: Values, wanted: Values): boolean => Object.entries(wanted).every(([key, value]) => same(now[key], value));

/** One transaction as it is now; `parent` is the split it is a line of. */
export type EntryNow = { row: SyncSourceTransaction; parent: SyncSourceTransaction | null };

export const entryOf = ({ row: t }: EntryNow): EntryValues => ({ date: t.date, amount: t.amount, payeeId: t.payeeId, categoryId: t.categoryId, notes: t.notes || null, cleared: t.cleared });

const preflightOf = (t: SyncSourceTransaction): TransactionPreflight => ({
  id: t.id, accountId: t.accountId, date: t.date, amount: t.amount, payeeId: t.payeeId, categoryId: t.categoryId, notes: t.notes, reconciled: t.reconciled,
  transferId: t.transferId ?? null, isParent: t.isParent, isChild: t.isChild, parentId: t.parentId, childCount: t.splitLines.length,
});
/** What Bench stores with an entry it added from a statement. The bank's number is in it, so that the same payment is known again, but not as if the bank had sent it. */
export const bankMarker = (id: string) => `actual-bench:bank:${id}`;
export const rowStateOf = (t: SyncSourceTransaction): RowState => ({ ...preflightOf(t), cleared: t.cleared, importedId: t.importedId, importedPayee: t.importedPayee ?? null });
/** A split and its lines, as Actual's own guards want to see them. */
export const splitStateOf = (t: SyncSourceTransaction): SplitState => ({ parent: preflightOf(t), children: linesOf(t).map(preflightOf).sort((a, b) => a.id.localeCompare(b.id)) });
/** The lines of a split as they would be made again; undefined for an entry that is not one. */
export const linesToKeep = (t: SyncSourceTransaction): SplitLine[] | undefined => (t.isParent ? t.splitLines.map((l) => ({ amount: l.amount, categoryId: l.categoryId, notes: l.notes || null, payeeId: l.payeeId ?? null })) : undefined);

const linesOf = (t: SyncSourceTransaction): SyncSourceTransaction[] => t.splitLines.flatMap((l) => (l.id ? [{ ...t, ...l, id: l.id, isParent: false, isChild: true, parentId: t.id, splitLines: [], transferId: l.transferId ?? null }] : []));
function indexed(found: readonly SyncSourceTransaction[]): Map<string, EntryNow> {
  return new Map(found.flatMap((t) => [[t.id, { row: t, parent: null }] as [string, EntryNow], ...linesOf(t).map((l) => [l.id, { row: l, parent: t }] as [string, EntryNow])]));
}

const USED_BY: Partial<Record<EntityKind, string>> = { account: "account", category: "category", payee: "payee" };

export function createState(transport: ActualBenchTransport, connection?: ConnectionInstance) {
  const kept = new Map<string, Promise<unknown>>();
  const once = <T>(key: string, read: () => Promise<T>): Promise<T> => {
    const known = kept.get(key) as Promise<T> | undefined;
    if (known) return known;
    const reading = read();
    kept.set(key, reading);
    reading.catch(() => kept.delete(key));
    return reading;
  };
  const month = (m: string) => once(`month:${m}`, () => transport.getBudgetMonth(m)) as Promise<TransportBudgetMonth>;
  const categories = () => once("categories", () => transport.getCategoryGroups());
  const query = async <T>(asked: Record<string, unknown>): Promise<T[]> => (await transport.runQuery<{ data: T[] }>({ ActualQLquery: asked })).data;
  const dashboards = () => once("dashboards", () => readDashboards(query));
  const READ: Record<EntityKind, () => Promise<readonly BaseEntity[]>> = {
    account: () => once("account", () => transport.getAccounts()),
    accountGroup: () => once("accountGroup", async () => (await transport.getAccountGroups?.()) ?? []),
    payee: () => once("payee", () => transport.getPayees()),
    category: async () => (await categories()).categories,
    categoryGroup: async () => (await categories()).groups,
    tag: () => once("tag", () => transport.getTags()),
    rule: () => once("rule", () => transport.getRules()),
    schedule: () => once("schedule", () => transport.getSchedules()),
    dashboard: dashboards,
    dashboardCard: async () => (await dashboards()).flatMap((d) => d.cards),
  };
  const cell = async (m: string, id: string): Promise<TransportBudgetMonthCategory | null> => (await month(m)).categoryGroups.flatMap((g) => g.categories).find((c) => c.id === id) ?? null;

  const months = () => once("months", () => transport.getBudgetMonths());

  const reading = {
    months, month, cell,
    /** Where the rollover of a category turns after a month. */
    async turnsAfter(from: string, id: string): Promise<Turns> {
      let on = !!(await cell(from, id))?.carryover;
      const turns: Turns = [];
      for (const m of [...(await months())].filter((x) => x > from).sort()) { const next = !!(await cell(m, id))?.carryover; if (next !== on) turns.push([m, next]); on = next; }
      return turns;
    },
    entity: async (kind: EntityKind, id: string) => ((await READ[kind]()).find((e) => e.id === id) as (BaseEntity & Values) | undefined) ?? null,
    entities: (kind: EntityKind) => READ[kind](),
    /** Whether this connection can change dashboards, what Actual can show on them, and its custom reports. */
    writesDashboards: !!transport.dashboards, /** Whether the Actual Server is from before 27.1.0, and so the app it serves; null when its version is not known. */ appBefore271: connection?.serverVersion ? !since271(connection.serverVersion) : null,
    /** Whether its rules can have the conditions that came with 27.1.0; null when that is not known of an HTTP API server. */
    takesNewConditions: connection?.mode === "http-api" && !connection.apiVersion ? null : !connection || hasActual271(connection),
    flags: () => once("flags", () => readFlags(query)), reports: () => once("reports", () => readReports(query)),
    /** The month of the first entry there is. */
    firstMonth: () => once("firstMonth", async () => (await query<{ date: string }>({ table: "transactions", select: ["date"], orderBy: [{ date: "asc" }], limit: 1 }))[0]?.date.slice(0, 7) ?? null),
    /** Hundredths, as Actual adds them up. */
    balance: async (accountId: string) => Math.round(((await once("balances", () => transport.getAccountBalances())).get(accountId) ?? 0) * 100),
    entry: (id: string) => once(`entry:${id}`, async () => indexed(await transport.queryTransactionsForSync!({ ids: [id], resolveNames: false })).get(id) ?? null),
    /** Reads many entries in one go, for a change that has many. */
    async preload(ids: readonly string[]) {
      for (let i = 0; i < ids.length; i += 100) {
        const part = ids.slice(i, i + 100), found = indexed(await transport.queryTransactionsForSync!({ ids: part, resolveNames: false }));
        for (const id of part) kept.set(`entry:${id}`, Promise.resolve(found.get(id) ?? null));
      }
    },
    note: async (on: "account" | "category" | "month", id: string) => (await once("notes", () => transport.getAllNotes())).get(on === "account" ? toAccountNoteId(id) : on === "month" ? toBudgetNoteId(id) : id) ?? "",
    /** How many transactions use it. */
    uses: async (kind: EntityKind, id: string): Promise<number> => {
      const field = USED_BY[kind];
      if (!field) return 0;
      const { data } = await transport.runQuery<{ data: { count: number }[] }>({ ActualQLquery: { table: "transactions", options: { splits: "inline" }, filter: { [field]: id }, select: [{ count: { $count: "$id" } }] } });
      return data[0]?.count ?? 0;
    },
    /** What is cleared in an account up to a day, and of these later entries as far as they are cleared, right now. */
    clearedUpTo: async (accountId: string, to: string, late: readonly string[]): Promise<number> => {
      const { data } = await transport.runQuery<{ data: { total: number | null }[] }>({ ActualQLquery: { table: "transactions", options: { splits: "all" }, filter: { $and: [{ account: accountId }, { is_child: false }, { cleared: true }, { date: { $lte: to } }] }, select: [{ total: { $sum: "$amount" } }] } });
      let total = data[0]?.total ?? 0;
      for (const id of new Set(late)) { const row = (await reading.entry(id))?.row; if (row && row.cleared && row.date > to && !row.isChild) total += row.amount; }
      return total;
    },
    /** The entries of an account with this amount between two days, or with the bank's own number, right now. */
    alike: async (accountId: string, amount: number, { from, to, id }: { from: string; to: string; id?: string }): Promise<{ id: string; sameNumber: boolean }[]> => {
      const numbers = id ? [id, bankMarker(id)] : [];
      const { data } = await transport.runQuery<{ data: { id: string; imported_id?: string | null }[] }>({ ActualQLquery: { table: "transactions", options: { splits: "all" }, filter: { $and: [{ account: accountId }, { is_child: false }, { $or: [{ $and: [{ amount }, { date: { $gte: from } }, { date: { $lte: to } }] }, ...(id ? [safeFilter({ imported_id: { $oneof: numbers } })] : [])] }] }, select: ["id", "imported_id"] } });
      return data.map((r) => ({ id: r.id, sameNumber: !!r.imported_id && numbers.includes(r.imported_id) }));
    },
    /** A write changed this much. */
    forget(step: Step) {
      if (step.do === "budget" || step.do === "move" || step.do === "carryover" || step.do === "hold") { for (const key of [...kept.keys()]) if (key.startsWith("month:")) kept.delete(key); return; }
      if (step.do === "bench") return;
      if (step.do === "note") { kept.delete("notes"); return; }
      if (step.do === "editEntry" || step.do === "deleteEntry" || step.do === "split" || step.do === "unsplit") { kept.delete(`entry:${step.id}`); kept.delete("balances"); return; }
      kept.clear();
    },
    forgetAll: () => kept.clear(),
  };
  return reading;
}
export type BudgetState = ReturnType<typeof createState>;
