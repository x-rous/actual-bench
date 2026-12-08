/**
 * Step limits for opening and using an `@actual-app/api` runtime, shared by the
 * browser host and the Node host (RD-095 M3). A runtime call that hangs - a
 * server that accepts the connection and never answers - must end as an error
 * the user can read, not as a page or worker that waits forever.
 */

export const DEFAULT_STEP_TIMEOUT_MS = 45_000;
export const SHUTDOWN_STEP_TIMEOUT_MS = 15_000;
/**
 * Downloading a budget into the browser for the first time. Since API 26.12.0 the browser engine writes it to OPFS,
 * which is much slower than before: a large test budget (about 190 MB) took 72 s on 26.12.0 against 28 s on
 * 26.11.0 (Chromium, 6 Dec 2026). Later opens reuse the browser's copy and only sync. A step limit only stops Bench
 * waiting, so this one is generous.
 */
export const BROWSER_DOWNLOAD_STEP_TIMEOUT_MS = 5 * 60_000;

export function normalizeUrl(url: string): string {
  return url.trim().replace(/\/+$/, "");
}

export function withTimeout<T>(
  promise: Promise<T>,
  stepLabel: string,
  timeoutMs = DEFAULT_STEP_TIMEOUT_MS
): Promise<T> {
  let timeoutId: ReturnType<typeof setTimeout> | null = null;

  const timeout = new Promise<never>((_resolve, reject) => {
    timeoutId = setTimeout(() => {
      reject(
        new Error(
          stepLabel +
            " did not finish within " +
            Math.round(timeoutMs / 1000) +
            " seconds."
        )
      );
    }, timeoutMs);
  });

  return Promise.race([promise, timeout]).finally(() => {
    if (timeoutId) clearTimeout(timeoutId);
  });
}
