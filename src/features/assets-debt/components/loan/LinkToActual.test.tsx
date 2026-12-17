import { useState } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { SyncSourceTransaction } from "@/lib/actual/transport";
import type { AccountDirectory } from "@/lib/assets-debt/actual/ledgerPort";
import { addOffset, newTracking, type SimulationState, type TrackingState } from "../../lib/simulatorModel";
import { offsetOf, sim } from "../../lib/simulatorTestKit";
import { LinkToActual, resolveTrackingStart, scanLoanAccount } from "./LinkToActual";

const mockRows: { current: SyncSourceTransaction[] } = { current: [] };
jest.mock("@/store/connection", () => ({
  useConnectionStore: (select: (s: unknown) => unknown) => select({}),
  selectActiveInstance: () => ({ id: "c1", budgetSyncId: "b1" }),
}));
jest.mock("@/lib/actual", () => ({
  getTransport: () => ({
    listTransactionsForSync: async () => mockRows.current,
    getAccountBalances: async () => new Map([["chk", 1250.5], ["sav", 40000]]),
    getAccounts: async () => [], getCategoryGroups: async () => ({ groups: [], categories: [] }), getPayees: async () => [], getTags: async () => [],
  }),
}));

const DIRECTORY: AccountDirectory = {
  budgetSyncId: "b1",
  accounts: [
    { id: "chk", name: "Everyday", offBudget: false, closed: false },
    { id: "loan", name: "Home loan", offBudget: true, closed: false },
    { id: "sav", name: "Savings", offBudget: false, closed: false },
    { id: "old", name: "Old savings", offBudget: false, closed: true },
  ],
  categories: [
    { id: "cat-loan", name: "Loan payments", groupName: "Bills", isIncome: false, hidden: false },
    { id: "cat-int", name: "Interest", groupName: "Bills", isIncome: false, hidden: false },
  ],
};

let seq = 0;
const row = (t: Partial<SyncSourceTransaction> & Pick<SyncSourceTransaction, "date" | "amount">): SyncSourceTransaction => ({
  id: `r${++seq}`, accountId: "loan", payeeId: null, payeeName: null, categoryId: null, categoryName: null, notes: null, cleared: true, reconciled: false,
  importedId: null, importedPayee: null, transferId: null, isParent: false, isChild: false, parentId: null, splitLines: [], ...t,
});

/** 30,000 over 3 years from 1 Jan 2024, repaid monthly. */
const loan = (patch: Partial<SimulationState> = {}) => sim({ termMonths: 36, principalMinor: 3_000_000, ...patch });

/** The settings after the last change the tab made. */
const changed: { current: TrackingState | null } = { current: null };
function Harness({ initial, simulation = loan() }: { initial: Partial<TrackingState>; simulation?: SimulationState }) {
  const [tracking, setTracking] = useState<TrackingState>({ ...newTracking(simulation), name: "Home loan", ...initial });
  const update = (next: TrackingState) => { changed.current = next; setTracking(next); };
  return <LinkToActual sim={simulation} tracking={tracking} setTracking={update} directory={DIRECTORY} issues={[]} rules={[]} onEditRules={() => {}} saved />;
}
/** Link to Actual that can change the calculation too, as on a loan that is not archived. */
const latest: { sim: SimulationState | null; tracking: TrackingState | null } = { sim: null, tracking: null };
function EditableHarness({ simulation, initial = {} }: { simulation: SimulationState; initial?: Partial<TrackingState> }) {
  const [state, setState] = useState(simulation);
  const [tracking, setTracking] = useState<TrackingState>(() => editableTracking(simulation, initial));
  const updateSim = (next: SimulationState) => { latest.sim = next; setState(next); };
  const updateTracking = (next: TrackingState) => { latest.tracking = next; setTracking(next); };
  return <LinkToActual sim={state} setSimulation={updateSim} tracking={tracking} setTracking={updateTracking} directory={DIRECTORY} issues={[]} rules={[]} onEditRules={() => {}} saved />;
}
const editableTracking = (simulation: SimulationState, initial: Partial<TrackingState>): TrackingState => ({ ...newTracking(simulation), name: "Home loan", liabilityAccountId: "loan", ...initial });
function renderEditable(simulation: SimulationState, initial: Partial<TrackingState> = {}) {
  latest.sim = simulation;
  latest.tracking = editableTracking(simulation, initial);
  return wrap(<EditableHarness simulation={simulation} initial={initial} />);
}
const pick = (picker: string, account: string) => {
  fireEvent.click(screen.getByRole("button", { name: picker }));
  fireEvent.click(screen.getByRole("option", { name: account }));
};
function wrap(ui: React.ReactElement) {
  return render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{ui}</QueryClientProvider>);
}

beforeEach(() => { mockRows.current = []; changed.current = null; });

describe("Link to Actual", () => {
  it("sets each step off with a thin line (none above the first), and marks Advanced as optional", () => {
    wrap(<Harness initial={{ liabilityAccountId: "loan" }} />);
    const sections = Array.from(document.querySelectorAll("section")).filter((el) => el.querySelector("h2"));
    expect(sections.length).toBeGreaterThanOrEqual(5);
    // Siblings, so "first of its type" is the first step; the line above it is switched off by that variant.
    expect(new Set(sections.map((el) => el.parentElement)).size).toBe(1);
    for (const section of sections) expect(section).toHaveClass("border-t", "first-of-type:border-t-0");
    const advanced = screen.getByRole("heading", { name: "Advanced" });
    expect(advanced.parentElement).toHaveTextContent("Optional");
    // The tag sits beside the title, not inside it, so the heading's own name stays "Advanced".
    expect(advanced).not.toHaveTextContent("Optional");
  });

  it("splits each repayment by default; lender-charged interest needs the lender's own rows in the loan account", async () => {
    wrap(<Harness initial={{ liabilityAccountId: "loan" }} />);
    const interest = screen.getByRole("radiogroup", { name: "How interest is recorded" });
    expect(within(interest).getByRole("radio", { name: "Split each repayment" })).toHaveAttribute("aria-checked", "true");
    expect(within(interest).getByRole("radio", { name: "Lender charges interest into the loan account" })).toBeDisabled();
    expect(screen.getByText("Added to the interest line")).toBeInTheDocument();
    expect(await screen.findByText(/No transfers into the loan account\. If repayments are expenses/)).toBeInTheDocument();
  });

  it("suggests the first installment after a late opening balance and compares the opening position with Actual", async () => {
    // The account starts with an opening balance on 10 Jun 2024, after the fifth installment.
    mockRows.current = [row({ date: "2024-06-10", amount: -2_600_000 })];
    wrap(<Harness initial={{ liabilityAccountId: "loan" }} />);
    expect(await screen.findByText(/opening balance on 10 Jun 2024\. Suggested start: installment 6 \(01 Jul 2024\)/)).toBeInTheDocument();
    expect(screen.getByLabelText("First installment")).toHaveValue("1");
    fireEvent.click(screen.getByRole("button", { name: "Use installment 6" }));
    await waitFor(() => expect(changed.current?.trackingStartDueDate).toBe("2024-07-01"));
    expect(screen.getByText(/Suggested start selected/)).toBeInTheDocument();
    expect(screen.getByRole("radio", { name: /Use calculated balance/ })).toBeChecked();
    expect(screen.getByText(/Actual account balance before installment/).nextSibling).toHaveTextContent("26,000.00");
    fireEvent.change(screen.getByLabelText("First installment"), { target: { value: "3" } });
    expect(screen.getByRole("button", { name: "Use installment 6" })).toBeInTheDocument();
    expect(changed.current?.trackingStartDueDate).toBe("2024-04-01");
  });

  it("offers a lender statement as the opening to a draft only when the save activates it", async () => {
    mockRows.current = [row({ date: "2024-01-01", amount: -3_000_000 })];
    const { unmount } = wrap(<Harness initial={{ liabilityAccountId: "loan", status: "draft", trackingStartDueDate: "2024-06-01" }} simulation={loan({ ...offsetOf(0) })} />);
    expect(await screen.findByRole("radio", { name: /Use a lender statement/ })).toBeDisabled();
    expect(screen.getByText(/A draft uses the calculated balance/)).toBeInTheDocument();
    unmount();
    wrap(<Harness initial={{ liabilityAccountId: "loan", status: "draft", trackingStartDueDate: "2024-06-01" }} />);
    expect(await screen.findByRole("radio", { name: /Use a lender statement/ })).toBeEnabled();
  });

  it("an early first payment and a later row that adds to the debt change neither the suggestion nor the opening", async () => {
    mockRows.current = [
      row({ date: "2024-01-01", amount: -3_000_000, transferId: "bank-1" }), // the loan arrives by transfer
      row({ date: "2024-01-25", amount: 90_000, transferId: "bank-2" }), // installment 1 (due 1 Feb), paid early
      row({ date: "2025-06-29", amount: -480_000 }), // much later, the debt grows
    ];
    wrap(<Harness initial={{ liabilityAccountId: "loan" }} />);
    expect(await screen.findByText(/The loan arrived as a transfer of 30,000.00 on 01 Jan 2024/)).toBeInTheDocument();
    expect(screen.getByLabelText("First installment")).toHaveValue("1");
    expect(screen.queryByRole("button", { name: "Use installment 1" })).not.toBeInTheDocument();
    await waitFor(() => expect(changed.current?.trackingStartDueDate).toBe("2024-02-01"));
    expect(screen.getByText(/Actual account balance before installment 1/).nextSibling).toHaveTextContent("30,000.00");
    expect(screen.getByText("Balances match.")).toBeInTheDocument();
    expect(screen.getByText("The original loan amount.")).toBeInTheDocument();
  });

  it("with a lender statement as the opening, says how far the principal is ahead of the original schedule", async () => {
    // Start at installment 6 (1 Jun 2024); the lender's statement on 1 May 2024 says 25,000.00 is owed.
    wrap(<Harness initial={{ liabilityAccountId: "loan", trackingStartDueDate: "2024-06-01", openingStatementDraft: { date: "2024-05-01", principalMinor: 2_500_000 } } as Partial<TrackingState>} />);
    expect(await screen.findByText(/^The original schedule expected [\d,]+\.\d\d by then, so you've repaid about [\d,]+\.\d\d more principal than scheduled before tracking\.$/)).toBeInTheDocument();
  });

  it("chooses the start by installment number or by date", async () => {
    wrap(<Harness initial={{ liabilityAccountId: "loan" }} />);
    fireEvent.change(screen.getByLabelText("First installment"), { target: { value: "3" } });
    fireEvent.blur(screen.getByLabelText("First installment"));
    await waitFor(() => expect(changed.current?.trackingStartDueDate).toBeTruthy());
    const third = changed.current!.trackingStartDueDate!;
    fireEvent.click(screen.getByRole("button", { name: "Due date" }));
    expect(screen.getByRole("button", { name: "Due date" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByLabelText("First installment on or after")).toBeInTheDocument();
    expect(screen.getByText("No. 3 of 36")).toBeInTheDocument();
    expect(third.startsWith("2024-")).toBe(true);
  });

  it("saves the displayed default and rejects a start absent from the current schedule", () => {
    const simulation = loan();
    const tracking = { ...newTracking(simulation), liabilityAccountId: "loan" };
    expect(resolveTrackingStart(simulation, tracking, true)?.trackingStartDueDate).toBe("2024-02-01");
    expect(resolveTrackingStart(simulation, { ...tracking, trackingStartDueDate: "2024-02-02" }, true)).toBeNull();
    expect(resolveTrackingStart(simulation, { ...tracking, trackingStartDueDate: "" }, true)).toBeNull();
    expect(resolveTrackingStart(simulation, tracking, false)?.trackingStartDueDate).toBeNull();
  });

  it("asks for each offset account in Actual, optional for a draft, with tracking its balance as a switch", () => {
    const simulation = loan(offsetOf(500_000));
    wrap(<Harness initial={{ liabilityAccountId: "loan" }} simulation={simulation} />);
    expect(screen.getByText("Offset account")).toBeInTheDocument();
    expect(screen.getByText(/Optional while the loan is a draft/)).toBeInTheDocument();
    // Read-only here: the harness gives no way to change the calculation.
    expect(screen.getByRole("switch", { name: "Track offset account balance from Actual" })).toHaveAttribute("aria-disabled", "true");
  });

  it("only a term loan you owe can be tracked; any other loan stays a calculation", () => {
    wrap(<Harness initial={{ direction: "owed-to-me" } as Partial<TrackingState>} />);
    expect(screen.getByText(/Only loans you owe with a repayment schedule can be tracked in Actual/)).toBeInTheDocument();
  });
});

describe("Link to Actual: several offset accounts", () => {
  beforeAll(() => { Element.prototype.scrollIntoView = jest.fn(); });

  it("adds several on-budget accounts at once, each linked and tracked, and will not offer one twice", async () => {
    renderEditable(loan());
    expect(screen.getByText(/None\. Add the accounts whose balances reduce the interest/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Add offset accounts" }));
    const dialog = await screen.findByRole("dialog", { name: "Add offset accounts" });
    // Open on-budget accounts only: not the off-budget loan, not the closed account.
    expect(within(dialog).getAllByRole("checkbox").map((box) => box.getAttribute("aria-label"))).toEqual(["Everyday", "Savings"]);
    expect(await within(dialog).findByText("1,250.50")).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole("checkbox", { name: "Everyday" }));
    fireEvent.click(within(dialog).getByRole("checkbox", { name: "Savings" }));
    fireEvent.click(within(dialog).getByRole("button", { name: "Add 2 accounts" }));
    await waitFor(() => expect(latest.sim?.offsets).toHaveLength(2));
    const offsets = latest.sim!.offsets;
    expect(offsets.every((o) => o.useActualBalance && o.percentageBps === 10_000 && o.effectiveFrom === latest.sim!.startDate)).toBe(true);
    expect(offsets.map((o) => latest.tracking!.offsetAccountMap[o.placeholderAccountId])).toEqual(["chk", "sav"]);
    // Each new offset carries its own opening balance.
    expect(offsets.map((o) => latest.sim!.assumptions.filter((a) => a.kind === "offset-balance" && a.offsetAccountId === o.placeholderAccountId).length)).toEqual([1, 1]);
    expect(screen.getByRole("switch", { name: "Track offset account 1 balance from Actual" })).toBeChecked();

    fireEvent.click(screen.getByRole("button", { name: "Add offset accounts" }));
    const again = await screen.findByRole("dialog", { name: "Add offset accounts" });
    expect(within(again).getByRole("checkbox", { name: "Everyday" })).toBeDisabled();
    expect(within(again).getAllByText("Already an offset")).toHaveLength(2);
  });

  it("keeps an account linked to one offset out of the others' pickers", () => {
    const first = addOffset(loan());
    const second = addOffset(first.sim);
    renderEditable(second.sim, { offsetAccountMap: { [first.offset.placeholderAccountId]: "chk" } });
    fireEvent.click(screen.getByRole("button", { name: "Offset account 2" }));
    expect(screen.queryByRole("option", { name: "Everyday" })).toBeNull();
    expect(screen.getByRole("option", { name: "Savings" })).toBeInTheDocument();
  });

  it("turns tracking on when linking an offset with nothing simulated, and leaves a simulated balance alone", () => {
    const blank = addOffset(loan());
    const { unmount } = renderEditable(blank.sim);
    expect(screen.getByRole("switch", { name: "Track offset account balance from Actual" })).toHaveAttribute("aria-disabled", "true");
    pick("Offset account", "Everyday");
    expect(latest.sim!.offsets[0].useActualBalance).toBe(true);
    expect(screen.getByText(/reads this account's balances from Actual\. Nothing is written/)).toBeInTheDocument();
    unmount();

    renderEditable(loan(offsetOf(500_000)));
    pick("Offset account", "Everyday");
    expect(latest.tracking!.offsetAccountMap[latest.sim!.offsets[0].placeholderAccountId]).toBe("chk");
    expect(latest.sim!.offsets[0].useActualBalance).toBe(false);
  });

  it("asks before removing an offset that has events, then removes only it and its events", async () => {
    const first = addOffset(loan());
    const second = addOffset(first.sim);
    const withDeposit = { ...second.sim, assumptions: [...second.sim.assumptions, { key: "dep", kind: "offset-deposit" as const, effectiveFrom: "2024-03-01", recurrence: null, amountMinor: 10_000, feeTreatment: null, offsetAccountId: second.offset.placeholderAccountId, note: null }] };
    renderEditable(withDeposit, { offsetAccountMap: { [second.offset.placeholderAccountId]: "sav" } });
    fireEvent.click(screen.getByRole("button", { name: "Remove Savings" }));
    const confirm = await screen.findByRole("dialog", { name: "Remove Savings?" });
    expect(confirm).toHaveTextContent(/has 1 event .* set an offset end date/);
    fireEvent.click(within(confirm).getByRole("button", { name: "Remove offset" }));
    await waitFor(() => expect(latest.sim!.offsets.map((o) => o.key)).toEqual([first.offset.key]));
    expect(latest.sim!.assumptions.some((a) => a.offsetAccountId === second.offset.placeholderAccountId)).toBe(false);
    // One with nothing but its opening balance goes without asking.
    fireEvent.click(screen.getByRole("button", { name: "Remove offset account" }));
    expect(latest.sim!.offsets).toEqual([]);
  });

  it("on a loan that works out interest per period, says adding offsets switches it to day by day", async () => {
    const periodic = loan({ profile: { ...loan().profile, accrual: "per-period", capitalization: "at-charge" } });
    renderEditable(periodic);
    fireEvent.click(screen.getByRole("button", { name: "Add offset accounts" }));
    const dialog = await screen.findByRole("dialog", { name: "Add offset accounts" });
    expect(dialog).toHaveTextContent(/switches this loan to calculating interest day by day/);
    fireEvent.click(within(dialog).getByRole("checkbox", { name: "Savings" }));
    fireEvent.click(within(dialog).getByRole("button", { name: "Add 1 account" }));
    await waitFor(() => expect(latest.sim!.offsets).toHaveLength(1));
    expect(latest.sim!.profile.accrual).not.toBe("per-period");
  });
});

describe("scanning the loan account", () => {
  it("finds the opening balance, transfers in and rows the lender charged later", () => {
    const opening = row({ date: "2024-01-01", amount: -3_000_000 });
    const scan = scanLoanAccount([
      row({ date: "2024-02-01", amount: 90_000, transferId: "x" }),
      opening,
      row({ date: "2024-02-28", amount: -12_000 }),
    ], "2024-01-01");
    expect(scan).toMatchObject({ openingRow: opening, transfersIn: 1, lenderCharges: 1, firstDate: "2024-01-01" });
  });
});
