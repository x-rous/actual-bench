import { useConnectionStore, type ConnectionInstance } from "@/store/connection";
import { buildInstanceFromRevealed, ensureConnectionReady } from "./reconnectFromVault";
import { parseApiError } from "@/components/connect/utils";
import { revealServerSecret, rememberBudgetEncryption } from "./vaultApi";

/** An error to show as it is: Bench's error text puts "Cannot reach the server" before any plain error. */
function plainError(message: string): Error {
  return Object.assign(new Error(message), { userFacing: true });
}

/** The server was reached and answered (as opposed to no answer, or a gateway that could not reach it). */
function serverAnswered(error: unknown): boolean {
  if (error instanceof Error && (error as { userFacing?: unknown }).userFacing === true) return true;
  const status = error && typeof error === "object" && "status" in error ? (error as { status: unknown }).status : null;
  return typeof status === "number" && status > 0 && ![502, 503, 504].includes(status);
}

/** A refused password is said as such; a server that could not be reached keeps its own message, which points at the URL. */
function passwordRefused(error: unknown): unknown {
  return serverAnswered(error) ? plainError(`That password did not open the budget: ${parseApiError(error)}`) : error;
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
