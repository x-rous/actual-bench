import { transferKind } from "./transferKind";

it("reads the same from both sides of a transfer", () => {
  expect([transferKind(-1, "bank", "credit-card"), transferKind(1, "credit-card", "bank")]).toEqual(["Card payment", "Card payment"]);
  expect([transferKind(-1, "savings", "loan"), transferKind(1, "bank", "loan")]).toEqual(["Loan repayment", "Loan received"]);
  expect([transferKind(-1, "bank", "savings"), transferKind(1, "bank", "fixed-deposit")]).toEqual(["To savings", "From savings"]);
  expect([transferKind(-1, "bank", "cash"), transferKind(1, "bank", "cash"), transferKind(-1, "bank", "bank"), transferKind(-1, "credit-card", "cash")]).toEqual(["Cash withdrawal", "Cash deposit", "Bank transfer", "Cash advance"]);
});
it("says only that it is a transfer when the classes do not decide it", () => {
  expect([transferKind(-1, null, null), transferKind(-1, "bank", null), transferKind(0, "bank", "loan")]).toEqual(["Transfer", "Transfer", "Transfer"]);
  expect(transferKind(-1, null, "credit-card")).toBe("Card payment");
});
