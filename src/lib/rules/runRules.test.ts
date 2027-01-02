import type { ConditionOrAction, Rule } from "@/types/entities";
import { holds, inOrder, runRules, type RuleEntry } from "./runRules";

const entry: RuleEntry = { accountId: "bank", date: "2026-06-15", amount: -1250, payeeId: "shop", categoryId: "food", notes: "Lunch #work", importedPayee: "SHOP 0042 Paris", cleared: false, reconciled: false };
const context = { groupOf: (id: string) => ({ food: "living" })[id], offBudget: new Set(["house"]) };
const rule = (id: string, conditions: ConditionOrAction[], actions: ConditionOrAction[], more: Partial<Rule> = {}): Rule => ({ id, stage: "default", conditionsOp: "and", conditions, actions, ...more });
const category = (value: string): ConditionOrAction => ({ op: "set", field: "category", value });

const CASES: [string, string, ConditionOrAction["value"], boolean, ConditionOrAction["options"]?][] = [
  ["imported_payee", "contains", "shop 00", true], ["imported_payee", "doesNotContain", "shop", false], ["imported_payee", "is", "shop 0042 PARIS", true], ["imported_payee", "matches", "^shop [0-9]+", true], ["imported_payee", "matches", "(", false],
  ["imported_payee", "oneOf", ["Shop 0042 Paris", "x"], true], ["notes", "hasTags", "#work", true], ["notes", "hasTags", "#wor", false], ["notes", "hasAnyTag", "#home #work", true], ["notes", "hasTags", "#home #work", false],
  ["payee", "is", "shop", true], ["payee", "isNot", "shop", false], ["payee", "notOneOf", ["a"], true], ["category_group", "is", "living", true], ["account", "onBudget", "", true], ["account", "offBudget", "", false],
  ["amount", "is", -12.5, true], ["amount", "is", 12.5, true, { outflow: true }], ["amount", "gt", 1, false, { inflow: true }], ["amount", "isapprox", -13, true], ["amount", "isapprox", -15, false], ["amount", "isbetween", { num1: 20, num2: 10 }, true, { outflow: true }],
  ["date", "is", "2026-06", true], ["date", "is", "2025", false], ["date", "isapprox", "2026-06-17", true], ["date", "isapprox", "2026-06-18", false], ["date", "gte", "2026-06-15", true], ["cleared", "is", false, true],
];

it("reads every kind of condition as Actual does", () => {
  expect(CASES.map(([field, op, value, , options]) => [field, op, value, holds({ field, op, value, options }, entry, context)])).toEqual(CASES.map((c) => c.slice(0, 4)));
});

it("reads the conditions of Actual 27.1.0: none of some tags, and the group of an account", () => {
  const none = (value: string, notes: string | null = entry.notes) => holds({ field: "notes", op: "hasNoneOfTags", value }, { ...entry, notes }, context);
  expect([none("#home"), none("#home #work"), none("#home", null), none("")]).toEqual([true, false, true, false]);
  const group = (op: string, value: string, more: object = { accountGroupOf: (id: string) => (id === "bank" ? "daily" : null) }) => holds({ field: "account_group", op, value }, entry, { ...context, ...more });
  expect([group("is", "daily"), group("is", "cards"), group("isNot", "cards"), group("is", "daily", {}), group("isNot", "daily", { accountGroupOf: () => undefined })]).toEqual([true, false, true, null, null]);
});

it("does not guess at a date that Actual would not take", () => {
  expect(["isapprox", "gte"].map((op) => holds({ field: "date", op, value: "2026-06" }, entry, context))).toEqual([null, null]);
});

it("lets the more exact rule have the last word, stage by stage, each seeing what came before", () => {
  const exact = rule("a", [{ field: "imported_payee", op: "is", value: "Shop 0042 Paris" }], [category("fun")]), loose = rule("b", [{ field: "imported_payee", op: "contains", value: "shop" }], [category("food"), { op: "append-notes", value: "!" }]);
  const post = rule("0", [{ field: "category", op: "is", value: "fun" }], [{ op: "set", field: "cleared", value: true }], { stage: "post" }), pre = rule("z", [{ field: "payee", op: "is", value: "shop" }], [{ op: "set", field: "payee", value: "cafe" }], { stage: "pre" });
  const ordered = inOrder([post, exact, loose, pre]);
  expect(ordered.map((r) => r.id)).toEqual(["z", "b", "a", "0"]);
  expect(runRules(ordered, entry, context)).toMatchObject({ stuck: null, after: { categoryId: "fun", cleared: true, payeeId: "cafe", notes: "Lunch #work!" } });
});

it("says when only Actual knows the result, and changes nothing then", () => {
  const all = [{ field: "payee", op: "is", value: "shop" }], fits = (action: ConditionOrAction) => runRules([rule("a", all, [category("fun"), action])], entry, context);
  for (const action of [{ op: "delete-transaction", value: "" }, { op: "set", field: "notes", value: "", options: { template: "{{notes}}" } }, { op: "set-split-amount", value: 1, options: { splitIndex: 1 } }]) expect(fits(action)).toMatchObject({ stuck: expect.any(String), after: entry });
  expect(runRules([rule("a", [{ field: "payee", op: "is", value: "other" }], [{ op: "delete-transaction", value: "" }])], entry, context)).toMatchObject({ stuck: null, by: [] });
  // Any other condition that holds is enough for a rule that needs only one.
  expect(runRules([rule("a", [{ field: "unknown", op: "is", value: "x" }, ...all], [category("fun")], { conditionsOp: "or" })], entry, context).after.categoryId).toBe("fun");
});
