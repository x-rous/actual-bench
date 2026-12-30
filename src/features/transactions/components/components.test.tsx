import { useState } from "react";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ChangeItem } from "@/lib/ai/changes/types";
import type { ColumnKey } from "@/lib/transactions/views";
import { COLUMNS } from "@/lib/transactions/views";
import type { ConnectionInstance } from "@/store/connection";
import type { Job } from "../lib/jobs";
import { gridRows } from "../lib/rows";
import { testBudget, testEntry, testSplit } from "../lib/testing";
import { writeItems } from "../lib/write";
import { AddDialog, allocated, lineAmount, shareRest, SplitDialog, typedLines, type TypedLine } from "./EntryDialog";
import { grouped, PlanDialog, without } from "./PlanDialog";
import { RegisterGrid, type Cell } from "./RegisterGrid";

jest.mock("@/hooks/useBudgetDateFormat", () => ({ useBudgetDateFormat: () => "yyyy-MM-dd" }));
jest.mock("@/features/ai-assistant/lib/budgetSource", () => ({ createBudgetSource: jest.fn() }));
jest.mock("@/features/backups/lib/safetyPoint", () => ({ ...jest.requireActual("@/features/backups/lib/safetyPoint"), takeRecoveryPoint: jest.fn() }));
jest.mock("../lib/write", () => ({ ...jest.requireActual("../lib/write"), writeItems: jest.fn() }));
const write = jest.mocked(writeItems), recovery = jest.requireMock("@/features/backups/lib/safetyPoint").takeRecoveryPoint as jest.Mock, connection = { id: "c", budgetSyncId: "b" } as ConnectionInstance;
const show = (ui: React.ReactElement) => render(<QueryClientProvider client={new QueryClient()}>{ui}</QueryClientProvider>);
beforeEach(() => { write.mockReset(); recovery.mockReset(); recovery.mockResolvedValue({ status: "created" }); });

const edit = (id: string, make = false): ChangeItem => ({ what: `Entry ${id}`, now: "Food", next: "Fun", steps: [...(make ? [{ do: "create" as const, kind: "payee" as const, ref: "new:payee", values: { name: "New" } }] : []), { do: "editEntry", id, accountId: "bank", before: {} as never, after: { categoryId: "fun" } }] });

describe("the grid", () => {
  const entries = [testEntry("1"), testEntry("2", { payeeName: "Other", categoryId: null }), testSplit("3")];
  function Grid({ commit = jest.fn(), rows = entries, select = jest.fn(), left = jest.fn() }) {
    const [active, setActive] = useState<Cell | null>({ id: "1", column: "category" }), [editing, setEditing] = useState(false), [turned, setTurned] = useState<ReadonlySet<string>>(new Set());
    return <RegisterGrid rows={gridRows(rows, turned)} columns={[...COLUMNS] as ColumnKey[]} density="compact" budget={testBudget} sort={{ key: "date", direction: "desc" }} onSort={jest.fn()} selected={new Set()} onSelect={select} onSelectAll={jest.fn()} allSelected={false} active={active} onActive={setActive} editing={editing} onEdit={(c) => { if (c) setActive(c); setEditing(!!c); }} onCommit={(...a) => { setEditing(false); commit(...a); }} drafts={new Map()} onTurn={(id) => setTurned(new Set([id]))} onDetails={jest.fn()} onNearEnd={jest.fn()} onKey={jest.fn()} onLeft={left} empty="Nothing" stale={false} />;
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
    press("ArrowRight"); press("Enter"); const field = screen.getByRole("textbox", { name: /^Notes of Shop/ });
    // The Enter that ends a composed word does not save.
    fireEvent.change(field, { target: { value: "bread" } }); fireEvent.keyDown(field, { key: "Enter", isComposing: true }); expect(commit).not.toHaveBeenCalled();
    fireEvent.keyDown(field, { key: "Tab" }); expect(commit).toHaveBeenCalledWith(expect.objectContaining({ id: "1" }), "notes", { notes: "bread" }, "next");
    press("Enter"); fireEvent.keyDown(screen.getByRole("textbox"), { key: "Escape" }); expect(commit).toHaveBeenCalledTimes(1); expect(screen.queryByRole("textbox")).toBeNull();
  });
  it("keeps an amount that cannot be read in its field, and says so", () => {
    const commit = jest.fn(); show(<Grid commit={commit} />);
    press("ArrowRight"); press("ArrowRight"); press("Enter"); const field = screen.getByRole("textbox"); fireEvent.change(field, { target: { value: "1o" } }); fireEvent.keyDown(field, { key: "Enter" });
    expect(screen.getByRole("alert")).toHaveTextContent("Type an amount"); expect(commit).not.toHaveBeenCalled();
  });
  it("keeps what cannot be read when another cell is clicked", () => {
    const commit = jest.fn(); show(<Grid commit={commit} />);
    press("ArrowRight"); press("ArrowRight"); press("Enter"); const field = screen.getByRole("textbox"); fireEvent.change(field, { target: { value: "1o" } }); fireEvent.blur(field);
    fireEvent.click(screen.getByText("Uncategorized")); expect(screen.getByRole("textbox")).toHaveValue("1o"); expect(commit).not.toHaveBeenCalled();
  });
  it("goes on at the same place when the entry leaves the list", async () => {
    const left = jest.fn(), { rerender } = show(<Grid left={left} />);
    press("ArrowDown"); rerender(<QueryClientProvider client={new QueryClient()}><Grid left={left} rows={[entries[0], entries[2]]} /></QueryClientProvider>);
    await waitFor(() => expect(left).toHaveBeenCalledWith("2")); expect(at()?.closest("[data-row]")).toHaveAttribute("data-row", "3");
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
    const note = screen.getByRole("textbox", { name: "Notes of line 1" }); fireEvent.change(note, { target: { value: "bread" } }); fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(await screen.findByText("Leave this split?")).toBeInTheDocument(); expect(close).not.toHaveBeenCalled(); fireEvent.click(screen.getByRole("button", { name: "Go on typing" }));
    fireEvent.change(note, { target: { value: "" } }); fireEvent.click(screen.getByRole("button", { name: "Cancel", hidden: true })); expect(close).toHaveBeenCalled();
  });
});

describe("adding", () => {
  it("adds once however often it is pressed, and keeps what was typed when it fails", async () => {
    write.mockResolvedValue({ outcome: { items: [{ ok: false, reason: "Actual could not be reached." }], undo: [], wrote: false, notes: [] }, record: null });
    show(<AddDialog connection={connection} budget={testBudget} start={{ accountId: "bank", date: "2026-12-01" }} onSaved={jest.fn()} onClose={jest.fn()} />);
    const add = screen.getByRole("button", { name: "Add" }); fireEvent.click(add); expect(screen.getByRole("alert")).toHaveTextContent("Type an amount");
    fireEvent.change(screen.getByRole("textbox", { name: "Amount" }), { target: { value: "12.50" } }); fireEvent.click(add); fireEvent.click(add);
    expect(await screen.findByRole("alert")).toHaveTextContent("could not be reached"); expect(write).toHaveBeenCalledTimes(1);
    expect(write.mock.calls[0][3][0].steps[0]).toMatchObject({ do: "addEntry", accountId: "bank", values: { amount: -1_250 } }); expect(screen.getByRole("textbox", { name: "Amount" })).toHaveValue("12.50");
  });
});

describe("the preview", () => {
  const job = (more: Partial<Job> = {}): Job => ({ title: "Change 3 entries", items: [edit("1", true), edit("2"), edit("3")], warnings: [], unchanged: 32, blocked: [{ label: "Entry 9", why: "It is reconciled." }], ...more });
  it("gives a new payee to the first line that stays", () => {
    expect(without(job().items, new Set([0])).map(({ at, item }) => [at, item.steps.map((s) => s.do)])).toEqual([[1, ["create", "editEntry"]], [2, ["editEntry"]]]);
    expect(grouped(job().items)).toEqual([{ now: "Food", next: "Fun", n: 3 }]);
  });
  it("writes what is ticked, and plans only what failed again", async () => {
    write.mockResolvedValue({ outcome: { items: [{ ok: true }, { ok: false, reason: "It was changed." }], undo: [], wrote: true, notes: [] }, record: null });
    const make = jest.fn(async () => job()), close = jest.fn(); show(<PlanDialog connection={connection} make={make} action="Change" onDone={jest.fn()} onClose={close} />);
    fireEvent.click(await screen.findByRole("checkbox", { name: "Include Entry 1" })); expect(screen.getByText("32 entries are like this already.")).toBeInTheDocument(); expect(screen.getByText(/Entry 9: It is reconciled/)).toBeInTheDocument();
    expect(write).not.toHaveBeenCalled(); fireEvent.click(screen.getByRole("button", { name: "Change 2 entries" }));
    expect(await screen.findByText("1 of 2 changed, 1 not.")).toBeInTheDocument(); expect(close).not.toHaveBeenCalled(); expect(recovery).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: /left again/ })); await waitFor(() => expect(make).toHaveBeenLastCalledWith(new Set(["3"])));
  });
  it("changes nothing when the recovery point a deletion needs cannot be taken", async () => {
    recovery.mockResolvedValue({ status: "failed", message: "No space." });
    const items: ChangeItem[] = [{ what: "Entry 1", now: "Food", next: null, steps: [{ do: "deleteEntry", id: "1", accountId: "bank", before: {} as never, again: true }] }];
    show(<PlanDialog connection={connection} make={async () => job({ title: "Delete 1 entry", items, unchanged: 0, blocked: [] })} action="Delete" onDone={jest.fn()} onClose={jest.fn()} />);
    expect(within(await screen.findByRole("table")).getByText("Deleted")).toBeInTheDocument(); fireEvent.click(screen.getByRole("button", { name: "Delete 1 entry" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Nothing was changed"); expect(write).not.toHaveBeenCalled();
  });
});
