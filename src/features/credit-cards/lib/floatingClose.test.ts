import { NEW_CARD_DEFAULTS, cardInputSchema, cardSchema, type Card } from "./models";
import { cycleDates, recentClosings, shiftClosing } from "./cycles";
import { projectCardMinimums, projectedCycleDates } from "./financialAdapter";

/** Due on the 15th, closing 25 days before it: the close moves with the length of the month. */
const card: Card = {
  ...NEW_CARD_DEFAULTS,
  id: "card", budgetSyncId: "budget", accountId: "account", revision: 1, status: "active", network: "unknown", color: null,
  bankTimeZone: "UTC", creditLimitMinor: null, purchaseAprBps: 2400, interestModel: "daily-simple-365",
  closingDay: null, dueRule: { kind: "day-of-month", value: 15 }, closingDaysBeforeDue: 25, billingDaysSource: "user",
  interestCategoryId: null, feeCategoryId: null, cashbackCategoryId: null, statementsIncludePlanBalances: false,
  firstTrackedStatementDate: null, openedDate: null, autoPay: "unknown", annualFeeMinor: null, annualFeeRenewalDate: null,
};

test("closes a set number of days before the fixed due day", () => {
  expect(recentClosings(card, "2027-04-01", 4)).toEqual(["2027-03-21", "2027-02-18", "2027-01-21", "2026-12-21"]);
  expect(cycleDates(card, "2027-02-18")).toEqual({ periodStart: "2027-01-22", closingDate: "2027-02-18", dueDate: "2027-03-15" });
});

test("keeps the cycle of a bank closing date that is a few days off the rule", () => {
  expect(cycleDates(card, "2027-02-16")).toEqual({ periodStart: "2027-01-22", closingDate: "2027-02-16", dueDate: "2027-03-15" });
  expect(shiftClosing(card, "2027-02-16", 1)).toBe("2027-03-21");
});

test("projects interest and payments on each moving close", () => {
  expect(projectedCycleDates(card, "2027-01-01", "2027-04-01").map((cycle) => cycle.closingDate))
    .toEqual(["2027-01-21", "2027-02-18", "2027-03-21"]);
  const projection = projectCardMinimums(card, "2027-01-01", 100_000);
  expect(projection?.ok).toBe(true);
  if (!projection?.ok) return;
  const interestSteps = projection.interestPoints.filter((point) => ["2027-01-21", "2027-02-18", "2027-03-21"].includes(point.date));
  expect(interestSteps.map((point) => point.breakdown[1].value)).toEqual([0, 0, 0]);
});

test("rejects a fixed closing day together with a close before the due date", () => {
  const input: Partial<Card> = { ...card };
  delete input.id;
  delete input.revision;
  expect(cardInputSchema.safeParse(input).success).toBe(true);
  expect(cardInputSchema.safeParse({ ...input, closingDay: 10 }).success).toBe(false);
});

test("forecasts the payment of a statement that has closed but is not yet due", () => {
  const projection = projectCardMinimums(card, "2027-01-22", 100_000);
  if (!projection?.ok) throw new Error("expected a projection");
  const due = projection.balancePoints.find((point) => point.date === "2027-02-15");
  expect(due?.breakdown[2].value).toBeGreaterThan(0);
});

test("rejects a stored card with both closing rules, and a gap long enough to overlap bills", () => {
  expect(cardSchema.safeParse(card).success).toBe(true);
  expect(cardSchema.safeParse({ ...card, closingDay: 10 }).success).toBe(false);
  expect(cardSchema.safeParse({ ...card, closingDaysBeforeDue: 29 }).success).toBe(false);
});
