import { useConnectionStore, type ConnectionInstance } from "@/store/connection";
import { buildInstanceFromRevealed, ensureConnectionReady } from "./reconnectFromVault";
import { revealServerSecret, rememberBudgetEncryption } from "./vaultApi";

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
  if (!password) throw new Error("Enter the budget's encryption password.");

  // An open connection keeps its server credential; a saved one needs the vault to reveal it.
  const base = input.instance ?? buildInstanceFromRevealed(await revealServerSecret(input.serverFingerprint), input.budgetSyncId, input.name);
  const candidate = { ...base, encryptionPassword: password } as ConnectionInstance;
  try {
    await ensureConnectionReady(candidate);
  } catch (error) {
    throw new Error(`That password did not open the budget: ${error instanceof Error ? error.message : "the server refused it"}`);
  }

  // The session first: it works now, whatever happens to the saved copy.
  if (input.instance) useConnectionStore.getState().updateInstance(input.instance.id, { encryptionPassword: password });
  if (input.saved) {
    try {
      await rememberBudgetEncryption({ serverFingerprint: input.serverFingerprint, budgetSyncId: input.budgetSyncId, label: input.name, encryptionPassword: password });
    } catch (error) {
      throw new Error(`The budget opens with it, but the saved password was not replaced (unlock the vault and try again): ${error instanceof Error ? error.message : "the vault refused it"}`);
    }
  }
}
