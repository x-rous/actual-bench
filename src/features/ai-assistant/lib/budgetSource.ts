import type { QueryClient } from "@tanstack/react-query";
import { getDebt, listDebts } from "@/features/assets-debt/lib/debtsApi";
import { readTrackedLoan } from "@/features/assets-debt/lib/trackedLoan";
import { bufferSpendingGroups } from "@/features/financial-insights/lib/bufferSpending";
import { assetBookOf, heldAssets, loanRefs, tooManyEntries } from "@/features/financial-insights/lib/assetBooks";
import { readAccountRecords, readBench, readBudgetFacts } from "@/features/financial-insights/lib/budgetFacts";
import { assetReviewOf, readFactsBetween } from "@/features/financial-insights/lib/insightsData";
import { getPayeeCleanupMetadata } from "@/features/payee-cleanup/lib/payeeMetadata";
import { getTransport } from "@/lib/actual";
import { fetchBudgetPreferences } from "@/lib/api/preferences";
import { getAllTransactionCounts, runQuery } from "@/lib/api/query";
import type { Skill } from "@/lib/ai/skills/skill";
import type { BenchStatus } from "@/lib/ai/status";
import type { PayeeCleanupSuppressionRecord, RuleDiagnosticsDismissalRecord } from "@/lib/app-db/types";
import type { ToolSource } from "@/lib/ai/tools/source";
import { classMapsFromRecords } from "@/lib/account-class";
import { flagMapsFromRecords } from "@/lib/account-class/flags";
import { readBook } from "@/lib/asset-registry/ledger";
import { lastValuedOn } from "@/lib/asset-registry/valueBridge";
import { DEFAULT_BUFFER_SETTINGS, parseBufferSettings } from "@/lib/financial-insights/bufferScenario";
import { buildLedger, cashBuffer, summarize, type LoanScheduleInput } from "@/lib/financial-insights/measures";
import { readPayeeRows } from "@/lib/financial-insights/reads";
import { readStatementEntries } from "@/lib/financial-insights/statementReads";
import { buildStatements } from "@/lib/financial-insights/statements";
import { createReconciliationTransport } from "@/lib/reconciliation/transportAdapter";
import { assetValues, homeEquity, type AssetBook } from "@/lib/financial-insights/wealth";
import type { ConnectionInstance } from "@/store/connection";
import { connectionFingerprint } from "@/lib/sync/connectionRef";
import { readLoanTrial } from "@/features/assets-debt/lib/loanTrial";
import { readCards } from "@/features/credit-cards/lib/readCards";
import { cardFacts, loanFacts, loanRowFacts, planReader } from "./pageReaders";

/**
 * What the assistant can read of the open budget, in either connection mode. Each thing is read once and kept, so make a new one
 * for each question: everything in one answer then comes from the same moment. A read that fails is tried again when next needed.
 */
export function createBudgetSource(connection: ConnectionInstance, today: string, queryClient: QueryClient): ToolSource {
  const transport = () => getTransport(connection);
  const kept = new Map<string, Promise<unknown>>();
  const once = <T>(key: string, read: () => Promise<T>): Promise<T> => {
    const known = kept.get(key) as Promise<T> | undefined;
    if (known) return known;
    const reading = read();
    kept.set(key, reading);
    reading.catch(() => kept.delete(key));
    return reading;
  };
  const preferences = () => once("preferences", () => fetchBudgetPreferences(connection));
  const accounts = () => once("accounts", () => transport().getAccounts());

  const records = () => once("records", () => readAccountRecords(connection.budgetSyncId));
  const insights = () => once("insights", () => readBudgetFacts(connection, today, { accounts, records }));
  const plans = planReader(connection, queryClient, today, async () => { const { accountClasses, accountFlags } = await records(); return { classes: classMapsFromRecords(accountClasses), flags: flagMapsFromRecords(accountFlags) }; });

  const cardReads = () => once("cardReads", () => readCards(connection));

  return {
    today, budgetName: connection.label, accounts,
    payees: () => once("payees", () => transport().getPayees()),
    rules: () => once("rules", () => transport().getRules()),
    schedules: () => once("schedules", () => transport().getSchedules()),
    tags: () => once("tags", () => transport().getTags()),
    notes: () => once("notes", () => transport().getAllNotes()),
    categories: () => once("categories", () => transport().getCategoryGroups()),
    budgetType: async () => (await preferences()).budgetMode,
    currency: async () => (await preferences()).currency,
    firstDayOfWeek: async () => (await preferences()).firstDayOfWeek,
    budgetMonths: () => once("months", async () => [...(await transport().getBudgetMonths())].sort()),
    budgetMonth: (month) => once(`month:${month}`, () => transport().getBudgetMonth(month)),
    insights: async () => (await insights()).snapshot,
    factsBetween: (from, to, where = []) => once(`facts:${from}:${to}:${JSON.stringify(where)}`, async () => readFactsBetween(connection, (await insights()).snapshot.facts, from, to, where)),
    payeeRows: (startDate, endDate, where = []) => once(`payees:${startDate}:${endDate}:${JSON.stringify(where)}`, () => readPayeeRows(connection, startDate, endDate, today, where)),
    financeStatements: (period) => once(`statements:${period.startDate}:${period.endDate}`, async () => {
      const { raw, snapshot } = await insights(), ledger = buildLedger(snapshot.facts), { moneyKept } = summarize(ledger, period, assetReviewOf(raw, period).assetReview);
      return buildStatements({
        ledger, period, categories: snapshot.categories, entries: await readStatementEntries(connection, period), assetEntries: raw.assetEntries, savedClassifications: raw.savedClassifications,
        basisIssue: moneyKept.state === "ready" ? null : moneyKept.reason,
      });
    }),
    loans: () => once("loans", () => loanFacts(connection, today)),
    loanTrial: (id) => once(`trial:${id}`, () => readLoanTrial(connection, id, today)),
    loanRows: (id) => once(`loan:${id}`, () => loanRowFacts(connection, id, today)),
    trackedLoan: async (id) => readTrackedLoan(connection, await getDebt(id), today),
    cards: () => once("cards", async () => cardFacts(await cardReads())),
    cardActivity: async (accountId) => (await cardReads()).entries.find((entry) => entry.card.accountId === accountId && entry.fresh)?.snapshot ?? null,
    assets: (period) => once(`assets:${period.startMonth}:${period.endMonth}`, async () => {
      const { raw, snapshot } = await insights();
      const ledger = buildLedger(snapshot.facts);
      const assets = heldAssets(raw.registryAssets, ledger), accountIds = [...new Set(assets.map((a) => a.actualAccountId))].sort();
      const unreadable = tooManyEntries(accountIds, ledger);
      const books = new Map<string, AssetBook | null>();
      for (const id of accountIds) if (!unreadable.has(id)) books.set(id, await once(`book:${id}`, () => readBook(transport(), id, today)).then((book) => assetBookOf(book, raw.registryAssets, raw.registryMetadata), () => null));
      const held = new Set(assets.map((a) => a.id)), linked = [...new Set(raw.debtLinks.filter((l) => held.has(l.assetId)).map((l) => l.debtId))];
      const loans = linked.length ? loanRefs(await listDebts(connection.budgetSyncId, true), linked) : [];
      const rows = assetValues({ ledger, period, assets, books, links: raw.debtLinks, loans, unreadable, registryRead: raw.registryRead });
      const valuedOn = new Map(assets.flatMap((a) => { const on = lastValuedOn(books.get(a.actualAccountId)?.rows.filter((r) => r.assetId === a.id) ?? [], period.endDate); return on ? [[a.id, on] as const] : []; }));
      return { rows, equity: homeEquity(rows), valuedOn };
    }),
    cashBuffer: () => once("buffer", async () => {
      const { raw, snapshot } = await insights();
      const settings = parseBufferSettings((await readBench<{ settings: unknown }>("/api/cash-buffer-settings", connection.budgetSyncId)).settings) ?? DEFAULT_BUFFER_SETTINGS;
      const ledger = buildLedger(snapshot.facts, settings.cashBasis);
      const schedules = new Map<string, LoanScheduleInput>(raw.loans.schedules.map((l) => [l.accountId, l.state === "ready" ? { state: "ready", monthlyMinor: l.monthlyMinor } : { state: "unavailable", reason: l.reason }]));
      const typical = bufferSpendingGroups(ledger, today, snapshot.categories, settings), spendingMinor = settings.method === "median" ? typical?.spendingMinor : undefined;
      return { buffer: cashBuffer(ledger, today, schedules, { months: settings.averageMonths, method: settings.method, spendingMinor }), settings, categories: typical?.categories };
    }),
    accountEntries: (accountId, from, to) => once(`entries:${accountId}:${from}:${to}`, async () => (await createReconciliationTransport(transport()).loadTransactions({ accountId, startDate: from, endDate: to })).transactions),
    status: () => once("status", () => readBench<BenchStatus>("/api/ai/status", connection.budgetSyncId, { connection: connectionFingerprint(connection) })),
    upkeep: () => once("upkeep", async () => {
      const { categories, groups } = await transport().getCategoryGroups();
      const payeeMetadata = await getPayeeCleanupMetadata(connection), uses = await getAllTransactionCounts(connection, "payee");
      const [{ dismissals }, { suppressions }] = await Promise.all([
        readBench<{ dismissals: RuleDiagnosticsDismissalRecord[] }>("/api/rule-diagnostics-dismissals", connection.budgetSyncId), readBench<{ suppressions: PayeeCleanupSuppressionRecord[] }>("/api/payee-cleanup-suppressions", connection.budgetSyncId),
      ]);
      return { categories, groups, payeeMetadata, uses, dismissals, suppressions };
    }),
    skills: async () => (await readBench<{ skills: Skill[] }>("/api/ai/skills", connection.budgetSyncId)).skills,
    savedQueries: () => once("savedQueries", async () => (await readBench<{ savedQueries: { name: string; query: string }[] }>("/api/saved-queries", connection.budgetSyncId)).savedQueries),
    planNames: () => plans.names(),
    plan: (name) => once(`plan:${name}`, () => plans.compute(name)),
    query: async <T,>(actualQL: Record<string, unknown>) => (await runQuery<{ data: T[] }>(connection, { ActualQLquery: actualQL })).data,
  };
}
