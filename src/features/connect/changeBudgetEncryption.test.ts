/** @jest-environment jsdom */
import { useConnectionStore, type ConnectionInstance } from "@/store/connection";
import { changeBudgetEncryptionPassword } from "./changeBudgetEncryption";
import { ensureConnectionReady } from "./reconnectFromVault";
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
    expect(rememberBudgetEncryption).toHaveBeenCalledWith({ serverFingerprint: "fp", budgetSyncId: "b1", label: "Budget", encryptionPassword: "new" });
    expect(useConnectionStore.getState().instances[0].encryptionPassword).toBe("new");
  });

  it("changes nothing when the new password does not open the budget", async () => {
    (ensureConnectionReady as jest.Mock).mockRejectedValue(new Error("bad key"));
    await expect(changeBudgetEncryptionPassword({ ...base, instance, saved: true, password: "typo" })).rejects.toThrow("did not open the budget");
    expect(rememberBudgetEncryption).not.toHaveBeenCalled();
    expect(useConnectionStore.getState().instances[0].encryptionPassword).toBe("old");
  });

  it("reveals the server's credential for a budget that is only saved", async () => {
    (revealServerSecret as jest.Mock).mockResolvedValue({ mode: "http-api", baseUrl: "http://s", secret: { apiKey: "k", encryptionPassword: "old" } });
    await changeBudgetEncryptionPassword({ ...base, saved: true, password: "new" });
    expect(ensureConnectionReady as jest.Mock).toHaveBeenCalledWith(expect.objectContaining({ apiKey: "k", encryptionPassword: "new", budgetSyncId: "b1" }));
    expect(rememberBudgetEncryption).toHaveBeenCalled();
  });
});
