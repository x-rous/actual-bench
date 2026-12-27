import {
  createAccountGroup,
  deleteAccountGroup,
  getAccountGroups,
  updateAccountGroup,
} from "../api/accountGroups";
import {
  createAccount,
  deleteAccount,
  getAccounts,
  getAccountBalances,
  updateAccount,
  closeAccount,
} from "../api/accounts";
import {
  createCategory,
  deleteCategory,
  updateCategory,
} from "../api/categories";
import {
  createCategoryGroup,
  deleteCategoryGroup,
  getCategoryGroups,
  updateCategoryGroup,
} from "../api/categoryGroups";
import { triggerAccountBankSync } from "../api/bankSync";
import { apiRequest, getServerVersion } from "../api/client";
import {
  deleteAccountNote,
  deleteBudgetMonthNote,
  deleteCategoryNote,
  getAllNotes,
  getNotesIndex,
  getAccountNote,
  getCategoryLikeNote,
  setAccountNote,
  setBudgetMonthNote,
  setCategoryNote,
} from "../api/notes";
import {
  createPayee,
  deletePayee,
  getPayees,
  mergePayees,
  updatePayee,
} from "../api/payees";
import {
  createRule,
  deleteRule,
  getRules,
  updateRule,
} from "../api/rules";
import {
  createSchedule,
  deleteSchedule,
  getSchedules,
  updateSchedule,
} from "../api/schedules";
import {
  createTag,
  deleteTag,
  getTags,
  updateTag,
} from "../api/tags";
import { listAccountsForBankSync } from "./bankSyncAccounts";
import { exportHttpApiBudget } from "./httpBudgetExport";
import { runBankSyncForAccounts } from "./runBankSync";
import {
  completeTransferLink,
  inspectTransferLink,
  linkCounterpart,
  readsReportTransferIds,
  restructureAsSplit,
  verifySplit,
  convertToTransfer,
  restoreSplit,
  adjustSplitAmounts,
  inspectSplitAmounts,
  revertTransferConversion,
  unlinkTransfer,
} from "./transactionStructure";
import type { HttpApiConnection } from "@/store/connection";
import { prepareRuleForTransport, prepareRulePatchForTransport } from "./ruleMutation";
import {
  type ActualBenchTransport,
  type TransportBudgetMonth,
} from "./transport";
import { getBudgetFileSyncCapabilities } from "@/lib/sync/capabilities";
import {
  createHttpTransactionsForSync,
  createOrResolveHttpPayee,
  deleteHttpTransactionForSync,
  mergeHttpTransactions,
  getHttpTargetLookupForSync,
  listHttpTransactionsForSync,
  queryHttpTransactionsForSync,
  withHttpTransactionReadSession,
  readHttpTargetTransactionForSync,
  updateHttpTransactionForSync,
  httpStructurePrimitives,
} from "./httpSyncTransactions";

export function createHttpApiTransport(
  connection: HttpApiConnection
): ActualBenchTransport {
  return {
    mode: "http-api",
    sync: () => Promise.resolve(),
    batchBudgetUpdates: (operation) => operation(),
    runQuery: (body) =>
      apiRequest(connection, "/run-query", {
        method: "POST",
        body,
      }),
    getServerVersion: async () => {
      try {
        return await getServerVersion(
          connection.baseUrl,
          connection.apiKey,
          connection.budgetSyncId
        );
      } catch {
        return null;
      }
    },
    getAccounts: () => getAccounts(connection),
    getAccountBalances: () => getAccountBalances(connection),
    createAccount: (input) => createAccount(connection, input),
    updateAccount: (id, patch) => updateAccount(connection, id, patch),
    deleteAccount: (id) => deleteAccount(connection, id),
    closeAccount: (id, transfer) => closeAccount(connection, id, transfer),
    getAccountGroups: () => getAccountGroups(connection),
    createAccountGroup: (input) => createAccountGroup(connection, input),
    updateAccountGroup: (id, patch) => updateAccountGroup(connection, id, patch),
    deleteAccountGroup: (id) => deleteAccountGroup(connection, id),

    getPayees: () => getPayees(connection),
    createPayee: (input) => createPayee(connection, input),
    updatePayee: (id, patch) => updatePayee(connection, id, patch),
    deletePayee: (id) => deletePayee(connection, id),
    mergePayees: (targetId, mergeIds) => mergePayees(connection, targetId, mergeIds),

    getCategoryGroups: () => getCategoryGroups(connection),
    createCategoryGroup: (input) => createCategoryGroup(connection, input),
    updateCategoryGroup: (id, patch) => updateCategoryGroup(connection, id, patch),
    deleteCategoryGroup: (id, transferCategoryId) => deleteCategoryGroup(connection, id, transferCategoryId),
    createCategory: (input) => createCategory(connection, input),
    updateCategory: (id, patch) => updateCategory(connection, id, patch),
    deleteCategory: (id, transferCategoryId) => deleteCategory(connection, id, transferCategoryId),

    getTags: () => getTags(connection),
    createTag: (input) => createTag(connection, input),
    updateTag: (id, patch) => updateTag(connection, id, patch),
    deleteTag: (id) => deleteTag(connection, id),

    getRules: () => getRules(connection),
    createRule: (input) => createRule(connection, prepareRuleForTransport(input)),
    updateRule: (id, patch) =>
      updateRule(connection, id, prepareRulePatchForTransport(patch)),
    deleteRule: (id) => deleteRule(connection, id),

    getSchedules: () => getSchedules(connection),
    createSchedule: (input) => createSchedule(connection, input),
    updateSchedule: (id, input) => updateSchedule(connection, id, input),
    deleteSchedule: (id) => deleteSchedule(connection, id),

    getBudgetMonths: async () => {
      const response = await apiRequest<{ data: string[] }>(connection, "/months");
      return response.data;
    },
    getBudgetMonth: async (month) => {
      const response = await apiRequest<{ data: TransportBudgetMonth }>(
        connection,
        "/months/" + month
      );
      return response.data;
    },
    setBudgetAmount: (month, categoryId, amount) =>
      apiRequest(connection, "/months/" + month + "/categories/" + categoryId, {
        method: "PATCH",
        body: { category: { budgeted: amount } },
      }),
    setBudgetCarryover: (month, categoryId, flag) =>
      apiRequest(connection, "/months/" + month + "/categories/" + categoryId, {
        method: "PATCH",
        body: { category: { carryover: flag } },
      }),
    transferBudget: (month, input) =>
      apiRequest(connection, "/months/" + month + "/categorytransfers", {
        method: "POST",
        body: {
          categorytransfer: {
            fromCategoryId: input.fromCategoryId,
            toCategoryId: input.toCategoryId,
            amount: input.amount,
          },
        },
      }),
    holdBudgetForNextMonth: (month, amount) =>
      apiRequest(connection, "/months/" + month + "/nextmonthbudgethold", {
        method: "POST",
        body: { amount },
      }),
    resetBudgetHold: (month) =>
      apiRequest(connection, "/months/" + month + "/nextmonthbudgethold", {
        method: "DELETE",
      }),

    // Cross Budget Sync over HTTP API mode (RD-060): entity primitives above,
    // transaction primitives via actual-http-api below.
    getSyncCapabilities: () => getBudgetFileSyncCapabilities({ mode: "http-api" }),
    // The endpoints are part of actual-http-api's contract, so there is no
    // per-build question to ask the way there is for the Direct runtime.
    canRunBankSync: async () => true,
    exportBudget: async (options) => (await exportHttpApiBudget(connection, { signal: options?.signal })).bytes,
    runBankSync: (input) =>
      runBankSyncForAccounts({
        loadAccounts: () =>
          listAccountsForBankSync((body) => apiRequest(connection, "/run-query", { method: "POST", body })),
        accountId: input?.accountId,
        signal: input?.signal,
        trigger: (accountId) => triggerAccountBankSync(connection, accountId),
        // The endpoint answers "Bank sync started". Until that is verified
        // against a live server, treat it as accepted rather than finished —
        // reporting a count read straight afterwards could be silently wrong.
        synchronous: false,
      }),
    listTransactionsForSync: (input) => listHttpTransactionsForSync(connection, input),
    queryTransactionsForSync: (input) => queryHttpTransactionsForSync(connection, input),
    withTransactionReadSession: (operation) => withHttpTransactionReadSession(connection, operation),
    createOrResolvePayee: (input) => createOrResolveHttpPayee(connection, input.name),
    createTransactionsForSync: (inputs) => createHttpTransactionsForSync(connection, inputs),
    updateTransactionForSync: (input) => updateHttpTransactionForSync(connection, input),
    readTargetTransactionForSync: (input) => readHttpTargetTransactionForSync(connection, input),
    deleteTransactionForSync: (input) => deleteHttpTransactionForSync(connection, input),
    getTargetLookupForSync: (input) => getHttpTargetLookupForSync(connection, input),
    restructureTransactionAsSplit: (input) => restructureAsSplit(httpStructurePrimitives(connection), input),
    linkTransferCounterpart: (input) => linkCounterpart(httpStructurePrimitives(connection), input),
    completeTransferLink: (input) => completeTransferLink(httpStructurePrimitives(connection), input),
    inspectTransferLink: (input) => inspectTransferLink(httpStructurePrimitives(connection), input),
    verifyRestructure: (input) => verifySplit(httpStructurePrimitives(connection), input),
    restoreSplit: (input) => restoreSplit(httpStructurePrimitives(connection), input),
    adjustSplitAmounts: (input) => adjustSplitAmounts(httpStructurePrimitives(connection), input),
    inspectSplitAmounts: (input) => inspectSplitAmounts(httpStructurePrimitives(connection), input),
    unlinkTransfer: (input) => unlinkTransfer(httpStructurePrimitives(connection), input),
    mergeTransactions: (ids) => mergeHttpTransactions(connection, ids),
    convertToTransfer: (input) => convertToTransfer(httpStructurePrimitives(connection), input),
    revertTransferConversion: (input) => revertTransferConversion(httpStructurePrimitives(connection), input),
    canVerifyTransferLinks: (input) => readsReportTransferIds(httpStructurePrimitives(connection), input.accountId, input.sinceDate),

    getNotesIndex: () => getNotesIndex(connection),
    getAccountNote: (accountId) => getAccountNote(connection, accountId),
    getAllNotes: () => getAllNotes(connection),
    getCategoryLikeNote: (id) => getCategoryLikeNote(connection, id),
    setAccountNote: (accountId, note) => setAccountNote(connection, accountId, note),
    deleteAccountNote: (accountId) => deleteAccountNote(connection, accountId),
    setCategoryNote: (id, note) => setCategoryNote(connection, id, note),
    deleteCategoryNote: (id) => deleteCategoryNote(connection, id),
    setBudgetMonthNote: (month, note) => setBudgetMonthNote(connection, month, note),
    deleteBudgetMonthNote: (month) => deleteBudgetMonthNote(connection, month),
  };
}
