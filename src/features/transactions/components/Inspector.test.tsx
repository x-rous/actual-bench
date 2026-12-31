import { fireEvent, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fetchLedger, type LedgerEntry } from "@/lib/transactions/ledger";
import type { ConnectionInstance } from "@/store/connection";
import type { Budget } from "../hooks/useLedger";
import { testBudget, testEntry, testSplit } from "../lib/testing";
import { Inspector, type EntryActions } from "./Inspector";

jest.mock("@/hooks/useBudgetDateFormat", () => ({ useBudgetDateFormat: () => "yyyy-MM-dd" }));
jest.mock("@/lib/transactions/ledger", () => ({ ...jest.requireActual("@/lib/transactions/ledger"), fetchLedger: jest.fn() }));
const actions = { duplicate: jest.fn(), split: jest.fn(), categorize: jest.fn(), remove: jest.fn(), transfer: jest.fn(), unlink: jest.fn(), rules: jest.fn(), showPayee: jest.fn(), show: jest.fn() } satisfies EntryActions;
const before = (entries: LedgerEntry[]) => jest.mocked(fetchLedger).mockResolvedValue({ entries, more: false });
const show = (entry: LedgerEntry, budget: Budget = testBudget) => render(<QueryClientProvider client={new QueryClient()}><Inspector connection={{ id: "c", budgetSyncId: "b" } as ConnectionInstance} budget={budget} row={entry} entry={entry} actions={actions} /></QueryClientProvider>);
beforeEach(() => jest.clearAllMocks());

it("offers the category most entries of the payee have, and gives it with one click", async () => {
  const entry = testEntry("1", { categoryId: null }); before([entry, testEntry("2"), testEntry("3"), testEntry("4", { categoryId: "fun" })]); show(entry);
  expect(await screen.findByText(/2 of 3 others are in/)).toHaveTextContent("Food"); fireEvent.click(screen.getByRole("button", { name: "Use it" }));
  expect(actions.categorize).toHaveBeenCalledWith(entry, "food");
});
it("offers none when the entries before disagree, or when there is a category already", async () => {
  const entry = testEntry("1", { categoryId: null }), others = [testEntry("2"), testEntry("3", { categoryId: "fun" })]; before([entry, ...others]); const { unmount } = show(entry);
  await screen.findByText(/^Usually/); expect(screen.queryByRole("button", { name: "Use it" })).toBeNull(); unmount();
  before([testEntry("1"), testEntry("2")]); show(testEntry("1")); await screen.findByText(/^Usually/); expect(screen.queryByRole("button", { name: "Use it" })).toBeNull();
});
it("says what the payee usually takes from the same account and direction only", async () => {
  before([testEntry("1"), testEntry("2", { amountMinor: -2_000 }), testEntry("3", { amountMinor: -4_000 }), testEntry("4", { amountMinor: 90_000 }), testEntry("5", { accountId: "card", amountMinor: -70_000 })]); show(testEntry("1"));
  expect((await screen.findByText(/^Usually/)).textContent).toBe("Usually 30.00, from 20.00 to 40.00"); expect(screen.getByRole("img", { name: "The last 3 amounts, this one marked" })).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Show all 5" })); expect(actions.showPayee).toHaveBeenCalledWith("shop", undefined);
});
it("compares an entry with all of the payee, whatever their category", async () => {
  before([testEntry("1"), testEntry("2", { amountMinor: -2_000 }), testEntry("3", { categoryId: "fun", amountMinor: -50_000 })]); show(testEntry("1"));
  expect((await screen.findByText(/^Usually/)).textContent).toBe("Usually 260.00, from 20.00 to 500.00");
});
it("says what the bank sent on hovering the payee", () => {
  before([]); show(testEntry("1", { importedPayee: "SHOP 0042 CARD" })); expect(screen.getByRole("heading", { level: 2 }).title).toMatch(/\nFrom the bank: SHOP 0042 CARD$/);
});
it("says beside the title how the rules stand, and in a sentence only what they would change", () => {
  const rule = (id: string, categoryId: string) => ({ id, stage: "default", conditionsOp: "and", conditions: [{ field: "payee", op: "is", value: "shop", type: "id" }], actions: [{ field: "category", op: "set", value: categoryId, type: "id" }] }) as Budget["rules"][number];
  before([]); const { unmount } = show(testEntry("1")); expect(screen.getByText("None fits this entry")).toBeInTheDocument(); unmount();
  const same = show(testEntry("1"), { ...testBudget, rules: [rule("a", "fun"), rule("b", "food")] }); expect(screen.getByText("2 fit, nothing to change")).toBeInTheDocument(); expect(screen.queryByText(/^Running the rules/)).toBeNull(); same.unmount();
  show(testEntry("1"), { ...testBudget, rules: [rule("a", "fun")] }); expect(screen.getByText("1 fits")).toBeInTheDocument(); expect(screen.getByText(/^Running the rules would give it the category/)).toBeInTheDocument();
});
it("says that a rule waits only where one can be made", () => {
  before([]); const { unmount } = show(testEntry("1")); expect(screen.getByText(/^A new or changed rule waits/)).toBeInTheDocument(); unmount();
  show(testEntry("1", { categoryId: null })); expect(screen.queryByText(/^A new or changed rule waits/)).toBeNull();
});
it("shows the lines of a split, and says why a reconciled entry stays", () => {
  before([]); show(testSplit("3", { reconciled: true })); expect(screen.getByText("Lines of the split")).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Delete" })).toBeDisabled(); expect(screen.getByText(/It is reconciled\. It can only be looked at/)).toBeInTheDocument();
});
