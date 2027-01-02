import { useConnectionStore, type ConnectionInstance } from "@/store/connection";
import { buildInstanceFromRevealed, ensureConnectionReady } from "./reconnectFromVault";
import { parseApiError } from "@/components/connect/utils";
import { actualErrorMessage, classifyActualError } from "@/lib/actual/runtime/errors";
import { revealServerSecret, rememberBudgetEncryption } from "./vaultApi";

/** An error to show as it is: Bench's error text puts "Cannot reach the server" before any plain error. */
function plainError(message: string): Error {
  return Object.assign(new Error(message), { userFacing: true });
}

/**
 * Direct mode: Actual's engine says the password is wrong (or missing) by code, with no HTTP status. Bench's translation
 * of a plain-object rejection keeps the original as `cause`, so the code is looked for there as well.
 */
function refusalOf(error: unknown): { message?: unknown } | null {
  for (const candidate of [error, error && typeof error === "object" ? (error as { cause?: unknown }).cause : null]) {
    const code = candidate && typeof candidate === "object" && "code" in candidate ? (candidate as { code: unknown }).code : null;
    if (code === "decrypt-failure" || code === "missing-key" || code === "ENCRYPTION_KEY_WRONG" || code === "ENCRYPTION_KEY_REQUIRED") return candidate as { message?: unknown };
  }
  return null;
}

/** The server was reached and answered (as opposed to no answer, or a gateway that could not reach it). */
function serverAnswered(error: unknown): boolean {
  if (error instanceof Error && (error as { userFacing?: unknown }).userFacing === true) return true;
  if (refusalOf(error)) return true;
  const status = error && typeof error === "object" && "status" in error ? (error as { status: unknown }).status : null;
  return typeof status === "number" && status > 0 && ![502, 503, 504].includes(status);
}

/** A refused password is said as such; a server that could not be reached keeps its own message, which points at the URL. */
function passwordRefused(error: unknown): unknown {
  // Nothing is wrong with the password here, so it is not called refused.
  if ([error, (error as { cause?: unknown } | null)?.cause].some((e) => e && classifyActualError(e) === "ENCRYPTION_KEY_UNSUPPORTED")) return plainError(actualErrorMessage("ENCRYPTION_KEY_UNSUPPORTED"));
  if (!serverAnswered(error)) return error;
  // Without an HTTP status Bench's error text would say the server cannot be reached: a refusal by code is worded by its own message.
  const refusal = refusalOf(error);
  const own = refusal && !("status" in refusal) ? refusal.message : null;
  const reason = typeof own === "string" && own ? own : parseApiError(error);
  return plainError(`That password did not open the budget: ${reason}`);
}

/**
 * Give a budget a new end-to-end encryption password, after Actual's key was changed.
 *
 * The new password is tried first: a budget that does not open with it keeps the old one, nothing is stored and the
 * connection is left as it was. Once it opens, the open connection (if any) uses it from now on and, when the budget
 * is saved, the vault's copy is replaced, so the next one-click open uses it too.
 */
export async function changeBudgetEncryptionPassword(input: {
  serverFingerprint: string;
  budgetSyncId: string;
  name: string;
  /** The connection open in this session for the budget, if there is one. */
  instance?: ConnectionInstance;
  /** The budget is saved in the vault, so its stored password is replaced too. */
  saved: boolean;
  password: string;
}): Promise<void> {
  const password = input.password.trim();
  if (!password) throw plainError("Enter the budget's encryption password.");

  // An open connection keeps its server credential; a saved one needs the vault to reveal it.
  const base = input.instance ?? buildInstanceFromRevealed(await revealServerSecret(input.serverFingerprint), input.budgetSyncId, input.name);
  const candidate = { ...base, encryptionPassword: password } as ConnectionInstance;
  try {
    // Fresh: a Direct budget already open with this same password must still be asked, as the key may have changed since.
    await ensureConnectionReady(candidate, { fresh: true });
  } catch (error) {
    throw passwordRefused(error);
  }

  // The session first: it works now, whatever happens to the saved copy.
  if (input.instance) useConnectionStore.getState().updateInstance(input.instance.id, { encryptionPassword: password });
  if (input.saved) {
    try {
      await rememberBudgetEncryption({ serverFingerprint: input.serverFingerprint, budgetSyncId: input.budgetSyncId, label: input.name, encryptionPassword: password });
    } catch (error) {
      throw plainError(`The budget opens with it, but the saved password was not replaced (unlock the vault and try again): ${error instanceof Error && error.message ? error.message.replace(/[.\s]+$/, "") : "the vault refused it"}`);
    }
  }
}
