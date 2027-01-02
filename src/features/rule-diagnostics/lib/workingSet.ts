import type { EntityMaps } from "@/features/rules/utils/rulePreview";
import type { Rule } from "@/types/entities";
import type { StagedMap } from "@/types/staged";
import type { WorkingSet } from "../types";

/**
 * Build a WorkingSet from the current staged-store snapshot.
 * Staged deletions are excluded, staged updates are reflected in their
 * new form, and staged-new rows are included.
 */
export function buildWorkingSet(
  stagedRules: StagedMap<Rule>,
  entityMaps: EntityMaps
): WorkingSet {
  const rules: Rule[] = [];
  for (const entry of Object.values(stagedRules)) {
    if (!entry.isDeleted) rules.push(entry.entity);
  }

  const groups = entityMaps.accountGroups;
  const entityExists = {
    payees: new Set<string>(),
    categories: new Set<string>(),
    accounts: new Set<string>(),
    categoryGroups: new Set<string>(),
    ...(groups ? { accountGroups: new Set(Object.keys(groups).filter((id) => !groups[id].isDeleted)) } : {}),
  };
  for (const [id, e] of Object.entries(entityMaps.payees)) {
    if (!e.isDeleted) entityExists.payees.add(id);
  }
  for (const [id, e] of Object.entries(entityMaps.categories)) {
    if (!e.isDeleted) entityExists.categories.add(id);
  }
  for (const [id, e] of Object.entries(entityMaps.accounts)) {
    if (!e.isDeleted) entityExists.accounts.add(id);
  }
  for (const [id, e] of Object.entries(entityMaps.categoryGroups)) {
    if (!e.isDeleted) entityExists.categoryGroups.add(id);
  }

  return { rules, entityMaps, entityExists };
}
