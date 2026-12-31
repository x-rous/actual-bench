import type { AccountClass } from "@/lib/account-class";
import type { ActivityRow } from "@/features/credit-cards/lib/activity";
import { BANK_ACCOUNT, BUDGET, CARD_ACCOUNT, PLAN_ACCOUNT, row, setup, snapshot, transfer } from "@/features/credit-cards/lib/fixtures/testKit";
import { newTask, taskSchema, type TaskCompletion } from "@/lib/period-close/model";
import { spanOf, type CardsRead } from "./reads";
import { evaluateTasks, type TaskSources } from "./tasks";

type Card = Extract<TaskCompletion, { kind: "card" }>;
const classes = new Map<string, AccountClass | null>([[BANK_ACCOUNT, "bank"], ["other-card", "credit-card"], ["mystery", null]]);
function pay(rows: ActivityRow[], rule: Partial<Card> = {}, options: Parameters<typeof snapshot>[1] = {}, prepare?: (test: ReturnType<typeof setup>, read: ReturnType<typeof snapshot>) => void) {
  const test = setup(), read = snapshot(rows, options);
  prepare?.(test, read);
  const task = taskSchema.parse({ ...newTask("t", "Pay Visa", "2026-01"), schedule: { frequency: "monthly", first: "2026-01", due: { offset: 0, day: 25 } }, completion: { kind: "card", cardAccountId: CARD_ACCOUNT, funding: [], amount: { kind: "any" }, evidence: "cleared", scope: { kind: "due", before: 7, after: 7 }, ...rule } });
  const nothing = { data: undefined, error: null }, sources: TaskSources = { entries: nothing, tagged: nothing, classes: { data: classes, error: null }, cards: { data: { workspace: test.workspace(), entries: [{ card: test.card(), name: "Visa", snapshot: read }], unsupported: 0 } as unknown as CardsRead, error: null } };
  return evaluateTasks([task], { done: [], choices: {}, claims: [] }, sources, spanOf("2026-11", "2026-12-20"), false)[0];
}
const both = (t: ReturnType<typeof transfer>) => [t.card, t.peer], day = "2026-11-24";

it("takes a real transfer from a bank account, both sides as one payment", () => {
  expect(pay(both(transfer("p", day, 620_000, BANK_ACCOUNT)))).toMatchObject({ state: "matched", evidence: { amountMinor: 620_000, text: "Checking → Visa", ids: ["p", "p-peer"] }, candidates: [{}] });
});
it("does not take a refund, cashback, a transfer out or an entry without an amount", () => {
  expect(pay([row({ id: "refund", date: day, amount: 620_000, categoryId: "shopping" })]).state).toBe("missing");
  expect(pay([row({ id: "Cashback", date: day, amount: 5_000 })]).state).toBe("missing");
  expect(pay(both(transfer("p", day, -620_000, BANK_ACCOUNT))).state).toBe("missing");
  expect(pay([row({ id: "zero", date: day, amount: 0 })]).state).toBe("missing");
});
it("does not take money moved from another card or from a plan account", () => {
  expect(pay(both(transfer("p", day, 620_000, "other-card"))).state).toBe("missing");
  const plan = transfer("p", day, 620_000, PLAN_ACCOUNT);
  expect(pay([plan.card], {}, { planAccounts: { [PLAN_ACCOUNT]: { rows: [plan.peer] } } }, (test, read) => { test.store.getState().savePlan(BUDGET, null, read, { id: "plan", cardId: test.cardId, revision: 1, name: "Laptop", recordedAs: "plan-account", planAccountId: PLAN_ACCOUNT, originalAmountMinor: 620_000, startDate: day }, []); }).state).toBe("missing");
});
it("asks about what only looks like a payment, or came from an account without a type", () => {
  expect(pay([row({ id: "PAYMENT RECEIVED THANK YOU", date: day, amount: 620_000 })])).toMatchObject({ state: "review", evidence: null, detail: expect.stringContaining("only called a payment") });
  expect(pay(both(transfer("p", day, 620_000, "mystery"))).state).toBe("review");
});
it("keeps to the accounts it is paid from", () => {
  expect(pay(both(transfer("p", day, 620_000, BANK_ACCOUNT)), { funding: [BANK_ACCOUNT] }).state).toBe("matched");
  expect(pay(both(transfer("p", day, 620_000, BANK_ACCOUNT)), { funding: ["elsewhere"] }).state).toBe("missing");
  // Nothing says where it came from.
  expect(pay([row({ id: "PAYMENT RECEIVED", date: day, amount: 620_000 })], { funding: [BANK_ACCOUNT] }).state).toBe("review");
});
it("does not call an uncleared payment cleared", () => {
  const open = both(transfer("p", day, 620_000, BANK_ACCOUNT, { cleared: false }));
  expect(pay(open)).toMatchObject({ state: "review", detail: expect.stringContaining("not cleared yet") });
  expect(pay(open, { evidence: "recorded" }).state).toBe("matched");
});
it("wants the whole amount in one payment", () => {
  const two = [...both(transfer("a", "2026-11-23", 300_000, BANK_ACCOUNT)), ...both(transfer("b", "2026-11-25", 320_000, BANK_ACCOUNT))];
  expect(pay(two, { amount: { kind: "minimum", minor: 500_000 } }).state).toBe("missing");
  expect(pay(two)).toMatchObject({ state: "review", detail: "2 entries could be it" });
});
it("does not count a payment that went back, and asks when it is not clear which one did", () => {
  const paid = both(transfer("p", day, 620_000, BANK_ACCOUNT));
  expect(pay([...paid, ...both(transfer("back", "2026-11-26", -620_000, BANK_ACCOUNT))]).state).toBe("missing");
  expect(pay([...paid, ...both(transfer("back", "2026-11-26", -100_000, BANK_ACCOUNT))]).state).toBe("review");
  // A purchase of the same size takes nothing back.
  expect(pay([...paid, row({ id: "shop", date: "2026-11-26", amount: -620_000, categoryId: "shopping" })]).state).toBe("matched");
});
it("points out a payment outside its dates without taking it", () => {
  expect(pay(both(transfer("p", "2026-12-10", 620_000, BANK_ACCOUNT)))).toMatchObject({ state: "missing", evidence: null, candidates: [{ date: "2026-12-10" }] });
});
it("cannot be checked without the card, its transactions or enough of them", () => {
  expect(pay([], { cardAccountId: "gone" }).state).toBe("unavailable");
  expect(pay([], {}, { issues: ["A page is missing"] }).state).toBe("unavailable");
  expect(pay([], {}, { from: "2026-12-01" }).state).toBe("unavailable");
});

it("does not take money from another card, also when the task names it", () => {
  expect(pay(both(transfer("p", day, 620_000, "other-card")), { funding: ["other-card", BANK_ACCOUNT] }).state).toBe("missing");
  expect(pay(both(transfer("p", day, 620_000, "other-card")), { funding: ["other-card"] })).toMatchObject({ state: "unavailable", detail: expect.stringContaining("only moves the debt") });
});
