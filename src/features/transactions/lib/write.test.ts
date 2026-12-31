import { QueryClient } from "@tanstack/react-query";
import { applyItems } from "@/lib/ai/changes/apply";
import type { ChangeItem, ChangeOutcome } from "@/lib/ai/changes/types";
import { fetchEntries } from "@/lib/transactions/ledger";
import type { HistoryRecord } from "@/lib/transactions/views";
import { selectActiveInstance, type ConnectionInstance } from "@/store/connection";
import { historyApi } from "./api";
import { testEntry } from "./testing";
import { findingsKey, leftToUndo, undoChange, writeItems } from "./write";

jest.mock("@/lib/actual", () => ({ getTransport: () => ({}) }));
jest.mock("@/features/ai-assistant/api", () => ({ ASSISTANT_KEYS: [] }));
jest.mock("@/lib/ai/changes/apply", () => ({ applyItems: jest.fn() }));
jest.mock("@/lib/transactions/ledger", () => ({ fetchEntries: jest.fn() }));
jest.mock("@/store/connection", () => ({ useConnectionStore: { getState: () => ({}) }, selectActiveInstance: jest.fn() }));
jest.mock("./api", () => ({ ...jest.requireActual("./api"), historyApi: { add: jest.fn(), one: jest.fn(), step: jest.fn() } }));

const connection = { id: "c", budgetSyncId: "b" } as ConnectionInstance, apply = jest.mocked(applyItems), open = jest.mocked(selectActiveInstance), history = jest.mocked(historyApi);
const item = (id: string): ChangeItem => ({ what: id, now: "Food", next: "Fun", steps: [{ do: "editEntry", id, accountId: "bank", before: {} as never, after: { categoryId: "fun" } }] });
const outcome = (...ok: boolean[]): ChangeOutcome => ({ items: ok.map((o) => (o ? { ok: true } : { ok: false, reason: "It was changed." })), undo: [item("1")], wrote: true, notes: [] });
beforeEach(() => { jest.resetAllMocks(); open.mockReturnValue(connection); history.add.mockImplementation(async (_, r) => ({ id: "h", ...r }) as unknown as HistoryRecord); });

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

it("keeps what was done with the reason of what was not, and says when it could not be kept", async () => {
  apply.mockResolvedValue(outcome(true, false));
  await writeItems(connection, new QueryClient(), "Two", [item("1"), item("2")]);
  expect(history.add).toHaveBeenCalledWith("b", expect.objectContaining({ lines: [expect.objectContaining({ ok: true }), expect.objectContaining({ ok: false, reason: "It was changed." })], entryIds: ["1", "2"] }));
  history.add.mockRejectedValue(new Error("offline"));
  expect((await writeItems(connection, new QueryClient(), "Two", [item("1")])).record).toBeNull();
});

it("reads only what was written again for the checks", async () => {
  const client = new QueryClient(); apply.mockResolvedValue(outcome(true)); client.setQueryData(findingsKey(connection), { entries: [testEntry("1"), testEntry("2")], more: false });
  jest.mocked(fetchEntries).mockResolvedValue([testEntry("1", { categoryId: "fun", date: "2026-10-01" })]);
  await writeItems(connection, client, "x", [item("1")]);
  expect(client.getQueryData<{ entries: { id: string; categoryId: string }[] }>(findingsKey(connection))!.entries.map((e) => [e.id, e.categoryId])).toEqual([["2", "food"], ["1", "fun"]]);
});

it("takes the other side of a deleted transfer out of the checks, and nothing older than they look at in", async () => {
  const client = new QueryClient(); apply.mockResolvedValue(outcome(true)); client.setQueryData(findingsKey(connection), { entries: [testEntry("1", { transferId: "far" }), testEntry("far", { transferId: "1" }), testEntry("2")], more: false });
  jest.mocked(fetchEntries).mockResolvedValueOnce([testEntry("1", { date: "2001-01-01" })]).mockResolvedValue([]);
  await writeItems(connection, client, "x", [item("1")]);
  expect(client.getQueryData<{ entries: { id: string }[] }>(findingsKey(connection))!.entries.map((e) => e.id)).toEqual(["2"]);
});

describe("taking a change back", () => {
  const steps = () => history.step.mock.calls.map(([, , { at, what }]) => `${at} ${what}`);
  const record = (...done: boolean[]) => ({ id: "h", undo: done.map((d, i) => ({ ...item(String(i)), ...(d ? { done: true } : {}) })) }) as unknown as HistoryRecord;
  const compared = jest.fn();
  /** Applies like the writer does: asks before each line, and tells after it. */
  const applying = (...results: ("ok" | "refused" | "failed" | "unread" | "unknown" | "changed")[]) => apply.mockImplementation(async (_, given, options) => {
    const items: ChangeOutcome["items"] = [], undo: ChangeItem[] = [], tell = () => options!.onProgress!({ items: [...items], undo: [...undo] });
    await tell();
    for (const [i, line] of given.entries()) {
      const blank = results[i] === "failed";
      const r = results[i];
      if (r !== "refused") try { for (let first = true; await options!.mayWrite!(); first = false) if (first) { compared(); if (r === "changed") throw new Error("It was changed."); } } catch (e) { items.push({ ok: false, reason: `Not begun: ${(e as Error).message}` }); await tell(); break; }
      if (r === "ok" || r === "unread") undo.push(line);
      items.push(r === "ok" ? { ok: true } : { ok: false, reason: r!, ...(blank ? { unchanged: true as const } : {}) }); await tell();
    }
    return { items, undo, wrote: true, notes: [] };
  });
  it("claims each step before it is written, and lets go only of one that wrote nothing", async () => {
    history.one.mockResolvedValue(record(false, true, false, false, false)); applying("ok", "refused", "failed", "unread");
    await undoChange(connection, new QueryClient(), { id: "h" });
    expect(apply.mock.calls[0][1].map((i) => i.what)).toEqual(["0", "2", "3", "4"]);
    expect(steps()).toEqual(["0 claim", "0 done", "3 claim", "3 release", "4 claim"]);
  });
  it("does not let go of one that may have been written, such as an entry that is added again", async () => {
    history.one.mockResolvedValue(record(false)); applying("unknown");
    await undoChange(connection, new QueryClient(), { id: "h" });
    expect(steps()).toEqual(["0 claim"]);
  });
  it("writes nothing that another tab has claimed", async () => {
    history.one.mockResolvedValue(record(false)); history.step.mockRejectedValue(new Error("this was taken back already.")); applying("ok");
    expect((await undoChange(connection, new QueryClient(), { id: "h" })).items).toEqual([{ ok: false, reason: "Not begun: this was taken back already." }]);
  });
  it("compares again after the claim, and lets go when the entry was changed meanwhile", async () => {
    history.one.mockResolvedValue(record(false)); applying("changed");
    expect((await undoChange(connection, new QueryClient(), { id: "h" })).items[0].ok).toBe(false);
    expect(compared).toHaveBeenCalled(); expect(steps()).toEqual(["0 claim", "0 release"]);
    // The claim can arrive once more after that, and this window still knows that nothing was written.
    expect(leftToUndo({ id: "h", undo: [{ ...item("0"), claim: history.step.mock.calls[0][2].token }] })).toHaveLength(1);
  });
  it("can go on with its own claim when its answer got lost and nothing was written", async () => {
    history.one.mockResolvedValue(record(false)); applying("ok"); history.step.mockRejectedValue(new Error("offline"));
    await undoChange(connection, new QueryClient(), { id: "h" }); const token = history.step.mock.calls[0][2].token;
    const kept = (claim: string) => ({ ...record(false), undo: [{ ...item("0"), claim }] });
    expect([leftToUndo(kept(token)).length, leftToUndo(kept("other")).length]).toEqual([1, 0]);
    history.one.mockResolvedValue(kept(token)); history.step.mockReset(); expect((await undoChange(connection, new QueryClient(), { id: "h" })).items).toEqual([{ ok: true }]); expect(steps()).toEqual(["0 claim", "0 done"]);
    history.one.mockResolvedValue(kept("other")); await expect(undoChange(connection, new QueryClient(), { id: "h" })).rejects.toThrow("not known");
  });
  it("runs once for two clicks, and not at all when nothing is left", async () => {
    history.one.mockResolvedValue(record(false)); applying("ok");
    await Promise.all([undoChange(connection, new QueryClient(), { id: "h" }), undoChange(connection, new QueryClient(), { id: "h" })]); expect(apply).toHaveBeenCalledTimes(1);
    history.one.mockResolvedValue(record(true)); await expect(undoChange(connection, new QueryClient(), { id: "h" })).rejects.toThrow("already"); expect(apply).toHaveBeenCalledTimes(1);
  });
});
