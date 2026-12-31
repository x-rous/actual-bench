import type { Account, Category, Payee } from "@/types/entities";
import type { LedgerRow } from "./ledger";
import { editTags, hasSign, planEdit, takesCategory, typedAmount, type Names } from "./planEdit";

const names: Names = {
  accounts: new Map([["bank", { id: "bank", name: "Bank", offBudget: false, closed: false }], ["card", { id: "card", name: "Card", offBudget: false, closed: false }], ["loan", { id: "loan", name: "Loan", offBudget: true, closed: false }], ["old", { id: "old", name: "Old", offBudget: false, closed: true }]] as unknown as [string, Account][]),
  categories: new Map([["food", { id: "food", name: "Food" }], ["fun", { id: "fun", name: "Fun" }]] as unknown as [string, Category][]),
  payees: new Map([["shop", { id: "shop", name: "Shop" }], ["to-card", { id: "to-card", name: "", transferAccountId: "card" }], ["to-loan", { id: "to-loan", name: "", transferAccountId: "loan" }]] as unknown as [string, Payee][]),
};
const row = (more: Partial<LedgerRow> = {}): LedgerRow => ({ id: "t1", accountId: "bank", accountName: "Bank", date: "2026-11-03", amountMinor: -1250, payeeId: "shop", payeeName: "Shop", categoryId: null, categoryName: null, notes: null, transferId: null, cleared: false, reconciled: false, scheduleId: null, importedPayee: null, imported: false, isParent: false, parentId: null, matched: true, ...more });

describe("editing entries", () => {
  it("does not call an entry uncategorized while the accounts or payees are still being read", () => {
    const none = new Map<string, never>();
    expect(takesCategory({ ...names, accounts: none }, row())).toMatch(/still being read/); expect(takesCategory({ ...names, payees: none }, row())).toMatch(/still being read/);
    expect(takesCategory(names, row())).toBeNull(); expect(planEdit({ ...names, accounts: none }, [row()], { categoryId: "food" }).items).toEqual([]);
  });
  it("sends only what changes, and leaves alone what is like that already", () => {
    const plan = planEdit(names, [row(), row({ id: "t2", categoryId: "food" }), row({ id: "t3", categoryId: "fun" })], { categoryId: "food" });
    expect(plan.unchanged.map((r) => r.id)).toEqual(["t2"]);
    expect(plan.items.map((i) => [i.now, i.next])).toEqual([["No category", "Food"], ["Fun", "Food"]]);
    expect(plan.items[0].steps).toEqual([{ do: "editEntry", id: "t1", accountId: "bank", before: { date: "2026-11-03", amount: -1250, payeeId: "shop", categoryId: null, notes: null, cleared: false }, after: { categoryId: "food" } }]);
  });
  it("counts the example of the brief: 57 entries, 25 changes", () => {
    const rows = [...Array(32).fill("food"), ...Array(18).fill(null), ...Array(7).fill("fun")].map((categoryId, i) => row({ id: `t${i}`, categoryId }));
    const plan = planEdit(names, rows, { categoryId: "food" });
    expect([plan.items.length, plan.unchanged.length, plan.blocked.length]).toEqual([25, 32, 0]);
  });
  it.each([
    ["a split has its categories in its lines", row({ isParent: true }), { categoryId: "food" }, /in its lines/],
    ["an off-budget account has no categories", row({ accountId: "loan" }), { categoryId: "food" }, /off budget/],
    ["a transfer inside the budget has no category", row({ payeeId: "to-card", transferId: "x" }), { categoryId: "food" }, /between two budget accounts/],
    ["a reconciled entry keeps its amount", row({ reconciled: true, cleared: true }), { amount: -1 }, /reconciled/],
    ["a reconciled entry stays cleared", row({ reconciled: true, cleared: true }), { cleared: false }, /reconciled/],
    ["a line has the date of its split", row({ parentId: "p" }), { date: "2026-11-04" }, /whole split/],
    ["a transfer keeps its payee", row({ transferId: "x", payeeId: "to-card" }), { payeeId: "shop" }, /transfer/],
    ["a closed account stays as it is", row({ accountId: "old" }), { notes: "x" }, /closed/],
  ])("%s", (_name, entry, patch, why) => {
    const plan = planEdit(names, [entry], patch, new Map([["t1", row({ id: "x", accountId: "card" })]]));
    expect(plan.items).toEqual([]);
    expect(plan.blocked[0].why).toMatch(why);
  });
  it("lets a transfer to an off-budget account have a category, and a reconciled entry get one", () => {
    expect(planEdit(names, [row({ transferId: "x", payeeId: "to-loan" }), row({ id: "t2", reconciled: true })], { categoryId: "food" }).items).toHaveLength(2);
  });
  it("does not move a transfer whose other side is reconciled or missing", () => {
    const transfer = row({ transferId: "x", payeeId: "to-card" });
    expect(planEdit(names, [transfer], { amount: -900 }, new Map([["t1", row({ id: "x", accountId: "card", accountName: "Card", reconciled: true })]])).blocked[0].why).toMatch(/Card, is reconciled/);
    expect(planEdit(names, [transfer], { amount: -900 }, new Map([["t1", null]])).blocked[0].why).toMatch(/missing/);
    // Each side has a date of its own, as in Actual.
    expect(planEdit(names, [transfer], { date: "2026-11-09" }, new Map([["t1", row({ id: "x", accountId: "card", reconciled: true })]])).items).toHaveLength(1);
    expect(planEdit(names, [transfer], { date: "2026-11-09" }, new Map([["t1", null]])).blocked[0].why).toMatch(/missing/);
    // Another payee would move or delete the other side.
    expect(planEdit(names, [transfer], { payeeId: "to-loan" }).blocked[0].why).toMatch(/Undo the transfer first/);
    expect(planEdit(names, [transfer], { cleared: true }, new Map([["t1", row({ id: "x", accountId: "card", reconciled: true })]])).items).toHaveLength(1);
  });
  it("makes a new payee once, with the first entry that takes it", () => {
    const plan = planEdit(names, [row({ transferId: "x" }), row({ id: "t2" }), row({ id: "t3" })], { newPayee: "Bakery" }, new Map([["t1", row({ id: "x" })]]));
    expect(plan.items.map((i) => i.steps.map((s) => s.do))).toEqual([["create", "editEntry"], ["editEntry"]]);
  });
});

describe("tags in notes", () => {
  it("keeps every other word", () => {
    expect(editTags("Lunch #work with Sam", ["trip"], ["work"])).toBe("Lunch with Sam #trip");
    expect(editTags("Lunch #work-trip", [], ["work"])).toBe("Lunch #work-trip");
    expect(editTags("two  spaces #a", ["a"])).toBe("two  spaces #a");
    expect(editTags("#a", [], ["#a"])).toBeNull();
    expect(editTags(null, ["#New"])).toBe("#New");
    expect(editTags("Lunch (#work), late", [], ["work"])).toBe("Lunch (), late");
    expect(editTags("a#work ##work", [], ["work"])).toBe("a#work ##work");
  });
});

it("reads an amount as it is typed, and refuses what is not one", () => {
  expect(["12", "-12.5", "1,234.56", "(3.20)", "+4", ".5"].map(typedAmount)).toEqual([1200, -1250, 123456, -320, 400, 50]);
  expect(["(3.20", "3.20)", "-(3)", "(-3)"].map(typedAmount)).toEqual([null, null, null, null]);
  expect(["", "abc", "1.234", "12,5", "1,23", "--1", "99999999999999999"].map(typedAmount)).toEqual(Array(7).fill(null));
  expect(["12.50+3", "-10+2.5", "(10+2)*3", "100/3", "2*(1,000-0.5)", "0.1+0.2", "-(3+1)", "5-5"].map(typedAmount)).toEqual([1550, -750, 3600, 3333, 199900, 30, -400, 0]);
  expect(["1+", "1//2", "(1+2", "1/0", "2(3)", "1.2.3+1", "1+a", "1/(1/0)", "0/0"].map(typedAmount)).toEqual(Array(9).fill(null));
  expect(["1.004999999+0", "1.005+0", "-1.005+0", "2.675*1", "10000000000.01+0"].map(typedAmount)).toEqual([100, 101, -101, 268, 1000000000001]);
  // Brackets around one number are money out, as banks write it. Around a sum they are only brackets.
  expect(["-5", "+5", "(3.20)", "(10+2)*3", "5-3"].map(hasSign)).toEqual([true, true, true, false, false]);
});
