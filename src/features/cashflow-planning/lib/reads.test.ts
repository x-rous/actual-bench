import type { QueryClient } from "@tanstack/react-query";
import type { ConnectionInstance } from "@/store/connection";
import { readBudget } from "./reads";

jest.mock("@/lib/actual", () => ({ getTransport: () => ({ getBudgetMonths: async () => ["2026-11"] }) }));

/** A query client that answers the budget type and one month in which Refunds has -200.00 budgeted and Rent 1,000.00. */
function client(mode: "tracking" | "envelope"): QueryClient {
  return {
    fetchQuery: async ({ queryKey }: { queryKey: unknown[] }) => (queryKey[0] === "budgetPreferences"
      ? { budgetMode: mode }
      : { categoriesById: { refunds: { id: "refunds", budgeted: -20_000 }, rent: { id: "rent", budgeted: 100_000 } } }),
  } as unknown as QueryClient;
}

describe("a negative amount budgeted", () => {
  const connection = { id: "c" } as ConnectionInstance;

  it("is money expected back in a tracking budget", async () => {
    const budget = await readBudget(connection, client("tracking"), "2026-11");
    expect(budget.months["2026-11"]).toEqual({ refunds: -20_000, rent: 100_000 });
  });

  it("is nothing to spend in an envelope budget, never spending", async () => {
    const budget = await readBudget(connection, client("envelope"), "2026-11");
    expect(budget.months["2026-11"]).toEqual({ refunds: 0, rent: 100_000 });
  });
});
