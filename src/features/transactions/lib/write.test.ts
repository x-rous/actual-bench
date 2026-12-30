import { QueryClient } from "@tanstack/react-query";
import { applyItems } from "@/lib/ai/changes/apply";
import type { ChangeItem, ChangeOutcome } from "@/lib/ai/changes/types";
import { fetchEntries } from "@/lib/transactions/ledger";
import type { HistoryRecord } from "@/lib/transactions/views";
import { selectActiveInstance, type ConnectionInstance } from "@/store/connection";
import { historyApi } from "./api";
import { testEntry } from "./testing";
import { entriesOf, findingsKey, undoChange, writeItems } from "./write";

jest.mock("@/lib/actual", () => ({ getTransport: () => ({}) }));
jest.mock("@/features/ai-assistant/api", () => ({ ASSISTANT_KEYS: [] }));
jest.mock("@/lib/ai/changes/apply", () => ({ applyItems: jest.fn() }));
jest.mock("@/lib/transactions/ledger", () => ({ fetchEntries: jest.fn() }));
jest.mock("@/store/connection", () => ({ useConnectionStore: { getState: () => ({}) }, selectActiveInstance: jest.fn() }));
jest.mock("./api", () => ({ ...jest.requireActual("./api"), historyApi: { add: jest.fn(), undone: jest.fn() } }));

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

it("counts a change as undone only when all of it was", async () => {
  const record = { id: "h", undo: [item("1"), item("2")] } as HistoryRecord;
  apply.mockResolvedValueOnce(outcome(true, false)); await undoChange(connection, new QueryClient(), record); expect(history.undone).not.toHaveBeenCalled();
  apply.mockResolvedValueOnce(outcome(true, true)); history.undone.mockResolvedValue(undefined as never); await undoChange(connection, new QueryClient(), record); expect(history.undone).toHaveBeenCalledWith("b", "h");
  expect(entriesOf(record.undo)).toEqual(["1", "2"]);
});
