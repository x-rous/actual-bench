import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { PlanEditor } from "./PlanEditor";
import type { ActivitySnapshot } from "../lib/activity";
import { planSchema } from "../lib/models";
import { creditCardStore } from "../lib/store/store";
import { resetCreditCardStore, addCard, BUDGET, CARD_INPUT, row, snapshot } from "../lib/fixtures/testKit";

function setup(extra: Parameters<typeof row>[0][] = []) {
  resetCreditCardStore();
  addCard(creditCardStore, { ...CARD_INPUT, purchaseAprBps: null, closingDay: 30 });
  const purchase = row({ id: "purchase", date: "2026-09-01", amount: -120000, payeeName: "Laptop store", categoryId: "tech" });
  const read = snapshot([purchase, ...extra.map(row)], { from: "2026-09-01", to: "2026-10-14" });
  const workspace = () => creditCardStore.getState().workspaces[BUDGET];
  return { card: workspace().cards[0], row: purchase, snapshot: read, workspace };
}

it("makes a plan from a purchase, with fees, without creating payments or source rows (§8.3)", async () => {
  const { card, row: purchase, snapshot: read, workspace } = setup();
  const close = jest.fn();
  render(<PlanEditor budget={BUDGET} card={card} row={purchase} workspace={workspace()} snapshot={read} available onClose={close} />);
  expect(screen.getByLabelText("Name")).toHaveValue("Laptop store");
  fireEvent.change(screen.getByLabelText("Amount"), { target: { value: "600.00" } });
  fireEvent.click(screen.getByRole("radio", { name: "As monthly charges" }));
  fireEvent.change(screen.getByLabelText("Each month"), { target: { value: "110.00" } });
  fireEvent.change(screen.getByLabelText("Fee each month"), { target: { value: "10.00" } });
  expect(screen.getByText("You pay in all").nextElementSibling).toHaveTextContent("660.00");
  fireEvent.click(screen.getByRole("button", { name: "Save plan" }));
  await waitFor(() => expect(close).toHaveBeenCalledTimes(1));
  expect(workspace().plans[0]).toMatchObject({ originalAmountMinor: 60000, instalmentMinor: 11000, monthlyFeeMinor: 1000, includesCosts: true, recordedAs: "card-instalments" });
  expect(workspace().planEntries).toEqual([expect.objectContaining({ transactionId: "purchase", role: "original" })]);
  expect(read.rows).toHaveLength(1);
});

it("records promotional terms with a visible not-calculated schedule", () => {
  const { card, row: purchase, snapshot: read, workspace } = setup();
  render(<PlanEditor budget={BUDGET} card={card} row={purchase} workspace={workspace()} snapshot={read} available onClose={jest.fn()} />);
  fireEvent.click(screen.getByRole("radio", { name: "As monthly charges" }));
  fireEvent.click(screen.getByRole("radio", { name: "Special terms" }));
  expect(screen.getByText("Promotional terms; no instalment schedule")).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "Save plan" }));
  expect(workspace().plans[0].scheduleKind).toBe("promotional");
});

it("names what is still needed, such as the account, before the plan can be saved", () => {
  const { card, row: purchase, snapshot: read, workspace } = setup();
  const close = jest.fn();
  render(<PlanEditor budget={BUDGET} card={card} row={purchase} workspace={workspace()} snapshot={read} available onClose={close} />);
  expect(screen.getByRole("status", { name: "Before saving" })).toHaveTextContent("Still needed: Account.");
  expect(screen.getByRole("button", { name: "Save plan" })).toBeDisabled();
  expect(screen.getByLabelText("Name")).toHaveValue("Laptop store");
  expect(close).not.toHaveBeenCalled();
});

it("opens as a two-column dialog: questions beside a read-only panel, with no linking inside (§9.10)", () => {
  const { card, row: purchase, snapshot: read, workspace } = setup();
  render(<PlanEditor budget={BUDGET} card={card} row={purchase} workspace={workspace()} snapshot={read} available onClose={jest.fn()} />);
  const dialog = screen.getByRole("dialog", { name: "Add instalment plan" });
  expect(dialog).toHaveAttribute("data-slot", "dialog-content");
  expect(dialog.querySelector("details")).toBeNull();
  expect(screen.getByRole("region", { name: "Your plan" })).toBeVisible();
  expect(dialog).toHaveTextContent("Made from");
  expect(dialog).toHaveTextContent("Laptop store");
  expect(screen.queryByRole("textbox", { name: "Find an original purchase" })).not.toBeInTheDocument();
  expect(screen.queryByRole("tab")).not.toBeInTheDocument();
});

it("blocks saving while data is refreshing", () => {
  const { card, row: purchase, snapshot: read, workspace } = setup();
  render(<PlanEditor budget={BUDGET} card={card} row={purchase} workspace={workspace()} snapshot={read} available={false} onClose={jest.fn()} />);
  expect(screen.getByRole("button", { name: "Save plan" })).toBeDisabled();
});

it("opens filled in from a plan found in a plan account, finished when its principal is all back on the card", () => {
  const { card, row: purchase, snapshot: read, workspace } = setup();
  void purchase;
  render(<PlanEditor budget={BUDGET} card={card} workspace={workspace()} snapshot={read} available onClose={jest.fn()} candidate={{
    key: "loans:#EMI_BT", accountId: "loans", accountName: "Credit card loans", tag: "#EMI_BT", alternativeTags: ["#BANK"], name: "BALANCE TRANSFER",
    startDate: "2025-08-09", originalMinor: 3864000, movedBackMinor: 3864000, excessMinor: 0, remainingMinor: 0, finished: true, lastDate: "2025-11-25",
    transfers: 3, bookings: 1, rowIds: [],
  }} />);
  expect(screen.getByLabelText("Name")).toHaveValue("BALANCE TRANSFER");
  expect(screen.getByLabelText("Amount")).toHaveValue("38640.00");
  expect(screen.getByLabelText("Tag in the transfer notes")).toHaveTextContent("#EMI_BT");
  expect(screen.getByText(/also carry #BANK/)).toBeVisible();
  expect(screen.getByRole("radio", { name: "Finished" })).toBeChecked();
});

it("says what every choice means before it is picked, and lists what the schedule still needs", () => {
  const { card, workspace } = setup();
  render(<PlanEditor budget={BUDGET} card={card} workspace={workspace()} snapshot={snapshot([], { from: "2026-09-01", to: "2026-10-14" })} available onClose={jest.fn()} />);
  expect(screen.getByText("The bank converts the purchase and bills one instalment on each statement.")).toBeVisible();
  fireEvent.click(screen.getByRole("radio", { name: "As monthly charges" }));
  fireEvent.click(screen.getByRole("radio", { name: "Same amount monthly" }));
  const sees = screen.getByRole("region", { name: "Your plan" });
  expect(within(sees).getByText("Instalments billed on the card")).toBeVisible();
  expect(within(sees).getByText("Each month").parentElement).toHaveTextContent("(missing)");
});

it("lists the plan account among what the schedule still needs, so a complete schedule never waits silently", () => {
  const { card, workspace } = setup();
  render(<PlanEditor budget={BUDGET} card={card} workspace={workspace()} snapshot={snapshot([], { from: "2026-09-01", to: "2026-10-14" })} available onClose={jest.fn()} />);
  fireEvent.change(screen.getByLabelText("Amount"), { target: { value: "30000" } });
  fireEvent.click(screen.getByRole("radio", { name: "Same amount monthly" }));
  fireEvent.change(screen.getByLabelText("Number of months"), { target: { value: "6" } });
  const sees = screen.getByRole("region", { name: "Your plan" });
  expect(screen.getByLabelText("Each month")).toHaveValue("5000.00");
  expect(within(sees).getByText("Account").parentElement).toHaveTextContent("(missing)");
});

it("works the monthly amount out until it is typed, and never replaces a typed one", () => {
  const { card, row: purchase, snapshot: read, workspace } = setup();
  render(<PlanEditor budget={BUDGET} card={card} row={purchase} workspace={workspace()} snapshot={read} available onClose={jest.fn()} />);
  const months = screen.getByLabelText("Number of months"), monthly = screen.getByLabelText("Each month");
  expect(monthly).toHaveValue("200.00");
  fireEvent.change(months, { target: { value: "12" } });
  fireEvent.change(screen.getByLabelText("Fee each month"), { target: { value: "5" } });
  expect(monthly).toHaveValue("105.00");
  fireEvent.change(monthly, { target: { value: "110" } });
  fireEvent.change(months, { target: { value: "24" } });
  expect(monthly).toHaveValue("110");
});

it("keeps every field of a saved plan when it is saved again, also one without a schedule or in a closed account", async () => {
  const { card, workspace } = setup();
  const read = { ...snapshot([], { from: "2026-09-01", to: "2026-10-14" }), accounts: [{ id: "loans", name: "Card loans", offBudget: true, closed: true }] } as ActivitySnapshot;
  const plan = planSchema.parse({
    id: "p1", cardId: card.id, revision: 1, name: "Transfer", recordedAs: "plan-account", planAccountId: "loans", planAccountTag: "#BT", status: "completed", endedOn: "2026-10-01",
    originalAmountMinor: 90000, startDate: "2026-01-05", opening: { date: "2026-09-01", principalMinor: 40000 }, scheduleKind: "minimum-deadline", firstDueDate: "2026-02-03", instalmentCount: 9,
    aprBps: 250, upfrontFeeMinor: 300, monthlyFeeMinor: 100, includesCosts: false, minimumPercentBps: 400, minimumFloorMinor: null, note: "0% at first",
  });
  const saved = jest.spyOn(creditCardStore.getState(), "savePlan").mockResolvedValue(undefined as never);
  render(<PlanEditor budget={BUDGET} card={card} plan={plan} workspace={{ ...workspace(), plans: [plan] }} snapshot={read} available onClose={jest.fn()} />);
  expect(screen.getByLabelText("Account")).toHaveTextContent("Card loans (closed)");
  fireEvent.click(screen.getByRole("button", { name: "Save plan" }));
  await waitFor(() => expect(saved).toHaveBeenCalled());
  expect(saved.mock.calls[0][3]).toEqual(plan);
  saved.mockRestore();
});

it("keeps a monthly amount that was typed or saved, also one equal to the even split", () => {
  const { card, row: purchase, snapshot: read, workspace } = setup();
  const { unmount } = render(<PlanEditor budget={BUDGET} card={card} row={purchase} workspace={workspace()} snapshot={read} available onClose={jest.fn()} />);
  const month = () => screen.getByLabelText("Each month"), setMonths = (value: string) => fireEvent.change(screen.getByLabelText("Number of months"), { target: { value } });
  fireEvent.change(month(), { target: { value: "" } });
  setMonths("3");
  expect(month()).toHaveValue("400.00");
  fireEvent.change(month(), { target: { value: "400" } });
  fireEvent.change(month(), { target: { value: "400.00" } });
  setMonths("12");
  expect(month()).toHaveValue("400.00");
  unmount();
  const plan = planSchema.parse({ id: "p1", cardId: card.id, revision: 1, name: "Laptop", recordedAs: "card-instalments", originalAmountMinor: 120000, startDate: "2026-09-01",
    scheduleKind: "fixed", firstDueDate: "2026-10-03", instalmentCount: 6, instalmentMinor: 20000 });
  render(<PlanEditor budget={BUDGET} card={card} plan={plan} workspace={workspace()} snapshot={read} available onClose={jest.fn()} />);
  setMonths("12");
  expect(month()).toHaveValue("200.00");
});

it("counts a small fee as a cost, not as rounding", () => {
  const { card, row: purchase, snapshot: read, workspace } = setup();
  render(<PlanEditor budget={BUDGET} card={card} row={purchase} workspace={workspace()} snapshot={read} available onClose={jest.fn()} />);
  fireEvent.click(screen.getByRole("radio", { name: "As monthly charges" }));
  fireEvent.change(screen.getByLabelText("Fee each month"), { target: { value: "0.01" } });
  expect(screen.getByText("Costs 0.06 on top of 1,200.00")).toBeVisible();
});

it("picks options with the arrow keys from one tab stop, each with its meaning", () => {
  const { card, workspace } = setup();
  render(<PlanEditor budget={BUDGET} card={card} workspace={workspace()} snapshot={snapshot([])} available onClose={jest.fn()} />);
  fireEvent.keyDown(screen.getByRole("radio", { name: "Active" }), { key: "ArrowRight" });
  expect(screen.getByRole("radio", { name: "Finished" })).toBeChecked();
  expect(screen.getByRole("radio", { name: "Finished" })).toHaveFocus();
  expect(screen.getByRole("radio", { name: "Active" })).toHaveAttribute("tabindex", "-1");
  expect(screen.getByRole("radio", { name: "Same amount monthly" })).toHaveAccessibleDescription("A set number of equal instalments.");
});
