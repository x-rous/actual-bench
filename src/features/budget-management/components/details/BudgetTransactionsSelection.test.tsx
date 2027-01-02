import { fireEvent, render, screen } from "@testing-library/react";
import { BudgetTransactionsDialog } from "./BudgetTransactionsDialog";
import { statesFor } from "../../lib/varianceInvestigation/testing";

const mockStates = statesFor({ "2026-11": [
  { id: "food", budgeted: 10000, actuals: -8000 },
  { id: "refund", budgeted: -10000, actuals: -8000 },
] });
jest.mock("../../hooks/useBudgetMonthStates", () => ({ useBudgetMonthStates: () => ({ statesByMonth: mockStates }) }));
jest.mock("../../hooks/useAvailableMonths", () => ({ useAvailableMonths: () => ({ data: ["2026-11"] }) }));
jest.mock("../../hooks/useBudgetTransactions", () => ({ useBudgetTransactions: () => ({ data: {
  rows: [{ id: "tx", date: "2026-11-01", amount: -8000, payeeName: "Shop", categoryName: "Food", accountName: "Bank", notes: "" }],
} }) }));
jest.mock("@/lib/transactions/useOpenTransactions", () => ({ useOpenTransactions: () => jest.fn() }));

it("removes the Tracking plan comparison when the selection changes to a negative plan", () => {
  const categories = ["food", "refund"].map((id) => ({
    id, entity: "category" as const, side: "expense" as const, title: id, subtitle: "", categoryIds: [id],
  }));
  render(<BudgetTransactionsDialog signedTrackingPlans browserOptions={{ categories }}
    target={{ ...categories[0], monthStart: "2026-11", monthEnd: "2026-11" }}
    varianceLink={{ label: "View variance →", onOpen: jest.fn() }} onClose={jest.fn()} />);
  expect(screen.getByTitle("View variance")).toBeInTheDocument();
  fireEvent.click(screen.getByLabelText("Select categories or category groups"));
  fireEvent.click(screen.getByRole("option", { name: /refund/i }));
  expect(screen.getByText("Comparison unavailable for a negative Tracking plan")).toBeInTheDocument();
  expect(screen.queryByTitle("View variance")).not.toBeInTheDocument();
  expect(screen.queryByText(/under budget/i)).not.toBeInTheDocument();
});
