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
function effectiveOp(rule: MergeSource): ConditionsOp | null {
  return rule.conditions.length <= 1 ? null : rule.conditionsOp;
}

const STAGE_ORDER: Record<string, number> = { pre: 0, default: 1, post: 2 };

/**
 * The order Actual runs these rules in on a transaction they all match: by stage, then by id. Rules
 * merged on shared conditions score the same, so the id decides which one's actions came first.
 */
function inRunOrder(rules: MergeSource[]): MergeSource[] {
  return [...rules].sort((a, b) => {
    const stage = STAGE_ORDER[a.stage || "default"] - STAGE_ORDER[b.stage || "default"];
    if (stage !== 0) return stage;
    if (a.id === undefined || b.id === undefined) return 0;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });
}

/** An action that leaves the transaction unchanged when it runs a second time. */
function isRepeatSafe(action: ConditionOrAction): boolean {
  if (action.op === "delete-transaction") return true;
  return action.op === "set" && !action.options?.template && !action.options?.formula;
}

/** Condition fields that also change when an action writes a field. */
const DERIVED_FIELDS: Record<string, string[]> = {
  category: ["category_group"],
  payee: ["payee_name"],
};

/** True when any of the actions writes a field one of the conditions reads. */
function actionsChangeConditions(actions: ConditionOrAction[], conditions: ConditionOrAction[]): boolean {
  const changed = new Set<string>();
  for (const action of actions) {
    const field = action.op === "append-notes" || action.op === "prepend-notes" ? "notes" : action.field;
    if (!field) continue;
    changed.add(field);
    for (const derived of DERIVED_FIELDS[field] ?? []) changed.add(derived);
  }
  return conditions.some((condition) => condition.field !== undefined && changed.has(condition.field));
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
export function planRuleMerge(sources: MergeSource[]): RuleMergePlan {
  const rules = inRunOrder(structuredClone(sources));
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
    const actions = dedupe(rules.flatMap((rule) => rule.actions));
    const conditions = dedupe(first.conditions);

    if (hasConflictingSets(actions)) {
      warnings.push(
        "These rules set the same field to different values. Only one value can apply, so keep the action you want."
      );
    }
    const identicalActions = rules.every((rule) => sameActionSequence(rule.actions, first.actions));
    if (!identicalActions && actionsChangeConditions(actions, conditions)) {
      warnings.push(
        "Some of these rules change a field their conditions check, so a later rule may not have matched after an earlier one ran. The merged rule always applies every action."
      );
    }
    const repeated = rules
      .flatMap((rule) => dedupe(rule.actions))
      .filter((action) => !isRepeatSafe(action))
      .map(partKey);
    if (new Set(repeated).size < repeated.length) warnings.push(RUNS_FEWER_TIMES);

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
