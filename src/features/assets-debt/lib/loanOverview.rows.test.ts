/** @jest-environment node */
import type { ConnectionInstance } from "@/store/connection";
import { getDebt, getLoanSummary, listDebts } from "./debtsApi";
import { readLoanRows } from "./loanOverview";
import { readTrackedLoan, trackedLoanEvents } from "./trackedLoan";

/** Where the lines of a loan come from: its payments in Actual when it follows them, its stored schedule otherwise. Invented figures. */

jest.mock("./debtsApi", () => ({ getDebt: jest.fn(async () => ({})), getLoanSummary: jest.fn(), listDebts: jest.fn() }));
jest.mock("./trackedLoan", () => ({ readTrackedLoan: jest.fn(), trackedLoanEvents: jest.fn(), trackedLoanSummary: jest.fn() }));
jest.mock("@/lib/actual", () => ({ getTransport: jest.fn() }));

const connection = { id: "c", budgetSyncId: "b" } as ConnectionInstance, today = "2026-06-15";
const debt = { id: "d", budgetSyncId: "b", status: "active", blocked: false, openingPrincipalMinor: 100_000, openingDate: "2026-01-01", currencyMinorDigits: 2, trackingStartDueDate: "2026-02-01", paidOffOn: null, offsetAccountLinks: [] };
const stored = [{ date: "2026-05-01", paidMinor: 1, interestMinor: 1, feesMinor: 0, principalMinor: 0, balanceMinor: 1, ahead: false }];
const event = (date: string) => ({ date, eventType: "repayment", cashMovementMinor: -10_500, principalMovementMinor: -10_000, interestMinor: 500, feesMinor: 0, balanceAfterMinor: 90_000 });
const given = (more: object = {}) => jest.mocked(listDebts).mockResolvedValue([{ ...debt, ...more }] as never);
beforeEach(() => {
  jest.clearAllMocks(); given(); jest.mocked(getLoanSummary).mockResolvedValue({ ok: true, summary: {}, rows: stored } as never);
  jest.mocked(readTrackedLoan).mockResolvedValue({ state: "ready", loan: { plan: { figures: { paidOffOn: null } } } } as never); jest.mocked(trackedLoanEvents).mockReturnValue({ ok: true, events: [event("2026-06-01"), event("2026-07-01")] } as never);
});

it("takes what was recorded for a loan that follows its payments, with what is still to come", async () => {
  expect(await readLoanRows(connection, "d", today)).toEqual({ tracked: true, digits: 2, openedOn: "2026-01-01", rows: [{ date: "2026-06-01", paidMinor: 10_500, interestMinor: 500, feesMinor: 0, principalMinor: 10_000, balanceMinor: 90_000, ahead: false }, expect.objectContaining({ date: "2026-07-01", ahead: true })] });
  expect(getLoanSummary).not.toHaveBeenCalled();
});

it("falls back to the stored schedule and says that it is calculated, as the list of loans does", async () => {
  jest.mocked(readTrackedLoan).mockResolvedValue({ state: "unavailable", reason: "x" });
  expect(await readLoanRows(connection, "d", today)).toEqual({ tracked: false, digits: 2, openedOn: "2026-01-01", rows: stored });
  jest.mocked(getDebt).mockRejectedValueOnce(new Error("away"));
  expect((await readLoanRows(connection, "d", today)).rows).toEqual(stored);
  given({ trackingStartDueDate: null });
  expect((await readLoanRows(connection, "d", today)).tracked).toBe(false); expect(readTrackedLoan).toHaveBeenCalledTimes(1);
  expect(getLoanSummary).toHaveBeenCalledWith("d", { today, offsetHistories: undefined, rows: true });
});

it("refuses a loan without an amount or a start", async () => { given({ openingPrincipalMinor: null }); await expect(readLoanRows(connection, "d", today)).rejects.toThrow("no schedule"); });
