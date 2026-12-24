/** @jest-environment jsdom */
import { useConnectionStore, type ConnectionInstance } from "@/store/connection";
import { changeBudgetEncryptionPassword } from "./changeBudgetEncryption";
import { ensureConnectionReady } from "./reconnectFromVault";
import { parseApiError } from "@/components/connect/utils";
import { translateEngineError } from "@/lib/actual/browser/engineErrors";
import { rememberBudgetEncryption, revealServerSecret } from "./vaultApi";

jest.mock("./reconnectFromVault", () => ({ ...jest.requireActual("./reconnectFromVault"), ensureConnectionReady: jest.fn() }));
jest.mock("./vaultApi", () => ({ rememberBudgetEncryption: jest.fn(), revealServerSecret: jest.fn() }));

const instance: ConnectionInstance = { id: "i1", label: "Budget", mode: "http-api", baseUrl: "http://s", apiKey: "k", budgetSyncId: "b1", encryptionPassword: "old" };
const base = { serverFingerprint: "fp", budgetSyncId: "b1", name: "Budget" };

describe("updating a budget's encryption password", () => {
  beforeEach(() => {
    jest.resetAllMocks();
    useConnectionStore.setState({ instances: [instance], activeInstanceId: "i1" });
  });

  it("replaces the saved password and the open connection's once the budget opens with the new one", async () => {
    await changeBudgetEncryptionPassword({ ...base, instance, saved: true, password: " new " });
    expect((ensureConnectionReady as jest.Mock).mock.calls[0][0].encryptionPassword).toBe("new");
    // The server is asked even when the password is the one the open budget already uses.
    expect((ensureConnectionReady as jest.Mock).mock.calls[0][1]).toEqual({ fresh: true });
    expect(rememberBudgetEncryption).toHaveBeenCalledWith({ serverFingerprint: "fp", budgetSyncId: "b1", label: "Budget", encryptionPassword: "new" });
    expect(useConnectionStore.getState().instances[0].encryptionPassword).toBe("new");
  });

  it("changes nothing when the new password does not open the budget", async () => {
    (ensureConnectionReady as jest.Mock).mockRejectedValue(Object.assign(new Error("bad key"), { status: 500 }));
    await expect(changeBudgetEncryptionPassword({ ...base, instance, saved: true, password: "typo" })).rejects.toThrow("did not open the budget");
    expect(rememberBudgetEncryption).not.toHaveBeenCalled();
    expect(useConnectionStore.getState().instances[0].encryptionPassword).toBe("old");
  });

  it("reveals the server's credential for a budget that is only saved", async () => {
    (revealServerSecret as jest.Mock).mockResolvedValue({ mode: "http-api", baseUrl: "http://s", secret: { apiKey: "k", encryptionPassword: "old" } });
    await changeBudgetEncryptionPassword({ ...base, saved: true, password: "new" });
    expect(ensureConnectionReady as jest.Mock).toHaveBeenCalledWith(expect.objectContaining({ apiKey: "k", encryptionPassword: "new", budgetSyncId: "b1" }), { fresh: true });
    expect(rememberBudgetEncryption).toHaveBeenCalled();
  });

  it("says a refused password plainly, without the 'cannot reach the server' line", async () => {
    (ensureConnectionReady as jest.Mock).mockRejectedValue(Object.assign(new Error("Wrong encryption password"), { status: 500 }));
    const error = await changeBudgetEncryptionPassword({ ...base, instance, saved: false, password: "typo" }).catch((e) => e);
    expect(parseApiError(error)).toMatch(/^That password did not open the budget: /);
    expect(parseApiError(error)).not.toMatch(/Cannot reach the server/);
  });

  it("keeps the connectivity message when the server could not be reached", async () => {
    const unreachable = Object.assign(new Error("fetch failed"), { status: -1 });
    (ensureConnectionReady as jest.Mock).mockRejectedValue(unreachable);
    const error = await changeBudgetEncryptionPassword({ ...base, instance, saved: false, password: "pw" }).catch((e) => e);
    expect(error).toBe(unreachable);
    expect(parseApiError(error)).toMatch(/Cannot reach the server/);
  });

  it("says a failed vault save plainly", async () => {
    (rememberBudgetEncryption as jest.Mock).mockRejectedValue(new Error("Vault is locked"));
    const error = await changeBudgetEncryptionPassword({ ...base, instance, saved: true, password: "new" }).catch((e) => e);
    expect(parseApiError(error)).toMatch(/^The budget opens with it, but the saved password was not replaced/);
    expect(parseApiError(error)).not.toMatch(/Cannot reach the server/);
  });

  it("says a wrong password plainly in Direct mode, where the engine refuses it by code and with no status", async () => {
    (ensureConnectionReady as jest.Mock).mockRejectedValue(Object.assign(new Error("Unable to decrypt file with this password. Please try again."), { code: "decrypt-failure" }));
    const error = await changeBudgetEncryptionPassword({ ...base, instance, saved: false, password: "typo" }).catch((e) => e);
    expect(parseApiError(error)).toMatch(/^That password did not open the budget: /);
    expect(parseApiError(error)).not.toMatch(/Cannot reach the server/);
  });

  it("words a refusal the engine sends as a plain object (not an Error) by its own message", async () => {
    (ensureConnectionReady as jest.Mock).mockRejectedValue(translateEngineError({ type: "APIError", code: "decrypt-failure", message: "Unable to decrypt file with this password." }));
    const error = await changeBudgetEncryptionPassword({ ...base, instance, saved: false, password: "typo" }).catch((e) => e);
    expect(parseApiError(error)).toBe("That password did not open the budget: Unable to decrypt file with this password.");
  });
});
