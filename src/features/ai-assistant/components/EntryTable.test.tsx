import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ChangeItem, ChangePlan, ChangeRecord, EntryValues, Step } from "@/lib/ai/changes/types";
import type { ConnectionInstance } from "@/store/connection";
import { carryOut } from "../lib/changes";
import { ChangeDetails } from "./ChangeCard";

/** Transactions in a prepared change: every value in its column, and what may be chosen. Made-up entries. */

jest.mock("../lib/session", () => ({}));
jest.mock("../lib/changes", () => ({ ...jest.requireActual("../lib/changes"), carryOut: jest.fn() }));

const values = (more: Partial<EntryValues> = {}): EntryValues => ({ date: "2026-05-01", amount: -1250, payeeId: "shop", categoryId: "food", notes: "weekly", cleared: false, ...more });
const line = (...steps: Step[]): ChangeItem => ({ what: "x", now: null, next: "y", steps });
const add = (more: Partial<EntryValues> = {}, accountId = "bank") => line({ do: "addEntry", ref: "r", accountId, values: values(more) });
const edit = (after: Partial<EntryValues>) => line({ do: "editEntry", id: "e", accountId: "bank", before: values(), after });
const drop = (more: Partial<EntryValues> = {}) => line({ do: "deleteEntry", id: "d", accountId: "bank", before: values(more), again: true });
const connection = { id: "c", budgetSyncId: "b" } as ConnectionInstance;

function show(items: ChangeItem[], more: Partial<ChangeRecord> = {}, plan: Partial<ChangePlan> = {}) {
  const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity } } });
  client.setQueryData(["accounts", "c"], [{ id: "bank", name: "Daily", offBudget: false, closed: false }, { id: "save", name: "Savings", offBudget: false, closed: false }, { id: "house", name: "House", offBudget: true, closed: false }]);
  client.setQueryData(["payees", "c"], [{ id: "shop", name: "Corner Shop" }, { id: "bus", name: "City Bus" }, { id: "t", name: "", transferAccountId: "save" }, { id: "h", name: "", transferAccountId: "house" }]);
  client.setQueryData(["categoryGroups", "c"], { groups: [{ id: "g", name: "Living", isIncome: false, hidden: false, categoryIds: ["food", "ride"] }], categories: [{ id: "food", name: "Food", groupId: "g", isIncome: false, hidden: false }, { id: "ride", name: "Transport", groupId: "g", isIncome: false, hidden: false }] });
  const record = { id: "1", state: "waiting", outcome: null, decidedAt: null, plan: { title: "Change", warnings: [], items, ...plan }, ...more } as unknown as ChangeRecord;
  jest.mocked(carryOut).mockReset().mockResolvedValue({ change: record, recoveryPoint: null } as never);
  render(<QueryClientProvider client={client}><ChangeDetails record={record} connection={connection} /></QueryClientProvider>);
}
const heads = () => screen.getAllByRole("columnheader").map((h) => h.textContent).filter(Boolean);
const applied = async () => { await waitFor(() => expect(carryOut).toHaveBeenCalled()); return jest.mocked(carryOut).mock.calls[0][4]; };

it("shows date, payee, category, notes and amount, and the account once when all share it", () => {
  show([add(), add({ payeeId: null, categoryId: null, notes: null })]);
  expect(heads()).toEqual(["Date", "Payee", "Category", "Notes", "Amount"]);
  expect(screen.getByText("All in Daily · 1 without payee · 1 without category")).toBeInTheDocument();
  for (const text of ["Corner Shop", "Food", "weekly", "No payee"]) expect(screen.getByText(text)).toBeInTheDocument();
});

it("names the account of each line when they differ", () => {
  show([add(), add({}, "save")]);
  expect(heads()).toContain("Account"); expect(screen.getByText("Savings")).toBeInTheDocument();
});

it("applies only what is ticked, and nothing when nothing is", async () => {
  show([add(), add({ amount: -300 }), add({ amount: -400 })]);
  const boxes = screen.getAllByRole("checkbox");
  fireEvent.click(boxes[2]);
  expect(screen.getByText("2 of 3 lines")).toBeInTheDocument();
  fireEvent.click(boxes[0]); // Some are ticked, so this ticks all.
  expect(screen.getByRole("button", { name: "Apply 3 changes" })).toBeEnabled();
  fireEvent.click(boxes[0]);
  expect(screen.getByRole("button", { name: "Nothing is ticked" })).toBeDisabled();
  fireEvent.click(boxes[1]); fireEvent.click(boxes[3]);
  fireEvent.click(screen.getByRole("button", { name: "Apply 2 of 3 changes" }));
  expect(await applied()).toMatchObject({ choice: { left: [1] } });
});

it("lets another category be picked for one line, and says so in the text that is kept", async () => {
  show([add(), add({ amount: -300 })]);
  fireEvent.click(screen.getAllByRole("button", { name: /^Change the category of/ })[0]);
  fireEvent.click(await screen.findByRole("option", { name: /Transport/ }));
  expect(await screen.findByText("Transport")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Apply 2 changes" }));
  expect(await applied()).toMatchObject({ choice: { picks: [{ at: 0, categoryId: "ride", next: expect.stringContaining("Transport") }] } });
});

it("sets the category of every ticked line at once, and of no other", async () => {
  show([add(), add({ amount: -300 }), add({ amount: -400 })]);
  fireEvent.click(screen.getAllByRole("checkbox")[1]);
  fireEvent.click(screen.getByRole("button", { name: "Category of all ticked lines" }));
  fireEvent.click(await screen.findByRole("option", { name: "No category" }));
  fireEvent.click(screen.getByRole("button", { name: "Apply 2 of 3 changes" }));
  const { choice } = (await applied())!;
  expect(choice).toMatchObject({ left: [0], picks: [{ at: 1, categoryId: null }, { at: 2, categoryId: null }] });
});

it("shows an edit with both values, and opens only what it changes", () => {
  show([edit({ categoryId: "ride" })]);
  const row = screen.getByText("Transport").closest("tr")!;
  expect(within(row).getByText("Food")).toHaveClass("line-through"); expect(within(row).getByText("Corner Shop")).not.toHaveClass("line-through");
  expect(screen.getByRole("button", { name: /^Change the category of/ })).toBeInTheDocument(); expect(screen.queryByRole("button", { name: /^Change the payee of/ })).toBeNull();
});

it("leaves out an edit that is set back to what is there, and keeps the others", async () => {
  show([edit({ categoryId: "ride" }), line({ do: "editEntry", id: "f", accountId: "bank", before: values({ categoryId: null }), after: { categoryId: "ride" } }), edit({ categoryId: "ride", notes: "n" })]);
  fireEvent.click(screen.getByRole("button", { name: "Category of all ticked lines" }));
  fireEvent.click(await screen.findByRole("option", { name: "Food" }));
  fireEvent.click(screen.getByRole("button", { name: "Apply 2 of 3 changes" }));
  expect(await applied()).toMatchObject({ choice: { left: [0], picks: [{ at: 1, categoryId: "food" }, { at: 2, categoryId: "food" }] } });
});

it("gives the focus back to the cell when a picker closes, or to the tick of a line it left out", async () => {
  show([add(), edit({ categoryId: "ride" })]);
  const cell = (n: number) => screen.getAllByRole("button", { name: /^Change the category of/ })[n];
  // The list takes the focus a moment after it opens. Choosing before that would leave the focus where it was, as no user can.
  const openList = async (n: number) => { fireEvent.click(cell(n)); await waitFor(() => expect(screen.getByRole("combobox")).toHaveFocus()); };
  await openList(0); fireEvent.keyDown(screen.getByRole("combobox"), { key: "Escape" });
  await waitFor(() => expect(cell(0)).toHaveFocus());
  await openList(0); fireEvent.click(await screen.findByRole("option", { name: "Transport" }));
  await waitFor(() => expect(cell(0)).toHaveFocus());
  await openList(1); fireEvent.click(await screen.findByRole("option", { name: "Food" }));
  await waitFor(() => expect(screen.getAllByRole("checkbox")[2]).toHaveFocus());
});

it("shows what is deleted with its remarks, and a button that says so", () => {
  show([drop(), drop({ payeeId: "t", categoryId: null })]);
  expect(screen.getByRole("button", { name: "Delete 2 transactions" })).toBeEnabled(); expect(screen.getByText("Deleted in both accounts")).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: /^Change the/ })).toBeNull();
});

it("does not call a transfer between own accounts uncategorized", () => {
  show([add({ payeeId: "t", categoryId: null })]);
  expect(screen.getByText("Transfer: Savings")).toBeInTheDocument(); expect(screen.getByText("All in Daily")).toBeInTheDocument(); expect(screen.queryByText("No category")).toBeNull();
});

it("shows that becoming a transfer takes the category away, except to an account off budget", () => {
  const to = (id: string, payeeId: string) => line({ do: "toTransfer", id: "e", accountId: "bank", to: id, payeeId, before: values() } as unknown as Step);
  show([to("save", "t")]);
  expect(screen.getByText("Food")).toHaveClass("line-through");
  cleanup(); show([to("house", "h")]);
  expect(screen.getByText("Food")).not.toHaveClass("line-through");
});

it("groups a mixed change, counts each kind and keeps other lines in their own table", () => {
  show([drop(), add(), edit({ notes: "n" })]);
  expect(screen.getByRole("button", { name: "Apply: add 1, edit 1, delete 1" })).toBeInTheDocument();
  expect(screen.getAllByRole("columnheader").map((h) => h.textContent).filter((t) => /^(Add|Edit|Delete) 1$/.test(t!))).toEqual(["Add 1", "Edit 1", "Delete 1"]);
});

it("keeps What, Current and Proposed for everything that is no transaction", () => {
  show([add(), { what: "Food, May", now: "10.00", next: "20.00", steps: [{ do: "budget", month: "2026-05", categoryId: "food", before: 1000, after: 2000 }] }]);
  expect(heads()).toEqual(expect.arrayContaining(["Date", "What", "Current", "Proposed"])); expect(screen.getByText("Food, May")).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Apply 2 changes" })).toBeInTheDocument();
});

it("shows afterwards what was done, what was not and what was left out, with nothing to choose", () => {
  show([add(), add({ amount: -300 })], { state: "partly", outcome: { items: [{ ok: true }, { ok: false, reason: "It is there already." }], undo: [], wrote: true, notes: [] } }, { left: { title: "Change", items: [{ at: 2, item: add({ amount: -99900, notes: "not this" }) }] } });
  expect(screen.getByText("2 of 3 lines")).toBeInTheDocument(); expect(screen.getByText("Left out 1")).toBeInTheDocument(); expect(screen.getByText("not this")).toBeInTheDocument();
  expect(screen.getByText("Not done: It is there already.")).toBeInTheDocument(); expect(screen.queryByRole("checkbox")).toBeNull();
});

it("offers nothing on a change that a later version replaced", () => {
  show([add()], { state: "replaced" });
  expect(screen.getAllByText("Replaced")[0]).toBeVisible(); expect(screen.queryByRole("button", { name: /Apply|Decline/ })).toBeNull();
});
