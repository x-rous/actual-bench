export function assertDirectBrowserApiEnvironment(): void {
  if (typeof window === "undefined") {
    throw new Error("Direct browser API transport can only run in the browser.");
  }
  // No cross-origin isolation or HTTPS check on purpose. On an isolated page
  // (HTTPS or localhost, with the COOP/COEP headers Bench sends) Actual's
  // engine uses SharedArrayBuffer. Without it, on plain http:// by IP address
  // for example, the engine switches to its own fallback storage mode by
  // itself and still opens, reads, writes and syncs budgets. Refusing those
  // pages turned new self-hosted installs away for no reason.
  //
  // Fallback mode can fail to save this browser's working copy when two tabs
  // write the same budget; changes still reach the server, and Bench downloads
  // a fresh copy on every open. `BudgetCopyBanner` already warns about a
  // second tab.
}

/**
 * True when Bench was opened over plain HTTP from another machine (not HTTPS,
 * not localhost). Direct mode still works there, but the Actual server
 * password crosses the network unencrypted, and encrypted budgets can't open.
 */
export function isPlainHttpPage(): boolean {
  return typeof window !== "undefined" && window.isSecureContext !== true;
}

/**
 * Actual encrypts and decrypts budgets with the Web Crypto API, which browsers
 * only provide on secure pages. Checked before an encrypted budget is opened,
 * so the user gets the reason instead of a failure from deep inside the engine.
 */
export function assertCanOpenEncryptedBudget(): void {
  if (!globalThis.crypto?.subtle) {
    throw new Error(
      "Encrypted budgets need Actual Bench to be opened over HTTPS (or on localhost): " +
        "browsers only allow the decryption Actual uses on secure pages. " +
        "Set ACTUAL_BENCH_HTTPS=true to have Bench serve HTTPS itself, or use an HTTPS reverse proxy."
    );
  }
}
