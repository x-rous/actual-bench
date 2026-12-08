export function assertDirectBrowserApiEnvironment(): void {
  if (typeof window === "undefined") {
    throw new Error("Direct browser API transport can only run in the browser.");
  }
  // No cross-origin isolation or HTTPS check on purpose. Since API 26.12.0
  // Actual's browser engine uses no SharedArrayBuffer: it keeps budgets in the
  // origin private file system (OPFS) where the page may use it, otherwise in
  // memory saved to IndexedDB, so it opens, reads, writes and syncs budgets on
  // plain http:// by IP address too. Over plain HTTP the IndexedDB copy is one
  // value, which browsers cap; a budget too large for it fails to download,
  // and `translateEngineError` says to use HTTPS.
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
