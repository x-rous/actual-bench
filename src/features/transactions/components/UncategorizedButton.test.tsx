import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fetchLedgerTotals } from "@/lib/transactions/ledger";
import { useTransactionsLink } from "@/lib/transactions/link";
import type { ConnectionInstance } from "@/store/connection";
import { UncategorizedButton } from "./UncategorizedButton";

const push = jest.fn();
let path = "/overview";
jest.mock("next/navigation", () => ({ useRouter: () => ({ push }), usePathname: () => path }));
jest.mock("@/lib/transactions/ledger", () => ({ ...jest.requireActual("@/lib/transactions/ledger"), fetchLedgerTotals: jest.fn() }));
const connection = { id: "c", budgetSyncId: "b" } as ConnectionInstance, totals = fetchLedgerTotals as jest.Mock;
const show = (enabled = true) => render(<QueryClientProvider client={new QueryClient()}><UncategorizedButton connection={connection} enabled={enabled} /></QueryClientProvider>);
beforeEach(() => { push.mockClear(); totals.mockReset(); path = "/overview"; useTransactionsLink.setState({ asked: null, link: null }); });

it("shows how many need a category and opens that view", async () => {
  totals.mockResolvedValue({ entries: 1234 });
  show();
  fireEvent.click(await screen.findByRole("button", { name: "1,234 uncategorized transactions" }));
  expect(screen.getByText("999+")).toBeInTheDocument();
  expect(useTransactionsLink.getState().asked).toEqual({ budgetSyncId: "b", filter: { uncategorized: true }, view: "uncategorized" });
  expect(push).toHaveBeenCalledWith("/transactions");
});

it("asks the page itself when it is open already", async () => {
  path = "/transactions"; totals.mockResolvedValue({ entries: 1 });
  show();
  fireEvent.click(await screen.findByRole("button", { name: "1 uncategorized transaction" }));
  expect(useTransactionsLink.getState().asked).toMatchObject({ view: "uncategorized" });
  expect(push).not.toHaveBeenCalled();
});

it("shows nothing when all have one, and reads nothing while offline", async () => {
  totals.mockResolvedValue({ entries: 0 });
  const { unmount } = show();
  await waitFor(() => expect(totals).toHaveBeenCalled());
  expect(screen.queryByRole("button")).toBeNull();
  unmount(); totals.mockClear();
  show(false);
  expect(totals).not.toHaveBeenCalled();
});
