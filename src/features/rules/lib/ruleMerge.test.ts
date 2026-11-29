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

  it("checks for overlap on the differing condition when factoring out shared ALL conditions", () => {
    const append: ConditionOrAction = { field: "notes", op: "append-notes", value: " #tech" };
    const disjoint = planRuleMerge([
      rule({ conditions: [account("card"), payee("apple")], actions: [append] }),
      rule({ conditions: [account("card"), payee("amazon")], actions: [append] }),
    ]);
    expect(disjoint.warnings).toEqual([]);

    const overlapping = planRuleMerge([
      rule({ conditions: [account("card"), payee("apple")], actions: [append] }),
      rule({
        conditions: [account("card"), { field: "payee", op: "oneOf", value: ["apple", "amazon"], type: "id" }],
        actions: [append],
      }),
    ]);
    expect(overlapping.conditions).toEqual([
      account("card"),
      { field: "payee", op: "oneOf", value: ["apple", "amazon"], type: "id" },
    ]);
    expect(overlapping.warnings).toHaveLength(1);
  });

  it("keeps only the shared conditions when one rule is exactly them", () => {
    const plan = planRuleMerge([
      rule({ conditions: [account("card")] }),
      rule({ conditions: [account("card"), payee("amazon")] }),
    ]);
    expect(plan.warnings).toEqual([]);
    expect(plan.conditions).toEqual([account("card")]);
  });

  it("keeps the working rule's conditions when another rule has none, since Actual never runs that one", () => {
    const plan = planRuleMerge([rule({ conditions: [] }), rule({ conditions: [payee("apple")] })]);
    expect(plan.warnings).toEqual([]);
    expect(plan.conditions).toEqual([payee("apple")]);
  });

  it("treats the same actions in a different order as different actions", () => {
    const setNotes: ConditionOrAction = { field: "notes", op: "set", value: "base" };
    const appendBang: ConditionOrAction = { field: "notes", op: "append-notes", value: "!" };
    const plan = planRuleMerge([
      rule({ conditions: [payee("apple")], actions: [setNotes, appendBang] }),
      rule({ conditions: [payee("amazon")], actions: [appendBang, setNotes] }),
    ]);
    expect(plan.warnings).toHaveLength(1);
  });

  it("warns when overlapping rules share an action that changes the result when applied twice", () => {
    const append: ConditionOrAction = { field: "notes", op: "append-notes", value: " #tech" };
    const plan = planRuleMerge([
      rule({ conditions: [account("card")], actions: [append] }),
      rule({ conditions: [payee("apple")], actions: [append] }),
    ]);
    expect(plan.warnings).toHaveLength(1);
  });

  it("allows that action when no transaction can match two of the rules", () => {
    const append: ConditionOrAction = { field: "notes", op: "append-notes", value: " #tech" };
    const plan = planRuleMerge([
      rule({ conditions: [payee("apple")], actions: [append] }),
      rule({ conditions: [payee("amazon")], actions: [append] }),
    ]);
    expect(plan.warnings).toEqual([]);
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

  it("orders combined actions the way Actual ran the rules: by id", () => {
    const append: ConditionOrAction = { field: "notes", op: "append-notes", value: " #apple" };
    const plan = planRuleMerge([
      rule({ id: "b", conditions: [payee("apple")], actions: [append] }),
      rule({ id: "a", conditions: [payee("apple")], actions: [setCategory("tech")] }),
    ]);
    expect(plan.actions).toEqual([setCategory("tech"), append]);
  });

  it("warns when one rule's action changes a field the shared conditions check", () => {
    const seed = notes("seed");
    const plan = planRuleMerge([
      rule({ id: "a", conditions: [seed], actions: [{ field: "notes", op: "set", value: "done" }] }),
      rule({ id: "b", conditions: [seed], actions: [setCategory("tech")] }),
    ]);
    expect(plan.warnings).toHaveLength(1);
  });

  it("keeps an action both rules with the same conditions applied, when applying it twice differs", () => {
    const append: ConditionOrAction = { field: "notes", op: "append-notes", value: " #apple" };
    const plan = planRuleMerge([
      rule({ id: "a", conditions: [payee("apple")], actions: [append] }),
      rule({ id: "b", conditions: [payee("apple")], actions: [append, setCategory("tech")] }),
    ]);
    expect(plan.warnings).toEqual([]);
    expect(plan.actions).toEqual([append, append, setCategory("tech")]);
  });

  it("keeps a repeated set when the field changed in between", () => {
    const setBase: ConditionOrAction = { field: "notes", op: "set", value: "base" };
    const append: ConditionOrAction = { field: "notes", op: "append-notes", value: "!" };
    const prepend: ConditionOrAction = { field: "notes", op: "prepend-notes", value: "?" };
    const plan = planRuleMerge([
      rule({ id: "a", conditions: [payee("apple")], actions: [setBase, append] }),
      rule({ id: "b", conditions: [payee("apple")], actions: [setBase, prepend] }),
    ]);
    expect(plan.actions).toEqual([setBase, append, setBase, prepend]);
  });

  it("drops a constant set that repeats the value its field already has", () => {
    const plan = planRuleMerge([
      rule({ id: "a", conditions: [payee("apple")], actions: [setCategory("tech")] }),
      rule({ id: "b", conditions: [payee("apple")], actions: [setCategory("tech")] }),
    ]);
    expect(plan.actions).toEqual([setCategory("tech")]);
  });

  it("orders the originals by score before id, as Actual does", () => {
    const double: ConditionOrAction = { field: "amount", op: "set", value: 0, options: { formula: "=amount*2" } };
    const addOne: ConditionOrAction = { field: "amount", op: "set", value: 0, options: { formula: "=amount+1" } };
    const plan = planRuleMerge([
      // Same condition set, but the repeated condition gives "a" the higher score, so "b" runs first.
      rule({ id: "a", conditions: [payee("apple"), account("card"), payee("apple")], actions: [double] }),
      rule({ id: "b", conditions: [payee("apple"), account("card")], actions: [addOne] }),
    ]);
    expect(plan.actions).toEqual([addOne, double]);
  });

  it("warns when the merged rule's new rank moves it past another rule changing the same field", () => {
    const other = rule({
      id: "other",
      conditions: [
        { field: "payee", op: "oneOf", value: ["apple", "amazon"], type: "id" },
        account("card"),
        notes("seed"),
      ],
      actions: [setCategory("gifts")],
    });
    const plan = planRuleMerge(
      [rule({ id: "a", conditions: [payee("apple")] }), rule({ id: "b", conditions: [payee("amazon")] })],
      [other]
    );
    expect(plan.warnings).toHaveLength(1);
  });

  it("warns when another rule, disjoint at first, changes a field the merged conditions read", () => {
    // Before the merge this rule (score 19) ran before the Apple rule (20) and its new payee made
    // the Apple rule match; the merged rule (18) now runs first and misses it.
    const other = rule({
      id: "other",
      conditions: [
        { field: "payee", op: "oneOf", value: ["walmart", "target"], type: "id" },
        account("card"),
        notes("seed"),
      ],
      actions: [{ field: "payee", op: "set", value: "apple", type: "id" }],
    });
    const plan = planRuleMerge(
      [rule({ id: "a", conditions: [payee("apple")] }), rule({ id: "b", conditions: [payee("amazon")] })],
      [other]
    );
    expect(plan.warnings).toHaveLength(1);
  });

  it("keeps a repeated payee-name set when the payee changed in between", () => {
    const setName: ConditionOrAction = { field: "payee_name", op: "set", value: "Apple" };
    const setPayee: ConditionOrAction = { field: "payee", op: "set", value: "walmart", type: "id" };
    const plan = planRuleMerge([
      rule({ id: "a", conditions: [account("card")], actions: [setName, setPayee] }),
      rule({ id: "b", conditions: [account("card")], actions: [setName] }),
    ]);
    expect(plan.actions).toEqual([setName, setPayee, setName]);
  });

  it("counts a template reading the merged rule's writes when checking other rules", () => {
    const setAmount: ConditionOrAction = { field: "amount", op: "set", value: 1000 };
    const other = rule({
      id: "other",
      conditions: [
        { field: "payee", op: "oneOf", value: ["apple", "x"], type: "id" },
        account("card"),
        notes("seed"),
      ],
      actions: [{ field: "notes", op: "set", value: "", options: { template: "{{amount}}" } }],
    });
    const plan = planRuleMerge(
      [
        rule({ id: "a", conditions: [payee("apple")], actions: [setAmount] }),
        rule({ id: "b", conditions: [payee("amazon")], actions: [setAmount] }),
      ],
      [other]
    );
    expect(plan.warnings).toHaveLength(1);
  });

  it("warns when the merged rule is checked on fewer transactions than an original", () => {
    const plan = planRuleMerge([
      rule({ conditions: [{ field: "imported_payee", op: "is", value: "Cloud", type: "string" }] }),
      rule({ conditions: [payee("apple")] }),
    ]);
    expect(plan.conditionsOp).toBe("or");
    expect(plan.warnings).toHaveLength(1);
  });

  it("warns when the merged rule is checked on transactions none of the originals were", () => {
    const importedPayee = (value: string): ConditionOrAction => ({
      field: "imported_payee",
      op: "is",
      value,
      type: "string",
    });
    const plan = planRuleMerge([
      rule({ conditionsOp: "or", conditions: [importedPayee("Cloud"), payee("apple")] }),
      rule({ conditionsOp: "or", conditions: [importedPayee("Market"), payee("amazon")] }),
    ]);
    expect(plan.warnings).toHaveLength(1);
  });

  it("warns when joined actions include a template that may read another rule's changes", () => {
    const plan = planRuleMerge([
      rule({ id: "a", conditions: [account("card")], actions: [setCategory("g2-category")] }),
      rule({
        id: "b",
        conditions: [account("card")],
        actions: [{ field: "notes", op: "set", value: "", options: { template: "{{category_group}}" } }],
      }),
    ]);
    expect(plan.warnings).toHaveLength(1);
  });

  it("ignores other rules that can't match the same transactions", () => {
    const other = rule({ id: "other", conditions: [payee("walmart")], actions: [setCategory("food")] });
    const plan = planRuleMerge(
      [rule({ id: "a", conditions: [payee("apple")] }), rule({ id: "b", conditions: [payee("amazon")] })],
      [other]
    );
    expect(plan.warnings).toEqual([]);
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
