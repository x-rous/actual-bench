"use client";

import type { ActualApiSend } from "../runtime/types";
import { actualErrorMessage, classifyActualError } from "../runtime/errors";
import { isPlainHttpPage } from "./environment";

/**
 * Failures from Actual's browser engine (API 26.12.0 and later), put in words a
 * Bench user can act on. Actual's own messages name the budget by its local
 * folder id and tell API users to delete folders from a data directory, which
 * means nothing in a browser. Each check reads the error's `code` (the reason
 * Actual attaches) and falls back to the message, since either may be what
 * survives the trip back from the engine's worker.
 */

function codeOf(error: unknown): string | undefined {
  const code = error && typeof error === "object" && "code" in error ? (error as { code?: unknown }).code : undefined;
  return typeof code === "string" ? code : undefined;
}

/** The engine's worker often rejects with a plain `{ type, message, code }` object rather than an `Error`. */
function messageOf(error: unknown): string {
  if (error instanceof Error) return error.message;
  const message = error && typeof error === "object" && "message" in error ? (error as { message?: unknown }).message : undefined;
  return typeof message === "string" ? message : String(error);
}

/**
 * This browser's copy of the budget no longer lines up with the server ("out of
 * sync"), or the browser threw it away ("storage lost"). Only deleting the copy
 * and downloading the budget again fixes either; `downloadBudget` alone keeps
 * reopening the copy it has.
 */
export function needsFreshCopy(error: unknown): boolean {
  const code = codeOf(error);
  if (code === "out-of-sync" || code === "storage-lost") return true;
  return /is out of sync with the server|no longer has the local copy of budget/i.test(messageOf(error));
}

/** `shutdown()` could not save the last changes to browser storage and left the engine running. */
export function isStorageFlushFailure(error: unknown): boolean {
  return /Could not save the last changes to the browser's storage/i.test(messageOf(error));
}

function benchMessage(error: unknown): string | null {
  const code = codeOf(error);
  const message = messageOf(error);
  if (code === "budget-in-use" || /is already open in another tab or window of this browser/i.test(message)) {
    return "This budget is already open in another Actual Bench or Actual tab in this browser. Close it there, then try again.";
  }
  // Actual 26.12.0's `downloadBudget` ignores a "budget in use" result when it reopens the copy this browser has,
  // so the step after it fails on the missing open budget instead (seen live, 6 Dec 2026).
  if (/Cannot destructure property 'id' of .* as it is null/i.test(message)) {
    return "This budget couldn't be opened in this tab. It is most likely open in another Actual Bench or Actual tab in this browser: close it there, then try again.";
  }
  if (code === "storage-migration-failed" || /to the new browser storage failed/i.test(message)) {
    return "Moving this browser's copy of the budget to the browser's new storage failed. Nothing was deleted; try again.";
  }
  // Since 27.1.0 told apart from the one below: the browser refuses its private file system, so a reload changes nothing.
  if (code === "opfs-unavailable" || /is not letting Actual use its private file system/i.test(message)) {
    return "This browser isn't letting Actual Bench use its private storage, where its copy of the budget is kept. Nothing was deleted. Close the browser completely, open it again and connect.";
  }
  if (classifyActualError(error) === "ENCRYPTION_KEY_UNSUPPORTED") return actualErrorMessage("ENCRYPTION_KEY_UNSUPPORTED");
  if (code === "storage-unavailable" || /is in storage this browser cannot reach right now/i.test(message)) {
    return "This browser can't reach its stored copy of the budget right now. Nothing was deleted; reload the page and try again.";
  }
  if (needsFreshCopy(error)) {
    return "This browser's copy of the budget is out of step with the server, and downloading a fresh copy didn't fix it. Close other Actual Bench tabs on this budget, reload the page and connect again.";
  }
  if (isStorageFlushFailure(error)) {
    return "This browser's storage for Actual Bench is full, so the last changes couldn't be saved to it. Free some disk space, then reload the page.";
  }
  if (/The API is already running/i.test(message)) {
    return "Actual's engine in this tab didn't shut down cleanly. Reload the page and connect again.";
  }
  // On a plain-HTTP page the engine keeps the whole budget as one IndexedDB value, which browsers cap
  // (about 133 MB in Chromium); the download then fails with Actual's generic message. The same generic
  // failure has other causes (a request to the server failing, for one), so the limit is offered as the likely
  // cause for a large budget, with Actual's own words kept.
  if (isPlainHttpPage() && (code === "internal" || /Something went wrong trying to download that file/i.test(message))) {
    return (
      `This budget couldn't be downloaded into the browser${message ? ` (Actual: "${message}")` : ""}. ` +
      "If it is a large budget, the likely cause is plain HTTP (not HTTPS or localhost): browsers limit how much such a page can store at once. " +
      "Open Actual Bench over HTTPS (set ACTUAL_BENCH_HTTPS=true, or use an HTTPS reverse proxy) and connect again. Otherwise, try again."
    );
  }
  return null;
}

/**
 * The error to show: Bench's wording where one fits (the original kept as `cause`, and `userFacing` set so the
 * connect form shows it as it is rather than as a server that couldn't be reached), else the original.
 */
export function translateEngineError(error: unknown): Error {
  const text = benchMessage(error);
  if (text) return Object.assign(new Error(text, { cause: error }), { userFacing: true });
  return error instanceof Error ? error : new Error(messageOf(error), { cause: error });
}

/**
 * Delete this browser's copy of a budget so the next `downloadBudget` fetches it
 * from the server again. Only the local copy: `delete-budget` is sent the local
 * id alone, because given a `cloudFileId` Actual would delete the budget on the
 * server as well.
 */
export async function discardLocalCopy(send: ActualApiSend, syncId: string): Promise<void> {
  await send("close-budget").catch(() => undefined);
  const budgets = await send<Array<{ id?: unknown; groupId?: unknown }>>("get-budgets");
  for (const budget of Array.isArray(budgets) ? budgets : []) {
    if (budget.groupId === syncId && typeof budget.id === "string") {
      // It answers with what went wrong instead of failing: going on would open the same copy again.
      const answer = await send<unknown>("delete-budget", { id: budget.id });
      if (answer === "opfs-unavailable") throw Object.assign(new Error("This browser's copy of the budget is out of reach"), { code: answer });
      if (answer === "fail") throw Object.assign(new Error("This browser's copy of the budget couldn't be deleted. Close other Actual Bench tabs on this budget, reload the page and connect again."), { userFacing: true });
    }
  }
}
