import type { QueryClient } from "@tanstack/react-query";
import type { ConnectionInstance } from "@/store/connection";
import { readBudget } from "./reads";

jest.mock("@/lib/actual", () => ({ getTransport: () => ({ getBudgetMonths: async () => ["2026-11", "2026-12"] }) }));

/**
 * A query client that answers the budget type and two months: in November Refunds has -200.00 budgeted and Rent 1,000.00; in
 * December Rent has -1,000.00 (taken back) and nothing else.
 */
function client(mode: "tracking" | "envelope"): QueryClient {
  return {
    fetchQuery: async ({ queryKey }: { queryKey: unknown[] }) => (queryKey[0] === "budgetPreferences"
      ? { budgetMode: mode }
      : JSON.stringify(queryKey).includes("2026-12")
        ? { categoriesById: { refunds: { id: "refunds", budgeted: 0 }, rent: { id: "rent", budgeted: -100_000 } } }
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

  it("still counts its month as budgeted, so that month forecasts nothing instead of repeating the one before", async () => {
    const budget = await readBudget(connection, client("envelope"), "2026-11");
    expect(budget.months["2026-12"]).toEqual({ refunds: 0, rent: 0 });
    expect(budget.lastMonth).toBe("2026-12");
  });
});
