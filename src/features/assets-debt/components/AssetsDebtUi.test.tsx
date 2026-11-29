import { useState } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { AccountDirectory } from "@/lib/assets-debt/actual/ledgerPort";
import { createDebtConfiguration, getDebtDetail, type DebtSummary } from "@/lib/assets-debt/services/debtConfigService";
import { directory as fixtureDirectory, tempDebtDb } from "@/lib/assets-debt/testing/debtFixtures";
import * as api from "../lib/debtsApi";
import { createSyncRunner } from "../lib/projectionRunner";
import { newSimulation, newTracking, statesToSaveInput, type SimulationState } from "../lib/simulatorModel";
import { DAILY_MONTHLY_CHARGE, offsetOf, project, sim } from "../lib/simulatorTestKit";
import { ProjectionRunnerContext } from "../lib/useLiveProjection";
import { DebtListView } from "./AssetsDebtViews";
import { DebtList, LoansSummary } from "./DebtList";
import { LoanView, NewLoanView } from "./LoanPages";
import { SAVE_BOUNDARY } from "./saveBoundary";
import { ScheduleTable } from "./simulator/ScheduleTable";
import { NOT_ADVICE, SimulatorView } from "./simulator/SimulatorView";
import { extraImpact } from "./simulator/ExtraTransactionsSection";
import * as csv from "@/lib/csv";

/**
 * The Assets & Debt workspace UI (RD-084 P1.3, P1.3b T204–T216, T219, T220).
 * Projections run on a synchronous runner here (jsdom has no Worker); the
 * chart is replaced by a stub because Recharts needs real layout.
 */

jest.mock("../lib/debtsApi", () => {
  const actual = jest.requireActual("../lib/debtsApi");
  return { ...actual, listDebts: jest.fn(async () => []), createDebt: jest.fn(), updateDebt: jest.fn(), getDebt: jest.fn(), archiveDebt: jest.fn(), listMatchRules: jest.fn(async () => []), getSchedule: jest.fn(), getLoanSummary: jest.fn(), listNeedsAttention: jest.fn(async () => []), listDebtObservations: jest.fn(async () => ({ observations: [], history: [] })), getDebtReconciliation: jest.fn() };
});
const mockDirectory: { current: AccountDirectory | undefined } = { current: undefined };
jest.mock("../lib/useAccountDirectory", () => ({
  useAccountDirectory: () => ({ data: mockDirectory.current, isLoading: false }),
  useActiveBudgetSyncId: () => "b1",
}));
let mockActiveBudgetSyncId = "b1";
jest.mock("@/store/connection", () => ({
  useConnectionStore: Object.assign((select: (s: unknown) => unknown) => select({}), { getState: () => ({}) }),
  selectActiveInstance: () => ({ id: "c1", budgetSyncId: mockActiveBudgetSyncId }),
}));
jest.mock("next/navigation", () => ({ usePathname: () => "/loans", useRouter: () => ({ push: jest.fn(), replace: jest.fn() }), useSearchParams: () => new URLSearchParams() }));
jest.mock("next/dynamic", () => () => function ChartStub({ visible }: { visible: string[] }) {
  return <div data-testid="chart" data-series={visible.join(",")} />;
});
const mockTracking: { current: unknown } = { current: null };
jest.mock("../lib/useLoanTracking", () => {
  const actual = jest.requireActual("../lib/useLoanTracking");
  return { ...actual, useLoanTracking: (detail: unknown) => (mockTracking.current ?? actual.useLoanTracking(detail)) };
});
jest.mock("sonner", () => ({ toast: { success: jest.fn(), error: jest.fn(), warning: jest.fn(), info: jest.fn() } }));
jest.mock("@/lib/csv", () => ({ ...jest.requireActual("@/lib/csv"), downloadCsv: jest.fn() }));

const mocked = api as jest.Mocked<typeof api>;
const WAIT = { timeout: 8000 };

const DIRECTORY: AccountDirectory = {
  budgetSyncId: "b1",
  accounts: [
    { id: "chk", name: "Everyday", offBudget: false, closed: false },
    { id: "loan", name: "Home loan", offBudget: true, closed: false },
    { id: "sav", name: "Savings", offBudget: false, closed: false },
  ],
  categories: [
    { id: "cat-loan", name: "Loan payments", groupName: "Bills", isIncome: false, hidden: false },
    { id: "cat-pay", name: "Salary", groupName: "Income", isIncome: true, hidden: false },
  ],
};

function summary(i: number, patch: Partial<DebtSummary> = {}): DebtSummary {
  return { id: `d${i}`, name: `Loan ${i}`, debtType: "mortgage", behaviorClass: "term-loan", status: "active", currency: "AUD", currencyMinorDigits: 2, liabilityAccountId: `l${i}`, executionStrategy: "bench-daily", openingPrincipalMinor: 100_000, openingDate: null, annualRateDecimal: "0.05", signConvention: "negative-is-debt", currentRevision: 1, blocked: null, ...patch };
}

/** jsdom has no layout; give the virtualized lists a viewport so they render a window of rows. */
function withViewport() {
  const width = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "clientWidth");
  const height = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "clientHeight");
  beforeAll(() => {
    Object.defineProperty(HTMLElement.prototype, "clientWidth", { configurable: true, get: () => 800 });
    Object.defineProperty(HTMLElement.prototype, "clientHeight", { configurable: true, get: () => 600 });
  });
  afterAll(() => {
    if (width) Object.defineProperty(HTMLElement.prototype, "clientWidth", width);
    if (height) Object.defineProperty(HTMLElement.prototype, "clientHeight", height);
  });
}

function wrap(ui: React.ReactElement) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const rendered = render(
    <QueryClientProvider client={client}>
      <ProjectionRunnerContext.Provider value={createSyncRunner()}>{ui}</ProjectionRunnerContext.Provider>
    </QueryClientProvider>,
  );
  return { ...rendered, client };
}

/** A stateful simulator, reporting every state it is given. */
function Harness({ initial, saved = null, onState, offsetAccounts }: { initial: SimulationState; saved?: SimulationState | null; onState?: (s: SimulationState) => void; offsetAccounts?: { names: Record<string, string>; onLink?: () => void } }) {
  const [state, setState] = useState(initial);
  return (
    <SimulatorView
      sim={state}
      offsetAccounts={offsetAccounts}
      saved={saved}
      onChange={(next) => {
        setState(next);
        onState?.(next);
      }}
      title="New loan"
      badge="Not saved: simulation only"
      revision={null}
      actions={null}
    />
  );
}

const type = (label: string | RegExp, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
const shortLoan = (patch: Partial<SimulationState> = {}) => sim({ termMonths: 36, principalMinor: 3_000_000, ...patch });
const periodicShortLoan = () => {
  const base = shortLoan();
  return { ...base, profile: { ...base.profile, accrual: "per-period" as const } };
};
const prompt = () => screen.queryByRole("dialog", { name: "This feature needs day-by-day interest calculation" });

it("describes extra-transaction impact without negative saved values", () => {
  const baseline = { regularRepaymentMinor: 100, repaymentChanges: false, totalRepaidMinor: 1_000, totalInterestMinor: 200, payoffDate: "2026-01-01", closingBalanceMinor: 0 };
  expect(extraImpact({ ...baseline, totalInterestMinor: 150, payoffDate: "2025-07-01" }, baseline, 2)).toMatch(/^Interest saved 0\.50 · Payoff time saved /);
  expect(extraImpact({ ...baseline, totalInterestMinor: 250, payoffDate: "2026-07-01" }, baseline, 2)).toMatch(/^Interest added 0\.50 · Payoff time added /);
  expect(extraImpact({ ...baseline, payoffDate: null }, baseline, 2)).toBe("No interest change · Payoff not reached with transactions");
});

describe("the Loans page (rev 4)", () => {
  withViewport();
  it("centers a first-loan prompt while keeping the list toolbar available", async () => {
    mocked.listDebts.mockResolvedValue([]);
    mocked.listNeedsAttention.mockResolvedValue([]);
    wrap(<DebtListView />);

    expect(await screen.findByRole("region", { name: "No loans yet" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "No loans yet" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Add loan" })).toHaveAttribute("href", "/loans/new");
    expect(screen.getByRole("button", { name: "How loans work" })).toBeInTheDocument();
    expect(screen.getByLabelText("Search loans")).toBeInTheDocument();
  });

  it("has no Assets & Debt tabs; a Needs attention filter counts the loans that need something, and such a row opens where it can be acted on", async () => {
    mocked.listDebts.mockResolvedValue([summary(1, { name: "HSBC" }), summary(2, { name: "Car" })]);
    mocked.listNeedsAttention.mockResolvedValue([{ subjectKind: "debt", id: "d1", name: "HSBC", reasons: [{ code: "interrupted", count: 3 }] }]);
    wrap(<DebtListView />);
    expect(await screen.findByRole("button", { name: "Needs attention 1" })).toHaveAttribute("aria-pressed", "false");
    expect(screen.queryByRole("navigation", { name: "Assets & Debt sections" })).toBeNull();
    const hsbc = await screen.findByRole("link", { name: /HSBC/ });
    expect(hsbc.closest('[role="row"]')).toHaveTextContent("3 writes to Actual not finished");
    expect(hsbc).toHaveAttribute("href", "/loans/d1?view=repayments");
    expect(screen.getByRole("link", { name: /Car/ })).toHaveAttribute("href", "/loans/d2");
  });
});

describe("Loans list", () => {
  withViewport();

  it("renders 1,000 debts with a bounded DOM", () => {
    wrap(<DebtList debts={Array.from({ length: 1000 }, (_, i) => summary(i))} />);
    const rows = screen.getAllByRole("row").slice(1);
    expect(rows.length).toBeGreaterThan(5);
    expect(rows.length).toBeLessThan(60);
    expect(screen.getByRole("table", { name: "1000 debts" })).toBeInTheDocument();
  });

  it("labels the table columns and retains one navigable row per loan", () => {
    mockDirectory.current = DIRECTORY;
    wrap(<DebtList debts={[summary(1, { liabilityAccountId: "loan" }), summary(2, { status: "archived" }), summary(3, { paidOffOn: "2021-01-01" })]} />);
    const table = screen.getByRole("table", { name: "3 debts" });
    expect(table).toHaveAttribute("aria-rowcount", "4");
    expect(within(table).getAllByRole("columnheader").map((cell) => cell.textContent)).toEqual(["Loan", "Terms", "Outstanding", "Next payment", "Principal paid", "Interest", "Ends / Paid off", "Accounts", "Status"]);
    const rows = within(table).getAllByRole("row").slice(1);
    expect(rows).toHaveLength(3);
    rows.forEach((row, index) => {
      expect(row).toHaveAttribute("aria-rowindex", String(index + 2));
      expect(within(row).getAllByRole("cell")).toHaveLength(9);
      expect(within(row).getAllByRole("link")).toHaveLength(1);
    });
    expect(rows[0]).toHaveTextContent("Home loan");
    expect(rows[0]).toHaveTextContent("Mortgage");
    expect(rows[0]).toHaveTextContent("5.00%");
    expect(rows[1]).toHaveTextContent("Archived");
    expect(rows[2]).toHaveTextContent("Paid off");
    mockDirectory.current = undefined;
  });

  it("shows a Blocked debt in words on its own row while the others stay usable", () => {
    wrap(<DebtList debts={[summary(1, { blocked: { code: "unsupported-config", message: "newer" } }), summary(2), summary(3, { status: "draft" })]} />);
    const [blocked, fine, draft] = screen.getAllByRole("row").slice(1);
    expect(blocked).toHaveTextContent("Blocked");
    expect(within(blocked).getByLabelText("Blocked: configured by a newer version of Actual Bench")).toBeInTheDocument();
    // Status is explicit on every row.
    expect(fine).not.toHaveTextContent("Blocked");
    expect(within(fine).getByRole("link")).toHaveAttribute("href", "/loans/d2");
    expect(draft).toHaveTextContent("Draft");
  });

  it("shows recorded history separately from the remaining forecast", async () => {
    mocked.getLoanSummary.mockResolvedValue({ ok: true, summary: { forecastFrom: "2020-01-01", paymentsMade: 2, totalPayments: 3, next: { date: "2999-04-01", amountMinor: 50_000 }, interestToDateMinor: 18_000, interestNext12MonthsMinor: 1_000, totalInterestMinor: 20_000, calculatedBalanceMinor: 20_000, payoffDate: "2999-04-01", regularRepaymentMinor: 50_000, dueSoonMinor: 0, dueSoonCount: 0 } });
    wrap(<DebtList debts={[summary(1, { openingDate: "2020-01-01", liabilityAccountId: null })]} />);
    const row = screen.getAllByRole("row")[1];
    await waitFor(() => expect(row).toHaveTextContent("2 due so far · 1 left"));
    const cells = within(row).getAllByRole("cell");
    expect(cells[3]).toHaveTextContent("500.00");
    expect(cells[3]).not.toHaveTextContent(/left|so far|payments/);
    expect(cells[4]).toHaveTextContent("2 due so far · 1 left");
    expect(row).toHaveTextContent("200.00");
    expect(row).toHaveTextContent("(calculated)");
    expect(row).toHaveTextContent("180.00 to date");
    expect(row).toHaveTextContent("Forecast from");
    expect(within(row).getByRole("progressbar", { name: "Principal paid for Loan 1" })).toBeInTheDocument();
  });

  it("keeps unavailable outstanding totals explicit while reporting a known upcoming schedule", async () => {
    mocked.getLoanSummary.mockResolvedValue({ ok: true, summary: { forecastFrom: "2020-01-01", paymentsMade: 0, totalPayments: 2, next: null, interestToDateMinor: 18_000, interestNext12MonthsMinor: 12_000, totalInterestMinor: 20_000, calculatedBalanceMinor: 60_000, payoffDate: null, regularRepaymentMinor: 50_000, dueSoonMinor: 50_000, dueSoonCount: 1 } });
    wrap(<LoansSummary debts={[summary(1, { openingDate: "2020-01-01", liabilityAccountId: null }), summary(2, { openingDate: "2020-01-01", liabilityAccountId: null }), summary(3, { paidOffOn: "2021-01-01" })]} />);
    const totals = screen.getByLabelText("Loans overview");
    await waitFor(() => expect(totals).toHaveTextContent("Upcoming Repayments1,000.002 repayments in the next 30 days"));
    expect(totals).toHaveTextContent("Outstanding BalanceUnavailable");
    expect(totals.querySelectorAll("dt")).toHaveLength(5);
    expect(within(totals).getByText("Principal Repaid").nextElementSibling).toHaveTextContent("800.00");
    expect(within(totals).getByText("Interest to Date").nextElementSibling).toHaveTextContent("360.00");
    expect(within(totals).getByText("Interest Next 12 Months").nextElementSibling).toHaveTextContent("240.00");
    expect(totals).toHaveTextContent("Recorded payments for tracked loans when they can be read, otherwise calculated from schedules");
  });

  it("shows one owed figure and one due figure even when loans carry different currency codes", async () => {
    mocked.getLoanSummary.mockResolvedValue({ ok: true, summary: { forecastFrom: "2020-01-01", paymentsMade: 0, totalPayments: 2, next: null, interestToDateMinor: 0, interestNext12MonthsMinor: 0, totalInterestMinor: 0, calculatedBalanceMinor: 60_000, payoffDate: null, regularRepaymentMinor: 50_000, dueSoonMinor: 50_000, dueSoonCount: 1 } });
    wrap(<LoansSummary debts={[summary(1, { currency: "USD", openingDate: "2020-01-01", liabilityAccountId: null }), summary(2, { openingDate: "2020-01-01", liabilityAccountId: null }), summary(3, { openingDate: "2020-01-01", liabilityAccountId: null })]} />);
    const totals = screen.getByLabelText("Loans overview");
    await waitFor(() => expect(totals).toHaveTextContent("Upcoming Repayments1,500.003 repayments in the next 30 days"));
    expect(totals.querySelectorAll("dt")).toHaveLength(5);
    expect(totals).not.toHaveTextContent(/USD|AUD/);
  });

  it("rescales schedules saved with other minor digits in portfolio totals", async () => {
    mocked.getLoanSummary.mockResolvedValue({ ok: true, summary: { forecastFrom: "2020-01-01", paymentsMade: 0, totalPayments: 2, next: null, interestToDateMinor: 0, interestNext12MonthsMinor: 0, totalInterestMinor: 0, calculatedBalanceMinor: 60_000, payoffDate: null, regularRepaymentMinor: 50_000, dueSoonMinor: 50_000, dueSoonCount: 1 } });
    wrap(<LoansSummary debts={[summary(1, { openingDate: "2020-01-01", liabilityAccountId: null }), summary(2, { currencyMinorDigits: 0, openingDate: "2020-01-01", liabilityAccountId: null })]} />);
    // 500.00 at two digits plus 50,000 whole units scaled to two digits.
    await waitFor(() => expect(screen.getByLabelText("Loans overview")).toHaveTextContent("Upcoming Repayments50,500.00"));
  });

  it("rescales opening principal and scheduled balances before totaling principal repaid", async () => {
    mocked.getLoanSummary.mockImplementation(async (id) => ({
      ok: true,
      summary: {
        forecastFrom: "2020-01-01",
        paymentsMade: 0,
        totalPayments: 2,
        next: null,
        interestToDateMinor: 0,
        interestNext12MonthsMinor: 0,
        totalInterestMinor: 0,
        calculatedBalanceMinor: id === "d1" ? 50_000 : 5_000,
        payoffDate: null,
        regularRepaymentMinor: 50_000,
        dueSoonMinor: 0,
        dueSoonCount: 0,
      },
    }));
    wrap(<LoansSummary debts={[
      summary(1, { openingPrincipalMinor: 100_000, openingDate: "2020-01-01", liabilityAccountId: null }),
      summary(2, { currency: "USD", currencyMinorDigits: 0, openingPrincipalMinor: 10_000, openingDate: "2020-01-01", liabilityAccountId: null }),
    ]} />);
    const totals = screen.getByLabelText("Loans overview");

    await waitFor(() => expect(within(totals).getByText("Principal Repaid").nextElementSibling).toHaveTextContent("5,500.00"));
  });

  it("says what each loan needs, in words, next to its status", () => {
    wrap(<DebtList debts={[summary(1), summary(2)]} attention={{ d1: "2 writes to Actual not finished: check Actual" }} />);
    const [first, second] = screen.getAllByRole("row").slice(1);
    expect(first).toHaveTextContent("2 writes to Actual not finished");
    expect(second).not.toHaveTextContent("not finished");
  });
});

describe("the simulator workspace", () => {
  it("each extra payment shows what it saves, in date order, adding up to the Events total", async () => {
    const extra = (key: string, date: string, amountMinor: number) => ({ key, kind: "extra-repayment" as const, effectiveFrom: date, recurrence: null, amountMinor, feeTreatment: null, offsetAccountId: null, note: null });
    wrap(<Harness initial={shortLoan({ assumptions: [extra("b", "2025-06-01", 300_000), extra("a", "2024-06-01", 300_000)] })} />);
    const table = await screen.findByRole("table", { name: "Events" }, WAIT);
    const header = within(table).getAllByRole("columnheader").map((c) => c.textContent);
    const at = header.indexOf("Saves");
    expect(at).toBeGreaterThan(0);
    const cells = () => within(table).getAllByRole("row").slice(1).map((r) => within(r).getAllByRole("cell")[at].textContent ?? "");
    await waitFor(() => expect(cells().every((c) => /^[\d,]+\.\d\d/.test(c))).toBe(true), WAIT);
    const amount = (text: string) => Number(text.match(/[\d,]+\.\d\d/)![0].replace(/,/g, ""));
    const total = amount(within(screen.getByTestId("events-impact")).getByText(/^[\d,]+\.\d\d$/).textContent!);
    const [first, second] = cells().map(amount);
    expect(first).toBeGreaterThan(second);
    expect(Math.round((first + second) * 100)).toBe(Math.round(total * 100));
  });

  it("greys out the unavailable day count without its reason, and its (i) opens the guide on Calculation method", async () => {
    wrap(<Harness initial={shortLoan()} />);
    fireEvent.click(screen.getByRole("combobox", { name: "Day count method" }));
    const unavailable = await screen.findByRole("option", { name: "Monthly 30/360 with actual-day allocation" });
    expect(unavailable).toHaveAttribute("aria-disabled", "true");
    fireEvent.keyDown(unavailable, { key: "Escape" });
    fireEvent.click(screen.getByRole("button", { name: "About the day count method in the guide" }));
    expect(await screen.findByRole("button", { name: "Calculation method", current: "page" })).toBeInTheDocument();
  });

  it("sets the day count beside the interest rate, and a different day count changes the interest", async () => {
    wrap(<Harness initial={shortLoan()} />);
    const interest = () => screen.getByText("Total interest").nextSibling?.textContent ?? "";
    await waitFor(() => expect(interest()).not.toBe("–"), WAIT);
    const before = interest();
    const dayCount = screen.getByRole("combobox", { name: "Day count method" });
    expect(dayCount).toHaveTextContent("Actual/365 Fixed");
    fireEvent.click(dayCount);
    const option = await screen.findByRole("option", { name: "Actual/360" });
    fireEvent.pointerDown(option, { pointerType: "mouse" });
    fireEvent.pointerUp(option, { pointerType: "mouse" });
    fireEvent.mouseUp(option, { button: 0 });
    fireEvent.click(option);
    await waitFor(() => expect(interest()).not.toBe(before), WAIT);
    expect(screen.getByRole("button", { name: "Open calculation method settings" })).not.toHaveTextContent("Actual/360");
  });

  it("the chart opens monthly for a loan of up to 10 years and yearly for a longer one", async () => {
    const { unmount } = wrap(<Harness initial={shortLoan()} />);
    const detail = await screen.findByRole("radiogroup", { name: "Chart detail" }, WAIT);
    expect(within(detail).getByRole("radio", { name: "Monthly" })).toHaveAttribute("aria-checked", "true");
    unmount();
    wrap(<Harness initial={shortLoan({ termMonths: 300 })} />);
    expect(within(await screen.findByRole("radiogroup", { name: "Chart detail" }, WAIT)).getByRole("radio", { name: "Yearly" })).toHaveAttribute("aria-checked", "true");
  });

  withViewport();
  beforeEach(() => jest.clearAllMocks());

  it("opens with the sample loan and shows the four headline figures, chart and schedule without reading Actual", async () => {
    wrap(<Harness initial={newSimulation({ currency: "AUD", today: "2024-01-01" })} />);
    expect(screen.getByLabelText("Start date")).toBeInTheDocument();
    expect(screen.getByLabelText("Frequency")).toBeInTheDocument();
    expect(screen.getByLabelText("Loan amount")).toHaveValue("500,000");
    expect(screen.getByLabelText("Years")).toHaveValue("20");
    expect(screen.getByLabelText("Interest rate")).toHaveValue("5.4");

    const results = screen.getByTestId("results-region");
    await waitFor(() => expect(within(results).getByText("Total interest").nextSibling).not.toHaveTextContent("–"), WAIT);
    for (const tile of ["Monthly repayment", "Total repayments", "Total interest", "Payoff date"]) expect(within(results).getByText(tile)).toBeInTheDocument();
    const repaymentLabel = within(results).getByText("Monthly repayment");
    expect(repaymentLabel).not.toHaveClass("uppercase");
    expect(repaymentLabel.nextSibling).toHaveClass("text-2xl", "tabular-nums");
    expect(repaymentLabel.nextElementSibling?.querySelector(".text-base")).toHaveTextContent(/^\.\d{2}$/);
    for (const label of ["Total repayments", "Total interest"]) {
      expect(within(results).getByText(label).nextElementSibling?.querySelector(".text-base")).toHaveTextContent(/^\.\d{2}$/);
    }
    expect(within(results).getByText("Payoff date").nextSibling).toHaveTextContent(/^\d{2} [A-Z][a-z]{2} \d{4}$/);
    expect(screen.getByTestId("chart")).toBeInTheDocument();
    expect(within(screen.getByTestId("schedule-region")).getByRole("table", { name: /Schedule/ })).toBeInTheDocument();
    expect(screen.queryByTestId("events-impact")).toBeNull();

    // Nothing Actual-specific is asked for, and nothing was saved or read.
    for (const word of [/Loan account/, /Repayments come from/, /category/i, /lender/i, /strategy/i, /drift/i, /^Name$/]) expect(screen.queryByLabelText(word)).toBeNull();
    expect(mocked.createDebt).not.toHaveBeenCalled();
    expect(mocked.updateDebt).not.toHaveBeenCalled();
  });

  it("keeps events and the schedule beneath the chart in the right results column", async () => {
    wrap(<Harness initial={shortLoan()} />);
    const rail = screen.getByTestId("control-rail");
    expect(rail.className).toContain("lg:w-[396px]");
    expect(rail.className).not.toContain("rounded");
    // No divider between inputs and results (rev 4): the inputs are a tinted column of white cards.
    expect(rail.className).not.toContain("lg:border-r");
    expect(rail.className).toContain("bg-muted/40");
    expect(rail).toHaveAttribute("aria-label", "Loan inputs");
    const results = screen.getByTestId("results-region");
    expect(results.className).toContain("flex-1");
    // Rail and results share a row; the lower modelling surfaces stay in results, never under the rail.
    expect(rail.parentElement).toBe(results.parentElement);
    const schedule = await screen.findByTestId("schedule-region", undefined, WAIT);
    expect(results).toContainElement(schedule);
    expect(rail).not.toContainElement(schedule);
    expect(results).toContainElement(screen.getByRole("region", { name: "Events" }));
    expect(screen.getByTestId("not-advice")).toHaveTextContent(NOT_ADVICE);
    // No tab switching between inputs and results.
    expect(screen.queryByRole("tablist")).toBeNull();
  });

  it("shows rate periods with transaction events and opens the shared rate editor from both surfaces", async () => {
    const states: SimulationState[] = [];
    const base = shortLoan();
    const initial = {
      ...base,
      rates: [...base.rates, { ...base.rates[0], key: "r2", accrualEffectiveFrom: "2024-03-01", annualRateDecimal: "0.07" }],
      assumptions: [{ key: "extra", kind: "extra-repayment" as const, effectiveFrom: "2024-04-01", recurrence: null, amountMinor: 50_000, feeTreatment: null, offsetAccountId: null, note: "Bonus" }],
    };
    wrap(<Harness initial={initial} onState={(state) => states.push(state)} />);

    const events = await screen.findByRole("region", { name: "Events" }, WAIT);
    expect(within(events).queryByRole("button", { name: "Set absolute offset balance" })).toBeNull();
    const heading = within(events).getByRole("heading", { name: "Events" });
    const description = within(events).getByText("Additional payments, deposits, withdrawals, fees, rates, loan, and offset changes.");
    expect(heading.parentElement).toContainElement(description);
    // Every kind of event has its own button; no More menu (owner decision 2026-10-28).
    for (const action of ["Extra payment", "Redraw / Withdraw", "Rate change", "Fee", "Repayment change"]) expect(within(events).getByRole("button", { name: action })).toBeInTheDocument();
    expect(within(events).queryByRole("button", { name: "More" })).toBeNull();
    expect(within(events).getByRole("button", { name: "Add event" })).toHaveClass("md:hidden");
    expect(within(events).getByRole("button", { name: "Extra payment" }).parentElement).toHaveClass("hidden", "md:flex");
    const table = await within(events).findByRole("table", { name: "Events" }, WAIT);
    const rows = within(table).getAllByRole("row");
    expect(rows[1]).toHaveTextContent(/01 Mar 2024\s*Rate change\s*6% → 7%/);
    expect(rows[2]).toHaveTextContent(/01 Apr 2024\s*Extra payment\s*500\.00/);
    expect(within(events).queryByText(/Contractual rate changes remain included/)).toBeNull();
    fireEvent.click(within(events).getByRole("button", { name: "About Event impact comparison" }));
    expect(await screen.findByRole("dialog", { name: "Event impact comparison" })).toHaveTextContent(/Contractual rate changes remain in both/);
    fireEvent.keyDown(screen.getByRole("dialog", { name: "Event impact comparison" }), { key: "Escape" });

    const interest = screen.getByRole("group", { name: "Interest Rate" });
    fireEvent.click(within(interest).getByRole("button", { name: /Rate changes/ }));
    const rateList = await screen.findByRole("dialog", { name: "Rate changes" });
    expect(rateList).toHaveTextContent(/2024-03-01\s*7% p\.a\./);
    fireEvent.click(screen.getByRole("button", { name: "Done" }));

    fireEvent.click(within(events).getByRole("button", { name: "Rate change" }));
    expect(await screen.findByRole("dialog", { name: "Rate change" })).toBeInTheDocument();
    expect(screen.getByLabelText("New rate (per year)")).toHaveValue("6");
    fireEvent.keyDown(screen.getByRole("dialog", { name: "Rate change" }), { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Rate change" })).toBeNull());

    fireEvent.click(within(events).getByRole("button", { name: "Edit rate change on 2024-03-01" }));
    expect(await screen.findByLabelText("New rate (per year)")).toHaveValue("7");
    fireEvent.keyDown(screen.getByRole("dialog", { name: "Rate change" }), { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Rate change" })).toBeNull());
    fireEvent.click(within(events).getByRole("button", { name: "Remove rate change on 2024-03-01" }));
    await waitFor(() => expect(states.at(-1)?.rates).toHaveLength(1), WAIT);
  }, 15_000);

  it("routes unified payment and withdrawal actions to the active offset account and restores them after re-enabling it", async () => {
    const states: SimulationState[] = [];
    const offset = offsetOf(100_000);
    wrap(<Harness initial={shortLoan(offset)} onState={(state) => states.push(state)} />);

    const events = await screen.findByRole("region", { name: "Events" }, WAIT);
    expect(within(events).queryByRole("button", { name: "Set absolute offset balance" })).toBeNull();
    fireEvent.click(within(events).getByRole("button", { name: "Extra payment" }));
    let dialog = await screen.findByRole("dialog", { name: "Extra payment" });
    const destination = within(dialog).getByRole("combobox", { name: "Destination" });
    fireEvent.click(destination);
    const offsetDestination = screen.getByRole("option", { name: "Offset account" });
    fireEvent.pointerDown(offsetDestination, { pointerType: "mouse" });
    fireEvent.pointerUp(offsetDestination, { pointerType: "mouse" });
    fireEvent.mouseUp(offsetDestination, { button: 0 });
    fireEvent.click(offsetDestination);
    const depositAmount = await within(dialog).findByLabelText("Deposit amount", undefined, WAIT);
    fireEvent.change(depositAmount, { target: { value: "50" } });
    fireEvent.change(within(dialog).getByLabelText("Date"), { target: { value: "2024-02-10" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Save event" }));
    await waitFor(() => expect(states.at(-1)?.assumptions.at(-1)).toMatchObject({
      kind: "offset-deposit",
      amountMinor: 5_000,
      offsetAccountId: offset.offsets[0].placeholderAccountId,
    }), WAIT);

    fireEvent.click(within(events).getByRole("button", { name: "Redraw / Withdraw" }));
    dialog = await screen.findByRole("dialog", { name: "Redraw / withdrawal" });
    const source = within(dialog).getByRole("combobox", { name: "Source" });
    fireEvent.click(source);
    const offsetSource = screen.getByRole("option", { name: "Offset account" });
    fireEvent.pointerDown(offsetSource, { pointerType: "mouse" });
    fireEvent.pointerUp(offsetSource, { pointerType: "mouse" });
    fireEvent.mouseUp(offsetSource, { button: 0 });
    fireEvent.click(offsetSource);
    const withdrawalAmount = await within(dialog).findByLabelText("Withdrawal amount", undefined, WAIT);
    fireEvent.change(withdrawalAmount, { target: { value: "25" } });
    fireEvent.change(within(dialog).getByLabelText("Date"), { target: { value: "2024-03-10" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Save event" }));
    await waitFor(() => expect(states.at(-1)?.assumptions.at(-1)).toMatchObject({
      kind: "offset-withdrawal",
      amountMinor: 2_500,
      offsetAccountId: offset.offsets[0].placeholderAccountId,
    }), WAIT);

    const table = await within(events).findByRole("table", { name: "Events" }, WAIT);
    expect(within(table).getByText("Offset deposit")).toBeInTheDocument();
    expect(within(table).getByText("Offset withdrawal")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("switch", { name: /Offset account/ }));
    await waitFor(() => expect(states.at(-1)?.offsets).toEqual([]), WAIT);
    expect(states.at(-1)?.assumptions.some((assumption) => assumption.kind.startsWith("offset-"))).toBe(false);
    fireEvent.click(screen.getByRole("switch", { name: /Offset account/ }));
    await waitFor(() => expect(states.at(-1)?.assumptions.filter((assumption) => assumption.kind.startsWith("offset-")).map((assumption) => assumption.kind)).toEqual([
      "offset-balance",
      "offset-deposit",
      "offset-withdrawal",
    ]), WAIT);
  }, 20_000);

  it("announces one settled summary per recalculation, not every keystroke", async () => {
    wrap(<Harness initial={shortLoan()} />);
    const live = document.querySelector("[aria-live=polite]")!;
    await waitFor(() => expect(live.textContent).toMatch(/^repayment .* monthly; total repayments .*; total interest .*; paid off 01 Jan 2027\.$/), WAIT);
    const before = live.textContent;
    type("Loan amount", "31");
    type("Loan amount", "310");
    type("Loan amount", "3100");
    // While calculating nothing new is announced; the tiles themselves are not live.
    expect(live.textContent === before || live.textContent === "").toBe(true);
    expect(screen.getByText("Total interest").closest("[aria-live]")).toBeNull();
    await waitFor(() => expect(live.textContent).toMatch(/total interest/), WAIT);
    expect(live.textContent).not.toBe(before);
  });

  it("ties validation to inputs, formats amounts without cursor jumping, and has no rate slider", async () => {
    wrap(<Harness initial={shortLoan()} />);
    // A person focuses a field before typing; while focused it keeps what was typed.
    const amount = screen.getByLabelText("Loan amount");
    fireEvent.focus(amount);
    type("Loan amount", "12x");
    expect(amount).toHaveAttribute("aria-invalid", "true");
    const message = document.getElementById(amount.getAttribute("aria-describedby")!.split(" ").at(-1)!);
    expect(message).toHaveTextContent(/amount/i);
    fireEvent.focus(screen.getByLabelText("Years"));
    type("Years", "-1");
    expect(screen.getByLabelText("Years")).toHaveAccessibleDescription("Enter a whole number of at least 0");

    fireEvent.focus(amount);
    type("Loan amount", "20000.00");
    expect(amount).toHaveValue("20000.00");
    fireEvent.blur(amount);
    expect(amount).toHaveValue("20,000.00");
    expect(screen.queryByRole("slider")).toBeNull();
    expect(screen.getByLabelText("Interest rate")).toHaveValue("6");
  });

  it("the chart has a text alternative, keyboard-operable series and detail switches", async () => {
    wrap(<Harness initial={shortLoan()} />);
    await screen.findByTestId("chart", undefined, WAIT);
    expect(screen.getByText(/Loan balance from .* ending at/)).toHaveClass("sr-only");
    fireEvent.click(screen.getByRole("button", { name: "About Balance chart help" }));
    expect(await screen.findByRole("dialog", { name: "Balance chart help" })).toHaveTextContent(/Loan balance from .* ending at/);
    fireEvent.keyDown(screen.getByRole("dialog", { name: "Balance chart help" }), { key: "Escape" });
    const chip = screen.getByRole("button", { name: /Loan balance/ });
    expect(chip).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(chip);
    expect(chip).toHaveAttribute("aria-pressed", "false");
    expect(screen.getByTestId("chart").dataset.series).not.toContain("balance");
    const detail = screen.getByRole("radiogroup", { name: "Chart detail" });
    fireEvent.click(within(detail).getByRole("radio", { name: "Monthly" }));
    expect(within(detail).getByRole("radio", { name: "Monthly" })).toHaveAttribute("aria-checked", "true");
    expect(screen.getByRole("group", { name: /Loan balance chart/ })).toBeInTheDocument();
  });

  it("Events: the add buttons sit on the heading line, and an empty loan says it has no events yet", async () => {
    wrap(<Harness initial={shortLoan()} />);
    const heading = await screen.findByRole("heading", { name: "Events" }, WAIT);
    expect(heading.parentElement).toContainElement(screen.getByRole("group", { name: "Add an event" }));
    expect(await screen.findByText("No extra payments, redraws or rate changes yet.", undefined, WAIT)).toBeInTheDocument();
  });

  it("uses accessible switches, hides disabled feature controls, and exposes the calculation drawer", async () => {
    wrap(<Harness initial={shortLoan()} />);
    const permanent = ["Loan", "Interest Rate", "Repayments"].map((name) => screen.getByRole("group", { name }));
    for (const section of permanent) expect(section).toHaveClass("rounded-lg", "border");
    const optional = ["Interest-only periods", "Balloon payment", "Offset accounts", "Fees and other costs"].map((name) => screen.getByRole("group", { name }));
    // Switched off, each option is a light card row (not a full group) that stays visible.
    for (const section of optional) expect({ tag: section.tagName, light: section.classList.contains("bg-background") }).toEqual({ tag: "DIV", light: true });
    for (const name of ["Loan", "Interest Rate", "Repayments", "Interest-only periods", "Balloon payment", "Offset accounts", "Fees and other costs"]) {
      expect(screen.getByRole("button", { name: `About ${name} help` })).toBeInTheDocument();
    }
    const ordered = [...permanent, ...optional];
    for (let index = 1; index < ordered.length; index++) expect(ordered[index - 1].compareDocumentPosition(ordered[index]) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    for (const label of ["Interest-only periods", "Balloon payment", "Offset accounts", "Fees and other costs"]) {
      const control = screen.getByRole("switch", { name: new RegExp(label) });
      expect(control).toHaveAttribute("aria-checked", "false");
      expect(control).toHaveAttribute("tabindex", "0");
    }
    expect(screen.queryByRole("switch", { name: /Choose first repayment date/ })).toBeNull();
    expect(screen.getByLabelText("First repayment date (optional)")).toHaveValue("");
    expect(screen.queryByLabelText("Contract term")).toBeNull();
    fireEvent.click(screen.getByRole("switch", { name: /Interest-only periods/ }));
    const interestOnly = screen.getByRole("group", { name: "Interest-only periods" });
    expect(interestOnly).toHaveClass("rounded-lg", "border");
    expect(within(interestOnly).queryByLabelText("Interest-only for")).toBeNull();
    expect(within(interestOnly).getByRole("button", { name: "Edit periods" })).toBeInTheDocument();
    fireEvent.click(within(interestOnly).getByRole("button", { name: "Edit periods" }));
    expect(await screen.findByLabelText("At the end")).toBeInTheDocument();
    fireEvent.keyDown(screen.getByRole("dialog", { name: "Interest-only periods" }), { key: "Escape" });
    fireEvent.click(screen.getByRole("switch", { name: /Balloon payment/ }));
    expect(screen.getByRole("group", { name: "Balloon payment" })).toHaveClass("rounded-lg", "border");
    expect(screen.getByLabelText("Contract term")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "About Loan help" }));
    const help = await screen.findByRole("dialog", { name: "Loan help" });
    expect(help).toHaveTextContent(/Loan type.*Loan amount.*Years and months.*Start date/);
    fireEvent.keyDown(help, { key: "Escape" });

    expect(screen.queryByRole("button", { name: "Change" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "How this loan is calculated" }));
    const explanation = await screen.findByRole("dialog", { name: "How this loan is calculated" });
    expect(explanation).toHaveStyle({ width: "min(806px, 92vw)", maxWidth: "none" });
    fireEvent.keyDown(explanation, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "How this loan is calculated" })).toBeNull());

    const interestRate = screen.getByRole("group", { name: "Interest Rate" });
    fireEvent.click(within(interestRate).getByRole("button", { name: "Open calculation method settings" }));
    const drawer = await screen.findByRole("dialog", { name: "Calculation method" });
    expect(drawer).toHaveAttribute("data-side", "left");
    expect(drawer).toHaveStyle({ width: "min(615px, 92vw)", maxWidth: "none" });
    expect(drawer.className).toContain("overflow-x-hidden");
    const overlay = document.querySelector('[data-slot="sheet-overlay"]');
    expect(overlay).toHaveClass("bg-transparent", "supports-backdrop-filter:backdrop-blur-none");
    expect(within(drawer).queryByText(/Most loans never need these/i)).toBeNull();
    expect(within(drawer).queryByText(/not any particular lender/i)).toBeNull();
    expect(within(drawer).getByText("A preset describes a calculation shape.")).toBeInTheDocument();
    const interestSection = within(drawer).getByRole("group", { name: "Interest" });
    expect(within(interestSection).getByRole("button", { name: "More about interest calculation fields" })).toBeInTheDocument();
    expect(within(interestSection).getByLabelText("Rate quoted as")).toBeInTheDocument();
    expect(within(interestSection).getByLabelText("Transactions on the same day as interest")).toBeInTheDocument();
    const repaymentSection = within(drawer).getByRole("group", { name: "Repayment" });
    expect(within(repaymentSection).getByRole("button", { name: "More about repayment calculation fields" })).toBeInTheDocument();
    expect(within(repaymentSection).getByLabelText("Repayment amount")).toBeInTheDocument();
    expect(within(repaymentSection).getByLabelText("Final repayment (end of loan)")).toBeInTheDocument();
    expect(within(repaymentSection).queryByText("End of the loan")).toBeNull();
    const precisionSection = within(drawer).getByRole("group", { name: "Precision and rounding" });
    expect(within(precisionSection).getByRole("button", { name: "More about precision and rounding fields" })).toBeInTheDocument();
    expect(precisionSection).toHaveClass("lg:col-span-2", "border");
    expect(within(drawer).getByLabelText("Amount decimal places")).toBeInTheDocument();
    expect(within(drawer).queryByText(/Currency decimal places/i)).toBeNull();
  });

  it("preserves an existing first-repayment override and restores automatic date semantics when cleared", async () => {
    const states: SimulationState[] = [];
    wrap(<Harness initial={{ ...shortLoan(), firstPaymentDate: "2024-02-15" }} onState={(state) => states.push(state)} />);
    const field = screen.getByLabelText("First repayment date (optional)");
    expect(field).not.toHaveValue("");
    fireEvent.change(field, { target: { value: "" } });
    fireEvent.blur(field);
    await waitFor(() => expect(states.at(-1)?.firstPaymentDate).toBeNull(), WAIT);
    expect(screen.getByLabelText("First repayment date (optional)")).toHaveValue("");
  });

  it("summarizes recurring cash-paid and capitalized costs without conflating them", () => {
    wrap(<Harness initial={shortLoan({ components: [
      { key: "cash", economicKind: "insurance", amountRule: "fixed", fixedAmountMinor: 1_250, treatment: null },
      { key: "loan", economicKind: "fee", amountRule: "fixed", fixedAmountMinor: 500, treatment: "capitalized" },
    ] })} />);
    const fees = screen.getByRole("group", { name: "Fees and other costs" });
    expect(fees).toHaveClass("rounded-lg", "border");
    expect(fees).toHaveTextContent(/2 recurring costs/);
    expect(fees).toHaveTextContent(/12\.50 paid each repayment/);
    expect(fees).toHaveTextContent(/5\.00 added to the loan each repayment/);
    expect(within(fees).getByRole("button", { name: "Manage costs" })).toBeInTheDocument();
  });

  it("shows no currency markers and confirms before resetting changed inputs to the sample loan", async () => {
    wrap(<Harness initial={newSimulation({ currency: "AUD", today: "2026-10-01" })} />);
    await screen.findByTestId("schedule-region", undefined, WAIT);
    expect(document.body).not.toHaveTextContent(/\bAUD\b|\bAED\b|\bUSD\b|\$/);
    type("Loan amount", "12345");
    fireEvent.click(screen.getByRole("button", { name: "More schedule actions" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Reset loan" }));
    const confirm = await screen.findByRole("dialog", { name: "Reset this loan?" });
    expect(confirm).toHaveTextContent(/discards the current simulation inputs/i);
    fireEvent.click(within(confirm).getByRole("button", { name: "Reset loan" }));
    expect(screen.getByLabelText("Loan amount")).toHaveValue("500,000");
    expect(screen.getByLabelText("Years")).toHaveValue("20");
    expect(screen.getByLabelText("Interest rate")).toHaveValue("5.4");
  });
});

describe("O1: features that need day-by-day interest", () => {
  withViewport();

  it("an offset under the period-by-period method asks first; Cancel leaves the loan unchanged", async () => {
    const states: SimulationState[] = [];
    const initial = periodicShortLoan();
    wrap(<Harness initial={initial} onState={(s) => states.push(s)} />);
    fireEvent.click(screen.getByRole("switch", { name: /Offset account/ }));
    const dialog = await screen.findByRole("dialog", { name: "This feature needs day-by-day interest calculation" });
    expect(dialog).toHaveTextContent(/offset/i);
    await waitFor(() => expect(dialog.contains(document.activeElement)).toBe(true));
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(prompt()).toBeNull());
    expect(states).toEqual([]);
    expect(screen.getByRole("switch", { name: /Offset account/ })).not.toBeChecked();
    expect(screen.queryByLabelText("Offset starting balance")).toBeNull();
  });

  it("Escape also cancels the prompt", async () => {
    const states: SimulationState[] = [];
    wrap(<Harness initial={periodicShortLoan()} onState={(s) => states.push(s)} />);
    fireEvent.click(screen.getByRole("switch", { name: /Offset account/ }));
    const dialog = await screen.findByRole("dialog", { name: "This feature needs day-by-day interest calculation" });
    fireEvent.keyDown(dialog, { key: "Escape" });
    await waitFor(() => expect(prompt()).toBeNull());
    expect(states).toEqual([]);
  });

  it("accepting switches only the interest method, keeps every value, and recalculates", async () => {
    const states: SimulationState[] = [];
    const initial = periodicShortLoan();
    wrap(<Harness initial={initial} onState={(s) => states.push(s)} />);
    fireEvent.click(screen.getByRole("switch", { name: /Offset account/ }));
    fireEvent.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Switch to day-by-day" }));
    await waitFor(() => expect(states).toHaveLength(1));
    const [next] = states;
    expect(next.profile).toMatchObject({ accrual: "daily-simple", capitalization: "at-charge", presetId: null });
    expect(next.offsets).toHaveLength(1);
    expect({ ...next, profile: null, offsets: [], assumptions: [] }).toEqual({ ...initial, profile: null, offsets: [], assumptions: [] });
    expect(project(next).ok).toBe(true);
    expect(await screen.findByLabelText("Offset starting balance")).toBeInTheDocument();
    expect(screen.queryByText("Enter the starting balance of your offset account.")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "About Offset accounts help" }));
    expect(await screen.findByRole("dialog", { name: "Offset accounts help" })).toHaveTextContent(/opening simulated offset balance/);
    fireEvent.keyDown(screen.getByRole("dialog", { name: "Offset accounts help" }), { key: "Escape" });
    // The Calculation method summary follows the switch.
    expect(screen.getByText(/Daily interest · Level payment/)).toBeInTheDocument();
    expect(mocked.createDebt).not.toHaveBeenCalled();
    expect(mocked.updateDebt).not.toHaveBeenCalled();
  });

  it("enables simulated offset funding and labels the multiple-account source selector", async () => {
    const states: SimulationState[] = [];
    const offset = offsetOf(2_000_000);
    const initial = sim({ ...offset, profile: { ...sim().profile, ...DAILY_MONTHLY_CHARGE } });
    const firstRender = wrap(<Harness initial={initial} onState={(s) => states.push(s)} />);
    const funding = screen.getByRole("switch", { name: /Draw scheduled repayments from offset/ });
    expect(funding).not.toBeChecked();
    expect(screen.queryByText(/Simulation only.*does not create, move, or match transactions in Actual/)).toBeNull();
    expect(screen.getByLabelText("Offset start date")).toBeInTheDocument();
    expect(screen.queryByLabelText("Offset end date (optional)")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Advanced offset settings" }));
    expect(screen.getByLabelText("Offset start date")).toBeInTheDocument();
    expect(screen.getByLabelText("Offset end date (optional)")).toBeInTheDocument();
    fireEvent.click(funding);
    await waitFor(() => expect(states.at(-1)?.offsets[0].fundScheduledRepayments).toBe(true));
    const fundingStart = await screen.findByLabelText("Start drawing from (optional)");
    fireEvent.change(fundingStart, { target: { value: "2024-02-15" } });
    fireEvent.keyDown(fundingStart, { key: "Enter" });
    await waitFor(() => expect(states.at(-1)?.offsets[0].fundScheduledRepaymentsFrom).toBe("2024-02-15"));
    expect(screen.getByText(/First eligible funded repayment: 2024-03-01/)).toBeInTheDocument();
    firstRender.unmount();

    const second = { ...initial.offsets[0], key: "offset-2", placeholderAccountId: "offset-2", fundScheduledRepayments: false };
    wrap(<Harness initial={{ ...initial, offsets: [...initial.offsets, second] }} />);
    expect(screen.getByLabelText("Scheduled repayment funding account")).toBeInTheDocument();
  });

  it("an extra repayment on or between repayment dates never asks on a per-period loan", async () => {
    const states: SimulationState[] = [];
    wrap(<Harness initial={periodicShortLoan()} onState={(s) => states.push(s)} />);
    const addExtra = async (date: string) => {
      fireEvent.click(await screen.findByRole("button", { name: "Extra payment" }, WAIT));
      const dialog = await screen.findByRole("dialog", { name: "Extra payment" });
      fireEvent.change(within(dialog).getByLabelText("Amount"), { target: { value: "500" } });
      const field = within(dialog).getByLabelText("Date");
      fireEvent.change(field, { target: { value: date } });
      fireEvent.keyDown(field, { key: "Enter" });
      fireEvent.click(within(dialog).getByRole("button", { name: "Save event" }));
    };
    await addExtra("2024-06-01");
    await waitFor(() => expect(states).toHaveLength(1));
    expect(prompt()).toBeNull();
    const transactions = await screen.findByRole("table", { name: "Events" }, WAIT);
    expect(within(transactions).getByText("500.00")).toBeInTheDocument();
    await waitFor(() => expect(screen.getByTestId("events-impact")).not.toHaveTextContent(/calculating/i), WAIT);
    expect(within(screen.getByTestId("events-impact")).getByText("Interest saved")).toBeInTheDocument();
    expect(within(screen.getByTestId("events-impact")).getByText("83.57")).toBeInTheDocument();
    expect(within(screen.getByTestId("events-impact")).getByText("Payoff time unchanged")).toBeInTheDocument();
    expect(within(screen.getByTestId("events-impact")).getByText("No change")).toBeInTheDocument();
    expect(screen.queryByText(/Contractual rate changes remain included/)).toBeNull();
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Extra repayment" })).toBeNull());

    await addExtra("2024-06-15");
    await waitFor(() => expect(states).toHaveLength(2));
    expect(prompt()).toBeNull();
    expect(states.at(-1)?.profile.accrual).toBe("per-period");
  }, 15_000);

  it("a rate change part-way through a period asks; compatible features do not", async () => {
    const states: SimulationState[] = [];
    wrap(<Harness initial={periodicShortLoan()} onState={(s) => states.push(s)} />);
    fireEvent.click(screen.getByRole("switch", { name: /Fees and other costs/ }));
    fireEvent.keyDown(await screen.findByRole("dialog"), { key: "Escape" });
    fireEvent.click(screen.getByRole("switch", { name: /Interest-only period/ }));
    expect(prompt()).toBeNull();
    const accepted = states.length;
    expect(accepted).toBe(2);

    fireEvent.click(screen.getByRole("button", { name: /Rate changes/ }));
    const dialog = await screen.findByRole("dialog", { name: "Rate changes" });
    fireEvent.click(within(dialog).getByRole("button", { name: /Add a rate change/ }));
    const field = screen.getByLabelText("Starts accruing");
    fireEvent.change(field, { target: { value: "2024-03-15" } });
    fireEvent.keyDown(field, { key: "Enter" });
    type("New rate (per year)", "7");
    fireEvent.click(screen.getByRole("button", { name: "Save rate change" }));
    expect(await screen.findByRole("dialog", { name: "This feature needs day-by-day interest calculation" })).toHaveTextContent(/part-way through/);
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(prompt()).toBeNull());
    expect(states).toHaveLength(accepted);
  });
});

describe("several offset accounts in Terms & Schedule", () => {
  const dailyLoan = () => shortLoan({ profile: { ...shortLoan().profile, ...DAILY_MONTHLY_CHARGE } });
  const openingOf = (s: SimulationState, i: number) => s.assumptions.find((a) => a.kind === "offset-balance" && a.offsetAccountId === s.offsets[i].placeholderAccountId)?.amountMinor;

  it("adds offsets, edits each one on its own, lists them one per line and names the funding choices", async () => {
    const states: SimulationState[] = [];
    wrap(<Harness initial={dailyLoan()} onState={(s) => states.push(s)} />);
    fireEvent.click(screen.getByRole("switch", { name: /Offset accounts/ }));
    await waitFor(() => expect(states.at(-1)?.offsets).toHaveLength(1));
    // One offset: its fields are shown directly, as before.
    type("Offset starting balance", "100000");
    fireEvent.blur(screen.getByLabelText("Offset starting balance"));
    await waitFor(() => expect(openingOf(states.at(-1)!, 0)).toBe(10_000_000));

    fireEvent.click(screen.getByRole("button", { name: "Add offset account" }));
    await waitFor(() => expect(states.at(-1)?.offsets).toHaveLength(2));
    const list = screen.getByRole("list", { name: "Offset accounts" });
    expect(within(list).getAllByRole("listitem")).toHaveLength(2);
    expect(within(list).getByText("100,000.00 · 100%")).toBeInTheDocument();
    // The new one opens for editing; the first stays collapsed.
    expect(screen.getAllByLabelText("Offset starting balance")).toHaveLength(1);
    type("Offset starting balance", "50000");
    fireEvent.blur(screen.getByLabelText("Offset starting balance"));
    type("Offset share", "80");
    fireEvent.blur(screen.getByLabelText("Offset share"));
    await waitFor(() => expect(states.at(-1)?.offsets[1].percentageBps).toBe(8_000));
    const last = states.at(-1)!;
    expect([openingOf(last, 0), openingOf(last, 1)]).toEqual([10_000_000, 5_000_000]);
    expect(last.offsets[0].percentageBps).toBe(10_000);
    expect(screen.getByText(/2 offset accounts · 150,000\.00 simulated starting balance/)).toBeInTheDocument();
    const funding = screen.getByLabelText("Scheduled repayment funding account");
    expect(funding).toBeInTheDocument();
    expect(screen.queryByText("Not linked")).toBeNull();
  });

  it("shows the linked Actual account names and a Not linked tag that opens Link to Actual", () => {
    const first = offsetOf(1_000_000);
    const second = offsetOf(500_000);
    const initial = { ...dailyLoan(), offsets: [...first.offsets, ...second.offsets], assumptions: [...first.assumptions, ...second.assumptions] };
    const onLink = jest.fn();
    wrap(<Harness initial={initial} offsetAccounts={{ names: { [first.offsets[0].placeholderAccountId]: "Everyday savings" }, onLink }} />);
    const list = screen.getByRole("list", { name: "Offset accounts" });
    expect(within(list).getByText("Everyday savings")).toBeInTheDocument();
    expect(within(list).getByText("Offset account 2")).toBeInTheDocument();
    fireEvent.click(within(list).getByRole("button", { name: "Not linked" }));
    expect(onLink).toHaveBeenCalled();
  });

  it("shows a tracked offset's Actual balance instead of a starting balance it would ignore", () => {
    const tracked = offsetOf(0);
    const initial = { ...dailyLoan(), offsets: tracked.offsets.map((o) => ({ ...o, useActualBalance: true })), assumptions: tracked.assumptions };
    wrap(<Harness initial={initial} offsetAccounts={{ names: { [tracked.offsets[0].placeholderAccountId]: "Everyday savings" } }} />);
    expect(screen.queryByLabelText("Offset starting balance")).toBeNull();
    expect(screen.getByText("Balance from Actual")).toBeInTheDocument();
    // No history is given here, so the projection is blocked rather than run on a simulated balance.
    expect(screen.getByText(/Link the tracked offset accounts in Link to Actual/)).toBeInTheDocument();
  });

  it("removes one offset with its events after asking, and switching the section off and on restores them all", async () => {
    const states: SimulationState[] = [];
    const first = offsetOf(1_000_000);
    const second = offsetOf(500_000);
    const deposit = { key: "dep", kind: "offset-deposit" as const, effectiveFrom: "2024-03-01", recurrence: null, amountMinor: 10_000, feeTreatment: null, offsetAccountId: second.offsets[0].placeholderAccountId, note: null };
    const initial = { ...dailyLoan(), offsets: [...first.offsets, ...second.offsets], assumptions: [...first.assumptions, ...second.assumptions, deposit] };
    wrap(<Harness initial={initial} onState={(s) => states.push(s)} />);

    fireEvent.click(screen.getByRole("switch", { name: /Offset accounts/ }));
    await waitFor(() => expect(states.at(-1)?.offsets).toEqual([]));
    fireEvent.click(screen.getByRole("switch", { name: /Offset accounts/ }));
    await waitFor(() => expect(states.at(-1)?.offsets).toHaveLength(2));
    expect(states.at(-1)!.assumptions).toEqual(expect.arrayContaining([deposit]));

    fireEvent.click(screen.getByRole("button", { name: "Remove Offset account 2" }));
    const confirm = await screen.findByRole("dialog", { name: "Remove Offset account 2?" });
    fireEvent.click(within(confirm).getByRole("button", { name: "Remove offset" }));
    await waitFor(() => expect(states.at(-1)?.offsets.map((o) => o.key)).toEqual([first.offsets[0].key]));
    expect(states.at(-1)!.assumptions.filter((a) => a.offsetAccountId === second.offsets[0].placeholderAccountId)).toEqual([]);
    expect(openingOf(states.at(-1)!, 0)).toBe(1_000_000);
  });

  it("assigns a new offset event to the chosen account and names it in the events list", async () => {
    const states: SimulationState[] = [];
    const first = offsetOf(1_000_000);
    const second = offsetOf(500_000);
    const initial = { ...dailyLoan(), offsets: [...first.offsets, ...second.offsets], assumptions: [...first.assumptions, ...second.assumptions] };
    Element.prototype.scrollIntoView = jest.fn();
    wrap(<Harness initial={initial} onState={(s) => states.push(s)} offsetAccounts={{ names: { [second.offsets[0].placeholderAccountId]: "Bills account" } }} />);
    fireEvent.click(await screen.findByRole("button", { name: "Extra payment" }, WAIT));
    const dialog = await screen.findByRole("dialog", { name: "Extra payment" });
    fireEvent.click(within(dialog).getByRole("combobox", { name: "Destination" }));
    const toOffset = screen.getByRole("option", { name: "Offset account" });
    fireEvent.pointerDown(toOffset, { pointerType: "mouse" });
    fireEvent.pointerUp(toOffset, { pointerType: "mouse" });
    fireEvent.mouseUp(toOffset, { button: 0 });
    fireEvent.click(toOffset);
    fireEvent.change(await within(dialog).findByLabelText("Deposit amount", undefined, WAIT), { target: { value: "250" } });
    // The account picker names the linked offset by its Actual account.
    fireEvent.click(within(dialog).getAllByRole("button").find((b) => b.getAttribute("aria-label") === "Offset account")!);
    fireEvent.click(screen.getByRole("option", { name: "Bills account" }));
    fireEvent.click(within(dialog).getByRole("button", { name: "Save event" }));
    await waitFor(() => expect(states.at(-1)?.assumptions.some((a) => a.kind === "offset-deposit")).toBe(true));
    expect(states.at(-1)!.assumptions.find((a) => a.kind === "offset-deposit")?.offsetAccountId).toBe(second.offsets[0].placeholderAccountId);
    expect(await screen.findByText(/Bills account · Deposited into the offset account/, undefined, WAIT)).toBeInTheDocument();
  }, 15_000);
});

describe("contract terms and lender-stated repayment", () => {
  withViewport();

  it("uses the optional contractual repayment and preserves an ordinary-loan maturity", async () => {
    const states: SimulationState[] = [];
    wrap(<Harness initial={shortLoan()} onState={(s) => states.push(s)} />);
    expect(screen.getByLabelText("Contract maturity date (optional)")).toBeInTheDocument();
    expect(screen.getByLabelText("Contract repayment amount (optional)")).toBeInTheDocument();

    type("Contract maturity date (optional)", "2027-11-01");
    fireEvent.keyDown(screen.getByLabelText("Contract maturity date (optional)"), { key: "Enter" });
    type("Contract repayment amount (optional)", "8379.57");
    await waitFor(() => expect(states.at(-1)?.contractualPaymentMinor).toBe(837_957), WAIT);
    expect(states.at(-1)?.maturityDate).toBe("2027-11-01");
    expect(states.at(-1)?.profile.repaymentDerivation).toBe("contractual-fixed");
    expect(screen.getByText(/contract's fixed payment/)).toBeInTheDocument();

    type("Contract repayment amount (optional)", "");
    await waitFor(() => expect(states.at(-1)?.contractualPaymentMinor).toBeNull(), WAIT);
    expect(states.at(-1)?.profile.repaymentDerivation).toBe("annuity-at-payment-frequency");
  });
});

describe("the schedule (O2 rate column, O5 labels)", () => {
  withViewport();
  const eventsOf = (s: SimulationState) => {
    const p = project(s);
    if (!p.ok) throw new Error("blocked");
    return p.events;
  };
  const headers = () => screen.getAllByRole("columnheader").map((h) => h.textContent);

  it("says Principal when interest is part of each repayment, with no Rate column for one rate", () => {
    const s = shortLoan();
    render(<ScheduleTable events={eventsOf(s)} profile={s.profile} startDate={s.startDate} digits={2} />);
    expect(headers()).toEqual(["Payment #", "Period", "Payment", "Principal", "Interest", "Balance"]);
    expect(screen.getAllByRole("cell").some((cell) => cell.textContent === "1")).toBe(true);
    expect(screen.getByText("Yr 1, Mo 1 · Feb 2024")).toBeInTheDocument();
    expect(screen.queryByText(/Interest is charged separately/)).toBeNull();
  });

  it("uses an explicitly delayed first repayment as the schedule label reference", async () => {
    wrap(<Harness initial={shortLoan({ firstPaymentDate: "2024-04-01" })} />);
    expect(await screen.findByText("Yr 1, Mo 1 · Apr 2024", {}, WAIT)).toBeInTheDocument();
  });

  it("exports the full calculation from the schedule", async () => {
    const download = csv.downloadCsv as jest.MockedFunction<typeof csv.downloadCsv>;
    download.mockClear();
    wrap(<Harness initial={shortLoan()} />);
    const button = await screen.findByRole("button", { name: "Export CSV" }, WAIT);
    await waitFor(() => expect(button).toBeEnabled(), WAIT);
    fireEvent.click(button);
    expect(download).toHaveBeenCalledTimes(1);
    expect(download.mock.calls[0][2]).toEqual({ includeBom: true });
    const rows = download.mock.calls[0][1];
    expect(rows).toEqual(expect.arrayContaining([["Headline results"], ["Amortization schedule - all events"], ["Amortization schedule - monthly"], ["Amortization schedule - yearly"]]));
  });

  it("says Debt reduction, with help, when interest is charged separately; interest charges are their own events", () => {
    const s = shortLoan({ profile: { ...shortLoan().profile, ...DAILY_MONTHLY_CHARGE } });
    render(<ScheduleTable events={eventsOf(s)} profile={s.profile} startDate={s.startDate} digits={2} />);
    expect(headers()).toContain("Debt reduction");
    expect(headers()).not.toContain("Principal");
    expect(screen.queryByText(/Interest is charged separately, so repayments reduce the outstanding loan balance/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "About Amortization schedule help" }));
    expect(screen.getByRole("dialog", { name: "Amortization schedule help" })).toHaveTextContent(/Interest is charged separately, so repayments reduce the outstanding loan balance/);
    fireEvent.keyDown(screen.getByRole("dialog", { name: "Amortization schedule help" }), { key: "Escape" });
    fireEvent.click(screen.getByRole("radio", { name: "All events" }));
    expect(headers()).toContain("Debt reduction");
    expect(screen.getAllByText("Interest charged").length).toBeGreaterThan(0);
  });

  it("shows the engine's rate, and Multiple for a month with a mid-month change", () => {
    const base = shortLoan({ profile: { ...shortLoan().profile, ...DAILY_MONTHLY_CHARGE } });
    const s = { ...base, rates: [...base.rates, { ...base.rates[0], key: "r2", accrualEffectiveFrom: "2024-03-15", annualRateDecimal: "0.07" }] };
    render(<ScheduleTable events={eventsOf(s)} profile={s.profile} startDate={s.startDate} digits={2} />);
    expect(headers()).toContain("Rate");
    const rows = screen.getAllByRole("row").slice(1);
    const cellsOf = (period: RegExp) => within(rows.find((r) => within(r).queryByText(period))!).getAllByRole("cell").map((c) => c.textContent);
    const rateAt = headers().indexOf("Rate");
    expect(cellsOf(/Feb 2024/)[rateAt]).toBe("6%");
    expect(cellsOf(/Apr 2024/)[rateAt]).toBe("Multiple");
    expect(cellsOf(/Jun 2024/)[rateAt]).toBe("7%");
  });

  it("keeps wide dynamic schedules inside one opaque sticky-header scroll container in every view", () => {
    const offset = offsetOf(2_000_000);
    offset.offsets[0].fundScheduledRepayments = true;
    const base = shortLoan({
      ...offset,
      profile: { ...shortLoan().profile, ...DAILY_MONTHLY_CHARGE, finalPayment: "contractual-balloon" },
      contractTermMonths: 24,
      components: [{ key: "fee", economicKind: "fee", amountRule: "fixed", fixedAmountMinor: 1_000, treatment: "cash-paid" }],
      assumptions: [
        ...offset.assumptions,
        { key: "extra", kind: "extra-repayment", effectiveFrom: "2024-03-01", recurrence: null, amountMinor: 10_000, feeTreatment: null, offsetAccountId: null, note: null },
        { key: "draw", kind: "draw", effectiveFrom: "2024-04-01", recurrence: null, amountMinor: 5_000, feeTreatment: null, offsetAccountId: null, note: null },
      ],
      rates: [...shortLoan().rates, { ...shortLoan().rates[0], key: "r2", accrualEffectiveFrom: "2024-03-15", annualRateDecimal: "0.07" }],
    });
    render(<ScheduleTable events={eventsOf(base)} profile={base.profile} startDate={base.startDate} digits={2} />);

    const scroll = screen.getByTestId("schedule-scroll-container");
    expect(scroll).toHaveClass("overflow-auto");
    expect(scroll.parentElement).toHaveClass("overflow-hidden");
    const headerGroup = screen.getAllByRole("rowgroup")[0];
    expect(headerGroup).toHaveClass("sticky", "bg-muted");
    expect(headerGroup).not.toHaveClass("backdrop-blur", "bg-muted/80");
    const headerRow = within(headerGroup).getByRole("row");
    expect(Number.parseInt(headerRow.style.minWidth, 10)).toBeGreaterThan(720);
    expect(within(headerRow).getByRole("columnheader", { name: "Payment #" })).toHaveClass("text-left");

    for (const view of ["Yearly", "All events", "Monthly"]) {
      fireEvent.click(screen.getByRole("radio", { name: view }));
      expect(screen.getByRole("radio", { name: view })).toHaveAttribute("aria-checked", "true");
      expect(screen.getByRole("table", { name: new RegExp(view, "i") })).toBeInTheDocument();
    }
    fireEvent.click(screen.getByRole("radio", { name: "All events" }));
    const interestRow = screen.getAllByRole("row").find((row) => within(row).queryByText("Interest charged"));
    expect(interestRow).toBeDefined();
    expect(within(interestRow!).getAllByRole("cell")[0]).toHaveTextContent("");
  });
});

describe("the new-loan flow", () => {
  withViewport();
  beforeEach(() => {
    jest.clearAllMocks();
    sessionStorage.clear();
  });

  it("opens on Schedule in the workspace, keeps the unsaved simulation per connection and budget, and saves only from Settings", async () => {
    const view = wrap(<NewLoanView />);
    await screen.findByLabelText("Loan amount");
    const sections = screen.getByRole("navigation", { name: "Loan sections" });
    expect(within(sections).getAllByRole("button").map((b) => b.textContent)).toEqual(["Terms & Schedule", "Link to Actual", "Repayments", "Loan Ledger", "Linked Assets"]);
    expect(within(sections).getByRole("button", { name: "Terms & Schedule" })).toHaveAttribute("aria-current", "page");
    for (const name of ["Repayments", "Loan Ledger", "Linked Assets"]) expect(within(sections).getByRole("button", { name })).toBeDisabled();
    expect(screen.getByText("Not saved yet")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Loans" })).toBeInTheDocument();
    const how = screen.getByRole("button", { name: "How this loan is calculated" });
    const method = screen.getByRole("button", { name: "Open calculation method settings" });
    const reset = screen.getByRole("button", { name: "More loan actions" });
    expect(how.compareDocumentPosition(reset) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    for (const button of [how, reset]) expect(button.querySelector("svg")).not.toBeNull();
    expect(method).toBeInTheDocument();
    type("Loan amount", "30000");
    const discardedAmount = (screen.getByLabelText("Loan amount") as HTMLInputElement).value;
    type("Years", "3");
    type("Interest rate", "6");
    expect(sessionStorage.getItem("assets-debt:new-loan:c1:b1")).toBeNull();
    expect(Object.keys(sessionStorage)).toEqual([]);
    expect(mocked.createDebt).not.toHaveBeenCalled();

    const next = screen.getByRole("button", { name: "Next: Link to Actual" });
    expect(next.querySelector(".lucide-arrow-right")).not.toBeNull();
    await waitFor(() => expect(next).toBeEnabled(), WAIT);
    expect(screen.queryByText(/Paid so far/)).not.toBeInTheDocument();
    expect(screen.queryByText(/\b(?:yrs?|mos?) left/)).not.toBeInTheDocument();
    fireEvent.click(next);
    expect(await screen.findByRole("heading", { name: "Loan and its account" })).toBeInTheDocument();
    expect(screen.getByText(new RegExp(SAVE_BOUNDARY.replace(/[.]/g, "\\.")))).toBeInTheDocument();
    expect(SAVE_BOUNDARY).toBe("Saving this loan does not create or modify financial transactions in Actual.");
    expect(screen.getByText("Payment rules can be added once the loan is saved.")).toBeInTheDocument();
    // The loan settings are not complete yet, so the save keeps it as a draft to finish later.
    expect(screen.getByRole("button", { name: "Save as draft" })).toBeInTheDocument();
    expect(mocked.createDebt).not.toHaveBeenCalled();
    type("Name", "Discarded loan");
    fireEvent.click(within(sections).getByRole("button", { name: "Terms & Schedule" }));
    fireEvent.click(screen.getByRole("button", { name: "Loans" }));
    fireEvent.click(await screen.findByRole("button", { name: "Discard changes" }));
    view.unmount();
    wrap(<NewLoanView />);
    await screen.findByLabelText("Loan amount");
    expect(screen.queryByRole("heading", { name: "Discarded loan" })).not.toBeInTheDocument();
    expect(screen.getByLabelText("Loan amount")).not.toHaveValue(discardedAmount);
  });
});

describe("an existing loan", () => {
  withViewport();

  it("marks unsaved changes, compares with the saved loan, and never saves by viewing", async () => {
    const saved = shortLoan();
    wrap(<Harness initial={saved} saved={saved} />);
    await waitFor(() => expect(screen.getByText("Total interest").nextSibling).not.toHaveTextContent("–"), WAIT);
    type("Interest rate", "5");
    fireEvent.click(screen.getByRole("checkbox", { name: "Compare with saved" }));
    await waitFor(() => expect(screen.getByText(/less than saved/)).toBeInTheDocument(), WAIT);
    await waitFor(() => expect(screen.getByTestId("chart").dataset.series).toContain("comparison"));
    await act(async () => {});
    expect(mocked.updateDebt).not.toHaveBeenCalled();
    expect(mocked.createDebt).not.toHaveBeenCalled();
  });
});

describe("an existing loan page", () => {
  withViewport();
  const db = tempDebtDb();
  const loan = shortLoan();
  const input = statesToSaveInput(loan, { ...newTracking(loan), name: "Car loan", lenderPattern: "embedded-interest", liabilityAccountId: "acc-car", paymentAccountId: "acc-checking", loanPaymentCategoryId: "cat-loan" }, "budget-1", "bench-periodic");
  if (!input.ok) throw new Error(JSON.stringify(input.issues));
  const saved = createDebtConfiguration(db, input.input, fixtureDirectory());
  const detail = getDebtDetail(db, saved.debt.id)!;

  beforeEach(() => {
    jest.clearAllMocks();
    mockActiveBudgetSyncId = "budget-1";
    mockDirectory.current = fixtureDirectory();
    mocked.getDebt.mockResolvedValue(detail);
    mocked.updateDebt.mockImplementation(async () => ({ ...detail, debt: { ...detail.debt, currentRevision: 2 } }));
  });
  afterEach(() => { mockDirectory.current = undefined; mockActiveBudgetSyncId = "b1"; mockTracking.current = null; });

  const withView = async (view: string | null, run: () => Promise<void>) => {
    const nav = jest.requireMock("next/navigation") as { useSearchParams: () => URLSearchParams };
    const original = nav.useSearchParams;
    nav.useSearchParams = () => new URLSearchParams(view ? `view=${view}` : "");
    try {
      await run();
    } finally {
      nav.useSearchParams = original;
    }
  };

  it("a tracked loan keeps every event added: a passed one is shown but not projected, later ones have a switch", async () => {
    await withView("calculation", async () => {
      mockTracking.current = {
        tracked: true, debt: { trackingStartDueDate: "2024-02-01" }, bundle: { rules: [], entries: [], writes: [], openingStatement: null, anchors: [] }, reads: { transferPayeeByAccount: {} },
        result: { ok: true, installments: [], events: [], ledger: [], opening: { date: "2024-01-01", principalMinor: 3_000_000 }, anchor: { date: "2024-06-01", principalMinor: 2_950_000, scheduledPaymentMinor: 91_000 },
          before: { count: 0 }, openingAdjustment: null, figures: { owedInActualMinor: 2_950_000, nextPayment: { dueDate: "2024-07-01", no: 6, amountMinor: 91_000 }, counts: { unrecorded: 0, check: 0, missing: 0, recorded: 0, upcoming: 0 } } },
        today: "2024-06-15", loading: false, refreshing: false, error: null, refresh: async () => {}, reloadBundle: async () => {},
      };
      wrap(<LoanView id={detail.debt.id} />);
      await screen.findAllByRole("columnheader", { name: "Source" });
      expect(screen.queryByText(/^Next: installment/)).toBeNull();
      for (const [amount, date] of [["100", "03/01/2024"], ["200", "09/01/2024"], ["300", "10/01/2024"]]) {
        fireEvent.click(await screen.findByRole("button", { name: "Extra payment" }));
        const dialog = await screen.findByRole("dialog");
        fireEvent.change(within(dialog).getByLabelText("Amount"), { target: { value: amount } });
        fireEvent.blur(within(dialog).getByLabelText("Amount"));
        fireEvent.change(within(dialog).getByLabelText("Date"), { target: { value: date } });
        fireEvent.blur(within(dialog).getByLabelText("Date"));
        fireEvent.click(within(dialog).getByRole("button", { name: "Save event" }));
        await act(async () => {});
      }
      const rows = within(screen.getByRole("table", { name: "Events" })).getAllByRole("row").slice(1);
      expect(rows.map((r) => within(r).getAllByRole("cell")[1].textContent)).toEqual(["01 Mar 2024", "01 Sep 2024", "01 Oct 2024"]);
      expect(rows[0]).toHaveTextContent("Passed, not in the projection");
      expect(within(rows[0]).queryByRole("switch")).toBeNull();
      for (const row of rows.slice(1)) expect(within(row).getByRole("switch")).toBeChecked();
      mockTracking.current = null;
    });
  });

  it("Calculation: loads the saved loan, marks edits unsaved, discards them, and saves only on Save changes", async () => {
    await withView("calculation", async () => {
      wrap(<LoanView id={detail.debt.id} />);
      expect(await screen.findByText(/^Revision \d+$/)).toBeInTheDocument();
      expect(screen.getByRole("button", { name: "Save changes" })).toBeDisabled();
      await waitFor(() => expect(screen.getByText("Payoff date").nextSibling).toHaveTextContent("01 Jan 2027"), WAIT);

      type("Interest rate", "5");
      expect(screen.getByText("Unsaved changes")).toBeInTheDocument();
      fireEvent.click(screen.getByRole("button", { name: "Discard changes" }));
      expect(await screen.findByText(/^Revision \d+$/)).toBeInTheDocument();
      expect(screen.getByLabelText("Interest rate")).toHaveValue("6");
      expect(mocked.updateDebt).not.toHaveBeenCalled();

      type("Interest rate", "5");
      fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
      await waitFor(() => expect(mocked.updateDebt).toHaveBeenCalledTimes(1));
      const [id, body, dir] = mocked.updateDebt.mock.calls[0];
      expect(id).toBe(detail.debt.id);
      expect(body.rates).toEqual([expect.objectContaining({ annualRateDecimal: "0.05" })]);
      expect(dir).toBe(mockDirectory.current);
      expect(mocked.createDebt).not.toHaveBeenCalled();
    });
  });

  it("preserves unsaved edits when the saved loan changes and allows explicit reload", async () => {
    await withView("calculation", async () => {
      const { client } = wrap(<LoanView id={detail.debt.id} />);
      await screen.findByText(/^Revision \d+$/);
      type("Interest rate", "5");
      await act(async () => {
        client.setQueryData(["assets-debt", "debt", detail.debt.id], { ...detail, debt: { ...detail.debt, name: "Updated elsewhere", currentRevision: detail.debt.currentRevision + 1 } });
      });
      expect(await screen.findByText(/The saved loan changed\. Your edits are preserved/)).toBeInTheDocument();
      expect(screen.getByLabelText("Interest rate")).toHaveValue("5");
      expect(mocked.updateDebt).not.toHaveBeenCalled();
      fireEvent.click(screen.getByRole("button", { name: "Discard edits and reload" }));
      await waitFor(() => expect(screen.getByLabelText("Interest rate")).toHaveValue("6"));
      expect(screen.queryByText(/The saved loan changed\. Your edits are preserved/)).toBeNull();
    });
  });

  it("shows save progress for an existing loan without losing the editor", async () => {
    await withView("calculation", async () => {
      let finish!: (next: typeof detail) => void;
      mocked.updateDebt.mockImplementation(() => new Promise((resolve) => { finish = resolve; }));
      wrap(<LoanView id={detail.debt.id} />);
      await screen.findByText(/^Revision \d+$/);
      type("Interest rate", "5");
      fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
      expect(await screen.findByRole("button", { name: "Saving loan revision…" })).toBeDisabled();
      await act(async () => { finish(detail); });
      await screen.findByRole("button", { name: "Save changes" });
    });
  });

  it("a tracked loan cannot be reset, and its chip shows the revision", async () => {
    await withView("calculation", async () => {
      mockTracking.current = {
        tracked: true, debt: { trackingStartDueDate: "2024-02-01" }, bundle: { rules: [], entries: [], writes: [], openingStatement: null, anchors: [] }, reads: { transferPayeeByAccount: {} },
        result: { ok: true, installments: [], events: [], ledger: [], opening: { date: "2024-01-01", principalMinor: 3_000_000 }, anchor: { date: "2024-06-01", principalMinor: 2_950_000, scheduledPaymentMinor: 91_000 },
          before: { count: 0 }, openingAdjustment: null, figures: { owedInActualMinor: 2_950_000, nextPayment: { dueDate: "2024-07-01", no: 6, amountMinor: 91_000 }, counts: { unrecorded: 0, check: 0, missing: 0, recorded: 0, upcoming: 0 } } },
        today: "2024-06-15", loading: false, refreshing: false, error: null, refresh: async () => {}, reloadBundle: async () => {},
      };
      wrap(<LoanView id={detail.debt.id} />);
      await screen.findAllByRole("columnheader", { name: "Source" });
      expect(screen.getByText(/^Revision \d+$/)).toBeInTheDocument();
      expect(screen.queryByText(/Tracked from installment/)).toBeNull();
      fireEvent.click(screen.getByRole("button", { name: "More loan actions" }));
      expect(await screen.findByRole("menuitem", { name: "Archive loan" })).toBeInTheDocument();
      expect(screen.queryByRole("menuitem", { name: "Reset loan" })).toBeNull();
      mockTracking.current = null;
    });
  });

  it("Terms & Schedule shows comparison only after edits and puts export in the top bar", async () => {
    await withView("schedule", async () => {
      wrap(<LoanView id={detail.debt.id} />);
      expect(await screen.findByRole("button", { name: "Open calculation method settings" })).toBeInTheDocument();
      expect(screen.getByRole("button", { name: "How this loan is calculated" })).toBeInTheDocument();
      expect(screen.queryByText("Compare with saved")).not.toBeInTheDocument();
      expect((await screen.findByRole("button", { name: "Export CSV" }, WAIT)).closest("header")).not.toBeNull();
      type("Interest rate", "5");
      expect(screen.getByText("Compare with saved")).toBeInTheDocument();
      fireEvent.click(screen.getByRole("checkbox", { name: "Compare with saved" }));
      fireEvent.click(screen.getByRole("button", { name: "Discard changes" }));
      expect(screen.queryByText("Compare with saved")).not.toBeInTheDocument();
      expect(screen.queryByRole("button", { name: "More schedule actions" })).toBeNull();
      fireEvent.click(screen.getByRole("button", { name: "More loan actions" }));
      expect(await screen.findByRole("menuitem", { name: "Reset loan" })).toBeInTheDocument();
    });
  });

  it("the workspace has the five tabs in order; old links open the tab that now holds their content", async () => {
    await withView("matching", async () => {
      wrap(<LoanView id={detail.debt.id} />);
      const sections = await screen.findByRole("navigation", { name: "Loan sections" });
      expect(within(sections).getAllByRole("button").map((b) => b.textContent)).toEqual(["Terms & Schedule", "Link to Actual", "Repayments", "Loan Ledger", "Linked Assets"]);
      expect(within(sections).getByRole("button", { name: "Link to Actual" })).toHaveAttribute("aria-current", "page");
      expect(await screen.findByRole("heading", { name: "Loan and its account" })).toBeInTheDocument();
      expect(screen.queryByRole("navigation", { name: "Assets & Debt sections" })).toBeNull();
    });
  });

});
