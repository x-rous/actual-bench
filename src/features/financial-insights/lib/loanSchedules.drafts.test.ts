import type { ConnectionInstance } from "@/store/connection";
import { readLoanSchedules } from "./loanSchedules";
import { readLoanForecasts } from "@/features/cashflow-planning/lib/reads";
import { getDebt, listDebts } from "@/features/assets-debt/lib/debtsApi";

jest.mock("@/features/assets-debt/lib/debtsApi", () => ({ listDebts: jest.fn(), getDebt: jest.fn() }));

const summary = (status: string) => ({ id: "debt-1", name: "Scenario", status, liabilityAccountId: "acc-loan", signConvention: "negative" });
const input = { budgetSyncId: "budget", today: "2026-12-16", loanAccountIds: new Set(["acc-loan"]) };
const connection = {} as ConnectionInstance;

/** A draft is a scenario: even one that already names a loan account must never reach Financial Insights or the cash buffer. */
describe("a draft loan", () => {
  beforeEach(() => { jest.clearAllMocks(); (listDebts as jest.Mock).mockResolvedValue([summary("draft")]); });

  it("has no schedule in Financial Insights and is never read", async () => {
    const result = await readLoanSchedules(connection, input);
    expect(result).toEqual({ schedules: [], costRows: [] });
    expect(getDebt).not.toHaveBeenCalled();
  });

  it("has no forecast in the cash buffer and is never read", async () => {
    const result = await readLoanForecasts(connection, input);
    expect(result.forecasts).toEqual({});
    expect(getDebt).not.toHaveBeenCalled();
  });
});
