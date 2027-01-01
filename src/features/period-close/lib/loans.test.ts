import { readLoans, type Span } from "./reads";

const readTrackedLoan = jest.fn();
let debt: { status: string; archivedAt: string | null };
jest.mock("@/features/assets-debt/lib/trackedLoan", () => ({ readTrackedLoan: (...args: unknown[]) => readTrackedLoan(...args) }));
jest.mock("@/features/assets-debt/lib/debtsApi", () => ({ listDebts: async () => [{ id: "car", name: "Car Loan", status: debt.status, trackingStartDueDate: "2026-08-28", paidOffOn: null }], getDebt: async () => ({ debt: { id: "car", ...debt } }) }));

const span: Span = { month: "2026-10", start: "2026-10-01", end: "2026-10-31", cutoff: "2026-10-31", today: "2026-12-31" };
/** The due days of October with no target: after those of September, up to seven days after its end. */
const days = { from: "2026-10-08", through: "2026-11-07" };
const installment = (no: number, dueDate: string, status: string) => ({ no, dueDate, status, scheduledMinor: 1000, note: null, checkKind: null });
const ready = (overdue: unknown, installments: unknown[]) => ({ state: "ready", loan: { debt: { missingGraceDays: 5 }, plan: { figures: { overdue }, installments } } });

beforeEach(() => { readTrackedLoan.mockReset(); debt = { status: "active", archivedAt: null }; });

it("reads a past month as it stood then, against the balance of today", async () => {
  readTrackedLoan.mockResolvedValue(ready(null, [installment(3, "2026-10-28", "paid"), installment(4, "2026-11-28", "upcoming")]));
  const [loan] = await readLoans({ budgetSyncId: "b" } as never, span, days);
  expect(readTrackedLoan.mock.calls.map((c) => c.slice(2))).toEqual([["2026-11-07", "2026-12-31"]]);
  expect("installments" in loan! && loan.installments.map((i) => i.no)).toEqual([3]);
});

it("takes the repayments due up to the last day that counts for the month", async () => {
  readTrackedLoan.mockResolvedValue(ready(null, [installment(3, "2026-10-28", "recorded"), installment(4, "2026-11-07", "recorded"), installment(5, "2026-11-08", "upcoming")]));
  const [loan] = await readLoans({ budgetSyncId: "b" } as never, span, days);
  expect("installments" in loan! && loan.installments.map((i) => i.no)).toEqual([3, 4]);
});

it("looks again after the days a late repayment is allowed", async () => {
  readTrackedLoan.mockResolvedValueOnce(ready({}, [installment(3, "2026-11-05", "upcoming")])).mockResolvedValueOnce(ready(null, [installment(3, "2026-11-05", "paid")]));
  const [loan] = await readLoans({ budgetSyncId: "b" } as never, span, days);
  expect(readTrackedLoan.mock.calls[1]!.slice(2)).toEqual(["2026-11-10", "2026-12-31"]);
  expect("installments" in loan! && loan.installments[0]!.status).toBe("paid");
});

it("says a repayment is missing when its own last day is the last of the month's days", async () => {
  // Due on 2 November with five days of its own: on 7 November it can still be paid, and the day after it cannot.
  readTrackedLoan.mockResolvedValue(ready({}, [installment(3, "2026-11-02", "upcoming")])); const at = async (today: string) => { const [loan] = await readLoans({ budgetSyncId: "b" } as never, { ...span, today }, days); return "installments" in loan! && loan.installments[0]!.status; };
  expect(await at("2026-12-31")).toBe("missing"); expect(await at("2026-11-07")).toBe("upcoming");
});
it("counts a repayment until the last day of the month's days, or the installment's own last day", async () => {
  // Due on 28 October, with the month's days over on 7 November, and on 5 November with five days of its own, until 10 November.
  const at = async (paidOn: string, span_ = span) => {
    const stands = (asOf: string, until: string) => (asOf >= paidOn ? "recorded" : asOf > until ? "missing" : "upcoming");
    readTrackedLoan.mockReset(); readTrackedLoan.mockImplementation(async (_c, _d, asOf: string) => ready({}, [installment(3, "2026-10-28", stands(asOf, "2026-11-02")), installment(4, "2026-11-05", stands(asOf, "2026-11-10"))]));
    const [loan] = await readLoans({ budgetSyncId: "b" } as never, span_, days);
    return "installments" in loan! && loan.installments.map((i) => i.status);
  };
  expect(await at("2026-11-07")).toEqual(["recorded", "recorded"]);
  expect(await at("2026-11-10")).toEqual(["missing", "recorded"]);
  expect(await at("2026-11-12")).toEqual(["missing", "missing"]);
  // Its days are not over yet.
  expect(await at("2026-11-12", { ...span, today: "2026-11-08" })).toEqual(["missing", "upcoming"]);
});
it("keeps a loan in the months before it was archived", async () => {
  readTrackedLoan.mockResolvedValue(ready(null, [installment(3, "2026-10-28", "recorded")]));
  debt = { status: "archived", archivedAt: "2026-11-15T08:00:00Z" };
  expect(await readLoans({ budgetSyncId: "b" } as never, span, days)).toHaveLength(1); expect(readTrackedLoan.mock.calls[0]![1]).toMatchObject({ debt: { status: "active" } });
  debt = { status: "archived", archivedAt: "2026-10-15T08:00:00Z" };
  expect(await readLoans({ budgetSyncId: "b" } as never, span, days)).toEqual([]);
  // Archived within the last days: only what was due until then.
  debt = { status: "archived", archivedAt: "2026-11-03T08:00:00Z" }; readTrackedLoan.mockResolvedValue(ready(null, [installment(3, "2026-10-28", "recorded"), installment(4, "2026-11-05", "upcoming")]));
  const [loan] = await readLoans({ budgetSyncId: "b" } as never, span, days); expect("installments" in loan! && loan.installments.map((i) => i.no)).toEqual([3]);
});
