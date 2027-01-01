import type { ConnectionInstance } from "@/store/connection";
import {
  COUNT_QUERIES,
  DETAIL_QUERIES,
  fetchAllOverviewStats,
  fetchEntityCount,
  OLDEST_TRANSACTION_QUERY,
} from "./overviewQueries";

// Budget mode is read from the `preferences` table (the `budgetType` key).
const PREFERENCES_QUERY = {
  ActualQLquery: { table: "preferences", select: ["id", "value"] },
};
function isPreferencesQuery(query: unknown): boolean {
  return (
    typeof query === "object" &&
    query !== null &&
    (query as { ActualQLquery?: { table?: string } }).ActualQLquery?.table ===
      "preferences"
  );
}

jest.mock("../../../lib/api/query", () => ({
  runQuery: jest.fn(),
}));

import { runQuery } from "../../../lib/api/query";

const mockRunQuery = runQuery as jest.MockedFunction<typeof runQuery>;

const connection: ConnectionInstance = {
  id: "conn-1",
  label: "Test Budget",
  mode: "http-api",
  baseUrl: "http://localhost:5006",
  apiKey: "test-key",
  budgetSyncId: "budget-1",
};

describe("overviewQueries", () => {
  beforeEach(() => {
    mockRunQuery.mockReset();
    jest.restoreAllMocks();
  });

  it("returns a scalar count when runQuery resolves with a number", async () => {
    mockRunQuery.mockResolvedValueOnce({ data: 42 });

    await expect(fetchEntityCount(connection, COUNT_QUERIES.transactions)).resolves.toBe(42);
    expect(mockRunQuery).toHaveBeenCalledWith(connection, COUNT_QUERIES.transactions);
  });

  it("returns null when runQuery rejects", async () => {
    mockRunQuery.mockRejectedValueOnce(new Error("invalid table"));

    await expect(fetchEntityCount(connection, COUNT_QUERIES.transactions)).resolves.toBeNull();
  });

  it("retries a failed stat once before returning the final overview stats", async () => {
    const warnSpy = jest.spyOn(console, "warn").mockImplementation(() => undefined);
    let scheduleAttempts = 0;

    mockRunQuery.mockImplementation(async (_connection, query) => {
      if (query === COUNT_QUERIES.transactions) return { data: 100 };
      if (query === COUNT_QUERIES.accounts) return { data: 5 };
      if (query === COUNT_QUERIES.payees) return { data: 12 };
      if ((Object.values(DETAIL_QUERIES) as unknown[]).includes(query)) return { data: 1 };
      if (query === COUNT_QUERIES.categories) return { data: 18 };
      if (query === COUNT_QUERIES.rules) return { data: 7 };
      if (query === COUNT_QUERIES.schedules) {
        scheduleAttempts += 1;
        if (scheduleAttempts === 1) {
          throw new Error("temporary schedules failure");
        }
        return { data: 3 };
      }
      if (isPreferencesQuery(query)) return { data: [] };
      if (query === OLDEST_TRANSACTION_QUERY) {
        return { data: [{ date: "2019-01-01", id: "tx-1" }] };
      }
      throw new Error("Unexpected query");
    });

    await expect(fetchAllOverviewStats(connection)).resolves.toEqual({
      stats: {
        transactions: 100,
        accounts: 5,
        payees: 12,
        categories: 18,
        rules: 7,
        schedules: 3,
      },
      details: { closedAccounts: 1, transferPayees: 1, hiddenCategories: 1, completedSchedules: 1 },
      budgetMode: "Envelope",
      budgetingSince: "Jan 2019",
      firstMonth: "2019-01",
    });

    expect(scheduleAttempts).toBe(2);
    expect(warnSpy).toHaveBeenCalledWith(
      "[overview] Failed to fetch schedules count (attempt 1/2)",
      expect.any(Error)
    );
  });

  it("returns No transactions when there is no oldest transaction row", async () => {
    mockRunQuery
      .mockResolvedValueOnce({ data: 100 })
      .mockResolvedValueOnce({ data: 5 })
      .mockResolvedValueOnce({ data: 12 })
      .mockResolvedValueOnce({ data: 18 })
      .mockResolvedValueOnce({ data: 7 })
      .mockResolvedValueOnce({ data: 3 })
      // what the counts include: closed accounts, transfer payees, hidden categories, completed schedules
      .mockResolvedValueOnce({ data: 2 })
      .mockResolvedValueOnce({ data: 5 })
      .mockResolvedValueOnce({ data: 4 })
      .mockResolvedValueOnce({ data: 1 })
      .mockResolvedValueOnce({ data: [] }) // preferences: no budgetType -> envelope
      .mockResolvedValueOnce({ data: [] }); // oldest transaction: none

    await expect(fetchAllOverviewStats(connection)).resolves.toEqual({
      stats: {
        transactions: 100,
        accounts: 5,
        payees: 12,
        categories: 18,
        rules: 7,
        schedules: 3,
      },
      details: { closedAccounts: 2, transferPayees: 5, hiddenCategories: 4, completedSchedules: 1 },
      budgetMode: "Envelope",
      budgetingSince: "No transactions",
      firstMonth: null,
    });
  });

  it("returns null budget mode when the budget-mode queries fail after retries", async () => {
    const warnSpy = jest.spyOn(console, "warn").mockImplementation(() => undefined);
    let preferencesAttempts = 0;

    mockRunQuery.mockImplementation(async (_connection, query) => {
      if (query === COUNT_QUERIES.transactions) return { data: 100 };
      if (query === COUNT_QUERIES.accounts) return { data: 5 };
      if (query === COUNT_QUERIES.payees) return { data: 12 };
      if ((Object.values(DETAIL_QUERIES) as unknown[]).includes(query)) return { data: 1 };
      if (query === COUNT_QUERIES.categories) return { data: 18 };
      if (query === COUNT_QUERIES.rules) return { data: 7 };
      if (query === COUNT_QUERIES.schedules) return { data: 3 };
      if (isPreferencesQuery(query)) {
        preferencesAttempts += 1;
        throw new Error("temporary preferences failure");
      }
      if (query === OLDEST_TRANSACTION_QUERY) {
        return { data: [{ date: "2019-01-01", id: "tx-1" }] };
      }
      throw new Error("Unexpected query");
    });

    await expect(fetchAllOverviewStats(connection)).resolves.toEqual({
      stats: {
        transactions: 100,
        accounts: 5,
        payees: 12,
        categories: 18,
        rules: 7,
        schedules: 3,
      },
      details: { closedAccounts: 1, transferPayees: 1, hiddenCategories: 1, completedSchedules: 1 },
      budgetMode: null,
      budgetingSince: "Jan 2019",
      firstMonth: "2019-01",
    });

    expect(preferencesAttempts).toBe(2);
    expect(warnSpy).toHaveBeenCalledWith(
      "[overview] Failed to fetch budgetMode (attempt 1/2)",
      expect.any(Error)
    );
  });

  it("fetches all overview stats and returns the normalized record", async () => {
    mockRunQuery
      .mockResolvedValueOnce({ data: 100 })
      .mockResolvedValueOnce({ data: 5 })
      .mockResolvedValueOnce({ data: 12 })
      .mockResolvedValueOnce({ data: 18 })
      .mockResolvedValueOnce({ data: 7 })
      .mockResolvedValueOnce({ data: 3 })
      // what the counts include: closed accounts, transfer payees, hidden categories, completed schedules
      .mockResolvedValueOnce({ data: 2 })
      .mockResolvedValueOnce({ data: 5 })
      .mockResolvedValueOnce({ data: 4 })
      .mockResolvedValueOnce({ data: 1 })
      // preferences: budgetType=tracking -> tracking budget
      .mockResolvedValueOnce({ data: [{ id: "budgetType", value: "tracking" }] })
      .mockResolvedValueOnce({ data: [{ date: "2019-01-01", id: "tx-1" }] });

    await expect(fetchAllOverviewStats(connection)).resolves.toEqual({
      stats: {
        transactions: 100,
        accounts: 5,
        payees: 12,
        categories: 18,
        rules: 7,
        schedules: 3,
      },
      details: { closedAccounts: 2, transferPayees: 5, hiddenCategories: 4, completedSchedules: 1 },
      budgetMode: "Tracking",
      budgetingSince: "Jan 2019",
      firstMonth: "2019-01",
    });

    expect(mockRunQuery.mock.calls).toEqual([
      [connection, COUNT_QUERIES.transactions],
      [connection, COUNT_QUERIES.accounts],
      [connection, COUNT_QUERIES.payees],
      [connection, COUNT_QUERIES.categories],
      [connection, COUNT_QUERIES.rules],
      [connection, COUNT_QUERIES.schedules],
      [connection, DETAIL_QUERIES.closedAccounts],
      [connection, DETAIL_QUERIES.transferPayees],
      [connection, DETAIL_QUERIES.hiddenCategories],
      [connection, DETAIL_QUERIES.completedSchedules],
      [connection, PREFERENCES_QUERY],
      [connection, OLDEST_TRANSACTION_QUERY],
    ]);
  });
});
