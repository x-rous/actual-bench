/**
 * @jest-environment jsdom
 */
import { useConnectionStore, type BrowserApiConnection } from "@/store/connection";
import { BudgetNotOpenError, DAMAGED_COPY_EVENT, clearBrowserApiRuntimeCache, ensureBrowserApiBudgetOpen, getBrowserApiRuntime } from "./runtime";

jest.mock("./environment", () => ({ assertDirectBrowserApiEnvironment: jest.fn(), assertCanOpenEncryptedBudget: jest.fn(), isPlainHttpPage: () => false }));

type Deferred = { promise: Promise<void>; resolve: () => void; reject: (error: Error) => void };
function deferred(): Deferred {
  let resolve!: () => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<void>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

/** One fake Actual module for the tab, as in the browser. */
const downloads = new Map<string, Deferred>();
const events: string[] = [];
/** The engine's internal handlers: this browser holds one local copy, of budget A. */
const send = jest.fn<Promise<unknown>, [name: string, args?: unknown]>(async (name) =>
  name === "get-budgets" ? [{ id: "local-A", groupId: "sync-A", cloudFileId: "cloud-A" }] : undefined
);
const actual = {
  init: jest.fn(async (config?: unknown) => ({ send, config })),
  downloadBudget: jest.fn((syncId: string) => {
    events.push(`download ${syncId}`);
    const pending = downloads.get(syncId);
    return pending ? pending.promise : Promise.resolve();
  }),
  sync: jest.fn(async () => undefined),
  shutdown: jest.fn(async () => {
    events.push("shutdown");
  }),
};
jest.mock("./setup", () => ({
  ...jest.requireActual("./setup"),
  loadActualApi: async () => actual,
  initializeActualApi: (module: typeof actual, config: unknown) => module.init(config),
}));

function budget(id: string): BrowserApiConnection {
  return { id, label: `Budget ${id}`, mode: "browser-api", baseUrl: "https://actual.example.com", budgetSyncId: `sync-${id}`, serverPassword: "pw" };
}

const A = budget("A");
const C = budget("C");

function activate(connection: BrowserApiConnection) {
  const store = useConnectionStore.getState();
  store.addInstance(connection);
  store.setActiveInstance(connection.id);
}

describe("the tab's one Direct runtime", () => {
  beforeEach(async () => {
    clearBrowserApiRuntimeCache();
    await Promise.resolve();
    jest.clearAllMocks();
    downloads.clear();
    events.length = 0;
    useConnectionStore.getState().clearAll();
  });

  it("opens the active budget for an ordinary request", async () => {
    activate(A);
    await expect(getBrowserApiRuntime(A)).resolves.toBeDefined();
    expect(actual.downloadBudget).toHaveBeenCalledWith("sync-A", { password: undefined });
  });

  it("asks the server again for an open budget when a fresh open is wanted, and not otherwise", async () => {
    activate(A);
    await ensureBrowserApiBudgetOpen(A);
    await ensureBrowserApiBudgetOpen(A);
    expect(actual.downloadBudget).toHaveBeenCalledTimes(1);
    await ensureBrowserApiBudgetOpen(A, { fresh: true });
    expect(actual.downloadBudget).toHaveBeenCalledTimes(2);
  });

  it("never lets a request for a budget that isn't active take the runtime", async () => {
    activate(A);
    await ensureBrowserApiBudgetOpen(A);
    await expect(getBrowserApiRuntime(C)).rejects.toBeInstanceOf(BudgetNotOpenError);
    expect(actual.downloadBudget).not.toHaveBeenCalledWith("sync-C", expect.anything());
  });

  it("keeps the page being left from taking the runtime back while another budget opens", async () => {
    activate(A);
    await ensureBrowserApiBudgetOpen(A);
    downloads.set("sync-C", deferred());

    const openingC = ensureBrowserApiBudgetOpen(C);
    // A is still the active budget in the store, and its page retries a request.
    await expect(getBrowserApiRuntime(A)).rejects.toBeInstanceOf(BudgetNotOpenError);

    downloads.get("sync-C")!.resolve();
    await openingC;
    expect(events.filter((event) => event.startsWith("download"))).toEqual(["download sync-A", "download sync-C"]);
  });

  it("lets the newest open win: an older one stops at its next step", async () => {
    downloads.set("sync-A", deferred());
    const openingA = ensureBrowserApiBudgetOpen(A);
    await new Promise((resolve) => setTimeout(resolve, 0));
    const openingC = ensureBrowserApiBudgetOpen(C);

    downloads.get("sync-A")!.resolve();
    await expect(openingA).rejects.toThrow("A newer budget is being opened.");
    await expect(openingC).resolves.toBeUndefined();
    expect(actual.sync).toHaveBeenCalledTimes(1);
  });

  it("shuts the worker down after a failed open before the next budget starts", async () => {
    const failing = deferred();
    downloads.set("sync-A", failing);
    const openingA = ensureBrowserApiBudgetOpen(A);
    await new Promise((resolve) => setTimeout(resolve, 0));
    failing.reject(new Error("Opening budget did not finish within 45 seconds"));
    await expect(openingA).rejects.toThrow("45 seconds");

    events.length = 0;
    await ensureBrowserApiBudgetOpen(C);
    expect(events).toEqual(["shutdown", "download sync-C"]);
  });

  it("replaces an out-of-sync browser copy once, deleting only the local copy", async () => {
    const outOfSync = Object.assign(new Error('The local copy of budget "local-A" is out of sync with the server.'), { code: "out-of-sync" });
    actual.sync.mockRejectedValueOnce(outOfSync);
    activate(A);
    const damaged = jest.fn();
    window.addEventListener(DAMAGED_COPY_EVENT, damaged);
    await ensureBrowserApiBudgetOpen(A);
    window.removeEventListener(DAMAGED_COPY_EVENT, damaged);
    // Repaired by the fresh download, so nothing tells the user it is damaged.
    expect(damaged).not.toHaveBeenCalled();

    expect(send).toHaveBeenCalledWith("delete-budget", { id: "local-A" });
    // Never the server's file: given a cloudFileId Actual would delete the budget on the server too.
    expect(send).not.toHaveBeenCalledWith("delete-budget", expect.objectContaining({ cloudFileId: expect.anything() }));
    expect(events.filter((event) => event.startsWith("download"))).toEqual(["download sync-A", "download sync-A"]);
  });

  it("says that the copy is damaged when it could not be deleted", async () => {
    actual.sync.mockRejectedValueOnce(Object.assign(new Error("x"), { code: "out-of-sync" }));
    const answer = send.getMockImplementation()!, damaged = jest.fn();
    send.mockImplementation((async (...args: Parameters<typeof answer>) => ((args as unknown[])[0] === "delete-budget" ? "fail" : answer(...args))) as typeof answer);
    window.addEventListener(DAMAGED_COPY_EVENT, damaged);
    activate(A);
    await expect(ensureBrowserApiBudgetOpen(A)).rejects.toThrow(/couldn't be deleted/);
    window.removeEventListener(DAMAGED_COPY_EVENT, damaged);
    send.mockImplementation(answer);
    expect(damaged).toHaveBeenCalledTimes(1);
  });

  it("explains a copy that stays out of sync after one fresh download", async () => {
    const outOfSync = new Error('The local copy of budget "local-A" is out of sync with the server.');
    actual.sync.mockRejectedValueOnce(outOfSync).mockRejectedValueOnce(outOfSync);
    const damaged = jest.fn();
    window.addEventListener(DAMAGED_COPY_EVENT, damaged);
    await expect(ensureBrowserApiBudgetOpen(A)).rejects.toThrow(/out of step with the server, and downloading a fresh copy didn't fix it/);
    window.removeEventListener(DAMAGED_COPY_EVENT, damaged);
    expect(damaged).toHaveBeenCalledTimes(1);
  });

  it("stops the next open when the engine can't save its last changes to a full storage", async () => {
    await ensureBrowserApiBudgetOpen(A);
    const full = new Error("Could not save the last changes to the browser's storage, so the backend was left running with them.");
    actual.shutdown.mockRejectedValueOnce(full).mockRejectedValueOnce(full);

    await expect(ensureBrowserApiBudgetOpen(C)).rejects.toThrow(/storage for Actual Bench is full/);
    expect(actual.downloadBudget).not.toHaveBeenCalledWith("sync-C", expect.anything());

    // Once there is room, the next open shuts the engine down and goes ahead.
    await expect(ensureBrowserApiBudgetOpen(C)).resolves.toBeUndefined();
  });
});
