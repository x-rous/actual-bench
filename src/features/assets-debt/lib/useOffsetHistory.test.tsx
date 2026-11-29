import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderHook, waitFor } from "@testing-library/react";
import type { SyncSourceTransaction } from "@/lib/actual/transport";
import type { AccountDirectory } from "@/lib/assets-debt/actual/ledgerPort";
import { addOffset, newTracking, updateOffset, type SimulationState, type TrackingState } from "./simulatorModel";
import { sim } from "./simulatorTestKit";
import { useOffsetHistory } from "./useOffsetHistory";

const mockRows: { current: Record<string, SyncSourceTransaction[]>; fail: Set<string> } = { current: {}, fail: new Set() };
jest.mock("@/store/connection", () => ({
  useConnectionStore: (select: (s: unknown) => unknown) => select({}),
  selectActiveInstance: () => ({ id: "c1", budgetSyncId: "b1" }),
}));
jest.mock("@/lib/actual", () => ({
  getTransport: () => ({
    getAccounts: async () => [{ id: "chk" }, { id: "sav" }],
    listTransactionsForSync: async ({ accountId }: { accountId: string }) => {
      if (mockRows.fail.has(accountId)) throw new Error("The server did not answer");
      return mockRows.current[accountId] ?? [];
    },
  }),
}));

const DIRECTORY: AccountDirectory = { budgetSyncId: "b1", accounts: [{ id: "chk", name: "Everyday", offBudget: false, closed: false }, { id: "sav", name: "Savings", offBudget: false, closed: false }], categories: [] };
let seq = 0;
const tx = (accountId: string, date: string, amount: number): SyncSourceTransaction => ({
  id: `t${++seq}`, accountId, date, amount, payeeId: null, payeeName: null, categoryId: null, categoryName: null, notes: null, cleared: true, reconciled: false,
  importedId: null, importedPayee: null, transferId: null, isParent: false, isChild: false, parentId: null, splitLines: [],
});

/** Three offsets: two tracked from Actual (Everyday, Savings) and one simulated. */
function threeOffsets(): { s: SimulationState; t: TrackingState; keys: string[] } {
  let s = sim();
  const keys: string[] = [];
  for (let i = 0; i < 3; i++) {
    const added = addOffset(s, { useActualBalance: i < 2 });
    s = added.sim;
    keys.push(added.offset.placeholderAccountId);
  }
  return { s, t: { ...newTracking(s), offsetAccountMap: { [keys[0]]: "chk", [keys[1]]: "sav" } }, keys };
}
const run = (s: SimulationState | null, t: TrackingState | null, budget = "b1") => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return renderHook(() => useOffsetHistory(s, t, budget, DIRECTORY), { wrapper: ({ children }) => <QueryClientProvider client={client}>{children}</QueryClientProvider> });
};

beforeEach(() => {
  mockRows.current = { chk: [tx("chk", "2024-01-05", 100_000)], sav: [tx("sav", "2024-01-03", 500_000), tx("sav", "2024-02-01", -20_000)] };
  mockRows.fail = new Set();
});

describe("offset balances from Actual for the offsets being edited", () => {
  it("is not needed when no offset is tracked", () => {
    const s = addOffset(sim()).sim;
    expect(run(s, newTracking(s)).result.current).toBeUndefined();
  });

  it("reads each tracked account's own history, from the mapping on screen, keyed by its offset", async () => {
    const { s, t, keys } = threeOffsets();
    const { result } = run(s, t);
    await waitFor(() => expect(result.current?.snapshots).toHaveLength(2));
    expect(result.current!.problems).toEqual([]);
    const byOffset = new Map(result.current!.snapshots!.map((snapshot) => [snapshot.accountId, snapshot.points.at(-1)!.totalBalanceMinor]));
    expect(byOffset).toEqual(new Map([[keys[0], 100_000], [keys[1], 480_000]]));
  });

  it("blocks instead of quietly simulating a tracked offset that has no account yet", () => {
    const { s, t, keys } = threeOffsets();
    const { result } = run(s, { ...t, offsetAccountMap: { [keys[0]]: "chk" } });
    expect(result.current!.problems).toEqual(["Choose the Actual account for Offset account 2 in Link to Actual to read its balance."]);
  });

  it("names the account whose history could not be read, and never runs on the others alone", async () => {
    mockRows.fail = new Set(["sav"]);
    const { s, t } = threeOffsets();
    const { result } = run(s, t);
    await waitFor(() => expect(result.current!.problems).toEqual(["Savings: The server did not answer"]));
    expect(result.current!.snapshots).toBeUndefined();
  });

  it("asks for the loan's budget when another budget is open", () => {
    const { s, t } = threeOffsets();
    expect(run(s, t, "other-budget").result.current!.problems).toEqual(["Open this loan's budget to read its offset balances from Actual."]);
  });

  it("follows a mapping changed on screen before saving", async () => {
    const { s, t, keys } = threeOffsets();
    const remapped = { ...t, offsetAccountMap: { ...t.offsetAccountMap, [keys[0]]: "sav", [keys[1]]: "chk" } };
    const { result } = run(updateOffset(s, s.offsets[2].key, { useActualBalance: false }), remapped);
    await waitFor(() => expect(result.current?.snapshots).toHaveLength(2));
    const byOffset = new Map(result.current!.snapshots!.map((snapshot) => [snapshot.accountId, snapshot.points.at(-1)!.totalBalanceMinor]));
    expect(byOffset.get(keys[0])).toBe(480_000);
    expect(byOffset.get(keys[1])).toBe(100_000);
  });
});
