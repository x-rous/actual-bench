import type { ReactNode } from "react";
import { act, renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useStagedStore } from "@/store/staged";
import { splitLabel, transferLabel, useNames } from "./useLedger";

const mockConnection = { id: "c", budgetSyncId: "b" };
jest.mock("@/lib/actual", () => ({ getTransport: () => ({ getAccountGroups: async () => [{ id: "cards", name: "Cards" }] }) }));
jest.mock("@/store/connection", () => ({ ...jest.requireActual("@/store/connection"), selectActiveInstance: () => mockConnection }));

it("knows a class that is set on a group, without the Accounts page having been open", async () => {
  global.fetch = jest.fn(async () => ({ ok: true, json: async () => ({ accountClasses: [{ scope: "group", accountId: "cards", accountClass: "credit-card" }, { scope: "account", accountId: "loan", accountClass: "loan" }] }) })) as never;
  act(() => {
    useStagedStore.getState().loadAccounts([{ id: "bank", name: "Bank", offBudget: false, closed: false }, { id: "card", name: "Card", offBudget: false, closed: false, groupId: "cards" }, { id: "loan", name: "Loan", offBudget: true, closed: false }]);
    useStagedStore.getState().loadPayees([{ id: "to-card", name: "Card", transferAccountId: "card" }, { id: "to-loan", name: "Loan", transferAccountId: "loan" }, { id: "to-bank", name: "Bank", transferAccountId: "bank" }]);
  });
  const client = new QueryClient();
  const { result } = renderHook(() => useNames(), { wrapper: ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider> });
  await waitFor(() => expect(transferLabel(result.current, { accountId: "bank", payeeId: "to-card", amountMinor: -1 })).toBe("Card payment"));
  expect(splitLabel(result.current, { lines: [{ accountId: "bank", payeeId: null, amountMinor: -1 }, { accountId: "bank", payeeId: "to-loan", amountMinor: -5 }] })).toBe("Loan repayment");
  expect(transferLabel(result.current, { accountId: "bank", payeeId: "to-bank", amountMinor: -1 })).toBe("Transfer");
});
