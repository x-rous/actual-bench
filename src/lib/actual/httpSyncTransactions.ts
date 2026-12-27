import { syncTransactionFilter, type SyncTransactionQuery } from "./syncTransactionQuery";
import { apiRequest } from "../api/client";
import { getCategoryGroups } from "../api/categoryGroups";
import { createPayee, getPayees } from "../api/payees";
import { normalizeName } from "@/lib/sync/normalize";
import type { RawTxn, StructurePrimitives } from "./transactionStructure";
import type { ConnectionInstance } from "@/store/connection";
import type {
  CreateTransactionsForSyncResult,
  ListTransactionsForSyncInput,
  ResolvedSyncPayee,
  SyncAppliedSnapshot,
  SyncCreatedTransaction,
  SyncSourceSplitLine,
  SyncSourceTransaction,
  SyncTargetLookup,
  SyncTargetLookupTransaction,
  SyncTargetTransactionInput,
  UpdateTransactionForSyncInput,
  TransactionReadSession,
} from "./transport";

/**
 * Cross Budget Sync transaction primitives over HTTP API Server mode (RD-060
 * Phase 2). Mirrors the Direct (browser) transport's sync logic but via
 * actual-http-api REST: `imported_id` round-trips through `/transactions/batch`
 * (plain insert - NOT `/import`, which reconciles/runs rules), ids are recovered
 * by reading back the marker, and split lines arrive inline as `subtransactions`
 * (verified against a live server in the Slice 3 spike).
 *
 * actual-http-api returns snake_case and wraps list bodies in `{ data }`.
 */

type RawHttpTransaction = {
  id: string;
  account: string;
  date: string;
  amount: number;
  payee: string | null;
  category: string | null;
  notes: string | null;
  cleared: boolean;
  reconciled: boolean;
  imported_id: string | null;
  // Optional: older actual-http-api builds may omit these. Absent -> null, and
  // reconciliation's guardrails take their conservative branch rather than
  // assuming "not a transfer".
  imported_payee?: string | null;
  transfer_id?: string | null;
  schedule?: string | null;
  is_parent: boolean;
  is_child: boolean;
  parent_id: string | null;
  subtransactions?: RawHttpTransaction[];
};

type NameMaps = { payee: Map<string, string>; category: Map<string, string> };

// actual-http-api REQUIRES `since_date` on this endpoint (400s without it). When
// no start date is supplied - e.g. the apply-time marker lookup, which must see
// every synced row to dedup - default to an early floor so the whole account is
// returned instead of omitting the parameter.
const SINCE_DATE_FLOOR = "0001-01-01";

async function fetchTransactions(
  connection: ConnectionInstance,
  accountId: string,
  startDate?: string,
  endDate?: string
): Promise<RawHttpTransaction[]> {
  const since = startDate || SINCE_DATE_FLOOR;
  // actual-http-api honours until_date (verified live); rows past it are also filtered by the callers.
  const until = endDate ? `&until_date=${encodeURIComponent(endDate)}` : "";
  const res = await apiRequest<{ data?: RawHttpTransaction[] } | RawHttpTransaction[]>(
    connection,
    `/accounts/${accountId}/transactions?since_date=${encodeURIComponent(since)}${until}`
  );
  return Array.isArray(res) ? res : res.data ?? [];
}

async function loadNameMaps(connection: ConnectionInstance): Promise<NameMaps> {
  const payees = await getPayees(connection);
  const { categories } = await getCategoryGroups(connection);
  return {
    payee: new Map(payees.map((p) => [p.id, p.name])),
    category: new Map(categories.map((c) => [c.id, c.name])),
  };
}

const num = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) ? v : 0);

function toSplitLine(raw: RawHttpTransaction, parent: RawHttpTransaction, names: NameMaps): SyncSourceSplitLine {
  return {
    id: raw.id ?? null,
    amount: num(raw.amount),
    payeeId: raw.payee ?? null,
    payeeName: raw.payee ? names.payee.get(raw.payee) ?? null : null,
    categoryId: raw.category ?? null,
    categoryName: raw.category ? names.category.get(raw.category) ?? null : null,
    notes: raw.notes ?? null,
    cleared: parent.cleared === true || raw.cleared === true,
    reconciled: parent.reconciled === true || raw.reconciled === true,
    importedId: raw.imported_id ?? parent.imported_id ?? null,
    importedPayee: raw.imported_payee ?? parent.imported_payee ?? null,
    transferId: Object.prototype.hasOwnProperty.call(raw, "transfer_id")
      ? raw.transfer_id ?? null
      : undefined,
    scheduleId: raw.schedule ?? parent.schedule ?? null,
    isChild: true,
    parentId: raw.parent_id ?? parent.id,
  };
}

function toSourceTransaction(raw: RawHttpTransaction, names: NameMaps): SyncSourceTransaction {
  const isParent = raw.is_parent === true;
  return {
    id: raw.id,
    accountId: raw.account,
    date: raw.date,
    amount: num(raw.amount),
    payeeId: raw.payee ?? null,
    payeeName: raw.payee ? names.payee.get(raw.payee) ?? null : null,
    categoryId: raw.category ?? null,
    categoryName: raw.category ? names.category.get(raw.category) ?? null : null,
    notes: raw.notes ?? null,
    cleared: raw.cleared === true,
    reconciled: raw.reconciled === true,
    importedId: raw.imported_id ?? null,
    importedPayee: raw.imported_payee ?? null,
    transferId: raw.transfer_id ?? null,
    scheduleId: raw.schedule ?? null,
    isParent,
    isChild: raw.is_child === true,
    parentId: raw.parent_id ?? null,
    splitLines: isParent && Array.isArray(raw.subtransactions) ? raw.subtransactions.map((s) => toSplitLine(s, raw, names)) : [],
  };
}

export async function listHttpTransactionsForSync(
  connection: ConnectionInstance,
  input: ListTransactionsForSyncInput,
  loadNames: () => Promise<NameMaps> = () => loadNameMaps(connection)
): Promise<SyncSourceTransaction[]> {
  const names = input.resolveNames === false
    ? { payee: new Map<string, string>(), category: new Map<string, string>() }
    : await loadNames();
  const rows = await fetchTransactions(connection, input.accountId, input.startDate, input.endDate);
  return rows
    // Split children arrive inline under their parent; skip top-level leaks.
    .filter((r) => r.is_child !== true)
    .filter((r) => !input.endDate || r.date <= input.endDate)
    .map((r) => toSourceTransaction(r, names));
}

/** All requests still use apiRequest and the HTTP server queue; only directory results are reused. */
export async function withHttpTransactionReadSession<T>(
  connection: ConnectionInstance,
  operation: (reader: TransactionReadSession) => Promise<T>
): Promise<T> {
  let closed = false;
  let payees: ReturnType<typeof getPayees> | undefined;
  let names: Promise<NameMaps> | undefined;
  const ensureOpen = () => {
    if (closed) throw new Error("Transaction read session has ended");
  };
  const readPayees = () => {
    ensureOpen();
    return payees ??= getPayees(connection);
  };
  const readNames = () => names ??= (async () => {
    const payee = new Map((await readPayees()).map((p) => [p.id, p.name]));
    const { categories } = await getCategoryGroups(connection);
    return { payee, category: new Map(categories.map((c) => [c.id, c.name])) };
  })();
  try {
    return await operation({
      getPayees: async () => readPayees(),
      queryTransactionsForSync: async (input) => { ensureOpen(); return queryHttpTransactionsForSync(connection, input, readNames); },
      listTransactionsForSync: async (input) => {
        ensureOpen();
        return listHttpTransactionsForSync(connection, input, readNames);
      },
    });
  } finally {
    closed = true;
    payees = undefined;
    names = undefined;
  }
}

export async function getHttpTargetLookupForSync(
  connection: ConnectionInstance,
  input: ListTransactionsForSyncInput
): Promise<SyncTargetLookup> {
  const payees = await getPayees(connection);
  const payeeNameById = new Map(payees.map((p) => [p.id, p.name]));
  const rows = await fetchTransactions(connection, input.accountId, input.startDate);
  const importedIdIndex = new Map<string, string>();
  const transactions: SyncTargetLookupTransaction[] = [];
  for (const r of rows) {
    if (r.is_child === true) continue;
    if (input.endDate && r.date > input.endDate) continue;
    if (r.imported_id && !importedIdIndex.has(r.imported_id)) importedIdIndex.set(r.imported_id, r.id);
    transactions.push({
      id: r.id,
      date: r.date,
      amount: num(r.amount),
      payeeName: r.payee ? payeeNameById.get(r.payee) ?? null : null,
      categoryId: r.category ?? null,
      transferId: r.transfer_id ?? null,
      ...(r.is_parent && Array.isArray(r.subtransactions) ? { splitAmounts: r.subtransactions.map((s) => num(s.amount)) } : {}),
    });
  }
  return { payees, importedIdIndex, transactions };
}

export async function createOrResolveHttpPayee(
  connection: ConnectionInstance,
  name: string
): Promise<ResolvedSyncPayee> {
  const target = normalizeName(name);
  for (const p of await getPayees(connection)) {
    if (normalizeName(p.name) === target) return { id: p.id, name: p.name, created: false };
  }
  const created = await createPayee(connection, { name });
  return { id: created.id, name, created: true };
}

function appliedFromRaw(row: RawHttpTransaction): SyncAppliedSnapshot {
  return {
    amount: num(row.amount),
    date: row.date,
    cleared: row.cleared === true,
    categoryId: row.category ?? null,
    payeeId: row.payee ?? null,
    notes: row.notes ?? null,
    importedPayee: row.imported_payee ?? null,
  };
}

export async function readHttpTargetTransactionForSync(
  connection: ConnectionInstance,
  input: { accountId: string; transactionId: string; date?: string }
): Promise<SyncAppliedSnapshot | null> {
  // The account-scoped list is the only read that returns the marker + fields;
  // find the row by id (a since_date hint narrows the scan when available).
  for (const r of await fetchTransactions(connection, input.accountId, input.date)) {
    if (r.id === input.transactionId) return appliedFromRaw(r);
    if (Array.isArray(r.subtransactions)) {
      const child = r.subtransactions.find((s) => s.id === input.transactionId);
      if (child) return appliedFromRaw(child);
    }
  }
  return null;
}

export async function updateHttpTransactionForSync(
  connection: ConnectionInstance,
  input: UpdateTransactionForSyncInput
): Promise<SyncAppliedSnapshot | null> {
  // Resolve/create the payee by name when only a name was supplied.
  let payeeId = input.payeeId ?? null;
  if (!payeeId && input.payeeName) {
    payeeId = (await createOrResolveHttpPayee(connection, input.payeeName)).id;
  }
  // Only fields the caller supplied are sent: `undefined` means "leave alone",
  // and coercing it to null wipes what the transaction holds. Cross Budget Sync
  // passes every field, so its behaviour is unchanged.
  const transaction: Record<string, unknown> = { date: input.date, amount: input.amount };
  if (payeeId !== null || input.payeeId !== undefined || input.payeeName !== undefined) {
    transaction.payee = payeeId;
  }
  if (input.categoryId !== undefined) transaction.category = input.categoryId;
  if (input.notes !== undefined) transaction.notes = input.notes;
  if (input.cleared !== undefined) transaction.cleared = input.cleared;
  if (input.importedPayee !== undefined) transaction.imported_payee = input.importedPayee;

  await apiRequest(connection, `/transactions/${input.transactionId}`, {
    method: "PATCH",
    body: { transaction },
  });
  if (input.returnApplied === false) return null;
  return readHttpTargetTransactionForSync(connection, {
    accountId: input.accountId,
    transactionId: input.transactionId,
    date: input.date,
  });
}

export async function deleteHttpTransactionForSync(
  connection: ConnectionInstance,
  input: { transactionId: string }
): Promise<void> {
  await apiRequest(connection, `/transactions/${input.transactionId}`, { method: "DELETE" });
}

/** Needs a server that has it (Actual 26.10). */
export async function mergeHttpTransactions(connection: ConnectionInstance, ids: [string, string]): Promise<string> {
  const { data } = await apiRequest<{ data: string }>(connection, "/transactions/merge", { method: "POST", body: { transactionIds: ids } });
  return data;
}

export async function createHttpTransactionsForSync(
  connection: ConnectionInstance,
  inputs: SyncTargetTransactionInput[]
): Promise<CreateTransactionsForSyncResult> {
  if (inputs.length === 0) return { created: [] };

  // Resolve/create payees once for the whole batch.
  const payeeIdByName = new Map<string, string>();
  for (const p of await getPayees(connection)) payeeIdByName.set(normalizeName(p.name), p.id);
  async function resolvePayeeId(input: SyncTargetTransactionInput): Promise<string | null> {
    if (input.payeeId) return input.payeeId;
    if (!input.payeeName) return null;
    const key = normalizeName(input.payeeName);
    const existing = payeeIdByName.get(key);
    if (existing) return existing;
    const created = await createPayee(connection, { name: input.payeeName });
    payeeIdByName.set(key, created.id);
    return created.id;
  }

  type ApiSub = { amount: number; category: string | null; payee: string | null; notes: string | null };
  type ApiInsert = { date: string; amount: number; payee: string | null; category: string | null; notes: string | null; cleared: boolean; imported_id: string | null; imported_payee?: string | null; subtransactions?: ApiSub[] };
  type Entry = { index: number; input: SyncTargetTransactionInput; payload: ApiInsert; payeeId: string | null };
  const byAccount = new Map<string, { entries: Entry[]; minDate: string; maxDate: string }>();
  for (let index = 0; index < inputs.length; index++) {
    const input = inputs[index];
    const payeeId = await resolvePayeeId(input);
    const payload: ApiInsert = {
      date: input.date,
      amount: input.amount,
      payee: payeeId,
      category: input.categoryId ?? null,
      notes: input.notes ?? null,
      // Actual defaults missing `cleared` to true; be explicit for synced rows.
      cleared: input.cleared ?? false,
      imported_id: input.importedId ?? null,
    };
    // The bank's own merchant text, kept apart from the resolved payee id. The
    // `Transaction` schema this endpoint accepts declares the field, and Actual
    // preserves an explicitly supplied value through its normalization.
    if (input.importedPayee != null) payload.imported_payee = input.importedPayee;
    // Grouped split (RD-057 §6): actual-http-api accepts inline subtransactions.
    if (input.subtransactions && input.subtransactions.length > 0) {
      payload.subtransactions = [];
      for (const child of input.subtransactions) {
        payload.subtransactions.push({
          amount: child.amount,
          category: child.categoryId ?? null,
          payee: await resolvePayeeId({ accountId: input.accountId, date: input.date, amount: child.amount, payeeId: child.payeeId, payeeName: child.payeeName }),
          notes: child.notes ?? null,
        });
      }
    }
    const group = byAccount.get(input.accountId);
    if (group) {
      group.entries.push({ index, input, payload, payeeId });
      if (input.date < group.minDate) group.minDate = input.date;
      if (input.date > group.maxDate) group.maxDate = input.date;
    } else {
      byAccount.set(input.accountId, { entries: [{ index, input, payload, payeeId }], minDate: input.date, maxDate: input.date });
    }
  }

  const created: SyncCreatedTransaction[] = new Array(inputs.length);
  for (const [accountId, group] of byAccount) {
    // Plain insert (batch), then one range read to recover ids + fields by marker.
    //
    // `runTransfers` matches the Direct path: without it a row whose payee is a
    // transfer payee (set by the caller or by a target rule) is written with no
    // counterpart, a one-legged transfer. actual-http-api defaults it to false.
    // `learnCategories` is deliberately left at the server default here.
    await apiRequest(connection, `/accounts/${accountId}/transactions/batch`, {
      method: "POST",
      body: { transactions: group.entries.map((e) => e.payload), runTransfers: true },
    });
    const rowByMarker = new Map<string, RawHttpTransaction>();
    for (const r of await fetchTransactions(connection, accountId, group.minDate)) {
      if (r.imported_id && !rowByMarker.has(r.imported_id)) rowByMarker.set(r.imported_id, r);
    }
    for (const entry of group.entries) {
      const marker = entry.input.importedId ?? null;
      const row = marker ? rowByMarker.get(marker) : undefined;
      created[entry.index] = {
        requestIndex: entry.index,
        transactionId: row ? row.id : null,
        importedId: marker,
        resolvedPayeeId: entry.payeeId,
        applied: row
          ? { amount: num(row.amount), date: row.date, cleared: row.cleared === true, categoryId: row.category ?? null, payeeId: row.payee ?? null, notes: row.notes ?? null, importedPayee: row.imported_payee ?? null }
          : null,
      };
    }
  }
  return { created };
}

/**
 * The two primitives the shared restructure/link logic needs, over
 * actual-http-api (RD-084 P1.6 T122/T123). `PATCH /transactions/{id}` forwards
 * the body to `actualApi.updateTransaction` verbatim and returns after the
 * handler, so no settle loop is needed here (R-18).
 */
export function httpStructurePrimitives(connection: ConnectionInstance): StructurePrimitives {
  return {
    async readAccount(accountId, sinceDate, untilDate) {
      const rows = await fetchTransactions(connection, accountId, sinceDate, untilDate);
      return rows.filter((row) => row.is_child !== true) as unknown as RawTxn[];
    },
    async update(id, fields) {
      await apiRequest(connection, `/transactions/${id}`, { method: "PATCH", body: { transaction: fields } });
    },
    async remove(id) {
      await apiRequest(connection, `/transactions/${id}`, { method: "DELETE" });
    },
  };
}

/** ActualQL uses the same grouped transaction contract as the account endpoint. */
export async function queryHttpTransactionsForSync(connection: ConnectionInstance, input: SyncTransactionQuery, loadNames: () => Promise<NameMaps> = () => loadNameMaps(connection)): Promise<SyncSourceTransaction[]> {
  const response = await apiRequest<{ data: RawHttpTransaction[] }>(connection, "/run-query", {
    method: "POST", body: { ActualQLquery: { table: "transactions", filter: syncTransactionFilter(input), select: ["*"], options: { splits: "grouped" } } },
  });
  if (!Array.isArray(response.data)) throw new Error("Actual returned an incomplete structural transaction query.");
  const names: NameMaps = input.resolveNames === false ? { payee: new Map(), category: new Map() } : await loadNames();
  return response.data.filter((row) => !row.is_child).map((row) => toSourceTransaction(row, names));
}
