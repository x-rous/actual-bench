import { QueryClient, QueryObserver } from "@tanstack/react-query";
import { applyItems } from "@/lib/ai/changes/apply";
import type { ChangeItem, ChangeOutcome } from "@/lib/ai/changes/types";
import { fetchEntries, fetchLedgerPage } from "@/lib/transactions/ledger";
import { selectActiveInstance, type ConnectionInstance } from "@/store/connection";
import { testEntry } from "./testing";
import { findingsKey, ledgerKey, leftToUndo, undoChange, writeItems, type ListMeta, type UndoRecord } from "./write";

jest.mock("@/lib/actual", () => ({ getTransport: () => ({}) }));
jest.mock("@/features/ai-assistant/api", () => ({ ASSISTANT_KEYS: [] }));
jest.mock("@/lib/ai/changes/apply", () => ({ applyItems: jest.fn() }));
jest.mock("@/lib/transactions/ledger", () => ({ fetchEntries: jest.fn(), fetchLedgerPage: jest.fn() }));
jest.mock("@/store/connection", () => ({ useConnectionStore: { getState: () => ({}) }, selectActiveInstance: jest.fn() }));

const connection = { id: "c", budgetSyncId: "b" } as ConnectionInstance, apply = jest.mocked(applyItems), open = jest.mocked(selectActiveInstance);
const item = (id: string): ChangeItem => ({ what: id, now: "Food", next: "Fun", steps: [{ do: "editEntry", id, accountId: "bank", before: {} as never, after: { categoryId: "fun" } }] });
const outcome = (...ok: boolean[]): ChangeOutcome => ({ items: ok.map((o) => (o ? { ok: true } : { ok: false, reason: "It was changed." })), undo: [item("1")], wrote: true, notes: [] });
beforeEach(() => { jest.resetAllMocks(); open.mockReturnValue(connection); });

it("writes nothing to a budget that is not open any more, and stops between two lines", async () => {
  open.mockReturnValue({ id: "other" } as ConnectionInstance);
  await expect(writeItems(connection, new QueryClient(), "x", [item("1")])).rejects.toThrow("another budget was opened"); expect(apply).not.toHaveBeenCalled();
  open.mockReturnValue(connection);
  apply.mockImplementation(async (_, __, options) => { open.mockReturnValue({ id: "other" } as ConnectionInstance); await options!.mayWrite!(); return outcome(true); });
  await expect(writeItems(connection, new QueryClient(), "x", [item("1")])).rejects.toThrow("another budget was opened");
});

it("writes one change after another", async () => {
  const order: string[] = []; let free = () => {};
  apply.mockImplementationOnce(async () => { order.push("a"); await new Promise<void>((r) => { free = r; }); order.push("a done"); return outcome(true); }).mockImplementationOnce(async () => { order.push("b"); return outcome(true); });
  const both = [writeItems(connection, new QueryClient(), "a", [item("1")]), writeItems(connection, new QueryClient(), "b", [item("2")])];
  await new Promise((r) => setTimeout(r)); expect(order).toEqual(["a"]); free(); await Promise.all(both); expect(order).toEqual(["a", "a done", "b"]);
});

it("hands out the way back only when something was written", async () => {
  apply.mockResolvedValueOnce(outcome(true, false)).mockResolvedValueOnce({ ...outcome(false), undo: [], wrote: false });
  expect((await writeItems(connection, new QueryClient(), "Two", [item("1"), item("2")])).record).toMatchObject({ title: "Two", undo: [item("1")] });
  expect((await writeItems(connection, new QueryClient(), "One", [item("1")])).record).toBeNull();
});

describe("the open list after a save", () => {
  const key = ledgerKey(connection, "page", "x"), meta: ListMeta = { base: {} as never, constraints: {}, sort: { key: "date", direction: "desc" }, today: "2026-12-31" };
  const opened = (...entries: ReturnType<typeof testEntry>[]) => {
    const client = new QueryClient(), read = jest.fn(async () => ({ pages: [{ entries, fetched: entries.length }], pageParams: [0] }));
    client.setQueryData(key, { pages: [{ entries, fetched: entries.length }], pageParams: [0] });
    new QueryObserver(client, { queryKey: key, queryFn: read, meta, staleTime: Infinity }).subscribe(() => {});
    return { client, read, shown: () => client.getQueryData<{ pages: { entries: ReturnType<typeof testEntry>[] }[] }>(key)!.pages.flatMap((p) => p.entries.map((e) => `${e.id} ${e.categoryId}`)) };
  };
  const after = (...entries: ReturnType<typeof testEntry>[]) => jest.mocked(fetchLedgerPage).mockResolvedValue({ entries, fetched: entries.length } as never);
  beforeEach(() => { jest.useFakeTimers(); apply.mockResolvedValue(outcome(true)); jest.mocked(fetchEntries).mockResolvedValue([]); });
  afterEach(() => jest.useRealTimers());

  it("changes only what was written, without reading the list again", async () => {
    const { client, read, shown } = opened(testEntry("1"), testEntry("2")); after(testEntry("1", { categoryId: "fun" }));
    await writeItems(connection, client, "x", [item("1")]);
    expect(shown()).toEqual(["1 fun", "2 food"]); await jest.advanceTimersByTimeAsync(2_000); expect(read).not.toHaveBeenCalled();
  });
  it("takes out an entry the filter no longer finds, and reads the list again later", async () => {
    const { client, read, shown } = opened(testEntry("1"), testEntry("2")); after();
    await writeItems(connection, client, "x", [item("1")]);
    expect(shown()).toEqual(["2 food"]); expect(read).not.toHaveBeenCalled(); await jest.advanceTimersByTimeAsync(2_000); expect(read).toHaveBeenCalledTimes(1);
  });
  it("reads the list again before it is done when something new belongs in it", async () => {
    const { client, read } = opened(testEntry("2")); after(testEntry("1"));
    await writeItems(connection, client, "x", [item("1")]); expect(read).toHaveBeenCalledTimes(1);
  });
  it("reads the list again when an entry has another place in it now", async () => {
    const { client, read } = opened(testEntry("1"), testEntry("2")); after(testEntry("1", { date: "2020-01-01" }));
    await writeItems(connection, client, "x", [item("1")]); await jest.advanceTimersByTimeAsync(2_000); expect(read).toHaveBeenCalledTimes(1);
  });
});

it("reads only what was written again for the checks", async () => {
  const client = new QueryClient(); apply.mockResolvedValue(outcome(true)); client.setQueryData(findingsKey(connection), { entries: [testEntry("1"), testEntry("2")], more: false });
  jest.mocked(fetchEntries).mockResolvedValue([testEntry("1", { categoryId: "fun", date: "2026-10-01" })]);
  await writeItems(connection, client, "x", [item("1")]);
  expect(client.getQueryData<{ entries: { id: string; categoryId: string }[] }>(findingsKey(connection))!.entries.map((e) => [e.id, e.categoryId])).toEqual([["2", "food"], ["1", "fun"]]);
});

it("keeps the last change in the checks when an earlier answer is slow", async () => {
  const client = new QueryClient(); apply.mockResolvedValue(outcome(true)); client.setQueryData(findingsKey(connection), { entries: [testEntry("1")], more: false });
  let slow: (e: ReturnType<typeof testEntry>[]) => void = () => {}; jest.mocked(fetchEntries).mockReturnValueOnce(new Promise((r) => { slow = r; })).mockResolvedValue([testEntry("1", { amountMinor: -3_000 })]);
  await writeItems(connection, client, "x", [item("1")]); await writeItems(connection, client, "x", [item("1")]); slow([testEntry("1", { amountMinor: -2_000 })]); await new Promise((r) => setTimeout(r, 0));
  expect(client.getQueryData<{ entries: { amountMinor: number }[] }>(findingsKey(connection))!.entries.map((e) => e.amountMinor)).toEqual([-3_000]);
});
it("knows at once that a list that is not open is out of date", async () => {
  const client = new QueryClient(), other = ledgerKey(connection, "page", "other"); apply.mockResolvedValue(outcome(true)); client.setQueryData(other, { pages: [], pageParams: [] });
  await writeItems(connection, client, "x", [item("1")]); expect(client.getQueryState(other)!.isInvalidated).toBe(true);
});

it("takes the other side of a deleted transfer out of the checks, and nothing older than they look at in", async () => {
  const client = new QueryClient(); apply.mockResolvedValue(outcome(true)); client.setQueryData(findingsKey(connection), { entries: [testEntry("1", { transferId: "far" }), testEntry("far", { transferId: "1" }), testEntry("2")], more: false });
  jest.mocked(fetchEntries).mockResolvedValueOnce([testEntry("1", { date: "2001-01-01" })]).mockResolvedValue([]);
  await writeItems(connection, client, "x", [item("1")]);
  expect(client.getQueryData<{ entries: { id: string }[] }>(findingsKey(connection))!.entries.map((e) => e.id)).toEqual(["2"]);
});

describe("taking a change back", () => {
  const record = (n: number): UndoRecord => ({ id: "h", title: "x", undo: Array.from({ length: n }, (_, i) => item(String(i))), settled: new Set() });
  const left = (r: UndoRecord) => leftToUndo(r).map((l) => l.at), undo = (r: UndoRecord) => undoChange(connection, new QueryClient(), r);
  /** Applies like the writer does: asks before each line, and tells after it. */
  const applying = (...results: ("ok" | "refused" | "failed" | "unread" | "unknown")[]) => apply.mockImplementation(async (_, given, options) => {
    const items: ChangeOutcome["items"] = [], undo: ChangeItem[] = [], tell = () => options!.onProgress!({ items: [...items], undo: [...undo] });
    await tell();
    for (const [i, line] of given.entries()) {
      const blank = results[i] === "failed";
      const r = results[i];
      if (r !== "refused") try { for (let first = true; await options!.mayWrite!(); first = false) if (first) continue; } catch (e) { items.push({ ok: false, reason: `Not begun: ${(e as Error).message}` }); await tell(); break; }
      if (r === "ok" || r === "unread") undo.push(line);
      items.push(r === "ok" ? { ok: true } : { ok: false, reason: r!, ...(blank ? { unchanged: true as const } : {}) }); await tell();
    }
    return { items, undo, wrote: true, notes: [] };
  });
  it("never does a step again that was written or may have been, and can go on with the others", async () => {
    const r = record(4); applying("ok", "refused", "failed", "unknown");
    await undo(r); expect(left(r)).toEqual([1, 2]);
    applying("ok", "ok"); await undo(r);
    expect(apply.mock.calls[1][1].map((i) => i.what)).toEqual(["1", "2"]); expect(left(r)).toEqual([]);
  });
  it("runs once for two clicks, and not at all when nothing is left", async () => {
    const r = record(1); applying("ok");
    await Promise.all([undo(r), undo(r)]); expect(apply).toHaveBeenCalledTimes(1);
    await expect(undo(r)).rejects.toThrow("already"); expect(apply).toHaveBeenCalledTimes(1);
  });
  it("leaves everything to undo when another budget is open", async () => {
    const r = record(1); open.mockReturnValue({ id: "other" } as ConnectionInstance);
    await expect(undo(r)).rejects.toThrow("another budget"); expect(left(r)).toEqual([0]);
  });
});
