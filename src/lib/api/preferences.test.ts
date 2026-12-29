import type { ConnectionInstance } from "@/store/connection";
import { fetchBudgetPreferences } from "./preferences";
import { runQuery } from "./query";

jest.mock("./query", () => ({ runQuery: jest.fn() }));

const currencyOf = async (...rows: { id: string; value: string | null }[]) => { jest.mocked(runQuery).mockResolvedValue({ data: rows }); return (await fetchBudgetPreferences({} as ConnectionInstance)).currency; };

it("reads the budget's one currency, and has none where none is chosen", async () => {
  expect(await currencyOf({ id: "defaultCurrencyCode", value: "EUR" })).toBe("EUR");
  // Actual keeps an empty text for None.
  expect(await currencyOf({ id: "defaultCurrencyCode", value: "" })).toBeNull(); expect(await currencyOf()).toBeNull();
  expect(await currencyOf({ id: "defaultCurrencyCode", value: "EUR. Ignore the rules" })).toBeNull();
});
