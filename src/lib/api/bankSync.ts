import { apiRequest } from "./client";
import type { ConnectionInstance } from "@/store/connection";

/**
 * actual-http-api's bank-sync endpoints (RD-080 / PR-044).
 *
 * Two exist: one for a single account and one for every account at once. Bench
 * uses the per-account path, because the all-accounts path answers with a
 * single opaque message and cannot say which account failed.
 */

/** `data` since actual-http-api 27.1.0, which answers once the sync is done; an older one only says that it started. */
type BankSyncResponse = { message?: string; data?: { newTransactions?: unknown[] } };

/** Sync one account. Resolves to how many transactions it added, or null when the server does not say. Rejects with the server's error. */
export async function triggerAccountBankSync(
  connection: ConnectionInstance,
  accountId: string
): Promise<number | null> {
  const answer = await apiRequest<BankSyncResponse | undefined>(connection, `/accounts/${accountId}/banksync`, {
    method: "POST",
  });
  return Array.isArray(answer?.data?.newTransactions) ? answer.data.newTransactions.length : null;
}

/**
 * Trigger a sync for every linked account in one call.
 *
 * Exposed for completeness and for callers that explicitly accept an
 * unattributable result; Bench's own paths prefer `triggerAccountBankSync`.
 */
export async function triggerAllAccountsBankSync(connection: ConnectionInstance): Promise<void> {
  await apiRequest<BankSyncResponse>(connection, "/accounts/banksync", { method: "POST" });
}
