import { isValidOp } from "../utils/ruleFields";
import type { ConditionOrAction, ConditionsOp, Rule, RuleStage } from "@/types/entities";

type MergeSource = Pick<Rule, "stage" | "conditionsOp" | "conditions" | "actions"> & { id?: string };

export type RuleMergePlan = {
  stage: RuleStage;
  conditionsOp: ConditionsOp;
  conditions: ConditionOrAction[];
  actions: ConditionOrAction[];
  /**
   * Why the proposed rule does not do exactly what the original rules did together. Empty when it
   * does, which is the only case where deleting the originals is safe to suggest.
   */
  warnings: string[];
};

function partKey(part: ConditionOrAction): string {
  return JSON.stringify({ field: part.field, op: part.op, value: part.value, options: part.options });
}

function dedupe(parts: ConditionOrAction[]): ConditionOrAction[] {
  const seen = new Set<string>();
  return parts.filter((part) => {
    const key = partKey(part);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/** Conditions are a set: their order and repeats never change what a rule matches. */
function sameConditionSet(a: ConditionOrAction[], b: ConditionOrAction[]): boolean {
  const keysA = new Set(a.map(partKey));
  const keysB = new Set(b.map(partKey));
  return keysA.size === keysB.size && [...keysA].every((key) => keysB.has(key));
}

/** Actions run in order, each on the result of the one before, so order and repeats matter. */
function sameActionSequence(a: ConditionOrAction[], b: ConditionOrAction[]): boolean {
  return a.length === b.length && a.every((part, index) => partKey(part) === partKey(b[index]));
}

/** With one condition, ALL and ANY mean the same thing, so the operator is irrelevant. */
function effectiveOp(rule: Pick<MergeSource, "conditions" | "conditionsOp">): ConditionsOp | null {
  return rule.conditions.length <= 1 ? null : rule.conditionsOp;
}

const STAGE_ORDER: Record<string, number> = { pre: 0, default: 1, post: 2 };

/** Actual's `OP_SCORES`: how specific each condition operator is, for ranking rules. */
const OP_SCORES: Record<string, number> = {
  is: 10,
  isNot: 10,
  oneOf: 9,
  notOneOf: 9,
  isapprox: 5,
  isbetween: 5,
  gt: 1,
  gte: 1,
  lt: 1,
  lte: 1,
  contains: 0,
  doesNotContain: 0,
  matches: 0,
  hasTags: 0,
  hasAnyTag: 0,
  hasNoneOfTags: 0,
  onBudget: 0,
  offBudget: 0,
};

const EXACT_OPS = new Set(["is", "isNot", "isapprox", "oneOf", "notOneOf"]);

/**
 * Actual's `computeScore`. Every condition counts, repeats included, and an unknown operator resets
 * the running total to 0, exactly as Actual's reduce does. Higher scores run later, so they win.
 */
function ruleScore(rule: Pick<MergeSource, "conditions">): number {
  const score = rule.conditions.reduce(
    (total, condition) => (OP_SCORES[condition.op] === undefined ? 0 : total + OP_SCORES[condition.op]),
    0
  );
  return rule.conditions.every((condition) => EXACT_OPS.has(condition.op)) ? score * 2 : score;
}

/**
 * Actual's `rankRules` comparison: by stage, then score, then id. Returns 0 when the order can't be
 * known (a rule without an id, such as one not yet created).
 */
function compareRunOrder(a: MergeSource, b: MergeSource): number {
  const stage = STAGE_ORDER[a.stage || "default"] - STAGE_ORDER[b.stage || "default"];
  if (stage !== 0) return stage;
  const score = ruleScore(a) - ruleScore(b);
  if (score !== 0) return score;
  if (a.id === undefined || b.id === undefined) return 0;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

/** The order Actual runs these rules in on a transaction they all match. */
function inRunOrder(rules: MergeSource[]): MergeSource[] {
  return [...rules].sort(compareRunOrder);
}

/** An action that leaves the transaction unchanged when it runs a second time. */
function isRepeatSafe(action: ConditionOrAction): boolean {
  if (action.op === "delete-transaction") return true;
  return action.op === "set" && !action.options?.template && !action.options?.formula;
}

/** Condition fields that also change when an action writes a field. */
const DERIVED_FIELDS: Record<string, string[]> = {
  category: ["category_group"],
  account: ["account_group"],
  payee: ["payee_name"],
  // Setting the payee by name also sets the payee id.
  payee_name: ["payee"],
};

/** An action that reads other fields of the transaction when it runs. */
function readsTransaction(action: ConditionOrAction): boolean {
  return Boolean(action.options?.template || action.options?.formula);
}

function writtenField(action: ConditionOrAction): string | undefined {
  return action.op === "append-notes" || action.op === "prepend-notes" ? "notes" : action.field;
}

/** Every field the actions change, including condition fields derived from them. */
function writtenFields(actions: ConditionOrAction[]): Set<string> {
  const changed = new Set<string>();
  for (const action of actions) {
    const field = writtenField(action);
    if (!field) continue;
    changed.add(field);
    for (const derived of DERIVED_FIELDS[field] ?? []) changed.add(derived);
  }
  return changed;
}

/** True when any of the actions writes a field one of the conditions reads. */
function actionsChangeConditions(actions: ConditionOrAction[], conditions: ConditionOrAction[]): boolean {
  const changed = writtenFields(actions);
  return conditions.some((condition) => condition.field !== undefined && changed.has(condition.field));
}

/**
 * Joins the rules' action sequences in run order, dropping only an action whose second run changes
 * nothing: a constant `set` repeating the value its field was last set to, or a second delete.
 * Everything else, including a repeated `set` after the field was changed again, is kept.
 */
function joinActionSequences(rules: MergeSource[]): ConditionOrAction[] {
  const lastWrite = new Map<string, string>();
  const out: ConditionOrAction[] = [];
  for (const action of rules.flatMap((rule) => rule.actions)) {
    const key = partKey(action);
    const field = action.op === "delete-transaction" ? "(delete)" : writtenField(action);
    if (field !== undefined && isRepeatSafe(action) && lastWrite.get(field) === key) continue;
    // Anything else this action changes is no longer at the value an earlier setter left it.
    for (const affected of writtenFields([action])) {
      if (affected !== field) lastWrite.delete(affected);
    }
    if (field !== undefined) lastWrite.set(field, key);
    out.push(action);
  }
  return out;
}

/** The values an `is` / `is one of` condition matches, or null when it is any other kind. */
function oneOfValues(part: ConditionOrAction): string[] | null {
  if (!part.field || !isValidOp(part.field, "oneOf")) return null;
  if (part.op === "is" && typeof part.value === "string" && part.value !== "") return [part.value];
  if (part.op === "oneOf" && Array.isArray(part.value)) return part.value;
  return null;
}

function oneOfGroupKey(part: ConditionOrAction): string {
  return JSON.stringify({ field: part.field, options: part.options });
}

/**
 * True when no transaction can match two of these condition groups: every condition is an `is` /
 * `is one of` on the same field, and no value appears in two groups. Text values compare without
 * case, as Actual does.
 */
function groupsAreDisjoint(groups: ConditionOrAction[][]): boolean {
  const all = groups.flat();
  if (all.length === 0 || all.some((part) => oneOfValues(part) === null)) return false;
  const key = oneOfGroupKey(all[0]);
  if (all.some((part) => oneOfGroupKey(part) !== key)) return false;

  const seen = new Set<string>();
  for (const group of groups) {
    const values = new Set(group.flatMap((part) => oneOfValues(part) ?? []).map((v) => v.toLowerCase()));
    for (const value of values) {
      if (seen.has(value)) return false;
    }
    for (const value of values) seen.add(value);
  }
  return true;
}

function toOneOf(template: ConditionOrAction, values: string[]): ConditionOrAction {
  const unique = [...new Set(values)];
  if (unique.length === 1) return { ...template, op: "is", value: unique[0] };
  return { ...template, op: "oneOf", value: unique };
}

/**
 * Under ANY, `field is a` OR `field is b` is `field is one of [a, b]`. Folds every group of two or
 * more such conditions on the same field into one, keeping the position of the group's first.
 */
function foldIntoOneOf(conditions: ConditionOrAction[]): ConditionOrAction[] {
  const groups = new Map<string, { index: number; values: string[]; count: number }>();
  conditions.forEach((part, index) => {
    const values = oneOfValues(part);
    if (!values) return;
    const key = oneOfGroupKey(part);
    const group = groups.get(key);
    if (group) {
      group.values.push(...values);
      group.count++;
    } else {
      groups.set(key, { index, values: [...values], count: 1 });
    }
  });

  const out: ConditionOrAction[] = [];
  conditions.forEach((part, index) => {
    const values = oneOfValues(part);
    const group = values ? groups.get(oneOfGroupKey(part)) : undefined;
    if (!group || group.count < 2) {
      out.push(part);
    } else if (group.index === index) {
      out.push(toOneOf(part, group.values));
    }
  });
  return out;
}

type MergedConditions = {
  conditionsOp: ConditionsOp;
  conditions: ConditionOrAction[];
  /** False only when no transaction could have matched two of the original rules. */
  canOverlap: boolean;
};

/**
 * Rules whose actions are the same, so the merged rule must match whatever any of them matched.
 * Returns null when no single rule can express that.
 */
function mergeSameActions(rules: MergeSource[]): MergedConditions | null {
  // Actual never runs a rule with no conditions, so it adds nothing to what the others match.
  const active = rules.filter((rule) => rule.conditions.length > 0);
  if (active.length === 0) return { conditionsOp: "and", conditions: [], canOverlap: false };

  // Every rule matches on any one of its conditions: ANY of them all.
  if (active.every((rule) => effectiveOp(rule) !== "and")) {
    const conditions = foldIntoOneOf(dedupe(active.flatMap((rule) => rule.conditions)));
    return {
      conditionsOp: conditions.length > 1 ? "or" : "and",
      conditions,
      canOverlap: !groupsAreDisjoint(active.map((rule) => rule.conditions)),
    };
  }

  // Some rule needs all of several conditions. That can still be one rule when every rule is a
  // set of ALL conditions sharing a common part, and they differ by at most one `is` / `is one of`
  // condition on the same field: (A and B) or (A and C) is A and (field is one of B, C).
  if (active.some((rule) => effectiveOp(rule) === "or")) return null;

  const [first, ...rest] = active;
  const common = dedupe(first.conditions).filter((part) =>
    rest.every((rule) => rule.conditions.some((other) => partKey(other) === partKey(part)))
  );
  const commonKeys = new Set(common.map(partKey));
  const residuals = active.map((rule) =>
    dedupe(rule.conditions).filter((part) => !commonKeys.has(partKey(part)))
  );

  // A rule that is only the common part matches everything the others do, and more.
  if (residuals.some((residual) => residual.length === 0)) {
    return { conditionsOp: "and", conditions: common, canOverlap: true };
  }
  if (residuals.some((residual) => residual.length !== 1)) return null;

  const differing = residuals.map((residual) => residual[0]);
  if (differing.some((part) => oneOfValues(part) === null)) return null;
  const groupKey = oneOfGroupKey(differing[0]);
  if (differing.some((part) => oneOfGroupKey(part) !== groupKey)) return null;

  const merged = toOneOf(differing[0], differing.flatMap((part) => oneOfValues(part) ?? []));
  return {
    conditionsOp: "and",
    conditions: [...common, merged],
    canOverlap: !groupsAreDisjoint(residuals),
  };
}

/**
 * Actual's rule indexes. Before running rules on a transaction it keeps only the rules whose first
 * condition on each of these fields could match it, by the imported payee's first letter or by the
 * payee, plus every rule with no `is` / `is one of` style condition on that field.
 */
const CANDIDATE_INDEXES = [
  { field: "imported_payee", firstChar: true },
  { field: "payee", firstChar: false },
] as const;
const INDEXED_OPS = new Set(["is", "isNot", "oneOf", "notOneOf"]);

/** The index keys a rule is filed under for one index, or "*" when it is checked on everything. */
function indexKeys(rule: MergeSource, index: (typeof CANDIDATE_INDEXES)[number]): Set<string> | "*" {
  const condition = rule.conditions.find((c) => c.field === index.field);
  if (!condition || !INDEXED_OPS.has(condition.op)) return "*";
  const values = Array.isArray(condition.value) ? condition.value : [condition.value];
  const keys = new Set<string>();
  for (const value of values) {
    if (typeof value !== "string" || value === "") return "*";
    keys.add(index.firstChar ? value[0].toLowerCase() : value.toLowerCase());
  }
  return keys;
}

/** True when Actual checks the rule on every transaction (filed under "*" on either index). */
function checkedOnEverything(rule: MergeSource): boolean {
  return CANDIDATE_INDEXES.some((index) => indexKeys(rule, index) === "*");
}

function sameIndexKeys(a: MergeSource, b: MergeSource): boolean {
  return CANDIDATE_INDEXES.every((index) => {
    const keysA = indexKeys(a, index);
    const keysB = indexKeys(b, index);
    if (keysA === "*" || keysB === "*") return keysA === keysB;
    return keysA.size === keysB.size && [...keysA].every((key) => keysB.has(key));
  });
}

/**
 * True when Actual checks the merged rule on exactly the transactions it checked each original on.
 * The merged rule can match through any original's conditions, so it must be checked wherever each
 * original was and nowhere else: either all of them are checked on everything, or they are filed
 * under the same keys.
 */
function checkedOnSameTransactions(originals: MergeSource[], merged: MergeSource): boolean {
  const active = originals.filter((rule) => rule.conditions.length > 0);
  if (checkedOnEverything(merged) && active.every(checkedOnEverything)) return true;
  return active.every((rule) => sameIndexKeys(rule, merged));
}

/** Two `set` actions on the same field with different values cannot both take effect. */
function hasConflictingSets(actions: ConditionOrAction[]): boolean {
  const byField = new Map<string, string>();
  for (const action of actions) {
    if (action.op !== "set" || !action.field) continue;
    const value = JSON.stringify(action.value);
    const seen = byField.get(action.field);
    if (seen !== undefined && seen !== value) return true;
    byField.set(action.field, value);
  }
  return false;
}

const RUNS_FEWER_TIMES =
  "A transaction that matched more than one of these rules had their actions applied once for each rule. The merged rule applies them once, and some of these actions (adding to notes, templates or formulas) give a different result when applied again.";

/**
 * Proposes one rule that does what the given rules did together, and says why when it can't.
 *
 * Rules with the same conditions combine their actions, in the order Actual ran them; rules with the
 * same actions combine their conditions so that the merged rule matches whatever any original
 * matched. Anything else has no single-rule equivalent, so it keeps every condition and action and
 * warns.
 */
export function planRuleMerge(sources: MergeSource[], others: MergeSource[] = []): RuleMergePlan {
  const rules = structuredClone(sources);
  const plan = proposeMerge(rules);
  const mergedRule: MergeSource = { ...plan };
  if (plan.conditions.length > 0 && !checkedOnSameTransactions(rules, mergedRule)) {
    plan.warnings.push(
      "Actual only checks a rule on transactions that fit its first payee and imported payee conditions. The merged rule is checked on different transactions than the originals were, so after an earlier rule changes the payee it can catch transactions they missed, or miss ones they caught."
    );
  }
  const reordered = rulesRunInNewOrder(rules, plan, others);
  if (reordered > 0) {
    plan.warnings.push(
      reordered === 1
        ? "Another rule that can match the same transactions and changes the same fields will now run in a different order against the merged rule, which can change the result."
        : `${reordered} other rules that can match the same transactions and change the same fields will now run in a different order against the merged rule, which can change the result.`
    );
  }
  return plan;
}

/** The rule conditions as alternatives: each one alone under ANY, all of them together under ALL. */
function conditionClauses(rule: Pick<MergeSource, "conditions" | "conditionsOp">): ConditionOrAction[][] {
  return effectiveOp(rule) === "or" ? rule.conditions.map((c) => [c]) : [rule.conditions];
}

/** True when both clauses require `is` / `is one of` values on the same field that never meet. */
function clausesExclude(a: ConditionOrAction[], b: ConditionOrAction[]): boolean {
  return a.some((x) => {
    const xValues = oneOfValues(x);
    if (!xValues) return false;
    const xSet = new Set(xValues.map((v) => v.toLowerCase()));
    return b.some((y) => {
      const yValues = oneOfValues(y);
      if (!yValues || oneOfGroupKey(x) !== oneOfGroupKey(y)) return false;
      return yValues.every((v) => !xSet.has(v.toLowerCase()));
    });
  });
}

/** False only when no transaction can match both rules. Actual never runs a rule with no conditions. */
function canBothMatch(
  a: Pick<MergeSource, "conditions" | "conditionsOp">,
  b: Pick<MergeSource, "conditions" | "conditionsOp">
): boolean {
  if (a.conditions.length === 0 || b.conditions.length === 0) return false;
  return conditionClauses(a).some((x) => conditionClauses(b).some((y) => !clausesExclude(x, y)));
}

/**
 * False only when the two rules can never both act on one transaction. Actual checks each rule
 * against the transaction as the rules before it left it, so a rule that writes a field the other's
 * conditions read can make it match even when their conditions start out disjoint.
 */
function canMeet(a: MergeSource, b: MergeSource): boolean {
  if (a.conditions.length === 0 || b.conditions.length === 0) return false;
  return (
    canBothMatch(a, b) ||
    actionsChangeConditions(a.actions, b.conditions) ||
    actionsChangeConditions(b.actions, a.conditions)
  );
}

function sharesFields(a: MergeSource, b: MergeSource): boolean {
  // A template or formula can read any field, so its result can depend on the other rule's writes.
  if ((a.actions.some(readsTransaction) && b.actions.length > 0) || (b.actions.some(readsTransaction) && a.actions.length > 0)) {
    return true;
  }
  const aWrites = writtenFields(a.actions);
  const bWrites = writtenFields(b.actions);
  const reads = (rule: MergeSource) => rule.conditions.flatMap((c) => (c.field ? [c.field] : []));
  return (
    [...aWrites].some((field) => bWrites.has(field)) ||
    reads(b).some((field) => aWrites.has(field)) ||
    reads(a).some((field) => bWrites.has(field))
  );
}

/**
 * Counts the other rules whose order against the merged rule differs from their order against an
 * original they could meet on a transaction. The merged rule has a new id and often a new score
 * (`is one of` ranks below `is`, and ANY adds its conditions' scores), so it can move past rules
 * that change the same fields, and the one that runs last wins.
 */
function rulesRunInNewOrder(originals: MergeSource[], plan: RuleMergePlan, others: MergeSource[]): number {
  const merged: MergeSource = {
    stage: plan.stage,
    conditionsOp: plan.conditionsOp,
    conditions: plan.conditions,
    actions: plan.actions,
  };
  return others.filter((other) => {
    if (!canMeet(merged, other) || !sharesFields(merged, other)) return false;
    // With no id yet the merged rule only has a known order when the stage or score decides it.
    const mergedOrder = Math.sign(compareRunOrder(merged, other));
    return originals.some((original) => {
      if (!canMeet(original, other)) return false;
      const originalOrder = Math.sign(compareRunOrder(original, other));
      return mergedOrder === 0 || originalOrder === 0 || mergedOrder !== originalOrder;
    });
  }).length;
}

function proposeMerge(rules: MergeSource[]): RuleMergePlan {
  const warnings: string[] = [];

  const stages = [...new Set(rules.map((rule) => rule.stage || "default"))];
  const stage: RuleStage = stages.length === 1 ? stages[0] : "default";
  if (stages.length > 1) {
    warnings.push(
      "These rules run in different stages. The merged rule runs in the Default stage, which can change the order rules apply in."
    );
  }

  const [first] = rules;

  const sameConditions = rules.every(
    (rule) => sameConditionSet(rule.conditions, first.conditions) && effectiveOp(rule) === effectiveOp(first)
  );
  if (sameConditions) {
    const ordered = inRunOrder(rules);
    const actions = joinActionSequences(ordered);
    const conditions = dedupe(first.conditions);

    if (hasConflictingSets(actions)) {
      warnings.push(
        "These rules set the same field to different values. Only one value can apply, so keep the action you want."
      );
    }
    // Each original ran only if the conditions still matched after the ones before it. When the
    // later rules add actions and something changes a field the conditions read, that may not hold.
    const joinsRules = !sameActionSequence(actions, ordered[0].actions);
    if (joinsRules && actionsChangeConditions(actions, conditions)) {
      warnings.push(
        "Some of these rules change a field their conditions check, so a later rule may not have matched after an earlier one ran. The merged rule always applies every action."
      );
    }
    // Between rules Actual refreshes values that follow from the ones changed (the category's group,
    // the payee's name). Inside one rule it doesn't, so a template or formula can read a stale value.
    if (joinsRules && actions.some(readsTransaction)) {
      warnings.push(
        "These rules use templates or formulas, which can read values another rule's actions changed. In one rule they may see those values before Actual updates them, so the result can differ."
      );
    }

    return {
      stage,
      conditionsOp: effectiveOp(first) ?? first.conditionsOp,
      conditions,
      actions,
      warnings,
    };
  }

  const sameActions = rules.every((rule) => sameActionSequence(rule.actions, first.actions));
  if (sameActions) {
    const actions = first.actions;
    const merged = mergeSameActions(rules);
    if (merged) {
      const { canOverlap, ...rest } = merged;
      // An action that writes a field the conditions read can make a transaction match another of
      // the rules after the first one ran, so it counts as an overlap too.
      const overlaps = canOverlap || actionsChangeConditions(actions, rules.flatMap((rule) => rule.conditions));
      if (overlaps && !actions.every(isRepeatSafe)) warnings.push(RUNS_FEWER_TIMES);
      return { stage, ...rest, actions, warnings };
    }

    warnings.push(
      "Some of these rules need several conditions to match at once, so no single rule can match exactly what they did. The merged rule matches ANY of the conditions, which covers more transactions than the originals."
    );
    return {
      stage,
      conditionsOp: "or",
      conditions: dedupe(rules.flatMap((rule) => rule.conditions)),
      actions,
      warnings,
    };
  }

  warnings.push(
    "These rules have different conditions and different actions, so no single rule can do what they did. The merged rule applies every action only when ALL of the conditions match."
  );
  return {
    stage,
    conditionsOp: "and",
    conditions: dedupe(rules.flatMap((rule) => rule.conditions)),
    actions: dedupe(rules.flatMap((rule) => rule.actions)),
    warnings,
  };
}
