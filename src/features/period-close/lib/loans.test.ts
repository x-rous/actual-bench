import { readLoans, type Span } from "./reads";

const readTrackedLoan = jest.fn();
jest.mock("@/features/assets-debt/lib/trackedLoan", () => ({ readTrackedLoan: (...args: unknown[]) => readTrackedLoan(...args) }));
jest.mock("@/features/assets-debt/lib/debtsApi", () => ({ listDebts: async () => [{ id: "car", name: "Car Loan", status: "active", trackingStartDueDate: "2026-08-28", paidOffOn: null }], getDebt: async () => ({ debt: { id: "car" } }) }));

const span: Span = { month: "2026-10", start: "2026-10-01", end: "2026-10-31", cutoff: "2026-10-31", today: "2026-12-31" };
const installment = (no: number, dueDate: string, status: string) => ({ no, dueDate, status, scheduledMinor: 1000, note: null, checkKind: null });
const ready = (overdue: unknown, installments: unknown[]) => ({ state: "ready", loan: { debt: { missingGraceDays: 5 }, plan: { figures: { overdue }, installments } } });

beforeEach(() => readTrackedLoan.mockReset());

it("reads a past month as it stood then, against the balance of today", async () => {
  readTrackedLoan.mockResolvedValue(ready(null, [installment(3, "2026-10-28", "paid"), installment(4, "2026-11-28", "upcoming")]));
  const [loan] = await readLoans({ budgetSyncId: "b" } as never, span);
  expect(readTrackedLoan.mock.calls.map((c) => c.slice(2))).toEqual([["2026-10-31", "2026-12-31"]]);
  expect("installments" in loan! && loan.installments.map((i) => i.no)).toEqual([3]);
});

it("looks again after the days a late repayment is allowed", async () => {
  readTrackedLoan.mockResolvedValueOnce(ready({}, [installment(3, "2026-10-28", "missing")])).mockResolvedValueOnce(ready(null, [installment(3, "2026-10-28", "paid")]));
  const [loan] = await readLoans({ budgetSyncId: "b" } as never, span);
  expect(readTrackedLoan.mock.calls[1]!.slice(2)).toEqual(["2026-11-06", "2026-12-31"]);
  expect("installments" in loan! && loan.installments[0]!.status).toBe("paid");
});
