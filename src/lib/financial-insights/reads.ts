import { runQuery } from "@/lib/api/query";
import type { ConnectionInstance } from "@/store/connection";
import type { AssetEntry } from "./assetReview";
import type { PayeeRow } from "./breakdowns";
import type { OtherSide, TransferRow } from "./inTransit";
import type { DatedAmount, LoanCostRow, MovementRow, ReclassifiedRow } from "./measures";

/**
 * The ActualQL reads behind Financial Insights. Each is one grouped query that returns the same rows in Direct and
 * HTTP, never past today, and never a name path on the transfer account (those fail): names are mapped from the
 * account and category lists. Starting balances are separated in the query itself, so they can never be counted as income
 * or as a value change: a row is a starting balance when Actual flagged it (`starting_balance_flag`), or, for a budget
 * imported without the flag, when its payee is named "Starting Balance".
 */

type Response<T> = { data: T[] };

/** One condition on single entries, in ActualQL. Given to these reads, it leaves fewer entries for the same calculators. */
export type EntryCondition = Record<string, unknown>;

const STARTING = "Starting Balance";
/** Not a starting balance: the flag is not set (false or never set) and the payee is not the one Actual names "Starting Balance". */
export const notStarting = { $and: [{ $or: [{ starting_balance_flag: false }, { starting_balance_flag: null }] }, { $or: [{ payee: null }, { "payee.name": { $ne: STARTING } }] }] };
/** A starting balance: flagged by Actual, or (imported budgets) the payee carries the name. */
const isStarting = { $or: [{ starting_balance_flag: true }, { "payee.name": STARTING }] };
const upToToday = (today: string) => ({ date: { $lte: today } });
/** Up to a day, and from another one when only some days are wanted. */
const inDays = (today: string, from?: string) => (from ? { $and: [{ date: { $gte: from } }, upToToday(today)] } : upToToday(today));

type MovementResult = { month: string; account: string; category: string | null; "payee.transfer_acct": string | null; amt: number; n: number };

/** Everything but starting balances: by month, account, category and the account on the other side of a transfer. */
export async function readMovement(connection: ConnectionInstance, today: string, from?: string, where: readonly EntryCondition[] = []): Promise<MovementRow[]> {
  const response = await runQuery<Response<MovementResult>>(connection, {
    ActualQLquery: {
      table: "transactions",
      filter: { $and: [inDays(today, from), ...where, notStarting] },
      groupBy: [{ $month: "$date" }, "account", "category", "payee.transfer_acct"],
      select: [{ month: { $month: "$date" } }, "account", "category", "payee.transfer_acct", { amt: { $sum: "$amount" } }, { n: { $count: "$id" } }],
    },
  });
  return response.data.map((r) => ({
    month: r.month, accountId: r.account, categoryId: r.category, transferAccountId: r["payee.transfer_acct"], amountMinor: r.amt, count: r.n,
  }));
}

type PerAccountMonth = { month: string; account: string; amt: number };

export async function readStartingBalances(connection: ConnectionInstance, today: string, from?: string, where: readonly EntryCondition[] = []): Promise<DatedAmount[]> {
  const response = await runQuery<Response<PerAccountMonth>>(connection, {
    ActualQLquery: {
      table: "transactions",
      filter: { $and: [inDays(today, from), ...where, isStarting] },
      groupBy: [{ $month: "$date" }, "account"],
      select: [{ month: { $month: "$date" } }, "account", { amt: { $sum: "$amount" } }],
    },
  });
  return response.data.map((r) => ({ month: r.month, accountId: r.account, amountMinor: r.amt }));
}

/** The positive part of the transfer rows (money received), by month, account and counterpart. */
export async function readTransfersIn(connection: ConnectionInstance, today: string, from?: string, where: readonly EntryCondition[] = []): Promise<(DatedAmount & { transferAccountId: string })[]> {
  const response = await runQuery<Response<PerAccountMonth & { "payee.transfer_acct": string }>>(connection, {
    ActualQLquery: {
      table: "transactions",
      filter: { $and: [inDays(today, from), ...where, notStarting, { "payee.transfer_acct": { $ne: null } }, { amount: { $gt: 0 } }] },
      groupBy: [{ $month: "$date" }, "account", "payee.transfer_acct"],
      select: [{ month: { $month: "$date" } }, "account", "payee.transfer_acct", { amt: { $sum: "$amount" } }],
    },
  });
  return response.data.map((r) => ({ month: r.month, accountId: r.account, transferAccountId: r["payee.transfer_acct"], amountMinor: r.amt }));
}

/** The positive part of the uncategorized non-transfer rows; the rest of each cell is money out. */
export async function readUncategorizedIn(connection: ConnectionInstance, today: string, from?: string, where: readonly EntryCondition[] = []): Promise<DatedAmount[]> {
  const response = await runQuery<Response<PerAccountMonth & { n: number }>>(connection, {
    ActualQLquery: {
      table: "transactions",
      filter: { $and: [inDays(today, from), ...where, notStarting, { category: null }, { "payee.transfer_acct": null }, { amount: { $gt: 0 } }] },
      groupBy: [{ $month: "$date" }, "account"],
      select: [{ month: { $month: "$date" } }, "account", { amt: { $sum: "$amount" } }, { n: { $count: "$id" } }],
    },
  });
  return response.data.map((r) => ({ month: r.month, accountId: r.account, amountMinor: r.amt, count: r.n }));
}

type EntryResult = { id: string; date: string; amount: number; account: string; category: string | null; notes: string | null; payee: string | null };

/** The non-transfer rows of the given asset accounts (those registered in the Asset Registry), to read their classifications. */
export async function readAssetEntries(connection: ConnectionInstance, accountIds: readonly string[], today: string): Promise<AssetEntry[]> {
  if (accountIds.length === 0) return [];
  const response = await runQuery<Response<EntryResult>>(connection, {
    ActualQLquery: {
      table: "transactions",
      filter: { $and: [{ account: { $oneof: [...accountIds] } }, upToToday(today), notStarting, { "payee.transfer_acct": null }] },
      select: ["id", "date", "amount", "account", "category", "notes", "payee"],
    },
  });
  return response.data.map((r) => ({ id: r.id, date: r.date, accountId: r.account, categoryId: r.category, amountMinor: r.amount, notes: r.notes, payeeId: r.payee }));
}

const ID_CHUNK = 400;

/** Rows by id up to today, a few hundred ids per query so a long list never makes one oversized filter. */
async function readByIds<T>(connection: ConnectionInstance, transactionIds: readonly string[], today: string, select: string[], where: readonly EntryCondition[] = []): Promise<T[]> {
  const ids = [...new Set(transactionIds)];
  const rows: T[] = [];
  for (let i = 0; i < ids.length; i += ID_CHUNK) {
    const response = await runQuery<Response<T>>(connection, {
      ActualQLquery: { table: "transactions", // A row Actual has since turned into a transfer is in transit, not a sale or a cost: it is left out so it is not taken out twice.
      filter: { $and: [{ id: { $oneof: ids.slice(i, i + ID_CHUNK) } }, upToToday(today), notStarting, { "payee.transfer_acct": null }, ...where] }, select },
    });
    rows.push(...response.data);
  }
  return rows;
}

/** Which of some transactions fit the conditions. */
export async function readFitting(connection: ConnectionInstance, transactionIds: readonly string[], where: readonly EntryCondition[]): Promise<Set<string>> {
  const fitting = new Set<string>();
  for (let i = 0; i < transactionIds.length; i += ID_CHUNK) {
    const response = await runQuery<Response<{ id: string }>>(connection, { ActualQLquery: { table: "transactions", filter: { $and: [{ id: { $oneof: transactionIds.slice(i, i + ID_CHUNK) } }, ...where] }, select: ["id"] } });
    for (const r of response.data) fitting.add(r.id);
  }
  return fitting;
}

type LinkedResult = { id: string; date: string; amount: number; account: string; category: string | null; payee: string | null };

/** The rows the Asset Registry links to an asset sale, so they can be taken out of income and spending. */
export async function readLinkedSales(connection: ConnectionInstance, transactionIds: readonly string[], today: string, where: readonly EntryCondition[] = []): Promise<ReclassifiedRow[]> {
  const data = await readByIds<LinkedResult>(connection, transactionIds, today, ["id", "date", "amount", "account", "category", "payee"], where);
  return data.map((r) => ({ id: r.id, payeeId: r.payee, date: r.date, month: r.date.slice(0, 7), accountId: r.account, categoryId: r.category, amountMinor: r.amount, to: "assetSale" as const }));
}

/** The interest and fee lines the Loans tracking recorded: read by id, so only those rows are ever taken out of spending. */
export async function readLoanCostRows(connection: ConnectionInstance, tags: readonly { id: string; loanAccountId: string; kind?: "interest" | "fee"; charged?: boolean }[], today: string): Promise<LoanCostRow[]> {
  const tagOf = new Map(tags.map((t) => [t.id, t]));
  const data = await readByIds<LinkedResult>(connection, tags.map((t) => t.id), today, ["id", "date", "amount", "account", "category"]);
  return data.map((r) => ({ id: r.id, date: r.date, month: r.date.slice(0, 7), accountId: r.account, categoryId: r.category, amountMinor: r.amount, loanAccountId: tagOf.get(r.id)?.loanAccountId, kind: tagOf.get(r.id)?.kind, charged: tagOf.get(r.id)?.charged === true }));
}

type PayeeResult = { payee: string | null; category: string; account: string; is_child: boolean | number | null; amt: number; n: number };

/** Categorized, non-transfer rows by payee, category and account, between two dates (never past today). Read when the Spending tab opens. */
export async function readPayeeRows(connection: ConnectionInstance, startDate: string, endDate: string, today: string, where: readonly EntryCondition[] = []): Promise<PayeeRow[]> {
  const response = await runQuery<Response<PayeeResult>>(connection, {
    ActualQLquery: {
      table: "transactions",
      filter: { $and: [{ date: { $gte: startDate } }, { date: { $lte: endDate < today ? endDate : today } }, notStarting, { "payee.transfer_acct": null }, { category: { $ne: null } }, ...where] },
      groupBy: ["payee", "category", "account", "is_child"],
      select: ["payee", "category", "account", "is_child", { amt: { $sum: "$amount" } }, { n: { $count: "$id" } }],
    },
  });
  return response.data.map((r) => ({ payeeId: r.payee, categoryId: r.category, accountId: r.account, amountMinor: r.amt, count: r.n, isChild: r.is_child === true || r.is_child === 1 }));
}

type TransferResult = { id: string; date: string; account: string; amount: number; transfer_id: string | null; "payee.transfer_acct": string };

/** The transfer rows of the period between two sets of accounts, to explain what is in transit. Read only when asked for. */
export async function readTransferRows(connection: ConnectionInstance, input: { accountIds: readonly string[]; counterpartIds: readonly string[]; startDate: string; endDate: string; today: string }): Promise<TransferRow[]> {
  if (input.accountIds.length === 0 || input.counterpartIds.length === 0) return [];
  const response = await runQuery<Response<TransferResult>>(connection, {
    ActualQLquery: {
      table: "transactions",
      filter: { $and: [{ date: { $gte: input.startDate } }, { date: { $lte: input.endDate < input.today ? input.endDate : input.today } }, notStarting, { account: { $oneof: [...input.accountIds] } }, { "payee.transfer_acct": { $oneof: [...input.counterpartIds] } }] },
      select: ["id", "date", "account", "amount", "transfer_id", "payee.transfer_acct"],
    },
  });
  return response.data.map((r) => ({ id: r.id, date: r.date, accountId: r.account, amountMinor: r.amount, transferId: r.transfer_id, counterpartAccountId: r["payee.transfer_acct"] }));
}

/** Date, account and amount of some transactions, by id (the other sides of transfers). */
export async function readOtherSides(connection: ConnectionInstance, ids: readonly string[]): Promise<Map<string, OtherSide>> {
  const out = new Map<string, OtherSide>();
  for (let i = 0; i < ids.length; i += 400) {
    const response = await runQuery<Response<{ id: string; date: string; account: string; amount: number }>>(connection, {
      ActualQLquery: { table: "transactions", filter: { id: { $oneof: ids.slice(i, i + 400) } }, select: ["id", "date", "account", "amount"] },
    });
    for (const r of response.data) out.set(r.id, { date: r.date, accountId: r.account, amountMinor: r.amount });
  }
  return out;
}
