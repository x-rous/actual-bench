import type { QueryClient } from "@tanstack/react-query";
import { addDays, buildSearchFilter, emptyFilterState } from "@/components/transactions/transactionPickerQuery";
import { getDebt, listDebts } from "@/features/assets-debt/lib/debtsApi";
import { readTrackedLoan } from "@/features/assets-debt/lib/trackedLoan";
import { budgetMonthDataQueryOptions, isMissingBudgetMonthError } from "@/features/budget-management/lib/monthDataQuery";
import { readCards } from "@/features/credit-cards/lib/readCards";
import { readAccountGroups, readAccountRecords, readBench, readBudgetFacts } from "@/features/financial-insights/lib/budgetFacts";
import { assetReviewOf } from "@/features/financial-insights/lib/insightsData";
import { getSession, listSessions } from "@/features/reconciliation/lib/reconciliationApi";
import { CHECKED_MOST, checkedEntriesQuery } from "@/features/transactions/hooks/useLedger";
import { emptyFilter } from "@/features/transactions/lib/startingViews";
import { classMapsFromRecords, resolveAccountClass, type AccountClass } from "@/lib/account-class";
import { getTransport } from "@/lib/actual";
import { fetchBudgetPreferences } from "@/lib/api/preferences";
import { runQuery } from "@/lib/api/query";
import type { Installment } from "@/lib/assets-debt/tracking/plan";
import type { BillDays } from "@/lib/period-close/days";
import { buildLedger, summarize } from "@/lib/financial-insights/measures";
import { lastDayOf, resolvePeriod } from "@/lib/financial-insights/period";
import { CHECKED_DAYS, findFindings, LIMITS, openFindings, type Decision } from "@/lib/transactions/findings";
import { fetchEntries, fetchLedger, fetchLedgerTotals, ledgerConstraints, type LedgerEntry } from "@/lib/transactions/ledger";
import { fnv1aHex } from "@/lib/sync/hash";
import type { ConnectionInstance } from "@/store/connection";
import { statementBalance, type StatementProof } from "./statementProof";

/**
 * What the checks read, each by itself, so one that cannot be read leaves the others alone. Only reads: nothing here writes to Actual.
 * A failure is thrown and becomes "Couldn't check"; it is never an empty result.
 */
export type Span = { month: string; start: string; end: string; /** The last day looked at: today while the month is running. */ cutoff: string; today: string };
export function spanOf(month: string, today: string): Span {
  const end = lastDayOf(month);
  return { month, start: `${month}-01`, end, cutoff: end < today ? end : today, today };
}

const rowsOf = async <T,>(connection: ConnectionInstance, asked: object) => {
  const { data } = await runQuery<{ data: T[] }>(connection, { ActualQLquery: asked });
  if (!Array.isArray(data)) throw new Error("Actual gave no answer that can be read.");
  return data;
};

export type CloseAccount = { id: string; name: string; closed: boolean; accountClass: AccountClass | null; /** The group it is in, to tell accounts of one name apart. */ group?: string | null };
async function readAccounts(connection: ConnectionInstance): Promise<CloseAccount[]> {
  const accounts = await getTransport(connection).getAccounts(), groups = new Map((await readAccountGroups(connection)).map((g) => [g.id, g.name]));
  const maps = classMapsFromRecords((await readAccountRecords(connection.budgetSyncId)).accountClasses);
  return accounts.map((a) => ({ id: a.id, name: a.name, closed: a.closed, group: (a.groupId && groups.get(a.groupId)) || null, accountClass: resolveAccountClass(a.id, a.groupId && groups.has(a.groupId) ? a.groupId : null, maps).accountClass }));
}

type Side = { account: string; total: number | null; n: number };
export type AccountsRead = { accounts: CloseAccount[]; balances: ReadonlyMap<string, number>; /** The part of them that is cleared now; Actual does not keep since when. */ cleared: ReadonlyMap<string, number>; /** Accounts with an entry in the month. */ active: ReadonlySet<string>; statements: ReadonlyMap<string, StatementProof> };
/** Balances at the end of the month. A split counts by its whole amount, never by its lines as well. */
export async function readAccountBalances(connection: ConnectionInstance, span: Span): Promise<AccountsRead> {
  const accounts = await readAccounts(connection);
  const sums = (from: string | null, cleared = false) => rowsOf<Side>(connection, { table: "transactions", options: { splits: "none" }, filter: { $and: [...(from ? [{ date: { $gte: from } }] : []), { date: { $lte: span.cutoff } }, ...(cleared ? [{ cleared: true }] : [])] }, groupBy: ["account"], select: ["account", { total: { $sum: "$amount" } }, { n: { $count: "$id" } }] });
  const balances = new Map((await sums(null)).map((r) => [r.account, r.total ?? 0])), active = new Set((await sums(span.start)).map((r) => r.account)), cleared = new Map((await sums(null, true)).map((r) => [r.account, r.total ?? 0]));
  const statements = new Map<string, StatementProof>();
  const { sessions } = await listSessions(connection.budgetSyncId);
  for (const session of [...sessions].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))) {
    if (session.status !== "completed" || statements.has(session.accountId)) continue;
    const proof = await statementBalance(session, span.cutoff, async () => (await getSession(session.id)).statementRows);
    if (proof) statements.set(session.accountId, proof);
  }
  return { accounts, balances, cleared, active, statements };
}

type Sums = { count: number; inMinor: number; outMinor: number };
/** Entries of the month, and those of the months before it. */
export type UnreconciledRead = ReadonlyMap<string, { month: Sums; earlier: Sums }>;
export async function readUnreconciled(connection: ConnectionInstance, span: Span): Promise<UnreconciledRead> {
  const side = (part: "month" | "earlier", amount: object) => rowsOf<Side>(connection, { table: "transactions", options: { splits: "none" }, filter: { $and: [{ reconciled: false }, ...(part === "month" ? [{ date: { $gte: span.start } }, { date: { $lte: span.cutoff } }] : [{ date: { $lt: span.start } }]), { amount }] }, groupBy: ["account"], select: ["account", { total: { $sum: "$amount" } }, { n: { $count: "$id" } }] });
  const found = new Map<string, { month: Sums; earlier: Sums }>(), none = (): Sums => ({ count: 0, inMinor: 0, outMinor: 0 });
  const add = (part: "month" | "earlier", rows: Side[], to: "inMinor" | "outMinor") => { for (const r of rows) { const of = found.get(r.account) ?? { month: none(), earlier: none() }; of[part].count += r.n; of[part][to] = r.total ?? 0; found.set(r.account, of); } };
  for (const part of ["month", "earlier"] as const) { add(part, await side(part, { $gte: 0 }), "inMinor"); add(part, await side(part, { $lt: 0 }), "outMinor"); }
  return found;
}

export const uncategorizedFilter = (span: Span) => emptyFilter({ base: emptyFilterState({ date: { preset: "custom", from: span.start, to: span.cutoff } }), uncategorized: true, closed: true });
export type Pair = { /** The key of the finding, as Review has it. */ key: string; ids: string[] };
export type QualityRead = { uncategorized: number; /** Which entries those are, in short, so that others in their place are noticed. */ sign?: string; duplicates: Pair[]; transfers: Pair[]; /** Whether Review on the Transactions page, which looks back a year, has them too. */ inReview: boolean };
/**
 * The same findings as in Review on the Transactions page. One over the end of a month belongs to the month of its later entry, so it is
 * counted in one month only. A month of the last year shares the entries
 * read there; for an older one a year up to that month is read, so the checks have as much to go by.
 */
export async function readQuality(connection: ConnectionInstance, client: QueryClient, span: Span): Promise<QualityRead> {
  const filter = uncategorizedFilter(span), totals = await fetchLedgerTotals(connection, filter.base, ledgerConstraints(filter), span.today);
  if (!totals) throw new Error("There are too many entries to count.");
  const first = addDays(span.start, -LIMITS.apartDays), after = addDays(span.cutoff, LIMITS.apartDays), inReview = first >= addDays(span.today, -CHECKED_DAYS);
  const read = inReview ? await client.fetchQuery({ ...checkedEntriesQuery(connection, span.today), staleTime: 0 }) : await (async () => {
    const base = emptyFilterState({ date: { preset: "custom", from: addDays(after, -CHECKED_DAYS), to: after } });
    return fetchLedger(connection, base, ledgerConstraints(emptyFilter({ base })), { key: "date", direction: "desc" }, CHECKED_MOST, span.today);
  })();
  if (read.more && (read.entries.at(-1)?.date ?? span.today) >= first) throw new Error("There are too many entries to look for duplicates and transfers in this month.");
  const accounts = new Map((await getTransport(connection).getAccounts()).map((a) => [a.id, a])), { decisions } = await readBench<{ decisions: Decision[] }>("/api/transactions/findings", connection.budgetSyncId);
  const open = openFindings(findFindings({ entries: read.entries, accounts, schedules: [], payeeName: () => "", today: span.today }), decisions, span.today).filter((f) => f.date >= span.start && f.date <= span.cutoff);
  const of = (detector: string) => open.filter((f) => f.detector === detector).map((f) => ({ key: f.key, ids: f.entryIds }));
  const without = totals.entries ? await rowsOf<{ id: string }>(connection, { table: "transactions", options: { splits: "inline" }, filter: buildSearchFilter(filter.base, ledgerConstraints(filter), span.today), select: ["id"] }) : [];
  return { uncategorized: totals.entries, sign: fnv1aHex(without.map((r) => r.id).sort().join()), duplicates: of("duplicate"), transfers: of("transfer"), inReview };
}

export type ScheduleEntry = { id: string; date: string; schedule: string | null; payee: string | null; account: string; amount: number };
export type SchedulesRead = { schedules: Awaited<ReturnType<ReturnType<typeof getTransport>["getSchedules"]>>; linked: ScheduleEntry[]; /** Entries of the same payees that belong to no schedule. */ loose: ScheduleEntry[]; payees: ReadonlyMap<string, string> };
/** How far around the month an entry of a schedule can be and still be the one of an occurrence in it. */
const AROUND = 45;
export async function readSchedules(connection: ConnectionInstance, span: Span): Promise<SchedulesRead> {
  // One that was completed since was still due in this month: Actual leaves its last date as it was.
  const schedules = (await getTransport(connection).getSchedules()).filter((s) => !s.completed || (!!s.nextDate && s.nextDate >= span.start));
  if (!schedules.length) return { schedules, linked: [], loose: [], payees: new Map() };
  const range = [{ date: { $gte: addDays(span.start, -AROUND) } }, { date: { $lte: addDays(span.end, AROUND) } }], select = ["id", "date", "schedule", "payee", "account", "amount"];
  const linked = await rowsOf<ScheduleEntry>(connection, { table: "transactions", options: { splits: "none" }, filter: { $and: [...range, { schedule: { $ne: null } }] }, select });
  const payeeIds = [...new Set(schedules.flatMap((s) => s.payeeId ?? []))], loose: ScheduleEntry[] = [];
  for (let at = 0; at < payeeIds.length; at += 200) loose.push(...await rowsOf<ScheduleEntry>(connection, { table: "transactions", options: { splits: "none" }, filter: { $and: [...range, { schedule: null }, { payee: { $oneof: payeeIds.slice(at, at + 200) } }] }, select }));
  const payees = schedules.some((s) => !s.name?.trim()) ? new Map((await getTransport(connection).getPayees()).map((p) => [p.id, p.name])) : new Map<string, string>();
  return { schedules, linked, loose, payees };
}

export async function readBudget(connection: ConnectionInstance, client: QueryClient, span: Span) {
  const { budgetMode: mode } = await fetchBudgetPreferences(connection);
  try {
    return { mode, state: await client.fetchQuery({ ...budgetMonthDataQueryOptions(connection, span.month), staleTime: 0, retry: false }) };
  } catch (error) {
    if (isMissingBudgetMonthError(error, span.month)) throw new Error("Actual has no budget for this month.");
    throw error;
  }
}
export type BudgetRead = Awaited<ReturnType<typeof readBudget>>;

export const readCreditCards = (connection: ConnectionInstance) => readCards(connection);
export type CardsRead = Awaited<ReturnType<typeof readCards>>;

export type LoanRead = { id: string; name: string } & ({ installments: Pick<Installment, "no" | "dueDate" | "status" | "scheduledMinor" | "note" | "checkKind" | "payment" | "settledBy">[] } | { problem: string });
/** The loans tracked in Actual by the end of the month, planned as they stood then. Repayments still in their grace days may be a little later. */
export async function readLoans(connection: ConnectionInstance, { cutoff, today }: Pick<Span, "cutoff" | "today">, /** The due days that belong to the month, as with card bills. */ days: BillDays): Promise<LoanRead[]> {
  // As the loan stood on the last of these days. What is paid after it settles nothing in this month.
  const end = days.through < today ? days.through : today;
  const tracked = (await listDebts(connection.budgetSyncId, true)).filter((d) => d.status !== "draft" && d.trackingStartDueDate && d.trackingStartDueDate <= days.through && !(d.paidOffOn && d.paidOffOn < days.from));
  const loans: LoanRead[] = [];
  for (const { id, name } of tracked) {
    try {
      const read = await getDebt(id);
      // One that was archived after the month still had its repayments in it, until that day.
      const archived = read.debt.status === "archived" ? read.debt.archivedAt?.slice(0, 10) ?? "" : null, last = archived !== null && archived < days.through ? archived : days.through;
      if (archived !== null && archived <= cutoff) continue;
      const detail = { ...read, debt: { ...read.debt, status: "active" as const } }, first = await readTrackedLoan(connection, detail, end, today);
      if (first.state === "untracked") continue;
      if (first.state === "unavailable") { loans.push({ id, name, problem: first.reason }); continue; }
      const due = first.loan.plan.installments.filter((i) => i.dueDate <= last), untilOf = (i: { dueDate: string }) => addDays(i.dueDate, first.loan.debt.missingGraceDays);
      // One that is open at the end and still has days left is settled by its own last day, whatever came after it.
      const waits = (i: (typeof due)[number]) => (i.status === "missing" || i.status === "upcoming" || i.checkKind === "short") && untilOf(i) >= end && today > end;
      const later = new Map<number, (typeof due)[number]>();
      let problem: string | null = null;
      for (const until of new Set(due.filter(waits).map(untilOf))) {
        const read = await readTrackedLoan(connection, detail, until < today ? until : today, today);
        if (read.state !== "ready") { problem = read.state === "unavailable" ? read.reason : "The loan is not tracked any more"; break; }
        for (const i of read.loan.plan.installments) if (untilOf(i) === until) later.set(i.no, i.status === "upcoming" && until < today ? { ...i, status: "missing", note: `No payment found by ${until}.` } : i);
      }
      loans.push(problem ? { id, name, problem } : { id, name, installments: due.map((i) => (waits(i) ? later.get(i.no) ?? i : i)) });
    } catch (error) { loans.push({ id, name, problem: (error as { message?: string } | null)?.message || "The loan could not be read" }); }
  }
  return loans;
}

export type Figures = { receivedMinor: number; spentMinor: number; netMinor: number | null; netNote: string | null };
/** What came in and went out in the month, exactly as Financial Insights counts it. */
export async function readFigures(connection: ConnectionInstance, span: Span): Promise<Figures> {
  const { raw, snapshot } = await readBudgetFacts(connection, span.cutoff), ledger = buildLedger(snapshot.facts);
  const period = resolvePeriod({ kind: "custom", startMonth: span.month, endMonth: span.month }, span.today, ledger.firstMonth);
  const { received, spent, moneyKept } = summarize(ledger, period, assetReviewOf(raw, period).assetReview);
  return { receivedMinor: received, spentMinor: spent, netMinor: moneyKept.state === "ready" ? moneyKept.value : null, netNote: (moneyKept.state === "ready" ? moneyKept.warning : moneyKept.reason) ?? null };
}

/** Entries for the tasks that look for one. `known` are the records there are, so a rule about one that is gone is noticed. */
export type EntriesRead = { entries: LedgerEntry[]; known: Record<"payee" | "category" | "account", ReadonlySet<string>>; /** Where the other side of a transfer is, by its id. */ accountOf: ReadonlyMap<string, { accountId: string; accountName: string }> };
async function accountsOf(connection: ConnectionInstance, entries: readonly LedgerEntry[]): Promise<EntriesRead["accountOf"]> {
  const rows = entries.flatMap((e) => [e, ...e.lines]), found = new Map(rows.map((r) => [r.id, { accountId: r.accountId, accountName: r.accountName }]));
  // The other side can have a date of its own, outside the days that were read.
  const missing = [...new Set(rows.flatMap((r) => (r.transferId && !found.has(r.transferId) ? [r.transferId] : [])))];
  if (missing.length) for (const r of (await fetchEntries(connection, missing)).flatMap((e) => [e, ...e.lines])) found.set(r.id, { accountId: r.accountId, accountName: r.accountName });
  return found;
}
/** One read for all tasks: the days any of them looks at. */
export async function readTaskEntries(connection: ConnectionInstance, range: { from: string; to: string }, today: string): Promise<EntriesRead> {
  const base = emptyFilterState({ date: { preset: "custom", ...range } }), transport = getTransport(connection);
  const read = range.from > range.to ? { entries: [], more: false } : await fetchLedger(connection, base, ledgerConstraints(emptyFilter({ base, closed: true })), { key: "date", direction: "desc" }, CHECKED_MOST, today);
  if (read.more) throw new Error("There are too many entries to look through for this task.");
  const accounts = await transport.getAccounts(), payees = await transport.getPayees(), { categories } = await transport.getCategoryGroups(), accountOf = await accountsOf(connection, read.entries);
  return { entries: read.entries, known: { account: new Set(accounts.map((a) => a.id)), payee: new Set(payees.map((p) => p.id)), category: new Set(categories.map((c) => c.id)) }, accountOf };
}

export type TaggedRead = Pick<EntriesRead, "entries" | "accountOf">;
/** Entries with the tag of this month, whatever their date, and entries of the month with any tag. The query is only rough: `meantFor` reads the tags. */
export async function readTagged(connection: ConnectionInstance, { month, start, cutoff, today }: Span): Promise<TaggedRead> {
  const tagged = { $and: [{ date: { $lte: today } }, { $or: [{ notes: { $like: `%#${month}%` } }, { $and: [{ date: { $gte: start } }, { date: { $lte: cutoff } }, { notes: { $like: "%#____-__%" } }] }] }] }, base = emptyFilterState();
  const read = await fetchLedger(connection, base, { ...ledgerConstraints(emptyFilter({ base, closed: true })), where: tagged }, { key: "date", direction: "desc" }, CHECKED_MOST, today);
  // The note of a split counts for its lines, which have none of their own.
  const splits = await rowsOf<{ id: string }>(connection, { table: "transactions", options: { splits: "all" }, filter: { $and: [{ is_parent: true }, tagged] }, select: ["id"], orderBy: [{ date: "desc" }, { id: "desc" }], limit: CHECKED_MOST });
  if (read.more || splits.length >= CHECKED_MOST) throw new Error("Too many entries have a month tag to read them all.");
  const have = new Set(read.entries.map((e) => e.id)), entries = [...read.entries, ...await fetchEntries(connection, splits.map((s) => s.id).filter((id) => !have.has(id)))];
  return { entries, accountOf: await accountsOf(connection, entries) };
}
