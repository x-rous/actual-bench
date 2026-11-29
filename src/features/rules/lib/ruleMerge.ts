import { isValidOp } from "../utils/ruleFields";
import type { ConditionOrAction, ConditionsOp, Rule, RuleStage } from "@/types/entities";

type MergeSource = Pick<Rule, "stage" | "conditionsOp" | "conditions" | "actions">;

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

function sameParts(a: ConditionOrAction[], b: ConditionOrAction[]): boolean {
  const keysA = new Set(a.map(partKey));
  const keysB = new Set(b.map(partKey));
  return keysA.size === keysB.size && [...keysA].every((key) => keysB.has(key));
}

/** With one condition or none, ALL and ANY mean the same thing, so the operator is irrelevant. */
function effectiveOp(rule: MergeSource): ConditionsOp | null {
  return rule.conditions.length <= 1 ? null : rule.conditionsOp;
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

/**
 * Rules whose actions are the same, so the merged rule must match whatever any of them matched.
 * Returns null when no single rule can express that.
 */
function mergeSameActions(
  rules: MergeSource[]
): { conditionsOp: ConditionsOp; conditions: ConditionOrAction[] } | null {
  // A rule with no conditions already matches every transaction.
  if (rules.some((rule) => rule.conditions.length === 0)) {
    return { conditionsOp: "and", conditions: [] };
  }

  // Every rule matches on any one of its conditions: ANY of them all.
  if (rules.every((rule) => effectiveOp(rule) !== "and")) {
    const conditions = foldIntoOneOf(dedupe(rules.flatMap((rule) => rule.conditions)));
    return { conditionsOp: conditions.length > 1 ? "or" : "and", conditions };
  }

  // Some rule needs all of several conditions. That can still be one rule when every rule is a
  // set of ALL conditions sharing a common part, and they differ by at most one `is` / `is one of`
  // condition on the same field: (A and B) or (A and C) is A and (field is one of B, C).
  if (rules.some((rule) => effectiveOp(rule) === "or")) return null;

  const [first, ...rest] = rules;
  const common = dedupe(first.conditions).filter((part) =>
    rest.every((rule) => rule.conditions.some((other) => partKey(other) === partKey(part)))
  );
  const commonKeys = new Set(common.map(partKey));
  const residuals = rules.map((rule) =>
    dedupe(rule.conditions).filter((part) => !commonKeys.has(partKey(part)))
  );

  // A rule that is only the common part matches everything the others do, and more.
  if (residuals.some((residual) => residual.length === 0)) {
    return { conditionsOp: "and", conditions: common };
  }
  if (residuals.some((residual) => residual.length !== 1)) return null;

  const differing = residuals.map((residual) => residual[0]);
  if (differing.some((part) => oneOfValues(part) === null)) return null;
  const groupKey = oneOfGroupKey(differing[0]);
  if (differing.some((part) => oneOfGroupKey(part) !== groupKey)) return null;

  const merged = toOneOf(differing[0], differing.flatMap((part) => oneOfValues(part) ?? []));
  return { conditionsOp: "and", conditions: [...common, merged] };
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

/**
 * Proposes one rule that does what the given rules did together, and says why when it can't.
 *
 * Rules with the same conditions combine their actions; rules with the same actions combine their
 * conditions so that the merged rule matches whatever any original matched. Anything else has no
 * single-rule equivalent, so it keeps every condition and action and warns.
 */
export function planRuleMerge(rules: MergeSource[]): RuleMergePlan {
  const warnings: string[] = [];

  const stages = [...new Set(rules.map((rule) => rule.stage || "default"))];
  const stage: RuleStage = stages.length === 1 ? stages[0] : "default";
  if (stages.length > 1) {
    warnings.push(
      "These rules run in different stages. The merged rule runs in the Default stage, which can change the order rules apply in."
    );
  }

  const allActions = dedupe(rules.flatMap((rule) => structuredClone(rule.actions)));
  const [first] = rules;

  const sameConditions = rules.every(
    (rule) => sameParts(rule.conditions, first.conditions) && effectiveOp(rule) === effectiveOp(first)
  );
  if (sameConditions) {
    if (hasConflictingSets(allActions)) {
      warnings.push(
        "These rules set the same field to different values. Only one value can apply, so keep the action you want."
      );
    }
    return {
      stage,
      conditionsOp: effectiveOp(first) ?? first.conditionsOp,
      conditions: dedupe(structuredClone(first.conditions)),
      actions: allActions,
      warnings,
    };
  }

  const sameActions = rules.every((rule) => sameParts(rule.actions, first.actions));
  if (sameActions) {
    const merged = mergeSameActions(structuredClone(rules));
    if (merged) return { stage, ...merged, actions: allActions, warnings };

    warnings.push(
      "Some of these rules need several conditions to match at once, so no single rule can match exactly what they did. The merged rule matches ANY of the conditions, which covers more transactions than the originals."
    );
    return {
      stage,
      conditionsOp: "or",
      conditions: dedupe(rules.flatMap((rule) => structuredClone(rule.conditions))),
      actions: allActions,
      warnings,
    };
  }

  warnings.push(
    "These rules have different conditions and different actions, so no single rule can do what they did. The merged rule applies every action only when ALL of the conditions match."
  );
  return {
    stage,
    conditionsOp: "and",
    conditions: dedupe(rules.flatMap((rule) => structuredClone(rule.conditions))),
    actions: allActions,
    warnings,
  };
}
