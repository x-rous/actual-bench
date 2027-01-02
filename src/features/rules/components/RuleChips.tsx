"use client";

import {
  ACTION_FIELDS,
  ACTION_OPS,
  ALLOCATION_METHODS,
  CONDITION_FIELDS,
  conditionDisplayField,
  conditionValueKind,
  friendlyOp,
  isAllocationMethod,
} from "../utils/ruleFields";
import { splitIndexOf } from "../lib/splitActions";
import { valueToString, isRecurConfig } from "../utils/rulePreview";
import type { EntityMaps } from "../utils/rulePreview";
import type { ConditionOrAction } from "@/types/entities";
import { cn } from "@/lib/utils";
import { recurSummary } from "@/features/schedules/lib/recurSummary";

// ─── Helpers ──────────────────────────────────────────────────────────────────

/** True when the field resolves to a named entity (payee, category, account, group). */
function isEntityField(field: string, fieldDefs: typeof CONDITION_FIELDS | typeof ACTION_FIELDS): boolean {
  return !!fieldDefs[field]?.entity;
}

// ─── Entity resolution ────────────────────────────────────────────────────────

const DELETED_LABELS: Record<"payee" | "category" | "account" | "categoryGroup" | "accountGroup", string> = {
  payee:         "[deleted payee]",
  category:      "[deleted category]",
  account:       "[deleted account]",
  categoryGroup: "[deleted group]",
  accountGroup:  "[deleted group]",
};

type ResolvedValue = { label: string; missing: boolean };

function resolveEntityName(
  id: string,
  entity: "payee" | "category" | "account" | "categoryGroup" | "accountGroup",
  maps: EntityMaps
): ResolvedValue {
  let staged: { entity: { name: string }; isDeleted: boolean } | undefined;
  if (entity === "payee")         staged = maps.payees[id];
  else if (entity === "category") staged = maps.categories[id];
  else if (entity === "account")  staged = maps.accounts[id];
  else if (entity === "categoryGroup") staged = maps.categoryGroups[id];
  // Not read, as on a server without account groups: nothing can be said of it.
  else if (!maps.accountGroups)   return { label: id, missing: false };
  else                            staged = maps.accountGroups[id];

  if (!staged || staged.isDeleted) {
    return { label: DELETED_LABELS[entity], missing: true };
  }
  return { label: staged.entity.name, missing: false };
}

function resolveScalar(
  id: string,
  field: string,
  maps: EntityMaps,
  fieldDefs: typeof CONDITION_FIELDS | typeof ACTION_FIELDS
): ResolvedValue {
  const def = fieldDefs[field];
  if (def?.entity && id) return resolveEntityName(id, def.entity, maps);
  if (def?.type === "number" && id !== "" && !isNaN(Number(id))) {
    return { label: Number(id).toFixed(2), missing: false };
  }
  return { label: id, missing: false };
}

function resolveValues(
  field: string,
  value: ConditionOrAction["value"],
  maps: EntityMaps,
  fieldDefs: typeof CONDITION_FIELDS | typeof ACTION_FIELDS
): ResolvedValue[] {
  // Date conditions in schedule-linked rules carry a RecurConfig object as their value.
  if (field === "date" && isRecurConfig(value)) {
    const summary = recurSummary(value);
    return [{ label: summary || "recurring", missing: false }];
  }

  if (Array.isArray(value)) {
    return value.filter(Boolean).map((v) => resolveScalar(String(v), field, maps, fieldDefs));
  }
  const scalar = valueToString(value);
  if (!scalar) return [];
  return [resolveScalar(scalar, field, maps, fieldDefs)];
}

// ─── ConditionChip ────────────────────────────────────────────────────────────

export function ConditionChip({
  condition,
  maps,
}: {
  condition: ConditionOrAction;
  maps: EntityMaps;
}) {
  const field = condition.field ?? "";
  // An amount condition carrying inflow/outflow options reads as its own field, as in Actual.
  const displayField = conditionDisplayField(field, condition.options);
  const fieldDef = CONDITION_FIELDS[displayField];
  const fieldLabel = fieldDef?.label ?? field;
  const opLabel = friendlyOp(condition.op, fieldDef?.type);
  // "contains" and "matches" compare the id itself, so their text is shown as it is.
  const isEntity = isEntityField(field, CONDITION_FIELDS) && conditionValueKind(field, condition.op) !== "text";
  const resolvedValues = isEntity || !isEntityField(field, CONDITION_FIELDS) ? resolveValues(field, condition.value, maps, CONDITION_FIELDS) : [{ label: valueToString(condition.value), missing: false }];

  return (
    <div className="flex items-center gap-1 flex-wrap">
      {/* Field - indigo */}
      <span className="rounded px-1 py-0.5 text-[11px] font-semibold bg-indigo-50 text-indigo-700 dark:bg-indigo-950/30 dark:text-indigo-400">
        {fieldLabel}
      </span>
      {/* Op - muted */}
      <span className="text-[11px] text-muted-foreground">{opLabel}</span>
      {/* Values - amber for missing refs, sky for entity references, emerald for plain strings */}
      {resolvedValues.map(({ label, missing }, i) => (
        <span key={i} className={cn(
          "rounded px-1 py-0.5 text-[11px] font-medium",
          missing
            ? "bg-destructive/10 text-destructive dark:bg-destructive/20"
            : isEntity
              ? "bg-sky-50 text-sky-700 dark:bg-sky-950/30 dark:text-sky-400"
              : "bg-emerald-50 text-emerald-700 dark:bg-emerald-950/30 dark:text-emerald-400"
        )}>
          {label}
          {i < resolvedValues.length - 1 && (
            <span className={missing ? "text-destructive ml-0.5" : isEntity ? "text-sky-500 ml-0.5" : "text-emerald-500 ml-0.5"}>,</span>
          )}
        </span>
      ))}
    </div>
  );
}

// ─── ActionChip ───────────────────────────────────────────────────────────────

/** "Split 2" marker shown on any action that targets a split child rather than the parent. */
function SplitBadge({ index }: { index: number }) {
  if (index <= 0) return null;
  return (
    <span className="rounded px-1 py-0.5 text-[11px] font-semibold bg-primary/10 text-primary">
      Split {index}
    </span>
  );
}

export function ActionChip({
  action,
  maps,
}: {
  action: ConditionOrAction;
  maps: EntityMaps;
}) {
  const op = action.op ?? "set";
  const opLabel = ACTION_OPS[op]?.label ?? op;
  const splitIndex = splitIndexOf(action);

  // Allocate — how much of the transaction this split takes
  if (op === "set-split-amount") {
    const method = action.options?.method;
    const methodLabel = isAllocationMethod(method) ? ALLOCATION_METHODS[method] : "no method set";
    const amountLabel =
      method === "fixed-amount" && typeof action.value === "number"
        ? action.value.toFixed(2)
        : method === "fixed-percent" && typeof action.value === "number"
        ? `${action.value}%`
        : method === "formula"
        ? action.options?.formula ?? ""
        : "";
    return (
      <div className="flex items-center gap-1 flex-wrap">
        <SplitBadge index={splitIndex} />
        <span className="rounded px-1 py-0.5 text-[11px] font-medium bg-muted text-muted-foreground">
          allocate
        </span>
        <span
          className={cn(
            "rounded px-1 py-0.5 text-[11px] font-medium",
            isAllocationMethod(method)
              ? "bg-emerald-50 text-emerald-700 dark:bg-emerald-950/30 dark:text-emerald-400"
              : "bg-destructive/10 text-destructive dark:bg-destructive/20"
          )}
        >
          {methodLabel}
        </span>
        {amountLabel && (
          <span className="rounded px-1 py-0.5 text-[11px] font-medium bg-emerald-50 text-emerald-700 dark:bg-emerald-950/30 dark:text-emerald-400">
            {amountLabel}
          </span>
        )}
      </div>
    );
  }

  // Delete transaction — op badge only
  if (op === "delete-transaction") {
    return (
      <div className="flex items-center gap-1 flex-wrap">
        <span className="rounded px-1 py-0.5 text-[11px] font-medium bg-muted text-muted-foreground">
          {opLabel}
        </span>
      </div>
    );
  }

  // Prepend / append notes — op badge + value (field is implicit)
  if (op === "prepend-notes" || op === "append-notes") {
    const displayValue = valueToString(action.value);
    return (
      <div className="flex items-center gap-1 flex-wrap">
        <SplitBadge index={splitIndex} />
        <span className="rounded px-1 py-0.5 text-[11px] font-medium bg-muted text-muted-foreground">
          {opLabel}
        </span>
        <span className="rounded px-1 py-0.5 text-[11px] font-medium bg-emerald-50 text-emerald-700 dark:bg-emerald-950/30 dark:text-emerald-400">
          {displayValue || <span className="italic opacity-60">empty</span>}
        </span>
      </div>
    );
  }

  const field = action.field ?? "";

  // Link-schedule — read-only badge resolving the schedule name
  if (op === "link-schedule") {
    const scheduleId = valueToString(action.value);
    const staged = maps.schedules?.[scheduleId];
    const scheduleMissing = !staged || staged.isDeleted;
    const scheduleName = scheduleMissing ? "[deleted schedule]" : staged.entity.name;
    return (
      <div className="flex items-center gap-1 flex-wrap">
        <span className="rounded px-1 py-0.5 text-[11px] font-medium bg-muted text-muted-foreground">
          linked to schedule
        </span>
        <span className="text-[11px] text-muted-foreground">→</span>
        <span className={cn(
          "rounded px-1 py-0.5 text-[11px] font-medium",
          scheduleMissing
            ? "bg-destructive/10 text-destructive dark:bg-destructive/20"
            : "bg-sky-50 text-sky-700 dark:bg-sky-950/30 dark:text-sky-400"
        )}>
          {scheduleName}
        </span>
      </div>
    );
  }

  const fieldLabel = ACTION_FIELDS[field]?.label ?? field;
  const template = action.options?.template;
  const formula = action.options?.formula;
  const fieldDef = ACTION_FIELDS[field];

  // Template mode
  if (template !== undefined) {
    return (
      <div className="flex items-center gap-1 flex-wrap">
        <SplitBadge index={splitIndex} />
        <span className="rounded px-1 py-0.5 text-[11px] font-medium bg-muted text-muted-foreground">
          set
        </span>
        <span className="rounded px-1 py-0.5 text-[11px] font-semibold bg-violet-50 text-violet-700 dark:bg-violet-950/30 dark:text-violet-400">
          {fieldLabel}
        </span>
        <span className="text-[11px] text-muted-foreground">template:</span>
        <span className="rounded px-1 py-0.5 text-[11px] font-mono bg-amber-50 text-amber-700 dark:bg-amber-950/30 dark:text-amber-400">
          {template || <span className="italic opacity-60">empty template</span>}
        </span>
      </div>
    );
  }

  // Formula mode
  if (formula !== undefined) {
    return (
      <div className="flex items-center gap-1 flex-wrap">
        <SplitBadge index={splitIndex} />
        <span className="rounded px-1 py-0.5 text-[11px] font-medium bg-muted text-muted-foreground">
          set
        </span>
        <span className="rounded px-1 py-0.5 text-[11px] font-semibold bg-violet-50 text-violet-700 dark:bg-violet-950/30 dark:text-violet-400">
          {fieldLabel}
        </span>
        <span className="text-[11px] text-muted-foreground">formula:</span>
        <span className="rounded px-1 py-0.5 text-[11px] font-mono bg-amber-50 text-amber-700 dark:bg-amber-950/30 dark:text-amber-400">
          {formula || <span className="italic opacity-60">empty formula</span>}
        </span>
      </div>
    );
  }

  // Boolean field — show Yes/No
  let resolvedValues: ResolvedValue[];
  if (fieldDef?.type === "boolean") {
    const boolVal = action.value === true || action.value === "true";
    resolvedValues = [{ label: boolVal ? "Yes" : "No", missing: false }];
  } else {
    resolvedValues = resolveValues(field, action.value, maps, ACTION_FIELDS);
  }
  const isEntity = isEntityField(field, ACTION_FIELDS);

  return (
    <div className="flex items-center gap-1 flex-wrap">
      <SplitBadge index={splitIndex} />
      <span className="rounded px-1 py-0.5 text-[11px] font-medium bg-muted text-muted-foreground">
        set
      </span>
      <span className="rounded px-1 py-0.5 text-[11px] font-semibold bg-violet-50 text-violet-700 dark:bg-violet-950/30 dark:text-violet-400">
        {fieldLabel}
      </span>
      <span className="text-[11px] text-muted-foreground">→</span>
      {resolvedValues.map(({ label, missing }, i) => (
        <span key={i} className={cn(
          "rounded px-1 py-0.5 text-[11px] font-medium",
          missing
            ? "bg-destructive/10 text-destructive dark:bg-destructive/20"
            : isEntity
              ? "bg-sky-50 text-sky-700 dark:bg-sky-950/30 dark:text-sky-400"
              : "bg-emerald-50 text-emerald-700 dark:bg-emerald-950/30 dark:text-emerald-400"
        )}>
          {label}
          {i < resolvedValues.length - 1 && (
            <span className={missing ? "text-destructive ml-0.5" : isEntity ? "text-sky-500 ml-0.5" : "text-emerald-500 ml-0.5"}>,</span>
          )}
        </span>
      ))}
    </div>
  );
}
