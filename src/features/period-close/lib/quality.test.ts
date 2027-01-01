import { QueryClient } from "@tanstack/react-query";
import type { LedgerEntry } from "@/lib/transactions/ledger";
import type { ConnectionInstance } from "@/store/connection";
import { checkQuality, reviewSign } from "./checks";
import { readQuality, spanOf } from "./reads";

const fetchLedger = jest.fn(), checked = jest.fn(), totals = jest.fn(), query = jest.fn();
jest.mock("@/lib/api/query", () => ({ runQuery: (...a: unknown[]) => query(...a) }));
jest.mock("@/lib/transactions/ledger", () => ({ ...jest.requireActual("@/lib/transactions/ledger"), fetchLedger: (...a: unknown[]) => fetchLedger(...a), fetchLedgerTotals: () => totals() }));
jest.mock("@/features/transactions/hooks/useLedger", () => ({ CHECKED_MOST: 30_000, checkedEntriesQuery: () => ({ queryKey: ["checked"], queryFn: () => checked() }) }));
jest.mock("@/lib/actual", () => ({ getTransport: () => ({ getAccounts: async () => [] }) }));
jest.mock("@/features/financial-insights/lib/budgetFacts", () => ({ readBench: async () => ({ decisions: [] }) }));

const entry = (id: string, date: string, imported: boolean) => ({ id, date, imported, amountMinor: -500, accountId: "a", accountName: "A", payeeId: "p", payeeName: "Shop", importedPayee: null, notes: null, scheduleId: null, transferId: null, isParent: false, cleared: true, reconciled: false, lines: [] }) as unknown as LedgerEntry;
const connection = { budgetSyncId: "b" } as ConnectionInstance, read = (month: string, today: string) => readQuality(connection, new QueryClient(), spanOf(month, today));
beforeEach(() => { jest.clearAllMocks(); totals.mockResolvedValue({ entries: 0 }); });

it("counts a pair over the end of a month once, in the month of its later entry", async () => {
  checked.mockResolvedValue({ entries: [entry("y", "2026-11-01", true), entry("x", "2026-10-31", false)], more: false });
  expect(await read("2026-10", "2026-12-05")).toMatchObject({ duplicates: [], inReview: true });
  expect(await read("2026-11", "2026-12-05")).toMatchObject({ duplicates: [{ key: "duplicate:x+y", ids: ["x", "y"] }] });
  expect(fetchLedger).not.toHaveBeenCalled();
});
it("reads the entries around a month that is older than a year, instead of finding nothing in the last year", async () => {
  fetchLedger.mockResolvedValue({ entries: [entry("y", "2024-03-11", true), entry("x", "2024-03-10", false)], more: false });
  expect(await read("2024-03", "2026-12-05")).toMatchObject({ duplicates: [{ ids: ["x", "y"] }], inReview: false });
  expect(fetchLedger.mock.calls[0][1]).toMatchObject({ date: { from: "2023-04-04", to: "2024-04-03" } }); expect(checked).not.toHaveBeenCalled();
});
it("fails when there were too many entries to reach the month, and never says there is nothing", async () => {
  checked.mockResolvedValue({ entries: [entry("y", "2026-12-01", true)], more: true });
  await expect(read("2026-10", "2026-12-05")).rejects.toThrow(/too many entries/);
});
it("tells which entries have no category, so that another in the place of one is noticed", async () => {
  checked.mockResolvedValue({ entries: [], more: false });
  const signOf = async (...ids: string[]) => { totals.mockResolvedValue({ entries: ids.length }); query.mockResolvedValue({ data: ids.map((id) => ({ id })) }); return (await read("2026-11", "2026-12-05")).sign; };
  const first = await signOf("x", "y"); expect(await signOf("y", "x")).toBe(first); expect(await signOf("x", "z")).not.toBe(first);
  const day = spanOf("2026-11", "2026-12-05"), at = (sign: string) => reviewSign(checkQuality({ uncategorized: 2, sign, duplicates: [], transfers: [], inReview: true }, day)); expect(at("one")).not.toBe(at("two"));
});
