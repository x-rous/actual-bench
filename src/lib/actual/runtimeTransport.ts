import { syncTransactionFilter, type SyncTransactionQuery } from "./syncTransactionQuery";
import { runtimeTiming } from "./runtime/diagnostics";
import { readStructuralAccounts } from "./structuralTransactionReads";
import { normalizeAccount } from "../api/accounts";
import { normalizeAccountGroup } from "../api/accountGroups";
import { dashboardWrites } from "./dashboards";
import {
  normalizeCategory,
  normalizeCategoryGroup,
  type CategoryGroupsResponse,
} from "../api/categoryGroups";
import {
  extractNote,
  parseNotesIndexIds,
  toAccountNoteId,
  toBudgetNoteId,
  type NoteRow,
} from "../api/noteIds";
import { normalizePayee } from "../api/payees";
import { normalizeRule } from "../api/rules";
import { normalizeSchedule } from "../api/schedules";
import { normalizeTag } from "../api/tags";
import type { BrowserApiConnection } from "@/store/connection";
import type {
  ApiAccount,
  ApiAccountGroup,
  ApiCategory,
  ApiCategoryGroup,
  ApiPayee,
  ApiRule,
  ApiSchedule,
  ApiTag,
} from "@/types/api";
import type {
  Account,
  AccountGroup,
  Payee,
  Rule,
  Schedule,
  Tag,
} from "@/types/entities";
import type {
  ActualApi,
  ActualQueryBuilder,
  ActualRuntimeHost,
  ApiImportTransaction,
  ApiTransaction,
} from "./runtime/types";
import { prepareRuleForTransport, prepareRulePatchForTransport } from "./ruleMutation";
import {
  unsupportedTransportOperation,
  type ActualBenchTransport,
  type CreateTransactionsForSyncResult,
  type ListTransactionsForSyncInput,
  type TransactionReadSession,
  type ResolvedSyncPayee,
  type ScheduleWriteInput,
  type SyncAppliedSnapshot,
  type SyncCreatedTransaction,
  type SyncSourceSplitLine,
  type SyncSourceTransaction,
  type SyncTargetLookup,
  type SyncTargetLookupTransaction,
  type BatchTransactionUpdate,
  type SyncTargetTransactionInput,
  type UpdateTransactionForSyncInput,
  type TransportBudgetMonth,
} from "./transport";
import { listAccountsForBankSync } from "./bankSyncAccounts";
import {
  completeTransferLink,
  inspectTransferLink,
  linkCounterpart,
  readsReportTransferIds,
  restructureAsSplit,
  verifySplit,
  type RawTxn,
  type StructurePrimitives,
  type WriteWatch,
  convertToTransfer,
  restoreSplit,
  adjustSplitAmounts,
  inspectSplitAmounts,
  revertTransferConversion,
  unlinkTransfer,
} from "./transactionStructure";
import { runBankSyncForAccounts } from "./runBankSync";
import { BANK_SYNC_COUNT_WINDOW_DAYS } from "./bankSync";
import type { BankSyncOutcome } from "./bankSync";
import { getBudgetFileSyncCapabilities } from "@/lib/sync/capabilities";
import { normalizeName } from "@/lib/sync/normalize";

type RecordLike = Record<string, unknown>;
type ApiCategoryGroupWithId = ApiCategoryGroup & { id: string };

function isRecord(value: unknown): value is RecordLike {
  return typeof value === "object" && value !== null;
}

function asString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value : undefined;
}

function asBoolean(value: unknown): boolean {
  return value === true;
}

function normalizeDirectAccount(raw: unknown): Account | null {
  if (!isRecord(raw)) return null;
  const id = asString(raw.id);
  const name = asString(raw.name);
  if (!id || !name) return null;

  return normalizeAccount({
    id,
    name,
    offbudget: asBoolean(raw.offbudget),
    closed: asBoolean(raw.closed),
    account_group_id: asString(raw.account_group_id) || null,
    ...(typeof raw.sort_order === "number" && Number.isFinite(raw.sort_order) ? { sort_order: raw.sort_order } : {}),
  } satisfies ApiAccount);
}

function normalizeDirectPayee(raw: unknown): Payee | null {
  if (!isRecord(raw)) return null;
  const id = asString(raw.id);
  const name = asString(raw.name);
  if (!id || !name) return null;

  return normalizePayee({
    id,
    name,
    category: asString(raw.category),
    transfer_acct: asString(raw.transfer_acct),
  } satisfies ApiPayee);
}

function normalizeDirectTag(raw: unknown): Tag | null {
  if (!isRecord(raw)) return null;
  const id = asString(raw.id);
  const tag = asString(raw.tag) ?? asString(raw.name);
  if (!id || !tag) return null;

  return normalizeTag({
    id,
    tag,
    color: asString(raw.color) ?? null,
    description: asString(raw.description) ?? null,
  } satisfies ApiTag);
}

function normalizeDirectRule(raw: unknown): Rule | null {
  if (!isRecord(raw) || !asString(raw.id)) return null;
  return normalizeRule(raw as ApiRule);
}

function normalizeDirectSchedule(raw: unknown): Schedule | null {
  if (!isRecord(raw) || !asString(raw.id)) return null;
  return normalizeSchedule(raw as ApiSchedule);
}

function toDirectCategory(raw: unknown, fallbackGroupId?: string): ApiCategory | null {
  if (!isRecord(raw)) return null;
  const id = asString(raw.id);
  const name = asString(raw.name);
  const groupId = asString(raw.group_id) ?? asString(raw.group) ?? fallbackGroupId;
  if (!id || !name || !groupId) return null;

  return {
    id,
    name,
    group_id: groupId,
    is_income: asBoolean(raw.is_income),
    hidden: asBoolean(raw.hidden),
  } satisfies ApiCategory;
}

function toDirectCategoryGroup(raw: unknown): ApiCategoryGroup | null {
  if (!isRecord(raw)) return null;
  const id = asString(raw.id);
  const name = asString(raw.name);
  if (!id || !name) return null;

  const categories = Array.isArray(raw.categories)
    ? raw.categories
        .map((category) => toDirectCategory(category, id))
        .filter((category): category is ApiCategory => category !== null)
    : undefined;

  return {
    id,
    name,
    is_income: asBoolean(raw.is_income),
    hidden: asBoolean(raw.hidden),
    ...(categories ? { categories } : {}),
  } satisfies ApiCategoryGroup;
}

function responseRows<T>(response: unknown): T[] {
  if (Array.isArray(response)) return response as T[];
  if (isRecord(response) && Array.isArray(response.data)) return response.data as T[];
  return [];
}

function assertRecord(value: unknown, label: string): RecordLike {
  if (!isRecord(value)) {
    throw new Error("Direct browser API query adapter expected " + label + " to be an object.");
  }
  return value;
}

function getActualQueryInput(body: object): RecordLike {
  const parsed = assertRecord(body, "the query body");
  if ("ActualQLquery" in parsed) {
    return assertRecord(parsed.ActualQLquery, "ActualQLquery");
  }
  if ("table" in parsed) return parsed;

  throw new Error(
    'Direct browser API query adapter requires a query object with "table" or an "ActualQLquery" wrapper.'
  );
}

function assertQueryBuilderMethod(
  query: ActualQueryBuilder,
  method: keyof ActualQueryBuilder
): void {
  if (typeof query[method] !== "function") {
    throw new Error(
      "Direct browser API query adapter cannot apply ActualQL field because the installed Actual API query builder does not expose " +
        method +
        "()."
    );
  }
}

function toRepeatedValues(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [value];
}

function applyRepeatedBuilderMethod(
  query: ActualQueryBuilder,
  method: "filter" | "groupBy" | "orderBy",
  value: unknown
): ActualQueryBuilder {
  if (value === undefined) return query;

  assertQueryBuilderMethod(query, method);
  let nextQuery = query;
  for (const item of toRepeatedValues(value)) {
    if (method === "filter") {
      nextQuery = nextQuery.filter(assertRecord(item, "ActualQLquery.filter item"));
    } else {
      nextQuery = nextQuery[method](item);
    }
  }
  return nextQuery;
}

function getSafeInteger(value: unknown, field: "limit" | "offset"): number {
  if (
    typeof value !== "number" ||
    !Number.isSafeInteger(value) ||
    value < 0
  ) {
    throw new Error(
      "Direct browser API query adapter requires ActualQLquery." +
        field +
        " to be a non-negative safe integer."
    );
  }
  return value;
}

function getBooleanFlag(value: unknown, field: string): boolean {
  if (typeof value !== "boolean") {
    throw new Error(
      "Direct browser API query adapter requires ActualQLquery." +
        field +
        " to be a boolean when provided."
    );
  }
  return value;
}

function getUnfilterValue(value: unknown): string[] | undefined {
  if (value === undefined) return undefined;
  if (typeof value === "string") return [value];
  if (
    Array.isArray(value) &&
    value.every((item): item is string => typeof item === "string")
  ) {
    return value;
  }
  throw new Error(
    "Direct browser API query adapter requires ActualQLquery.unfilter to be a string or string array."
  );
}

function createBrowserQuery(api: ActualApi, body: object): unknown {
  if (typeof api.q !== "function") {
    throw unsupportedTransportOperation("browser-api", "ActualQL queries");
  }

  const query = getActualQueryInput(body);
  const supportedKeys = new Set([
    "table",
    "options",
    "filter",
    "select",
    "calculate",
    "groupBy",
    "orderBy",
    "limit",
    "offset",
    "unfilter",
    "raw",
    "withDead",
    "withoutValidatedRefs",
  ]);
  for (const key of Object.keys(query)) {
    if (!supportedKeys.has(key)) {
      throw new Error(
        "Direct browser API query adapter does not support ActualQL field: " + key
      );
    }
  }

  const table = asString(query.table);
  if (!table) {
    throw new Error("Direct browser API query adapter requires ActualQLquery.table.");
  }

  let browserQuery = api.q(table);
  if (query.options !== undefined) {
    browserQuery = browserQuery.options(assertRecord(query.options, "ActualQLquery.options"));
  }
  browserQuery = applyRepeatedBuilderMethod(browserQuery, "filter", query.filter);
  if (query.calculate !== undefined) {
    if (query.select !== undefined) {
      throw new Error(
        "Direct browser API query adapter does not support using select and calculate together."
      );
    }
    browserQuery = browserQuery.calculate(query.calculate);
  } else if (query.select !== undefined) {
    browserQuery = browserQuery.select(query.select);
  }
  browserQuery = applyRepeatedBuilderMethod(browserQuery, "groupBy", query.groupBy);
  browserQuery = applyRepeatedBuilderMethod(browserQuery, "orderBy", query.orderBy);
  if (query.limit !== undefined) {
    browserQuery = browserQuery.limit(getSafeInteger(query.limit, "limit"));
  }
  if (query.offset !== undefined) {
    browserQuery = browserQuery.offset(getSafeInteger(query.offset, "offset"));
  }

  const unfilter = getUnfilterValue(query.unfilter);
  if (unfilter !== undefined) {
    assertQueryBuilderMethod(browserQuery, "unfilter");
    browserQuery = browserQuery.unfilter(unfilter);
  }

  // Do not inject Direct-only default limits here. The workspace already warns
  // about risky unbounded reads, and silently changing Direct semantics would
  // make the same saved query return different data by connection mode.
  if (query.raw !== undefined && getBooleanFlag(query.raw, "raw")) {
    assertQueryBuilderMethod(browserQuery, "raw");
    browserQuery = browserQuery.raw();
  }
  if (query.withDead !== undefined && getBooleanFlag(query.withDead, "withDead")) {
    assertQueryBuilderMethod(browserQuery, "withDead");
    browserQuery = browserQuery.withDead();
  }
  if (
    query.withoutValidatedRefs !== undefined &&
    getBooleanFlag(query.withoutValidatedRefs, "withoutValidatedRefs")
  ) {
    assertQueryBuilderMethod(browserQuery, "withoutValidatedRefs");
    browserQuery = browserQuery.withoutValidatedRefs();
  }

  return browserQuery;
}

function getErrorMessage(value: unknown): string {
  if (value instanceof Error) return value.message;
  if (isRecord(value) && typeof value.message === "string") return value.message;
  return String(value || "Direct ActualQL query failed.");
}

function cleanBrowserQueryError(value: unknown): Error {
  const firstLine = getErrorMessage(value).split("\n")[0]?.trim();
  return new Error(
    firstLine
      ? "Direct ActualQL query failed: " + firstLine
      : "Direct ActualQL query failed."
  );
}

async function runBrowserQuery<T>(
  host: ActualRuntimeHost,
  connection: BrowserApiConnection,
  body: object
): Promise<T> {
  const api = await host.getRuntime(connection);
  const runner = api.aqlQuery?.bind(api) ?? api.runQuery?.bind(api);
  if (!runner) throw unsupportedTransportOperation("browser-api", "ActualQL queries");

  const query = createBrowserQuery(api, body);
  try {
    return (await runner(query)) as T;
  } catch (err) {
    throw cleanBrowserQueryError(err);
  }
}

/**
 * Direct-mode bank sync (RD-080 / PR-044).
 *
 * `api/bank-sync` awaits the pull, so by the time this resolves the import has
 * happened and a read afterwards sees the rows — which is what makes the
 * observed-new-transactions count meaningful here but not over HTTP.
 */
async function runBrowserBankSync(
  host: ActualRuntimeHost,
  connection: BrowserApiConnection,
  accountId?: string,
  signal?: AbortSignal
): Promise<BankSyncOutcome> {
  const api = await host.getRuntime(connection);
  const trigger = api.runBankSync?.bind(api);
  if (!trigger) {
    return {
      status: "unsupported",
      results: [],
      countsObserved: false,
      message: "This Actual version does not expose a bank sync trigger.",
    };
  }

  const countTransactions = async (id: string): Promise<number> => {
    // A bounded window: bank imports land recent transactions, and reading the
    // whole account's history on every sync would cost far more than the count
    // is worth.
    const now = Date.now();
    const from = new Date(now - BANK_SYNC_COUNT_WINDOW_DAYS * 24 * 60 * 60_000);
    // A day of headroom: providers post future-dated and pending rows, and an
    // end date of "today" would miss them and undercount the import.
    const to = new Date(now + 24 * 60 * 60_000);
    const rows = await api.getTransactions(id, isoDate(from), isoDate(to));
    return rows.length;
  };

  return runBankSyncForAccounts({
    loadAccounts: () => listAccountsForBankSync((body) => runBrowserQuery(host, connection, body)),
    accountId,
    signal,
    trigger: async (id) => {
      await trigger({ accountId: id });
    },
    synchronous: true,
    countTransactions,
  });
}

function isoDate(value: Date): string {
  return value.toISOString().slice(0, 10);
}

function toBudgetAmount(amount: number): number {
  if (!Number.isFinite(amount)) {
    throw new Error("Budget amount must be a finite number.");
  }
  return Math.round(amount);
}

function normalizeBudgetMonth(raw: unknown): TransportBudgetMonth {
  if (!isRecord(raw)) throw new Error("Budget month response was not an object.");
  return raw as TransportBudgetMonth;
}

function findBudgetedAmount(
  month: TransportBudgetMonth,
  categoryId: string
): number {
  for (const group of month.categoryGroups) {
    for (const category of group.categories) {
      if (category.id === categoryId) return category.budgeted ?? 0;
    }
  }
  throw new Error("Category " + categoryId + " was not found in month " + month.month + ".");
}

let browserBudgetBatchDepth = 0;

async function runBrowserBudgetBatch<T>(
  host: ActualRuntimeHost,
  connection: BrowserApiConnection,
  operation: () => Promise<T>
): Promise<T> {
  if (browserBudgetBatchDepth > 0) return operation();

  const api = await host.getRuntime(connection);
  let result: T | undefined;
  await api.batchBudgetUpdates(async () => {
    browserBudgetBatchDepth++;
    try {
      result = await operation();
    } finally {
      browserBudgetBatchDepth--;
    }
  });
  return result as T;
}

function buildActualQuery(
  api: ActualApi,
  table: string,
  select: "*" | string
): unknown {
  if (typeof api.q === "function") {
    return api.q(table).select(select);
  }

  return { table, select };
}

function denormalizeSchedule(input: ScheduleWriteInput): Omit<ApiSchedule, "id"> {
  if (input.date == null) throw new Error("Schedule date is required but was missing");

  const schedule: Omit<ApiSchedule, "id"> = {
    date: input.date,
    posts_transaction: input.postsTransaction,
    payee: input.payeeId ?? null,
    account: input.accountId ?? null,
  };
  if (input.name !== undefined) schedule.name = input.name;
  if (input.amount !== undefined) schedule.amount = input.amount;
  if (input.amountOp !== undefined) schedule.amountOp = input.amountOp;
  return schedule;
}

type BrowserRuleStage = "pre" | "post" | null;
type BrowserRule = Omit<ApiRule, "stage"> & { stage: BrowserRuleStage };

function toBrowserRuleStage(stage: Rule["stage"]): BrowserRuleStage {
  return stage === "default" ? null : stage;
}

function denormalizeRuleForBrowser(input: Omit<Rule, "id">): Omit<BrowserRule, "id"> {
  const rule = prepareRuleForTransport(input);
  return {
    ...rule,
    stage: toBrowserRuleStage(rule.stage),
  } as unknown as Omit<BrowserRule, "id">;
}

function denormalizeRulePatchForBrowser(
  id: string,
  patch: Partial<Omit<Rule, "id">>
): BrowserRule {
  const rule = prepareRulePatchForTransport(patch);
  return {
    id,
    ...rule,
    ...(rule.stage !== undefined ? { stage: toBrowserRuleStage(rule.stage) } : {}),
  } as unknown as BrowserRule;
}

async function getBrowserAccounts(
  host: ActualRuntimeHost,
  connection: BrowserApiConnection
): Promise<Account[]> {
  const api = await host.getRuntime(connection);
  return (await api.getAccounts())
    .map(normalizeDirectAccount)
    .filter((account): account is Account => account !== null);
}

async function mapWithConcurrency<TInput, TResult>(
  inputs: TInput[],
  limit: number,
  mapper: (input: TInput) => Promise<TResult>
): Promise<TResult[]> {
  const results = new Array<TResult>(inputs.length);
  let nextIndex = 0;

  async function worker(): Promise<void> {
    while (nextIndex < inputs.length) {
      const index = nextIndex++;
      results[index] = await mapper(inputs[index]);
    }
  }

  const workerCount = Math.min(limit, inputs.length);
  await Promise.all(Array.from({ length: workerCount }, () => worker()));
  return results;
}

async function getBrowserAccountBalances(
  host: ActualRuntimeHost,
  connection: BrowserApiConnection
): Promise<Map<string, number>> {
  const api = await host.getRuntime(connection);
  const accounts = await getBrowserAccounts(host, connection);
  const grouped = await groupedBrowserBalances(api);
  if (grouped) return new Map(accounts.map((account) => [account.id, (grouped.get(account.id) ?? 0) / 100] as const));
  const entries = await mapWithConcurrency(accounts, 6, async (account) => {
    const balance = await api.getAccountBalance(account.id);
    return [account.id, balance / 100] as const;
  });

  return new Map(entries);
}

/**
 * Whether Direct reads report `transfer_id`. The structural read selects every field, so the answer is
 * the same for every row: one sampled row decides it instead of re-reading the whole account (which
 * queued behind other reads for seconds when a page opened). Falls back to the full read when the
 * runtime has no query builder.
 */
async function directReportsTransferIds(host: ActualRuntimeHost, connection: BrowserApiConnection, accountId: string, sinceDate: string) {
  const api = await host.getRuntime(connection);
  const runner = api.aqlQuery?.bind(api) ?? api.runQuery?.bind(api);
  const query = api.q && runner ? api.q("transactions").filter({ $and: [
    { account: accountId }, { is_child: false }, ...(sinceDate ? [{ date: { $gte: sinceDate } }] : []),
  ] }).select("*").options({ splits: "all" }) : null;
  if (!query || !runner || typeof query.limit !== "function") {
    return readsReportTransferIds(directStructurePrimitives(host, connection), accountId, sinceDate);
  }
  const response = await runner(query.limit(1));
  if (!isRecord(response) || !Array.isArray(response.data)) throw new Error("Actual returned an incomplete structural transaction query.");
  return response.data.every((row) => isRecord(row) && Object.prototype.hasOwnProperty.call(row, "transfer_id"));
}

/**
 * Every account's balance in one read-only query, the same sum `getAccountBalance` returns (live,
 * non-parent transactions dated up to today in the runtime's local time). `getAccountBalance` runs as a
 * mutation in the browser runtime, so one call per account queued every other read for seconds per
 * call. Null when the runtime has no query builder; callers then fall back to per-account reads.
 */
async function groupedBrowserBalances(api: ActualApi): Promise<Map<string, number> | null> {
  const runner = api.aqlQuery?.bind(api) ?? api.runQuery?.bind(api);
  if (!api.q || !runner) return null;
  const now = new Date();
  const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
  try {
    const response = await runner(api.q("transactions").filter({ date: { $lte: today } }).groupBy("account")
      .select(["account", { balance: { $sum: "$amount" } }]));
    if (!isRecord(response) || !Array.isArray(response.data)) return null;
    const balances = new Map<string, number>();
    for (const row of response.data) {
      if (!isRecord(row) || typeof row.account !== "string" || typeof row.balance !== "number") return null;
      balances.set(row.account, row.balance);
    }
    return balances;
  } catch {
    return null;
  }
}

async function getBrowserCategoryGroups(
  host: ActualRuntimeHost,
  connection: BrowserApiConnection
): Promise<CategoryGroupsResponse> {
  const api = await host.getRuntime(connection);
  const groupRows = (await api.getCategoryGroups())
    .map(toDirectCategoryGroup)
    .filter(
      (group): group is ApiCategoryGroupWithId =>
        group !== null && typeof group.id === "string"
    );

  let categoryRows = groupRows.flatMap((group) => group.categories ?? []);
  const hasGroupsWithoutNestedCategories = groupRows.some(
    (group) => (group.categories?.length ?? 0) === 0
  );

  if (hasGroupsWithoutNestedCategories) {
    const categoriesFromApi = (await api.getCategories().catch(() => []))
      .map((category) => toDirectCategory(category))
      .filter((category): category is ApiCategory => category !== null);
    if (categoriesFromApi.length > 0) categoryRows = categoriesFromApi;
  }

  const categoriesByGroupId = new Map<string, ApiCategory[]>();
  for (const category of categoryRows) {
    const groupCategories = categoriesByGroupId.get(category.group_id);
    if (groupCategories) {
      groupCategories.push(category);
    } else {
      categoriesByGroupId.set(category.group_id, [category]);
    }
  }

  const groups = groupRows.map((group) =>
    normalizeCategoryGroup({
      ...group,
      categories: categoriesByGroupId.get(group.id) ?? [],
    })
  );
  const categories = categoryRows
    .filter((category): category is ApiCategory & { group_id: string } =>
      typeof category.group_id === "string"
    )
    .map((category) => normalizeCategory(category, category.group_id));

  return { groups, categories };
}

async function getBrowserAllNotes(
  host: ActualRuntimeHost,
  connection: BrowserApiConnection
): Promise<Map<string, string>> {
  const api = await host.getRuntime(connection);
  const query = buildActualQuery(api, "notes", "*");
  const runner = api.aqlQuery?.bind(api) ?? api.runQuery?.bind(api);
  let rows: NoteRow[] = [];
  if (runner) {
    try {
      rows = responseRows<NoteRow>(await runner(query));
    } catch (err) {
      throw cleanBrowserQueryError(err);
    }
  }

  const map = new Map<string, string>();
  for (const row of rows) {
    if (row.id && row.note) map.set(row.id, row.note);
  }
  return map;
}

// --- Cross Budget Sync transaction primitives (RD-053 / PR-019) -------------

type NameLookup = {
  payeeNames: Map<string, string>;
  categoryNames: Map<string, string>;
};

async function loadSyncNameLookup(
  api: ActualApi
): Promise<NameLookup> {
  const payeeNames = new Map<string, string>();
  for (const raw of await api.getPayees()) {
    const payee = normalizeDirectPayee(raw);
    if (payee) payeeNames.set(payee.id, payee.name);
  }

  const categoryNames = new Map<string, string>();
  for (const raw of await api.getCategories().catch(() => [])) {
    const category = toDirectCategory(raw);
    if (category?.id) categoryNames.set(category.id, category.name);
  }

  return { payeeNames, categoryNames };
}

function toSyncSplitLine(
  raw: ApiTransaction,
  parent: ApiTransaction,
  lookup: NameLookup
): SyncSourceSplitLine {
  const payeeId = asString(raw.payee) ?? null;
  const categoryId = asString(raw.category) ?? null;
  return {
    id: asString(raw.id) ?? null,
    amount: typeof raw.amount === "number" ? raw.amount : 0,
    payeeId,
    payeeName: payeeId ? lookup.payeeNames.get(payeeId) ?? null : null,
    categoryId,
    categoryName: categoryId ? lookup.categoryNames.get(categoryId) ?? null : null,
    notes: asString(raw.notes) ?? null,
    cleared: parent.cleared === true || raw.cleared === true,
    reconciled: parent.reconciled === true || raw.reconciled === true,
    importedId: asString(raw.imported_id) ?? asString(parent.imported_id) ?? null,
    importedPayee: asString(raw.imported_payee) ?? asString(parent.imported_payee) ?? null,
    transferId: Object.prototype.hasOwnProperty.call(raw, "transfer_id")
      ? asString(raw.transfer_id) ?? null
      : undefined,
    scheduleId: asString(raw.schedule) ?? asString(parent.schedule) ?? null,
    isChild: true,
    parentId: asString(raw.parent_id) ?? parent.id,
  };
}

function toSyncSourceTransaction(
  raw: ApiTransaction,
  lookup: NameLookup
): SyncSourceTransaction {
  const payeeId = asString(raw.payee) ?? null;
  const categoryId = asString(raw.category) ?? null;
  const isParent = raw.is_parent === true;
  const splitLines = isParent && Array.isArray(raw.subtransactions)
    ? raw.subtransactions.map((child) => toSyncSplitLine(child, raw, lookup))
    : [];

  return {
    id: raw.id,
    accountId: raw.account,
    date: raw.date,
    amount: typeof raw.amount === "number" ? raw.amount : 0,
    payeeId,
    payeeName: payeeId ? lookup.payeeNames.get(payeeId) ?? null : null,
    categoryId,
    categoryName: categoryId ? lookup.categoryNames.get(categoryId) ?? null : null,
    notes: asString(raw.notes) ?? null,
    cleared: raw.cleared === true,
    reconciled: raw.reconciled === true,
    importedId: asString(raw.imported_id) ?? null,
    importedPayee: asString(raw.imported_payee) ?? null,
    transferId: asString(raw.transfer_id) ?? null,
    scheduleId: asString(raw.schedule) ?? null,
    isParent,
    isChild: raw.is_child === true,
    parentId: asString(raw.parent_id) ?? null,
    splitLines,
  };
}

async function listBrowserTransactionsForSync(
  host: ActualRuntimeHost,
  connection: BrowserApiConnection,
  input: ListTransactionsForSyncInput,
  names: (api: ActualApi) => Promise<NameLookup> = loadSyncNameLookup
): Promise<SyncSourceTransaction[]> {
  const api = await host.getRuntime(connection);
  const lookup = input.resolveNames === false
    ? { payeeNames: new Map<string, string>(), categoryNames: new Map<string, string>() }
    : await names(api);
  // Empty date bounds are treated as open-ended by the runtime's grouped query.
  const rows = await api.getTransactions(
    input.accountId,
    input.startDate ?? "",
    input.endDate ?? ""
  );
  return rows
    .filter((row): row is ApiTransaction => isRecord(row) && typeof row.id === "string")
    // Split children arrive inline under their parent; skip any that also leak
    // in at the top level so we never double-count a split line.
    .filter((row) => row.is_child !== true)
    .map((row) => toSyncSourceTransaction(row, lookup));
}

async function queryBrowserTransactionsForSync(host: ActualRuntimeHost, connection: BrowserApiConnection, input: SyncTransactionQuery, names: (api: ActualApi) => Promise<NameLookup> = loadSyncNameLookup): Promise<SyncSourceTransaction[]> {
  const api = await host.getRuntime(connection);
  const runner = api.aqlQuery?.bind(api) ?? api.runQuery?.bind(api);
  if (!api.q || !runner) throw unsupportedTransportOperation("browser-api", "Structural transaction queries");
  const filter = syncTransactionFilter(input);
  const data = input.ids?.length && !input.importedIds?.length
    ? await groupedById(api, runner, [...new Set(input.ids)])
    : queryData(await runner(api.q("transactions").filter(filter).select("*").options({ splits: "grouped" })));
  const lookup: NameLookup = input.resolveNames === false ? { payeeNames: new Map(), categoryNames: new Map() } : await names(api);
  return data.filter((row): row is ApiTransaction => isRecord(row) && typeof row.id === "string" && row.is_child !== true).map((row) => toSyncSourceTransaction(row, lookup));
}

function queryData(response: unknown): unknown[] {
  if (!isRecord(response) || !Array.isArray(response.data)) throw new Error("Actual returned an incomplete structural transaction query.");
  return response.data;
}

/** Actual's default transaction order (date desc, starting balance, sort_order desc, id), with SQLite's binary text order. */
function actualTransactionOrder(a: Record<string, unknown>, b: Record<string, unknown>) {
  const text = (x: unknown, y: unknown) => { const [p, q] = [String(x ?? ""), String(y ?? "")]; return p < q ? -1 : p > q ? 1 : 0; };
  return text(b.date, a.date)
    || Number(Boolean(a.starting_balance_flag)) - Number(Boolean(b.starting_balance_flag))
    || (Number(b.sort_order) || 0) - (Number(a.sort_order) || 0)
    || text(a.id, b.id);
}

/**
 * The `splits: "grouped"` result for these ids, assembled from flat reads. A grouped lookup by id
 * scans the whole budget (about 85 ms per query in Node, several hundred in the browser runtime, on a
 * 38,000-transaction budget); the flat reads take about a millisecond each. A split line resolves to
 * its parent with every line, as in grouped mode, and rows keep Actual's default order. Checked
 * against grouped mode on a live budget for split lines, parents, transfers and missing ids.
 */
async function groupedById(api: ActualApi, runner: (query: ActualQueryBuilder) => Promise<unknown>, ids: string[]): Promise<unknown[]> {
  const flat = (filter: object) => runner(api.q!("transactions").filter(filter).select("*").options({ splits: "all" }))
    .then((response) => queryData(response).filter(isRecord));
  const found = await flat({ id: { $oneof: ids } });
  const parentIds = new Set<string>();
  for (const row of found) {
    if (row.is_child === true && typeof row.parent_id === "string") parentIds.add(row.parent_id);
    if (row.is_parent === true && typeof row.id === "string") parentIds.add(row.id);
  }
  const have = new Set(found.map((row) => row.id));
  const missing = [...parentIds].filter((id) => !have.has(id));
  const [parents, lines] = await Promise.all([
    missing.length ? flat({ id: { $oneof: missing } }) : Promise.resolve([]),
    parentIds.size ? flat({ parent_id: { $oneof: [...parentIds] } }) : Promise.resolve([]),
  ]);
  const top = new Map<unknown, Record<string, unknown>>();
  for (const row of [...found, ...parents]) if (row.is_child !== true && !top.has(row.id)) top.set(row.id, row);
  return [...top.values()].sort(actualTransactionOrder).map((row) => (row.is_parent === true
    ? { ...row, subtransactions: lines.filter((line) => line.parent_id === row.id).sort(actualTransactionOrder) }
    : row));
}

async function withRuntimeTransactionReadSession<T>(
  host: ActualRuntimeHost,
  connection: BrowserApiConnection,
  operation: (reader: TransactionReadSession) => Promise<T>
): Promise<T> {
  let runtime: ActualApi | undefined;
  let payees: Promise<Payee[]> | undefined;
  let lookup: Promise<NameLookup> | undefined;
  let closed = false;
  const sessionHost: ActualRuntimeHost = {
    ...host,
    async getRuntime(request) {
      if (closed) throw new Error("Transaction read session has ended");
      const api = await host.getRuntime(request);
      if (runtime !== api) {
        runtime = api;
        payees = undefined;
        lookup = undefined;
      }
      return api;
    },
  };
  const readPayees = (api: ActualApi) => payees ??= api.getPayees().then((rows) =>
    rows.map(normalizeDirectPayee).filter((payee): payee is Payee => payee !== null));
  const readNames = (api: ActualApi) => lookup ??= (async () => {
    const payeeNames = new Map((await readPayees(api)).map((p) => [p.id, p.name]));
    const categoryNames = new Map<string, string>();
    for (const raw of await api.getCategories().catch(() => [])) {
      const category = toDirectCategory(raw);
      if (category?.id) categoryNames.set(category.id, category.name);
    }
    return { payeeNames, categoryNames };
  })();
  try {
    return await operation({
      getPayees: async () => readPayees(await sessionHost.getRuntime(connection)),
      queryTransactionsForSync: (input) => queryBrowserTransactionsForSync(sessionHost, connection, input, readNames),
      listTransactionsForSync: (input) => listBrowserTransactionsForSync(sessionHost, connection, input, readNames),
    });
  } finally {
    closed = true;
    payees = undefined;
    lookup = undefined;
  }
}

async function createOrResolveBrowserPayee(
  host: ActualRuntimeHost,
  connection: BrowserApiConnection,
  name: string
): Promise<ResolvedSyncPayee> {
  const api = await host.getRuntime(connection);
  const target = normalizeName(name);
  for (const raw of await api.getPayees()) {
    const payee = normalizeDirectPayee(raw);
    if (payee && normalizeName(payee.name) === target) {
      return { id: payee.id, name: payee.name, created: false };
    }
  }
  const id = await api.createPayee({ name });
  return { id, name, created: true };
}

async function createBrowserTransactionsForSync(
  host: ActualRuntimeHost,
  connection: BrowserApiConnection,
  inputs: SyncTargetTransactionInput[]
): Promise<CreateTransactionsForSyncResult> {
  const api = await host.getRuntime(connection);
  if (inputs.length === 0) return { created: [] };

  // 1. Resolve/create every payee ONCE for the whole batch (load payees once,
  //    create missing ones on demand), instead of a lookup per transaction.
  const payeeIdByName = new Map<string, string>();
  for (const raw of await api.getPayees()) {
    const payee = normalizeDirectPayee(raw);
    if (payee) payeeIdByName.set(normalizeName(payee.name), payee.id);
  }
  async function resolvePayeeId(input: SyncTargetTransactionInput): Promise<string | null> {
    if (input.payeeId) return input.payeeId;
    if (!input.payeeName) return null;
    const key = normalizeName(input.payeeName);
    const existing = payeeIdByName.get(key);
    if (existing) return existing;
    const id = await api.createPayee({ name: input.payeeName });
    payeeIdByName.set(key, id);
    return id;
  }

  // 2. Build payloads with resolved payees, grouped by target account (Budget
  //    File Sync uses a single account, but grouping keeps this general).
  type Entry = { index: number; input: SyncTargetTransactionInput; payload: ApiImportTransaction; payeeId: string | null };
  const byAccount = new Map<string, { entries: Entry[]; minDate: string; maxDate: string }>();
  for (let index = 0; index < inputs.length; index++) {
    const input = inputs[index];
    const payeeId = await resolvePayeeId(input);
    const payload: ApiImportTransaction = {
      date: input.date,
      amount: input.amount,
      payee: payeeId,
      category: input.categoryId ?? null,
      notes: input.notes ?? null,
      // Actual defaults missing `cleared` to true; be explicit for synced rows.
      cleared: input.cleared ?? false,
    };
    if (input.importedId) payload.imported_id = input.importedId;
    // The payee is resolved to an id above; this is the *source* text, which
    // Actual stores separately. Sent only when supplied — Actual's own
    // normalization would otherwise fall back to `payee_name`, which this
    // transport does not send at all.
    if (input.importedPayee != null) payload.imported_payee = input.importedPayee;
    // Grouped split (RD-057 §6): create children inline under this parent. Their
    // payees are resolved to ids the same way as the parent's.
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

  /*
   * 3. One `addTransactions` per account, then ONE range read per account to
   *    recover ids and persisted fields by marker.
   *
   * `addTransactions` rather than `importTransactions` because the latter
   * dedupes on `imported_id` and can merge into an existing row — which would
   * destroy the deterministic marker that makes retrying a half-applied write
   * safe. That choice is about dedupe and nothing else; the two options below
   * are separate decisions that were once wrongly lumped in with it.
   *
   * **`runTransfers`** creates the counterpart leg when a payee is a transfer
   * payee. It was `false`, and since `addTransactions` runs rules *before* it
   * branches, a rule setting the payee to a transfer account produced a
   * transaction pointing at one with no other side — a one-legged transfer,
   * which is not merely incomplete but leaves the other account's balance wrong
   * and Actual's own UI assuming a pair that is not there.
   *
   * **`learnCategories`** lets Actual update its payee→category rules from what
   * was just written. Also `false`, and also wrong: rules run first, so a rule
   * that assigns a category does make one available to learn from, and this is
   * Actual's own behaviour operating on the user's own budget. It is gated in
   * Actual per payee (`payees.learn_categories`), so switching it off here
   * overrode a preference the user had already expressed there — and for people
   * who use reconciliation as an importer, it made Bench's transactions behave
   * unlike Actual's for no reason they could see.
   */
  const created: SyncCreatedTransaction[] = new Array(inputs.length);
  for (const [accountId, group] of byAccount) {
    await api.addTransactions(accountId, group.entries.map((e) => e.payload), {
      learnCategories: true,
      runTransfers: true,
    });

    const rowByMarker = new Map<string, ApiTransaction>();
    const rows = await api.getTransactions(accountId, group.minDate, group.maxDate);
    for (const row of rows) {
      if (!isRecord(row)) continue;
      const marker = asString(row.imported_id);
      if (marker && !rowByMarker.has(marker)) rowByMarker.set(marker, row as ApiTransaction);
    }

    for (const entry of group.entries) {
      const marker = entry.input.importedId ?? null;
      const row = marker ? rowByMarker.get(marker) : undefined;
      created[entry.index] = {
        requestIndex: entry.index,
        transactionId: row ? asString(row.id) ?? null : null,
        importedId: marker,
        resolvedPayeeId: entry.payeeId,
        applied: row ? appliedFromRow(row, entry.input.date) : null,
      };
    }
  }

  return { created };
}

async function updateBrowserTransactionForSync(
  host: ActualRuntimeHost,
  connection: BrowserApiConnection,
  input: UpdateTransactionForSyncInput
): Promise<SyncAppliedSnapshot | null> {
  const api = await host.getRuntime(connection);
  // Resolve/create the payee by name when only a name was given.
  let payeeId = input.payeeId ?? null;
  if (!payeeId && input.payeeName) {
    const key = normalizeName(input.payeeName);
    for (const raw of await api.getPayees()) {
      const payee = normalizeDirectPayee(raw);
      if (payee && normalizeName(payee.name) === key) {
        payeeId = payee.id;
        break;
      }
    }
    if (!payeeId) payeeId = await api.createPayee({ name: input.payeeName });
  }
  // Only fields the caller actually supplied are sent. `undefined` means
  // "leave this alone"; coercing it to null wipes whatever the transaction
  // holds, which for a partial update is silent data loss. Cross Budget Sync
  // always passes every field, so nothing changes for it.
  const fields: Record<string, unknown> = { date: input.date, amount: input.amount };
  if (payeeId !== null || input.payeeId !== undefined || input.payeeName !== undefined) {
    fields.payee = payeeId;
  }
  if (input.categoryId !== undefined) fields.category = input.categoryId;
  if (input.notes !== undefined) fields.notes = input.notes;
  if (input.cleared !== undefined) fields.cleared = input.cleared;
  if (input.importedPayee !== undefined) fields.imported_payee = input.importedPayee;

  await api.updateTransaction(input.transactionId, fields);
  if (input.returnApplied === false) return null;
  return readBrowserTargetTransaction(host, connection, {
    accountId: input.accountId,
    transactionId: input.transactionId,
    date: input.date,
  });
}

async function readBrowserTargetTransaction(
  host: ActualRuntimeHost,
  connection: BrowserApiConnection,
  input: { accountId: string; transactionId: string; date?: string }
): Promise<SyncAppliedSnapshot | null> {
  const api = await host.getRuntime(connection);
  // A date hint narrows the range read; otherwise scan a wide window.
  const start = input.date ?? "0001-01-01";
  const end = input.date ?? "9999-12-31";
  const rows = await api.getTransactions(input.accountId, start, end);
  for (const row of rows) {
    if (isRecord(row) && asString(row.id) === input.transactionId) {
      return appliedFromRow(row as ApiTransaction, input.date ?? asString(row.date) ?? "");
    }
  }
  return null;
}

/**
 * Apply many updates and deletes in a single call.
 *
 * `api.updateTransaction` re-reads the row with an AQL query, diffs it, and then
 * hands a one-row batch to Actual's own `transactions-batch-update` — inside a
 * mutation with its own undo entry. Doing that per transaction is what makes a
 * few hundred writes take minutes, so this calls the same batch handler once
 * with the whole set, which is what Actual's own bulk edit does.
 *
 * `send` reaches Actual's internal handlers, as the budget export already does.
 * That is a deliberate dependency on an unsupported surface: callers must be
 * ready for it to be unavailable, and fall back to writing one at a time.
 */
async function batchWriteBrowserTransactionsForSync(
  host: ActualRuntimeHost,
  connection: BrowserApiConnection,
  input: { updated: BatchTransactionUpdate[]; deleted: string[] }
): Promise<void> {
  const api = await host.getRuntime(connection);
  if (input.updated.length === 0 && input.deleted.length === 0) return;

  // Only fields the caller supplied travel, so a batch cannot clear what it was
  // not asked to change — the same contract as a single update.
  const updated = input.updated.map((entry) => {
    const row: Record<string, unknown> = { id: entry.id };
    if (entry.date !== undefined) row.date = entry.date;
    if (entry.amount !== undefined) row.amount = entry.amount;
    if (entry.payeeId !== undefined) row.payee = entry.payeeId;
    if (entry.categoryId !== undefined) row.category = entry.categoryId;
    if (entry.notes !== undefined) row.notes = entry.notes;
    if (entry.cleared !== undefined) row.cleared = entry.cleared;
    if (entry.importedPayee !== undefined) row.imported_payee = entry.importedPayee;
    return row;
  });

  await api.send("transactions-batch-update", {
    updated,
    deleted: input.deleted.map((id) => ({ id })),
  });
}

async function deleteBrowserTransactionForSync(
  host: ActualRuntimeHost,
  connection: BrowserApiConnection,
  input: { transactionId: string }
): Promise<void> {
  const api = await host.getRuntime(connection);
  await api.deleteTransaction(input.transactionId);
}

function appliedFromRow(row: ApiTransaction, fallbackDate: string): SyncAppliedSnapshot {
  return {
    amount: typeof row.amount === "number" ? row.amount : 0,
    date: asString(row.date) ?? fallbackDate,
    cleared: row.cleared === true,
    categoryId: asString(row.category) ?? null,
    payeeId: asString(row.payee) ?? null,
    notes: asString(row.notes) ?? null,
    importedPayee: asString(row.imported_payee) ?? null,
  };
}

async function getBrowserTargetLookupForSync(
  host: ActualRuntimeHost,
  connection: BrowserApiConnection,
  input: ListTransactionsForSyncInput
): Promise<SyncTargetLookup> {
  const api = await host.getRuntime(connection);
  const payees = (await api.getPayees())
    .map(normalizeDirectPayee)
    .filter((payee): payee is Payee => payee !== null);
  const payeeNameById = new Map(payees.map((p) => [p.id, p.name]));

  // Single range read serves BOTH the marker index and the dedupe transaction
  // list, so the caller does not need a second listTransactionsForSync (which
  // would reload payees + categories again).
  const importedIdIndex = new Map<string, string>();
  const transactions: SyncTargetLookupTransaction[] = [];
  const rows = await api.getTransactions(
    input.accountId,
    input.startDate ?? "",
    input.endDate ?? ""
  );
  for (const row of rows) {
    if (!isRecord(row) || row.is_child === true) continue;
    const id = asString(row.id);
    if (!id) continue;
    const importedId = asString(row.imported_id);
    if (importedId && !importedIdIndex.has(importedId)) importedIdIndex.set(importedId, id);
    const payeeId = asString(row.payee);
    transactions.push({
      id,
      date: asString(row.date) ?? "",
      amount: typeof row.amount === "number" ? row.amount : 0,
      payeeName: payeeId ? payeeNameById.get(payeeId) ?? null : null,
      categoryId: asString(row.category) ?? null,
      transferId: asString(row.transfer_id) ?? null,
      ...(row.is_parent === true && Array.isArray(row.subtransactions)
        ? { splitAmounts: row.subtransactions.map((line) => (isRecord(line) && typeof line.amount === "number" ? line.amount : 0)) }
        : {}),
    });
  }

  return { payees, importedIdIndex, transactions };
}

/**
 * Account-group methods for the Direct runtime. Groups live in the budget file
 * itself, so they work against any sync server; the only requirement is an
 * `@actual-app/api` build that has them (26.9+, which Bench pins).
 */
function accountGroupMethods(
  host: ActualRuntimeHost,
  connection: BrowserApiConnection
): Pick<
  ActualBenchTransport,
  "getAccountGroups" | "createAccountGroup" | "updateAccountGroup" | "deleteAccountGroup"
> {
  async function runtimeWithGroups() {
    const api = await host.getRuntime(connection);
    if (
      typeof api.getAccountGroups !== "function" ||
      typeof api.createAccountGroup !== "function" ||
      typeof api.updateAccountGroup !== "function" ||
      typeof api.deleteAccountGroup !== "function"
    ) {
      throw new Error("This Actual API build does not support account groups.");
    }
    return api as typeof api &
      Required<Pick<typeof api, "getAccountGroups" | "createAccountGroup" | "updateAccountGroup" | "deleteAccountGroup">>;
  }

  return {
    getAccountGroups: async () => {
      const api = await runtimeWithGroups();
      return (await api.getAccountGroups())
        .map((raw) => {
          if (!isRecord(raw)) return null;
          return normalizeAccountGroup({
            ...raw,
            sort_order: typeof raw.sort_order === "number" && Number.isFinite(raw.sort_order) ? raw.sort_order : null,
          } as ApiAccountGroup);
        })
        .filter((group): group is AccountGroup => group !== null);
    },
    createAccountGroup: async (input) => {
      const api = await runtimeWithGroups();
      const id = await api.createAccountGroup({ name: input.name });
      return { id, name: input.name };
    },
    updateAccountGroup: async (id, patch) => {
      const api = await runtimeWithGroups();
      const fields: { name?: string } = {};
      if (patch.name !== undefined) fields.name = patch.name;
      if (Object.keys(fields).length > 0) await api.updateAccountGroup(id, fields);
    },
    deleteAccountGroup: async (id) => {
      const api = await runtimeWithGroups();
      await api.deleteAccountGroup(id);
    },
  };
}

/**
 * Direct `updateTransaction` settle timing (R-18). Actual's
 * `api/transaction-update` does not await its batch, so the call resolves
 * before the write exists; starting another write inside that window
 * deadlocked the Direct runtime in the P1.0 spike. Tests shorten the waits.
 */
const directSettle = { pollMs: 100, quietMs: 400, deadlineMs: 15_000, recentMs: 2_000 };

/** Live experiments only: try a different quiet interval (the production value is 400 ms). */
export function __setDirectQuietMsForExperiments(ms: number): void {
  directSettle.quietMs = ms;
}

/** When Bench's last write on each Direct connection was seen landed and quiet. */
const lastSettledAt = new Map<string, number>();

export function __setDirectSettleTimingForTests(timing: Partial<typeof directSettle>): void {
  Object.assign(directSettle, timing);
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function directStructurePrimitives(host: ActualRuntimeHost, connection: BrowserApiConnection): StructurePrimitives {
  // Only the last successful settlement of this structural operation; never a cross-write cache.
  let settled: { watch: WriteWatch; accounts: Map<string, RawTxn[]> } | null = null;
  async function readAccount(accountId: string, sinceDate: string, untilDate?: string, phase = "preflight/readback"): Promise<RawTxn[]> {
    const timing = runtimeTiming(`Direct structural read (${phase})`);
    try {
      const api = await host.getRuntime(connection);
      timing.step("runtime access");
      const accounts = await readStructuralAccounts(api, [accountId], sinceDate, untilDate);
      timing.step("Actual structural queries");
      return accounts.get(accountId)!;
    } finally { timing.end(); }
  }
  async function snapshotOf(watch: WriteWatch, phase: string): Promise<{ fingerprint: string; accounts: Map<string, RawTxn[]> }> {
    const timing = runtimeTiming(`Direct snapshot (${phase})`);
    const parts: RawTxn[][] = [];
    try {
      const api = await host.getRuntime(connection);
      timing.step("runtime access");
      const accounts = await readStructuralAccounts(api, watch.accountIds, watch.sinceDate, watch.untilDate);
      for (const accountId of watch.accountIds) {
        parts.push(accounts.get(accountId)!);
      }
      timing.step(`Actual structural queries (${accounts.size} accounts)`);
      const fingerprint = JSON.stringify(parts);
      timing.step("fingerprint");
      return { fingerprint, accounts };
    } finally { timing.end(); }
  }
  return {
    readAccount,
    settledAccountSnapshot(accountId, sinceDate, untilDate) {
      if (!settled || settled.watch.sinceDate !== sinceDate || settled.watch.untilDate !== untilDate) return undefined;
      return settled.accounts.get(accountId);
    },
    async update(id, fields, watch) {
      const api = await host.getRuntime(connection);
      await settledWrite(`update of ${id}`, watch, () => api.updateTransaction(id, fields as Partial<ApiImportTransaction>), "update");
    },
    async remove(id, watch) {
      const api = await host.getRuntime(connection);
      await settledWrite(`delete of ${id}`, watch, () => api.deleteTransaction(id), "delete");
    },
  };

  /**
   * Run one write and return only when it has landed and the budget is quiet:
   * the watched accounts changed, then read the same twice across a quiet
   * interval, so the transfer handling for the other leg has finished too.
   */
  async function settledWrite(label: string, watch: WriteWatch, write: () => Promise<unknown>, kind: "update" | "delete"): Promise<void> {
    const timing = runtimeTiming(`Direct settlement (${kind})`);
    try {
      settled = null;
      // Never start a write while the budget is still changing (just opened and syncing, or a previous
      // write's transfer handling still running): that window deadlocked the Direct runtime (R-18).
      // Right after Bench's own write on this connection settled, the budget is known to be quiet.
      let before = await snapshotOf(watch, "before-write");
      timing.step("before-write snapshot");
      const quietBy = Date.now() + directSettle.deadlineMs;
      const justSettled = Date.now() - (lastSettledAt.get(connection.id) ?? 0) < directSettle.recentMs;
      let beforePolls = 0;
      while (!justSettled) {
        await sleep(directSettle.pollMs);
        beforePolls++;
        const again = await snapshotOf(watch, "before-write quiet check");
        if (again.fingerprint === before.fingerprint) break;
        before = again;
        if (Date.now() > quietBy) throw new Error(`Direct ${label}: the budget did not become quiet within ${directSettle.deadlineMs} ms; nothing was written`);
      }
      timing.step(`pre-write quiet check (${beforePolls} polls)`);
      await write();
      timing.step("Actual mutation returned");
      const started = Date.now();
      const overdue = () => Date.now() - started > directSettle.deadlineMs;
      let current = await snapshotOf(watch, "first post-write");
      timing.step("first post-write snapshot");
      let visibilityPolls = 0;
      while (current.fingerprint === before.fingerprint) {
        if (overdue()) throw new Error(`Direct ${label} did not land within ${directSettle.deadlineMs} ms`);
        await sleep(directSettle.pollMs);
        visibilityPolls++;
        current = await snapshotOf(watch, "write visibility poll");
      }
      timing.step(`write visibility (${visibilityPolls} additional polls)`);
      let quietChecks = 0;
      for (;;) {
        await sleep(directSettle.quietMs);
        quietChecks++;
        const next = await snapshotOf(watch, "post-write quiet check");
        if (next.fingerprint === current.fingerprint) {
          settled = { watch, accounts: next.accounts };
          break;
        }
        current = next;
        if (overdue()) throw new Error(`Direct ${label} did not settle within ${directSettle.deadlineMs} ms`);
      }
      timing.step(`post-write quiet check (${quietChecks} intervals)`);
      lastSettledAt.set(connection.id, Date.now());
    } finally { timing.end(); }
  }
}

export function createActualRuntimeTransport(
  connection: BrowserApiConnection,
  host: ActualRuntimeHost
): ActualBenchTransport {
  return {
    mode: connection.mode,
    sync: () => host.sync(connection),
    exportBudget: () => host.exportBudget(connection),
    dashboards: dashboardWrites(() => host.getRuntime(connection)),
    batchBudgetUpdates: (operation) => runBrowserBudgetBatch(host, connection, operation),
    runQuery: (body) => runBrowserQuery(host, connection, body),
    getServerVersion: async () => {
      const api = await host.getRuntime(connection);
      if (typeof api.getServerVersion !== "function") return null;
      const result = await api.getServerVersion().catch(() => null);
      return result && "version" in result ? result.version : null;
    },
    getAccounts: () => getBrowserAccounts(host, connection),
    getAccountBalances: () => getBrowserAccountBalances(host, connection),
    createAccount: async (input) => {
      const api = await host.getRuntime(connection);
      const id = await api.createAccount(
        {
          name: input.name,
          offbudget: input.offBudget,
          closed: false,
        },
        input.initialBalance !== undefined
          ? Math.round(input.initialBalance * 100)
          : undefined
      );
      // Closed through the plain flag, as in updateAccount: Actual's
      // closeAccount refuses a balance without a transfer account, so a new
      // account with a starting balance would be created and then reported
      // as failed (and created again on retry).
      if (input.closed) await api.updateAccount(id, { closed: true });
      return { id, ...input };
    },
    updateAccount: async (id, patch) => {
      const api = await host.getRuntime(connection);
      const fields: Partial<ApiAccount> = {};
      if (patch.name !== undefined) fields.name = patch.name;
      if (patch.offBudget !== undefined) fields.offbudget = patch.offBudget;
      if (patch.groupId !== undefined) fields.account_group_id = patch.groupId;
      // The plain flag, as actual-http-api's PATCH uses. Actual's closeAccount
      // deletes an account that has no transactions and refuses one with a
      // balance; moving a balance on close goes through closeAccount below.
      if (patch.closed !== undefined) fields.closed = patch.closed;
      if (Object.keys(fields).length > 0) await api.updateAccount(id, fields);
    },
    closeAccount: async (id, transfer) => {
      const api = await host.getRuntime(connection);
      await api.closeAccount(id, transfer.transferAccountId, transfer.transferCategoryId ?? undefined);
    },
    deleteAccount: async (id) => {
      const api = await host.getRuntime(connection);
      await api.deleteAccount(id);
    },
    ...accountGroupMethods(host, connection),

    getPayees: async () => {
      const api = await host.getRuntime(connection);
      return (await api.getPayees())
        .map(normalizeDirectPayee)
        .filter((payee): payee is Payee => payee !== null);
    },
    createPayee: async (input) => {
      const api = await host.getRuntime(connection);
      const id = await api.createPayee({ name: input.name });
      return { id, name: input.name };
    },
    updatePayee: async (id, patch) => {
      const api = await host.getRuntime(connection);
      const fields: Partial<ApiPayee> = {};
      if (patch.name !== undefined) fields.name = patch.name;
      await api.updatePayee(id, fields);
    },
    deletePayee: async (id) => {
      const api = await host.getRuntime(connection);
      await api.deletePayee(id);
    },
    mergePayees: async (targetId, mergeIds) => {
      const api = await host.getRuntime(connection);
      await api.mergePayees(targetId, mergeIds);
    },

    getCategoryGroups: () => getBrowserCategoryGroups(host, connection),
    createCategoryGroup: async (input) => {
      const api = await host.getRuntime(connection);
      return api.createCategoryGroup({
        name: input.name,
        is_income: input.isIncome,
        hidden: input.hidden,
      });
    },
    updateCategoryGroup: async (id, patch) => {
      const api = await host.getRuntime(connection);
      const fields: Partial<ApiCategoryGroup> = {};
      if (patch.name !== undefined) fields.name = patch.name;
      if (patch.hidden !== undefined) fields.hidden = patch.hidden;
      await api.updateCategoryGroup(id, fields);
    },
    deleteCategoryGroup: async (id, transferCategoryId) => {
      const api = await host.getRuntime(connection);
      await api.deleteCategoryGroup(id, transferCategoryId ?? undefined);
    },
    createCategory: async (input) => {
      const api = await host.getRuntime(connection);
      return api.createCategory({
        name: input.name,
        group_id: input.groupId,
        is_income: input.isIncome,
        hidden: input.hidden,
      });
    },
    updateCategory: async (id, patch) => {
      const api = await host.getRuntime(connection);
      const fields: Partial<ApiCategory> = {};
      if (patch.name !== undefined) fields.name = patch.name;
      if (patch.hidden !== undefined) fields.hidden = patch.hidden;
      if (patch.groupId !== undefined) fields.group_id = patch.groupId;
      await api.updateCategory(id, fields);
    },
    deleteCategory: async (id, transferCategoryId) => {
      const api = await host.getRuntime(connection);
      await api.deleteCategory(id, transferCategoryId ?? undefined);
    },

    getTags: async () => {
      const api = await host.getRuntime(connection);
      return (await api.getTags())
        .map(normalizeDirectTag)
        .filter((tag): tag is Tag => tag !== null);
    },
    createTag: async (input) => {
      const api = await host.getRuntime(connection);
      const id = await api.createTag({
        tag: input.name,
        color: input.color ?? null,
        description: input.description ?? null,
      });
      return { id, name: input.name, color: input.color, description: input.description };
    },
    updateTag: async (id, patch) => {
      const api = await host.getRuntime(connection);
      const fields: Partial<Omit<ApiTag, "id">> = {};
      if (patch.name !== undefined) fields.tag = patch.name;
      if ("color" in patch) fields.color = patch.color ?? null;
      if ("description" in patch) fields.description = patch.description ?? null;
      await api.updateTag(id, fields);
    },
    deleteTag: async (id) => {
      const api = await host.getRuntime(connection);
      await api.deleteTag(id);
    },

    getRules: async () => {
      const api = await host.getRuntime(connection);
      return (await api.getRules())
        .map(normalizeDirectRule)
        .filter((rule): rule is Rule => rule !== null);
    },
    createRule: async (input) => {
      const api = await host.getRuntime(connection);
      return normalizeRule(
        await api.createRule(denormalizeRuleForBrowser(input) as unknown as Omit<ApiRule, "id">)
      );
    },
    updateRule: async (id, patch) => {
      const api = await host.getRuntime(connection);
      await api.updateRule(denormalizeRulePatchForBrowser(id, patch) as unknown as ApiRule);
    },
    deleteRule: async (id) => {
      const api = await host.getRuntime(connection);
      await api.deleteRule(id);
    },

    getSchedules: async () => {
      const api = await host.getRuntime(connection);
      return (await api.getSchedules())
        .map(normalizeDirectSchedule)
        .filter((schedule): schedule is Schedule => schedule !== null);
    },
    createSchedule: async (input) => {
      const api = await host.getRuntime(connection);
      const id = await api.createSchedule(denormalizeSchedule(input));
      return {
        id,
        completed: false,
        ...input,
      };
    },
    updateSchedule: async (id, input) => {
      const api = await host.getRuntime(connection);
      await api.updateSchedule(id, denormalizeSchedule(input));
    },
    deleteSchedule: async (id) => {
      const api = await host.getRuntime(connection);
      await api.deleteSchedule(id);
    },

    getBudgetMonths: async () => {
      const api = await host.getRuntime(connection);
      return api.getBudgetMonths();
    },
    getBudgetMonth: async (month) => {
      const api = await host.getRuntime(connection);
      return normalizeBudgetMonth(await api.getBudgetMonth(month));
    },
    setBudgetAmount: async (month, categoryId, amount) => {
      const api = await host.getRuntime(connection);
      await api.setBudgetAmount(month, categoryId, toBudgetAmount(amount));
    },
    setBudgetCarryover: async (month, categoryId, flag) => {
      const api = await host.getRuntime(connection);
      await api.setBudgetCarryover(month, categoryId, flag);
    },
    transferBudget: async (month, input) => {
      await runBrowserBudgetBatch(host, connection, async () => {
        const api = await host.getRuntime(connection);
        const monthData = normalizeBudgetMonth(await api.getBudgetMonth(month));
        const fromBudgeted = findBudgetedAmount(monthData, input.fromCategoryId);
        const toBudgeted = findBudgetedAmount(monthData, input.toCategoryId);
        const amount = toBudgetAmount(input.amount);

        // Actual's browser API does not expose the server's category-transfer
        // endpoint. Setting both final budget values inside one batch keeps
        // the transfer atomic for the Direct transport.
        await api.setBudgetAmount(month, input.fromCategoryId, fromBudgeted - amount);
        await api.setBudgetAmount(month, input.toCategoryId, toBudgeted + amount);
      });
    },
    holdBudgetForNextMonth: async (month, amount) => {
      const api = await host.getRuntime(connection);
      await api.holdBudgetForNextMonth(month, toBudgetAmount(amount));
    },
    resetBudgetHold: async (month) => {
      const api = await host.getRuntime(connection);
      await api.resetBudgetHold(month);
    },

    getSyncCapabilities: () => getBudgetFileSyncCapabilities(connection),
    runBankSync: (input) => runBrowserBankSync(host, connection, input?.accountId, input?.signal),
    canRunBankSync: async () => {
      // The runtime is already open on any page that could offer this, so this
      // resolves from cache rather than loading a budget to answer a question.
      const api = await host.getRuntime(connection);
      return typeof api.runBankSync === "function";
    },
    listTransactionsForSync: (input) =>
      listBrowserTransactionsForSync(host, connection, input),
    queryTransactionsForSync: (input) => queryBrowserTransactionsForSync(host, connection, input),
    withTransactionReadSession: (operation) => withRuntimeTransactionReadSession(host, connection, operation),
    createOrResolvePayee: (input) =>
      createOrResolveBrowserPayee(host, connection, input.name),
    createTransactionsForSync: (inputs) =>
      createBrowserTransactionsForSync(host, connection, inputs),
    updateTransactionForSync: (input) =>
      updateBrowserTransactionForSync(host, connection, input),
    readTargetTransactionForSync: (input) =>
      readBrowserTargetTransaction(host, connection, input),
    deleteTransactionForSync: (input) =>
      deleteBrowserTransactionForSync(host, connection, input),
    batchWriteTransactionsForSync: (input) =>
      batchWriteBrowserTransactionsForSync(host, connection, input),
    restructureTransactionAsSplit: async (input) => {
      const primitives = directStructurePrimitives(host, connection);
      const result = await restructureAsSplit(primitives, input);
      const accountId = input.replaceCounterpart?.expected.accountId;
      const date = input.expected.date;
      const rows = accountId ? primitives.settledAccountSnapshot?.(accountId, date, date) : undefined;
      if (accountId && rows) {
        result.settledVerification = {
          accountId, date,
          rows: rows.map((row) => toSyncSourceTransaction(row as ApiTransaction, { payeeNames: new Map(), categoryNames: new Map() })),
        };
      }
      return result;
    },
    linkTransferCounterpart: (input) => linkCounterpart(directStructurePrimitives(host, connection), input),
    completeTransferLink: (input) => completeTransferLink(directStructurePrimitives(host, connection), input),
    inspectTransferLink: (input) => inspectTransferLink(directStructurePrimitives(host, connection), input),
    verifyRestructure: (input) => verifySplit(directStructurePrimitives(host, connection), input),
    restoreSplit: (input) => restoreSplit(directStructurePrimitives(host, connection), input),
    adjustSplitAmounts: (input) => adjustSplitAmounts(directStructurePrimitives(host, connection), input),
    inspectSplitAmounts: (input) => inspectSplitAmounts(directStructurePrimitives(host, connection), input),
    unlinkTransfer: (input) => unlinkTransfer(directStructurePrimitives(host, connection), input),
    mergeTransactions: async (ids) => {
      const api = await host.getRuntime(connection);
      if (typeof api.mergeTransactions !== "function") throw new Error("This version of Actual cannot merge transactions.");
      return api.mergeTransactions(ids);
    },
    convertToTransfer: (input) => convertToTransfer(directStructurePrimitives(host, connection), input),
    revertTransferConversion: (input) => revertTransferConversion(directStructurePrimitives(host, connection), input),
    canVerifyTransferLinks: (input) => directReportsTransferIds(host, connection, input.accountId, input.sinceDate),
    getTargetLookupForSync: (input) =>
      getBrowserTargetLookupForSync(host, connection, input),

    getNotesIndex: async () => {
      const notes = await getBrowserAllNotes(host, connection);
      return parseNotesIndexIds([...notes.keys()]);
    },
    getAccountNote: async (accountId) => {
      const api = await host.getRuntime(connection);
      return extractNote(await api.getNote(toAccountNoteId(accountId)));
    },
    getAllNotes: () => getBrowserAllNotes(host, connection),
    getCategoryLikeNote: async (id) => {
      const api = await host.getRuntime(connection);
      return extractNote(await api.getNote(id));
    },
    setAccountNote: async (accountId, note) => {
      const api = await host.getRuntime(connection);
      await api.updateNote(toAccountNoteId(accountId), note);
    },
    deleteAccountNote: async (accountId) => {
      const api = await host.getRuntime(connection);
      await api.updateNote(toAccountNoteId(accountId), null);
    },
    setCategoryNote: async (id, note) => {
      const api = await host.getRuntime(connection);
      await api.updateNote(id, note);
    },
    deleteCategoryNote: async (id) => {
      const api = await host.getRuntime(connection);
      await api.updateNote(id, null);
    },
    setBudgetMonthNote: async (month, note) => {
      const api = await host.getRuntime(connection);
      await api.updateNote(toBudgetNoteId(month), note);
    },
    deleteBudgetMonthNote: async (month) => {
      const api = await host.getRuntime(connection);
      await api.updateNote(toBudgetNoteId(month), null);
    },
  };
}
