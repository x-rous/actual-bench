import type { QueryClient } from "@tanstack/react-query";
import type { ChangeItem } from "@/lib/ai/changes/types";
import { createState } from "@/lib/ai/changes/state";
import { fetchEntries, type LedgerRow } from "@/lib/transactions/ledger";
import type { ConnectionInstance } from "@/store/connection";
import { addItems, editJob, editOne, knownPayee, madeOtherwise, splitItems } from "./jobs";
import { exportRows, linesOf } from "./exportRows";
import { gridRows, selectable, withPicked } from "./rows";
import { testBudget, testEntry, testSplit } from "./testing";

const payees = jest.fn();
jest.mock("@/lib/actual", () => ({ getTransport: () => ({ getPayees: () => payees() }) }));
jest.mock("@/features/ai-assistant/lib/budgetSource", () => ({ createBudgetSource: jest.fn() }));
jest.mock("@/lib/transactions/ledger", () => ({ ...jest.requireActual("@/lib/transactions/ledger"), fetchEntries: jest.fn() }));
jest.mock("@/lib/ai/changes/state", () => ({ ...jest.requireActual("@/lib/ai/changes/state"), createState: jest.fn() }));

const names = testBudget.names, context = { connection: { id: "c" } as ConnectionInstance, client: {} as QueryClient, names, today: "2026-12-01" };
const now = jest.mocked(fetchEntries), values = { date: "2026-11-03", amount: -1200, payeeId: "shop", categoryId: "food", notes: null, cleared: false };
/** The entry as Actual has it now. */
const actual = (e = testEntry("t")) => {
  const plain = (r: LedgerRow, splitLines: object[] = []) => ({ id: r.id, accountId: r.accountId, date: r.date, amount: r.amountMinor, payeeId: r.payeeId, categoryId: r.categoryId, notes: r.notes, cleared: r.cleared, reconciled: r.reconciled, isParent: r.isParent, isChild: !!r.parentId, transferId: r.transferId, parentId: r.parentId, splitLines });
  const lines = e.lines.map((l) => plain(l)), whole = plain(e, lines);
  jest.mocked(createState).mockReturnValue({ entry: async (id: string) => (id === e.id ? { row: whole, parent: null } : { row: lines.find((l) => l.id === id), parent: whole }) } as never);
};

it("adds a transfer without a category, and makes a new payee only when there is none with the name", () => {
  const [to] = addItems(names, { accountId: "bank", values: { ...values, payeeId: "to-card" } });
  expect(to.steps).toEqual([expect.objectContaining({ do: "addEntry", noCategory: true, values: expect.objectContaining({ categoryId: null }) })]);
  expect(knownPayee(names, { newPayee: " SHOP " })).toEqual({ payeeId: "shop", newPayee: undefined });
  expect(addItems(names, { accountId: "bank", values, newPayee: "Baker" })[0].steps.map((s) => s.do)).toEqual(["create", "addEntry"]);
});

it("does not make a payee again that a try before has made", async () => {
  now.mockResolvedValue([testEntry("1")]); payees.mockResolvedValue([...testBudget.payees, { id: "baker", name: "Baker" }]);
  expect((await editJob(context, ["1"], { newPayee: "Baker" })()).items[0].steps).toEqual([expect.objectContaining({ do: "editEntry", after: { payeeId: "baker" } })]);
});

it("says what Actual's rules made of a new entry", () => {
  const [item] = addItems(names, { accountId: "bank", values }), undo = (before: object) => [{ what: "", now: null, next: null, steps: [{ do: "deleteEntry", id: "n", accountId: "bank", before: { ...values, ...before }, again: true }] }] as ChangeItem[];
  expect(madeOtherwise(names, item, undo({}))).toEqual([]);
  expect(madeOtherwise(names, item, undo({ categoryId: "fun" }))).toEqual(["the category is Fun"]);
});

it("plans a change for many from what is there now, and names what is left out", async () => {
  now.mockResolvedValue([testEntry("1"), testEntry("2", { categoryId: "fun" }), testSplit("3"), testEntry("4", { reconciled: true })]);
  const job = await editJob(context, ["1", "2", "3", "4"], { categoryId: "fun" })();
  expect([job.items.length, job.unchanged, job.blocked.length]).toEqual([2, 1, 1]);
  expect(job.blocked[0].why).toContain("in its lines");
  expect(job.warnings).toEqual([expect.stringContaining("reconciled")]);
  now.mockResolvedValue([testEntry("1")]);
  expect((await editJob(context, ["1", "2"], { categoryId: "fun" })(new Set(["1"]))).items).toHaveLength(1);
  expect(now).toHaveBeenLastCalledWith(context.connection, ["1"]);
});

it("looks at the other side before a transfer gets another amount", async () => {
  now.mockResolvedValue([testEntry("other", { accountName: "Card", reconciled: true })]);
  expect((await editOne(context, testEntry("t", { transferId: "other", payeeId: "to-card" }), { amount: -5 })).blocked[0].why).toContain("Card, is reconciled");
});

describe("splits", () => {
  const lines = [{ amount: -7_000, categoryId: "food", notes: null }, { amount: -3_000, categoryId: "fun", notes: null }];
  it("needs lines that add up", async () => {
    actual();
    await expect(splitItems(context, testEntry("t"), [lines[0], { ...lines[1], amount: -2_999 }])).rejects.toThrow("add up");
    expect((await splitItems(context, testEntry("t"), lines))[0].steps).toEqual([expect.objectContaining({ do: "split", lines: [expect.objectContaining({ amount: -7_000, payeeId: "shop" }), expect.objectContaining({ amount: -3_000 })] })]);
  });
  it("only changes the category of a line when that is all there is to change", async () => {
    const e = testSplit("p"); actual(e);
    const items = await splitItems(context, e, [{ id: "p-a", ...lines[0] }, { id: "p-b", ...lines[1], categoryId: "food" }]);
    expect(items.flatMap((i) => i.steps)).toEqual([expect.objectContaining({ do: "editEntry", id: "p-b", after: { categoryId: "food" } })]);
  });
  it("makes the split again when amounts change, and puts it together with one category", async () => {
    const e = testSplit("p"); actual(e);
    expect((await splitItems(context, e, [{ id: "p-a", ...lines[0], amount: -6_000 }, { id: "p-b", ...lines[1], amount: -4_000 }]))[0].steps.map((s) => s.do)).toEqual(["unsplit", "split"]);
    expect((await splitItems(context, e, { categoryId: "fun" }))[0].steps).toEqual([expect.objectContaining({ do: "unsplit", again: true, restoreTo: expect.objectContaining({ categoryId: "fun", isParent: false }) })]);
  });
  it("keeps the other side of a transfer line cleared", async () => {
    const e = testSplit("p"); e.lines[1] = { ...e.lines[1], payeeId: "to-card", transferId: "far", categoryId: null }; actual(e); now.mockResolvedValue([testEntry("far", { cleared: true })]);
    jest.mocked(createState).mockReturnValue({ ...jest.mocked(createState)(undefined as never), entity: async () => ({ id: "to-card", transferAccountId: "card" }) } as never);
    const [item] = await splitItems(context, e, [{ id: "p-a", ...lines[0], amount: -6_000 }, { id: "p-b", amount: -4_000, categoryId: null, notes: null, payeeId: "to-card" }]);
    expect(item.steps).toMatchObject([{ do: "unsplit", cleared: ["p-b"] }, { do: "split", lines: [{ amount: -6_000 }, { amount: -4_000, cleared: true }] }]);
  });
  it("does not go over a change made elsewhere, or a reconciled entry", async () => {
    actual(testEntry("t", { notes: "changed" }));
    await expect(splitItems(context, testEntry("t"), lines)).rejects.toThrow("changed meanwhile");
    actual(testEntry("t", { reconciled: true }));
    await expect(splitItems(context, testEntry("t", { reconciled: true }), lines)).rejects.toThrow("reconciled");
  });
});

it("opens a split of which only some lines match, and selects those", () => {
  const some = testSplit("p"); some.lines[0].matched = false;
  expect(gridRows([some, testSplit("q")], new Set()).map((r) => r.row.id)).toEqual(["p", "p-a", "p-b", "q"]);
  expect(gridRows([some], new Set(["p"])).map((r) => r.row.id)).toEqual(["p"]);
  expect(selectable([some, testSplit("q"), testEntry("t")]).map((r) => r.id)).toEqual(["p-b", "q", "t"]);
  // The file has the same amounts the total is made of.
  expect(exportRows(names, linesOf([some, testEntry("t")])).slice(1).map((r) => r[5])).toEqual(["-30.00", "-100.00"]);
});

it("never selects more than can be changed at once", () => {
  const rows = ["1", "2", "3"].map((id) => testEntry(id)), two = withPicked(new Map(), rows, true, 2);
  expect([[...two.selection.keys()], two.full]).toEqual([["1", "2"], true]);
  expect(withPicked(two.selection, rows.slice(0, 2), true, 2).full).toBe(false);
  expect([...withPicked(two.selection, [rows[0]], false, 2).selection.keys()]).toEqual(["2"]);
});
