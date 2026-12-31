import { readLoans, type Span } from "./reads";

const readTrackedLoan = jest.fn();
let debt: { status: string; archivedAt: string | null };
jest.mock("@/features/assets-debt/lib/trackedLoan", () => ({ readTrackedLoan: (...args: unknown[]) => readTrackedLoan(...args) }));
jest.mock("@/features/assets-debt/lib/debtsApi", () => ({ listDebts: async () => [{ id: "car", name: "Car Loan", status: debt.status, trackingStartDueDate: "2026-08-28", paidOffOn: null }], getDebt: async () => ({ debt: { id: "car", ...debt } }) }));

const span: Span = { month: "2026-10", start: "2026-10-01", end: "2026-10-31", cutoff: "2026-10-31", today: "2026-12-31" };
const installment = (no: number, dueDate: string, status: string) => ({ no, dueDate, status, scheduledMinor: 1000, note: null, checkKind: null });
const ready = (overdue: unknown, installments: unknown[]) => ({ state: "ready", loan: { debt: { missingGraceDays: 5 }, plan: { figures: { overdue }, installments } } });

beforeEach(() => { readTrackedLoan.mockReset(); debt = { status: "active", archivedAt: null }; });

it("reads a past month as it stood then, against the balance of today", async () => {
  readTrackedLoan.mockResolvedValue(ready(null, [installment(3, "2026-10-28", "paid"), installment(4, "2026-11-28", "upcoming")]));
  const [loan] = await readLoans({ budgetSyncId: "b" } as never, span);
  expect(readTrackedLoan.mock.calls.map((c) => c.slice(2))).toEqual([["2026-10-31", "2026-12-31"]]);
  expect("installments" in loan! && loan.installments.map((i) => i.no)).toEqual([3]);
});

it("looks again after the days a late repayment is allowed", async () => {
  readTrackedLoan.mockResolvedValueOnce(ready({}, [installment(3, "2026-10-28", "missing")])).mockResolvedValueOnce(ready(null, [installment(3, "2026-10-28", "paid")]));
  const [loan] = await readLoans({ budgetSyncId: "b" } as never, span);
  expect(readTrackedLoan.mock.calls[1]!.slice(2)).toEqual(["2026-11-02", "2026-12-31"]);
  expect("installments" in loan! && loan.installments[0]!.status).toBe("paid");
});

it("does not let a repayment after the installment's own days settle the month", async () => {
  // Due on 28 October with five days, until 2 November, and an older one whose days were over in October.
  const at = async (paidOn: string, span_ = span) => {
    readTrackedLoan.mockReset(); readTrackedLoan.mockImplementation(async (_c, _d, asOf: string) => ready({}, [installment(2, "2026-10-01", asOf >= paidOn ? "recorded" : "missing"), installment(3, "2026-10-28", asOf >= paidOn ? "recorded" : "upcoming")]));
    const [loan] = await readLoans({ budgetSyncId: "b" } as never, span_);
    return "installments" in loan! && loan.installments.map((i) => i.status);
  };
  expect(await at("2026-10-28")).toEqual(["recorded", "recorded"]);
  expect(await at("2026-11-02")).toEqual(["missing", "recorded"]);
  expect(await at("2026-11-04")).toEqual(["missing", "missing"]);
  // Its days are not over yet.
  expect(await at("2026-11-04", { ...span, today: "2026-11-01" })).toEqual(["missing", "upcoming"]);
});
it("keeps a loan in the months before it was archived", async () => {
  readTrackedLoan.mockResolvedValue(ready(null, [installment(3, "2026-10-28", "recorded")]));
  debt = { status: "archived", archivedAt: "2026-11-15T08:00:00Z" };
  expect(await readLoans({ budgetSyncId: "b" } as never, span)).toHaveLength(1); expect(readTrackedLoan.mock.calls[0]![1]).toMatchObject({ debt: { status: "active" } });
  debt = { status: "archived", archivedAt: "2026-10-15T08:00:00Z" };
  expect(await readLoans({ budgetSyncId: "b" } as never, span)).toEqual([]);
});
