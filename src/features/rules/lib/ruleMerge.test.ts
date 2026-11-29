import { planRuleMerge } from "./ruleMerge";
import type { ConditionOrAction, Rule } from "@/types/entities";

const payee = (value: string): ConditionOrAction => ({ field: "payee", op: "is", value, type: "id" });
const account = (value: string): ConditionOrAction => ({ field: "account", op: "is", value, type: "id" });
const notes = (value: string): ConditionOrAction => ({ field: "notes", op: "contains", value, type: "string" });
const setCategory = (value: string): ConditionOrAction => ({ field: "category", op: "set", value, type: "id" });

const rule = (overrides: Partial<Rule> = {}): Rule => ({
  id: "r",
  stage: "default",
  conditionsOp: "and",
  conditions: [],
  actions: [setCategory("tech")],
  ...overrides,
});

describe("planRuleMerge", () => {
  it("folds single-condition rules with the same action into one 'is one of' condition (#504)", () => {
    const plan = planRuleMerge(
      ["apple", "amazon", "microsoft", "google"].map((p) => rule({ conditions: [payee(p)] }))
    );
    expect(plan.warnings).toEqual([]);
    expect(plan.conditions).toEqual([
      { field: "payee", op: "oneOf", value: ["apple", "amazon", "microsoft", "google"], type: "id" },
    ]);
    expect(plan.actions).toEqual([setCategory("tech")]);
  });

  it("matches ANY of the conditions when they are on different fields", () => {
    const plan = planRuleMerge([
      rule({ conditions: [payee("apple")] }),
      rule({ conditions: [notes("icloud")] }),
      rule({ conditionsOp: "or", conditions: [payee("amazon"), notes("aws")] }),
    ]);
    expect(plan.warnings).toEqual([]);
    expect(plan.conditionsOp).toBe("or");
    expect(plan.conditions).toEqual([
      { field: "payee", op: "oneOf", value: ["apple", "amazon"], type: "id" },
      notes("icloud"),
      notes("aws"),
    ]);
  });

  it("factors out shared ALL conditions when the rules differ by one value on the same field", () => {
    const plan = planRuleMerge([
      rule({ conditions: [account("card"), payee("apple")] }),
      rule({ conditions: [account("card"), payee("amazon")] }),
    ]);
    expect(plan.warnings).toEqual([]);
    expect(plan.conditionsOp).toBe("and");
    expect(plan.conditions).toEqual([
      account("card"),
      { field: "payee", op: "oneOf", value: ["apple", "amazon"], type: "id" },
    ]);
  });

  it("keeps only the shared conditions when one rule is exactly them", () => {
    const plan = planRuleMerge([
      rule({ conditions: [account("card")] }),
      rule({ conditions: [account("card"), payee("amazon")] }),
    ]);
    expect(plan.warnings).toEqual([]);
    expect(plan.conditions).toEqual([account("card")]);
  });

  it("has no conditions when one rule has none", () => {
    const plan = planRuleMerge([rule({ conditions: [] }), rule({ conditions: [payee("apple")] })]);
    expect(plan.warnings).toEqual([]);
    expect(plan.conditions).toEqual([]);
  });

  it("warns when ALL rules with the same action differ in a way one rule can't express", () => {
    const plan = planRuleMerge([
      rule({ conditions: [account("card"), payee("apple")] }),
      rule({ conditions: [notes("icloud")] }),
    ]);
    expect(plan.warnings).toHaveLength(1);
    expect(plan.conditionsOp).toBe("or");
  });

  it("combines the actions of rules with the same conditions", () => {
    const plan = planRuleMerge([
      rule({ conditions: [payee("apple")], actions: [setCategory("tech")] }),
      rule({ conditions: [payee("apple")], actions: [{ field: "notes", op: "append-notes", value: " #apple" }] }),
    ]);
    expect(plan.warnings).toEqual([]);
    expect(plan.conditions).toEqual([payee("apple")]);
    expect(plan.actions).toHaveLength(2);
  });

  it("warns when rules with the same conditions set a field to different values", () => {
    const plan = planRuleMerge([
      rule({ conditions: [payee("apple")], actions: [setCategory("tech")] }),
      rule({ conditions: [payee("apple")], actions: [setCategory("gifts")] }),
    ]);
    expect(plan.warnings).toHaveLength(1);
  });

  it("warns when conditions and actions both differ", () => {
    const plan = planRuleMerge([
      rule({ conditions: [payee("apple")], actions: [setCategory("tech")] }),
      rule({ conditions: [payee("amazon")], actions: [setCategory("shopping")] }),
    ]);
    expect(plan.warnings).toHaveLength(1);
  });

  it("warns when the rules run in different stages", () => {
    const plan = planRuleMerge([
      rule({ stage: "pre", conditions: [payee("apple")] }),
      rule({ stage: "default", conditions: [payee("amazon")] }),
    ]);
    expect(plan.stage).toBe("default");
    expect(plan.warnings).toHaveLength(1);
  });
});
