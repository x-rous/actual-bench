import { selectBankSyncTargets } from "./bankSyncAccounts";
import { sanitizeBankSyncError, summarizeBankSync } from "./bankSync";
import type { BankSyncAccountResult, BankSyncOutcome } from "./bankSync";
import type { BankLinkedAccount } from "./bankSyncAccounts";

/**
 * The shared bank-sync run (RD-080 / PR-044).
 *
 * Both transports discover accounts the same way (one ActualQL read) and differ
 * only in how a single account's sync is triggered, so the loop, the failure
 * isolation and the honesty rules live here once.
 */

/** May say how many transactions it added, which is then the count that is reported. */
export type TriggerAccountSync = (accountId: string) => Promise<number | null | void>;

export type RunBankSyncOptions = {
  /**
   * Where the account list comes from. Passed in rather than imported so the
   * loop has no hidden dependency: each transport supplies the shared ActualQL
   * read bound to its own connection, and a test supplies a fixture.
   */
  loadAccounts: () => Promise<BankLinkedAccount[]>;
  /** Trigger one account. Rejects on failure. */
  trigger: TriggerAccountSync;
  /**
   * Whether the trigger returning means the import has *finished*.
   *
   * Direct is synchronous — `api/bank-sync` awaits the pull — so a post-run read
   * sees the imported rows. An actual-http-api before 27.1.0 only answers
   * `"Bank sync started"`, so there it is treated as accepted and Bench does not
   * claim to know what arrived. A trigger that gives a count has finished.
   */
  synchronous: boolean;
  /** Count transactions in an account, when the transport can. */
  countTransactions?: (accountId: string) => Promise<number>;
  accountId?: string;
  /**
   * Stops the run between accounts.
   *
   * Checked here rather than by callers because this is the only place that
   * knows where one account ends and the next begins — a caller that syncs
   * "every account" hands over a single call and could not otherwise interrupt
   * it at all.
   */
  signal?: AbortSignal;
};

function accountResult(
  account: BankLinkedAccount,
  status: BankSyncAccountResult["status"],
  extra: Partial<BankSyncAccountResult> = {}
): BankSyncAccountResult {
  return { accountId: account.id, accountName: account.name, status, ...extra };
}

export async function runBankSyncForAccounts(
  options: RunBankSyncOptions
): Promise<BankSyncOutcome> {
  const accounts = await options.loadAccounts();
  const { targets, skipped } = selectBankSyncTargets(accounts, options.accountId);

  const results: BankSyncAccountResult[] = skipped.map((account) =>
    accountResult(account, "not-linked", {
      message: account.closed ? "This account is closed." : "This account is not linked to a bank.",
      observedNewTransactions: null,
    })
  );

  for (const account of targets) {
    // A cancelled run stops here, with the accounts already synced reported
    // honestly rather than the whole run discarded.
    if (options.signal?.aborted) break;

    // Counting is only meaningful when the trigger is synchronous *and* the
    // transport can read transactions; otherwise the number is reported as
    // unknown rather than as zero.
    const canCount = options.synchronous && Boolean(options.countTransactions);
    let before: number | null = null;
    if (canCount && options.countTransactions) {
      before = await options.countTransactions(account.id).catch(() => null);
    }

    let imported: number | null | void;
    try {
      // One call per account. The all-accounts endpoint throws on the first
      // failure and cannot attribute it, so isolation depends on this loop.
      imported = await options.trigger(account.id);
    } catch (error) {
      results.push(
        accountResult(account, "failed", {
          message: sanitizeBankSyncError(error),
          observedNewTransactions: null,
        })
      );
      continue;
    }

    if (typeof imported === "number") {
      results.push(accountResult(account, "synced", { observedNewTransactions: imported, countIsComplete: true }));
      continue;
    }

    let observed: number | null = null;
    if (canCount && before !== null && options.countTransactions) {
      const after = await options.countTransactions(account.id).catch(() => null);
      observed = after === null ? null : Math.max(after - before, 0);
    }

    results.push(
      accountResult(account, options.synchronous ? "synced" : "accepted", {
        observedNewTransactions: observed,
      })
    );
  }

  // Observed means *a count actually came back*, not "we intended to count".
  // When every read fails, the intent is irrelevant: reporting the sum of nulls
  // as zero would tell the user "no new transactions" about a run Bench never
  // measured — the exact claim this feature must not make.
  const anyCountResolved = results.some(
    (result) => typeof result.observedNewTransactions === "number"
  );
  return summarizeBankSync(results, anyCountResolved);
}
