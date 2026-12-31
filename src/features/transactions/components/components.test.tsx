import { createRef, useState } from "react";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ChangeItem } from "@/lib/ai/changes/types";
import type { ColumnKey } from "@/lib/transactions/views";
import { FIRST_COLUMNS } from "@/lib/transactions/views";
import type { ConnectionInstance } from "@/store/connection";
import { splitItems, type Job } from "../lib/jobs";
import { gridRows, withColumn } from "../lib/rows";
import { testBudget, testEntry, testSplit } from "../lib/testing";
import { writeItems } from "../lib/write";
import { AddRows, itemsOf, newRow, typedRows, type AddHandle } from "./AddRows";
import { allocated, lineAmount, shareRest, SplitDialog, typedLines, type TypedLine } from "./EntryDialog";
import { grouped, PlanDialog, without } from "./PlanDialog";
import { RegisterGrid, type Cell } from "./RegisterGrid";

jest.mock("@/hooks/useBudgetDateFormat", () => ({ useBudgetDateFormat: () => "yyyy-MM-dd" }));
jest.mock("@/features/ai-assistant/lib/budgetSource", () => ({ createBudgetSource: jest.fn() }));
jest.mock("@/features/backups/lib/safetyPoint", () => ({ ...jest.requireActual("@/features/backups/lib/safetyPoint"), takeRecoveryPoint: jest.fn() }));
jest.mock("../lib/jobs", () => { const real = jest.requireActual("../lib/jobs"); return { ...real, splitItems: jest.fn(real.splitItems) }; });
jest.mock("../lib/write", () => ({ ...jest.requireActual("../lib/write"), writeItems: jest.fn() }));
const write = jest.mocked(writeItems), recovery = jest.requireMock("@/features/backups/lib/safetyPoint").takeRecoveryPoint as jest.Mock, connection = { id: "c", budgetSyncId: "b" } as ConnectionInstance;
const show = (ui: React.ReactElement) => render(<QueryClientProvider client={new QueryClient()}>{ui}</QueryClientProvider>);
beforeEach(() => { write.mockReset(); recovery.mockReset(); recovery.mockResolvedValue({ status: "created" }); });

const edit = (id: string, make = false): ChangeItem => ({ what: `Entry ${id}`, now: "Food", next: "Fun", steps: [...(make ? [{ do: "create" as const, kind: "payee" as const, ref: "new:payee", values: { name: "New" } }] : []), { do: "editEntry", id, accountId: "bank", before: {} as never, after: { categoryId: "fun" } }] });

it("puts a column that is switched on where it belongs", () => {
  expect(withColumn(["notes", "category", "amount"], "group")).toEqual(["notes", "category", "group", "amount"]); expect(withColumn(["amount"], "date")).toEqual(["date", "amount"]);
});

describe("the grid", () => {
  const entries = [testEntry("1"), testEntry("2", { payeeName: "Other", categoryId: null }), testSplit("3")];
  function Grid({ commit = jest.fn(), rows = entries, select = jest.fn() }) {
    const [active, setActive] = useState<Cell | null>({ id: "1", column: "category" }), [editing, setEditing] = useState(false), [turned, setTurned] = useState<ReadonlySet<string>>(new Set());
    return <RegisterGrid rows={gridRows(rows, turned)} columns={[...FIRST_COLUMNS] as ColumnKey[]} density="compact" budget={testBudget} sort={{ key: "date", direction: "desc" }} onSort={jest.fn()} selected={new Set()} onSelect={select} onSelectAll={jest.fn()} allSelected={false} active={active} onActive={setActive} editing={editing} onEdit={(c) => { if (c) setActive(c); setEditing(!!c); }} onCommit={(...a) => { setEditing(false); commit(...a); }} drafts={new Map()} onTurn={(id) => setTurned(new Set([id]))} onDetails={jest.fn()} onNearEnd={jest.fn()} onKey={jest.fn()} empty="Nothing" stale={false} />;
  }
  const grid = () => screen.getByRole("grid"), at = () => document.getElementById(grid().getAttribute("aria-activedescendant")!);
  const press = (key: string, more = {}) => fireEvent.keyDown(grid(), { key, ...more });

  it("moves by cell, selects with Space and opens a split with +", () => {
    const select = jest.fn(); show(<Grid select={select} />);
    press("ArrowDown"); expect(at()).toHaveTextContent("Uncategorized");
    press(" "); expect(select).toHaveBeenLastCalledWith([expect.objectContaining({ id: "2" })], true);
    press("ArrowDown"); press("+"); expect(screen.getAllByRole("row")).toHaveLength(6);
    press("End"); press("Home"); expect(at()).toHaveAttribute("data-column", "date");
  });
  it("edits notes with Enter, saves with Tab, and leaves them with Escape", () => {
    const commit = jest.fn(); show(<Grid commit={commit} />);
    press("ArrowRight"); press("Enter"); const field = screen.getByRole("combobox", { name: /^Notes of Shop/ });
    // The Enter that ends a composed word does not save.
    fireEvent.change(field, { target: { value: "bread" } }); fireEvent.keyDown(field, { key: "Enter", isComposing: true }); expect(commit).not.toHaveBeenCalled();
    fireEvent.keyDown(field, { key: "Tab" }); expect(commit).toHaveBeenCalledWith(expect.objectContaining({ id: "1" }), "notes", { notes: "bread" }, "next");
    press("Enter"); fireEvent.keyDown(screen.getByRole("combobox"), { key: "Escape" }); expect(commit).toHaveBeenCalledTimes(1); expect(screen.queryByRole("combobox")).toBeNull();
  });
  it("keeps an amount that cannot be read in its field, and says so", () => {
    const commit = jest.fn(); show(<Grid commit={commit} />);
    press("ArrowRight"); press("ArrowRight"); press("Enter"); const field = screen.getByRole("textbox"); fireEvent.change(field, { target: { value: "1o" } }); fireEvent.keyDown(field, { key: "Enter" });
    expect(screen.getByRole("alert")).toHaveTextContent("Type an amount"); expect(commit).not.toHaveBeenCalled();
  });
  it("offers the tags there are after #, and Enter takes one without saving yet", () => {
    const commit = jest.fn(); show(<Grid commit={commit} />);
    press("ArrowRight"); press("Enter"); const field = screen.getByRole("combobox", { name: /^Notes of Shop/ });
    fireEvent.change(field, { target: { value: "lunch #tr" } }); expect(screen.getByRole("option")).toHaveTextContent("Trip");
    fireEvent.keyDown(field, { key: "Enter" }); expect(field).toHaveValue("lunch #Trip "); expect(commit).not.toHaveBeenCalled();
    fireEvent.keyDown(field, { key: "Enter" }); expect(commit).toHaveBeenCalledWith(expect.objectContaining({ id: "1" }), "notes", { notes: "lunch #Trip" }, "stay");
  });
  it("shows tags in their colour, takes one away, and makes an address a link", () => {
    const commit = jest.fn(); show(<Grid commit={commit} rows={[testEntry("1", { notes: "lunch #Trip https://example.com/a#b." })]} />);
    expect(screen.getByRole("link")).toHaveAttribute("href", "https://example.com/a#b"); expect(screen.getByText("#Trip")).toHaveStyle({ backgroundColor: "#ffcc00" });
    fireEvent.click(screen.getByRole("button", { name: "Remove the tag Trip" })); expect(commit).toHaveBeenCalledWith(expect.objectContaining({ id: "1" }), "notes", { notes: "lunch https://example.com/a#b." }, "stay");
  });
  it("works out a sum in the amount, and shows it first", () => {
    const commit = jest.fn(); show(<Grid commit={commit} />);
    press("ArrowRight"); press("ArrowRight"); press("Enter"); const field = screen.getByRole("textbox"); fireEvent.change(field, { target: { value: "-(12.50+3)" } });
    expect(screen.getByText("= -15.50")).toBeInTheDocument(); fireEvent.keyDown(field, { key: "Enter" }); expect(commit).toHaveBeenCalledWith(expect.objectContaining({ id: "1" }), "amount", { amount: -1550 }, "stay");
  });
  it("opens a cell with one click, and a date with its calendar beside the text", async () => {
    const commit = jest.fn(); show(<Grid commit={commit} />); fireEvent.click(document.querySelector("[data-row='1'] [data-column=date]")!);
    const field = screen.getByRole("textbox", { name: /^Date of Shop/ }); expect(field).toHaveFocus(); fireEvent.click(await screen.findByRole("button", { name: /November 12/ }));
    expect(commit).toHaveBeenCalledWith(expect.objectContaining({ id: "1" }), "date", { date: "2026-11-12" }, "stay");
  });
  it("offers a calendar for a date, and saves the day that is chosen", async () => {
    const commit = jest.fn(); show(<Grid commit={commit} />);
    press("Home"); press("Enter"); const field = screen.getByRole("textbox", { name: /^Date of Shop/ }); fireEvent.keyDown(field, { key: "ArrowDown", altKey: true });
    const day = await screen.findByRole("button", { name: /November 12/ }); fireEvent.blur(field, { relatedTarget: day }); expect(commit).not.toHaveBeenCalled(); fireEvent.click(day);
    expect(commit).toHaveBeenCalledTimes(1); expect(commit).toHaveBeenCalledWith(expect.objectContaining({ id: "1" }), "date", { date: "2026-11-12" }, "stay");
  });
  it("keeps what cannot be read when another cell is clicked", () => {
    const commit = jest.fn(); show(<Grid commit={commit} />);
    press("ArrowRight"); press("ArrowRight"); press("Enter"); const field = screen.getByRole("textbox"); fireEvent.change(field, { target: { value: "1o" } }); fireEvent.blur(field);
    fireEvent.click(screen.getByText("Uncategorized")); expect(screen.getByRole("textbox")).toHaveValue("1o"); expect(commit).not.toHaveBeenCalled();
  });
  it("says what a transfer is for where it has no category", () => {
    show(<Grid rows={[testEntry("1", { payeeId: "to-card", payeeName: "Card", categoryId: null, transferId: "x" })]} />); expect(screen.getByText("Card payment")).toBeInTheDocument();
  });
  it("goes on at the same place when the entry leaves the list", async () => {
    const { rerender } = show(<Grid />);
    press("ArrowDown"); rerender(<QueryClientProvider client={new QueryClient()}><Grid rows={[entries[0], entries[2]]} /></QueryClientProvider>);
    await waitFor(() => expect(at()?.closest("[data-row]")).toHaveAttribute("data-row", "3"));
  });
});

describe("the lines of a split", () => {
  const line = (amount: string): TypedLine => ({ key: amount, amount, categoryId: null, notes: "" });
  it("takes the sign of the entry, and shares what is left to the cent", () => {
    expect([lineAmount("30", -10_000), lineAmount("+30", -10_000), lineAmount("30", 10_000), lineAmount("x", 1)]).toEqual([-3_000, 3_000, 3_000, null]);
    expect(allocated([line("70"), line("29.99")], -10_000)).toEqual({ sum: -9_999, rest: -1, complete: true });
    expect(allocated(shareRest([line(""), line(""), { ...line(""), key: "3" }], -10_000), -10_000)).toEqual({ sum: -10_000, rest: 0, complete: true });
    expect(shareRest([line("70"), line("20")], -10_000)[1].amount).toBe("-30.00");
    // Money that comes back needs its sign, or it is read as money out.
    const back = shareRest([line("120"), line("")], -10_000); expect(back[1].amount).toBe("+20.00"); expect(allocated(back, -10_000).rest).toBe(0);
    const again = typedLines([{ ...testEntry("a"), amountMinor: -12_000 }, { ...testEntry("b"), amountMinor: 2_000 }], -10_000); expect(allocated(again, -10_000)).toEqual({ sum: -10_000, rest: 0, complete: true });
  });
});

describe("leaving a split", () => {
  it("asks first when a note was typed, and not when it was taken back", async () => {
    const close = jest.fn(); show(<SplitDialog connection={connection} budget={testBudget} entry={testSplit("p")} onSaved={jest.fn()} onClose={close} />);
    const note = screen.getByRole("combobox", { name: "Notes of line 1" }); fireEvent.change(note, { target: { value: "bread" } }); fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(await screen.findByText("Leave this split?")).toBeInTheDocument(); expect(close).not.toHaveBeenCalled(); fireEvent.click(screen.getByRole("button", { name: "Go on typing" }));
    fireEvent.change(note, { target: { value: "" } }); fireEvent.click(screen.getByRole("button", { name: "Cancel", hidden: true })); expect(close).toHaveBeenCalled();
  });
});

it("hands on the way back of a split that was saved in part", async () => {
  const record = { id: "r", title: "Change a split", undo: [edit("p")], settled: new Set<number>() }, saved = jest.fn(), close = jest.fn(); jest.mocked(splitItems).mockResolvedValueOnce([edit("p"), edit("q")]);
  write.mockResolvedValue({ outcome: { items: [{ ok: true }, { ok: false, reason: "It was changed meanwhile." }], undo: record.undo, wrote: true, notes: [] }, record });
  show(<SplitDialog connection={connection} budget={testBudget} entry={testSplit("p")} onSaved={saved} onClose={close} />); fireEvent.click(screen.getByRole("button", { name: "Save the split" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("It was changed meanwhile."); expect(saved).toHaveBeenCalledWith(record, "Change a split, a part of it"); expect(close).not.toHaveBeenCalled();
});

describe("adding in rows", () => {
  // What is typed stays for the next visit, so each test ends with nothing left.
  let budget = 0; beforeEach(() => { budget += 1; });
  const start = () => [newRow({ accountId: "bank", date: "2026-12-01" })];
  function open(more: { onSaved?: jest.Mock; onClose?: jest.Mock; rows?: ReturnType<typeof start> } = {}) {
    const handle = createRef<AddHandle>(), saved = more.onSaved ?? jest.fn(), close = more.onClose ?? jest.fn();
    const own = { ...connection, id: `add-${budget}` }, view = show(<AddRows ref={handle} connection={own} budget={testBudget} columns={[...FIRST_COLUMNS] as ColumnKey[]} start={more.rows ?? start()} onSaved={saved} onClose={close} />);
    return { handle, saved, close, view, own };
  }
  const amount = (n: number) => screen.getByRole("textbox", { name: `Amount of new entry ${n}` }), type = (n: number, value: string) => fireEvent.change(amount(n), { target: { value } });

  it("starts another row with Enter, on the same day and account, and adds all of them once", async () => {
    write.mockResolvedValue({ outcome: { items: [{ ok: true }, { ok: true }], undo: [], wrote: true, notes: [] }, record: null });
    const { saved, close } = open();
    fireEvent.keyDown(amount(1), { key: "Enter" }); expect(screen.getByRole("alert")).toHaveTextContent("Type an amount"); expect(screen.queryByRole("textbox", { name: "Amount of new entry 2" })).toBeNull();
    type(1, "12.50"); fireEvent.keyDown(amount(1), { key: "Enter" }); type(2, "+3");
    const save = screen.getByRole("button", { name: "Save 2 entries" }); fireEvent.click(save); fireEvent.click(save); await waitFor(() => expect(close).toHaveBeenCalled());
    expect(write).toHaveBeenCalledTimes(1); expect(write.mock.calls[0][3].map((i) => i.steps[0])).toMatchObject([{ do: "addEntry", accountId: "bank", values: { date: "2026-12-01", amount: -1_250 } }, { do: "addEntry", accountId: "bank", values: { date: "2026-12-01", amount: 300 } }]);
    expect(saved).toHaveBeenCalledWith(null, "Added 2 entries");
  });
  it("keeps only the row that was not added, with the reason", async () => {
    write.mockResolvedValue({ outcome: { items: [{ ok: true }, { ok: false, reason: "The account is closed." }], undo: [], wrote: true, notes: [] }, record: null });
    const { close } = open(); type(1, "1"); fireEvent.keyDown(amount(1), { key: "Enter" }); type(2, "2"); fireEvent.click(screen.getByRole("button", { name: "Save 2 entries" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("The account is closed."); expect(amount(1)).toHaveValue("2"); expect(close).not.toHaveBeenCalled();
  });
  it("asks before typed rows are left, and takes one more from outside", async () => {
    const { handle, close } = open(); type(1, "5"); fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(await screen.findByText("Leave this entry?")).toBeInTheDocument(); expect(close).not.toHaveBeenCalled(); fireEvent.click(screen.getByRole("button", { name: "Go on typing" }));
    act(() => handle.current!.add({ accountId: "bank", date: "2026-12-02", copy: testSplit("s") }));
    expect(amount(2)).toHaveValue("100.00"); expect(screen.getByRole("textbox", { name: "Amount of line 1" })).toHaveValue("-70.00");
  });
  const date = (n: number) => screen.getByRole("textbox", { name: `Date of new entry ${n}` });
  it("does not save a day that is none, and goes on from a date that was just typed", async () => {
    write.mockResolvedValue({ outcome: { items: [{ ok: true }], undo: [], wrote: true, notes: [] }, record: null }); open(); type(1, "5");
    fireEvent.change(date(1), { target: { value: "2026-02-31" } }); fireEvent.blur(date(1)); fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(await screen.findByText("Its date cannot be read.")).toBeInTheDocument(); expect(write).not.toHaveBeenCalled();
    fireEvent.change(date(1), { target: { value: "2026-11-20" } }); fireEvent.keyDown(date(1), { key: "Enter" }); expect(date(2)).toHaveValue("2026-11-20");
    fireEvent.change(date(1), { target: { value: "2026-11-21" } }); fireEvent.keyDown(date(1), { key: "Enter", ctrlKey: true }); await waitFor(() => expect(write).toHaveBeenCalledTimes(1));
    expect(write.mock.calls[0][3][0].steps[0]).toMatchObject({ values: { date: "2026-11-21" } });
  });
  it("still has what was typed after a look at another page, but not while or after it is saved", async () => {
    const { view, own } = open(); type(1, "7"); view.unmount(); expect(typedRows(own.id)).toMatchObject([{ amount: "7" }]);
    let finish: (value: unknown) => void = () => {}; write.mockReturnValue(new Promise((r) => { finish = r as typeof finish; })); const again = open(); expect(amount(1)).toHaveValue("7");
    fireEvent.click(screen.getByRole("button", { name: "Save" })); expect(typedRows(own.id)).toBeNull();
    await act(async () => finish({ outcome: { items: [{ ok: true }], undo: [], wrote: true, notes: [] }, record: null })); await waitFor(() => expect(again.close).toHaveBeenCalled()); expect(typedRows(own.id)).toBeNull();
  });
  it("shows a day that could not be read as it was typed, also after another page", () => {
    const { view } = open(); type(1, "7"); fireEvent.change(date(1), { target: { value: "2026-02-31" } }); fireEvent.blur(date(1)); view.unmount();
    open(); expect(date(1)).toHaveValue("2026-02-31"); expect(date(1)).toHaveAttribute("aria-invalid", "true");
  });
  it("brings back what failed after the page was left, beside what was typed since", async () => {
    let fail: (e: Error) => void = () => {}; write.mockReturnValueOnce(new Promise((_, no) => { fail = no; })); const first = open(); type(1, "7"); fireEvent.click(screen.getByRole("button", { name: "Save" })); await waitFor(() => expect(write).toHaveBeenCalledTimes(1)); first.view.unmount();
    open(); type(1, "9"); await act(async () => fail(new Error("No connection."))); expect(amount(1)).toHaveValue("9"); expect(amount(2)).toHaveValue("7"); expect(screen.getByText("No connection.")).toBeInTheDocument();
    expect(typedRows(first.own.id)).toMatchObject([{ amount: "9" }, { amount: "7" }]);
  });
  it("leaves what was typed since alone when a save from before worked", async () => {
    let finish: (value: unknown) => void = () => {}; write.mockReturnValueOnce(new Promise((r) => { finish = r as typeof finish; })); const first = open(); type(1, "7"); fireEvent.click(screen.getByRole("button", { name: "Save" })); await waitFor(() => expect(write).toHaveBeenCalledTimes(1)); first.view.unmount();
    open(); type(1, "9"); await act(async () => finish({ outcome: { items: [{ ok: true }], undo: [], wrote: true, notes: [] }, record: null })); expect(amount(1)).toHaveValue("9"); expect(typedRows(first.own.id)).toMatchObject([{ amount: "9" }]);
  });
  it("makes a payee that is new in two rows once", () => {
    const rows = ["Baker", "baker ", "Other"].map((newPayee) => ({ ...newRow({ accountId: "bank", date: "2026-12-01" }), newPayee, amount: "1" })), items = itemsOf(rows, testBudget.names);
    expect(items.map((i) => i.steps.map((s) => (s.do === "create" ? s.ref : s.do === "addEntry" ? s.values.payeeId : s.do)))).toEqual([["new:payee:0", "new:payee:0"], ["new:payee:0"], ["new:payee:2", "new:payee:2"]]);
    expect(new Set(items.flatMap((i) => i.steps.flatMap((s) => (s.do === "addEntry" ? [s.ref] : [])))).size).toBe(3);
  });
});

it("hands on what was written before it looks at the rest again", async () => {
  const items = [edit("1"), edit("2")], record = { id: "r", title: "x", undo: [edit("1")], settled: new Set<number>() }, written = jest.fn();
  write.mockResolvedValue({ outcome: { items: [{ ok: true }, { ok: false, reason: "It was changed meanwhile." }], undo: record.undo, wrote: true, notes: [] }, record });
  show(<PlanDialog connection={connection} make={async () => ({ title: "Change 2 entries", items, warnings: [], unchanged: 0, blocked: [] })} action="Change" onWritten={written} onDone={jest.fn()} onClose={jest.fn()} />);
  fireEvent.click(await screen.findByRole("button", { name: "Change 2 entries" })); fireEvent.click(await screen.findByRole("button", { name: /^Look at the one/ })); expect(written).toHaveBeenCalledWith(record, "Change 2 entries");
});

describe("the preview", () => {
  const job = (more: Partial<Job> = {}): Job => ({ title: "Change 3 entries", items: [edit("1", true), edit("2"), edit("3")], warnings: [], unchanged: 32, blocked: [{ label: "Entry 9", why: "It is reconciled." }], ...more });
  it("gives a new payee to the first line that stays", () => {
    expect(without(job().items, new Set([0])).map(({ at, item }) => [at, item.steps.map((s) => s.do)])).toEqual([[1, ["create", "editEntry"]], [2, ["editEntry"]]]);
    expect(grouped(job().items)).toEqual([{ now: "Food", next: "Fun", n: 3 }]);
  });
  it("writes what is ticked, and plans only what failed again", async () => {
    write.mockResolvedValue({ outcome: { items: [{ ok: true }, { ok: false, reason: "It was changed." }], undo: [], wrote: true, notes: [] }, record: null });
    const make = jest.fn(async () => job()), close = jest.fn(); show(<PlanDialog connection={connection} make={make} action="Change" onWritten={jest.fn()} onDone={jest.fn()} onClose={close} />);
    fireEvent.click(await screen.findByRole("checkbox", { name: "Include Entry 1" })); expect(screen.getByText("32 entries are like this already.")).toBeInTheDocument(); expect(screen.getByText(/Entry 9: It is reconciled/)).toBeInTheDocument();
    expect(write).not.toHaveBeenCalled(); fireEvent.click(screen.getByRole("button", { name: "Change 2 entries" }));
    expect(await screen.findByText("1 of 2 changed, 1 not.")).toBeInTheDocument(); expect(close).not.toHaveBeenCalled(); expect(recovery).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: /left again/ })); await waitFor(() => expect(make).toHaveBeenLastCalledWith(new Set(["3"])));
  });
  it("changes nothing when the recovery point a deletion needs cannot be taken", async () => {
    recovery.mockResolvedValue({ status: "failed", message: "No space." });
    const items: ChangeItem[] = [{ what: "Entry 1", now: "Food", next: null, steps: [{ do: "deleteEntry", id: "1", accountId: "bank", before: {} as never, again: true }] }];
    show(<PlanDialog connection={connection} make={async () => job({ title: "Delete 1 entry", items, unchanged: 0, blocked: [] })} action="Delete" onWritten={jest.fn()} onDone={jest.fn()} onClose={jest.fn()} />);
    expect(within(await screen.findByRole("table")).getByText("Deleted")).toBeInTheDocument(); fireEvent.click(screen.getByRole("button", { name: "Delete 1 entry" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Nothing was changed"); expect(write).not.toHaveBeenCalled();
  });
});
