"use client";

import { useEffect, useMemo, useState } from "react";
import { AlertCircle, Merge } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { useStagedStore } from "@/store/staged";
import { generateId } from "@/lib/uuid";
import { RuleEditorFields } from "./RuleEditorFields";
import { isSplitRule } from "../lib/splitActions";
import { DEFAULT_ACTION_FIELD, DEFAULT_CONDITION_FIELD } from "../utils/ruleFields";
import { useEntityOptionsMap } from "../hooks/useEntityOptions";
import {
  createEditorPart,
  createEditorParts,
  serializeRuleDraft,
  stripEditorParts,
  validateRuleDraft,
  type EditorPart,
} from "../lib/ruleEditor";
import { planRuleMerge } from "../lib/ruleMerge";
import type { ConditionOrAction, RuleStage, ConditionsOp } from "@/types/entities";
import { Checkbox } from "@/components/ui/checkbox";

type Props = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  ruleIds: string[];
  /** Pre-tick the "Delete original rules" checkbox when set (e.g. from the diagnostics duplicate-group flow). */
  defaultDeleteOriginals?: boolean;
  /** Called after a successful merge with the newly-staged rule's ID. Use for post-merge navigation. */
  onConfirmed?: (newRuleId: string) => void;
};


export function MergeRulesDialog({
  open,
  onOpenChange,
  ruleIds,
  defaultDeleteOriginals = false,
  onConfirmed,
}: Props) {
  const stageNew = useStagedStore((s) => s.stageNew);
  const stageDelete = useStagedStore((s) => s.stageDelete);
  const setMergeDependency = useStagedStore((s) => s.setMergeDependency);
  const pushUndo = useStagedStore((s) => s.pushUndo);
  const entityOptions = useEntityOptionsMap();

  const [stage, setStage] = useState<RuleStage>("default");
  const [conditionsOp, setConditionsOp] = useState<ConditionsOp>("and");
  const [conditions, setConditions] = useState<EditorPart[]>([]);
  const [actions, setActions] = useState<EditorPart[]>([]);
  const [deleteOriginals, setDeleteOriginals] = useState(defaultDeleteOriginals);
  // Whether "Delete originals" holds a choice the user made, rather than the default it opened with.
  const [deleteChosen, setDeleteChosen] = useState(false);
  const [mergeWarnings, setMergeWarnings] = useState<string[]>([]);
  // The proposed rule as it was planned, so edits made in the dialog can be told apart from it.
  const [plannedDraft, setPlannedDraft] = useState<string | null>(null);
  const [saveAttempted, setSaveAttempted] = useState(false);
  const [touchedConditionIds, setTouchedConditionIds] = useState<Set<string>>(new Set());
  const [touchedActionIds, setTouchedActionIds] = useState<Set<string>>(new Set());

  const validation = useMemo(
    () => validateRuleDraft({ stage, conditionsOp, conditions, actions }),
    [stage, conditionsOp, conditions, actions]
  );
  // The plan's warnings describe the rule it proposed. Once the draft is edited they no longer
  // cover it, so say so rather than let the originals be deleted on an unchecked rule.
  const draftEdited = useMemo(
    () =>
      plannedDraft !== null &&
      serializeRuleDraft({ stage, conditionsOp, conditions, actions }) !== plannedDraft,
    [plannedDraft, stage, conditionsOp, conditions, actions]
  );
  // The default only vouches for the proposed rule. Once it is edited, deleting the originals needs
  // the user's own tick.
  if (draftEdited && deleteOriginals && !deleteChosen) setDeleteOriginals(false);

  const hasBlockingErrors = useMemo(
    () =>
      validation.formErrors.length > 0 ||
      validation.conditionErrors.some((errors) => errors.length > 0) ||
      validation.actionErrors.some((errors) => errors.length > 0),
    [validation]
  );

  useEffect(() => {
    if (!open || ruleIds.length === 0) return;
    const stagedRules = useStagedStore.getState().rules;

    const hasScheduleGeneratedRule = ruleIds.some((id) =>
      stagedRules[id]?.entity.actions.some((action) => action.op === "link-schedule")
    );
    if (hasScheduleGeneratedRule) {
      toast.error("Schedule-generated rules cannot be merged. Manage them from the Schedules page.");
      onOpenChange(false);
      return;
    }

    // Merging flattens every rule's actions into one list. Two split rules would contribute two
    // allocations to the same split index, which is not a rule anyone meant to write — and the
    // right resolution depends on intent, so ask rather than guess.
    const hasSplitRule = ruleIds.some((id) => {
      const actions = stagedRules[id]?.entity.actions;
      return actions !== undefined && isSplitRule(actions);
    });
    if (hasSplitRule) {
      toast.error("Split rules cannot be merged. Edit them individually instead.");
      onOpenChange(false);
      return;
    }

    // Sync local editor state to the newly opened selection.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setSaveAttempted(false);
    setTouchedConditionIds(new Set());
    setTouchedActionIds(new Set());

    const rules = ruleIds
      .map((id) => stagedRules[id]?.entity)
      .filter((rule) => rule !== undefined);
    if (rules.length === 0) {
      toast.error("The selected rules are no longer available. Select them again.");
      onOpenChange(false);
      return;
    }

    // The rest of the working set, so the plan can tell when the merged rule's new rank changes
    // which of it and another rule runs last.
    const selected = new Set(ruleIds);
    const otherRules = Object.values(stagedRules)
      .filter((staged) => !staged.isDeleted && !selected.has(staged.entity.id))
      .map((staged) => staged.entity);
    const plan = planRuleMerge(rules, otherRules);

    setStage(plan.stage);
    setConditionsOp(plan.conditionsOp);
    const plannedConditions = createEditorParts(plan.conditions);
    const plannedActions = createEditorParts(plan.actions);
    setConditions(plannedConditions);
    setActions(plannedActions);
    setPlannedDraft(
      serializeRuleDraft({
        stage: plan.stage,
        conditionsOp: plan.conditionsOp,
        conditions: plannedConditions,
        actions: plannedActions,
      })
    );
    setMergeWarnings(plan.warnings);
    // Never suggest deleting the originals when the merged rule would not do what they did.
    setDeleteOriginals(defaultDeleteOriginals && plan.warnings.length === 0);
    setDeleteChosen(false);
  }, [open, onOpenChange, ruleIds, defaultDeleteOriginals]);

  function addCondition() {
    setConditions((prev) => [
      ...prev,
      createEditorPart({
        field: DEFAULT_CONDITION_FIELD,
        op: "is",
        value: "",
        type: "id",
      }),
    ]);
  }

  function addAction() {
    setActions((prev) => [
      ...prev,
      createEditorPart({
        field: DEFAULT_ACTION_FIELD,
        op: "set",
        value: "",
        type: "id",
      }),
    ]);
  }

  function updateCondition(clientId: string, condition: ConditionOrAction) {
    setConditions((prev) =>
      prev.map((entry) => (entry.clientId === clientId ? { ...entry, part: condition } : entry))
    );
  }

  function removeCondition(clientId: string) {
    setConditions((prev) => prev.filter((entry) => entry.clientId !== clientId));
  }

  function updateAction(clientId: string, action: ConditionOrAction) {
    setActions((prev) =>
      prev.map((entry) => (entry.clientId === clientId ? { ...entry, part: action } : entry))
    );
  }

  function removeAction(clientId: string) {
    setActions((prev) => prev.filter((entry) => entry.clientId !== clientId));
  }

  function markConditionTouched(clientId: string) {
    setTouchedConditionIds((prev) => {
      if (prev.has(clientId)) return prev;
      const next = new Set(prev);
      next.add(clientId);
      return next;
    });
  }

  function markActionTouched(clientId: string) {
    setTouchedActionIds((prev) => {
      if (prev.has(clientId)) return prev;
      const next = new Set(prev);
      next.add(clientId);
      return next;
    });
  }

  function handleConfirm() {
    setSaveAttempted(true);
    if (hasBlockingErrors) return;

    pushUndo();

    const newId = generateId();
    stageNew("rules", {
      id: newId,
      stage,
      conditionsOp,
      conditions: stripEditorParts(conditions),
      actions: stripEditorParts(actions),
    });

    if (deleteOriginals) {
      setMergeDependency(newId, ruleIds);
      for (const id of ruleIds) {
        stageDelete("rules", id);
      }
    }

    // Order matters: onConfirmed handles post-merge navigation; onOpenChange
    // then closes the dialog. The parent uses the order to suppress its
    // cancel-path navigation when a confirmation has already routed.
    onConfirmed?.(newId);
    onOpenChange(false);
    const suffix = deleteOriginals
      ? ` Original ${ruleIds.length} rules are staged for deletion and will be removed only after the merged rule is saved successfully.`
      : "";
    toast.success(`Merged ${ruleIds.length} rules into a new draft rule.${suffix}`);
  }

  const ruleCount = ruleIds.length;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className="flex max-h-[90vh] w-full flex-col gap-0 overflow-hidden p-0 sm:max-w-3xl"
        showCloseButton={false}
      >
        <DialogHeader className="shrink-0 border-b px-5 py-3.5">
          <DialogTitle>
            Merge {ruleCount} Rule{ruleCount !== 1 ? "s" : ""}
          </DialogTitle>
          <p className="mt-0.5 text-xs text-muted-foreground">
            Review and adjust the merged rule below, then confirm to stage it.
          </p>
        </DialogHeader>

        <RuleEditorFields
          stage={stage}
          conditionsOp={conditionsOp}
          conditions={conditions}
          actions={actions}
          entityOptions={entityOptions}
          validation={validation}
          showValidation={saveAttempted}
          touchedConditionIds={touchedConditionIds}
          touchedActionIds={touchedActionIds}
          compact
          onStageChange={setStage}
          onConditionsOpChange={setConditionsOp}
          onAddCondition={addCondition}
          onAddAction={addAction}
          onConditionChange={updateCondition}
          onConditionDelete={removeCondition}
          onConditionTouched={markConditionTouched}
          onActionChange={updateAction}
          onActionDelete={removeAction}
          onActionTouched={markActionTouched}
        >
          {(mergeWarnings.length > 0 || draftEdited) && (
            <div
              role="alert"
              className="flex gap-2 rounded-md border border-amber-200 bg-amber-50 px-3 py-2.5 text-xs text-amber-800 dark:border-amber-900/50 dark:bg-amber-950/20 dark:text-amber-400"
            >
              <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              <div className="space-y-1">
                {mergeWarnings.length > 0 && (
                  <p className="font-medium">This merged rule will not work exactly like the originals.</p>
                )}
                {mergeWarnings.map((warning) => (
                  <p key={warning}>{warning}</p>
                ))}
                {draftEdited && (
                  <p className={mergeWarnings.length === 0 ? "font-medium" : undefined}>
                    You changed the proposed rule, so check it still does what the original rules did
                    before deleting them.
                  </p>
                )}
              </div>
            </div>
          )}
          <div className="space-y-3 rounded-md border border-border p-4">
            <div className="flex items-center gap-2.5">
              <Checkbox
                id="merge-delete-originals"
                checked={deleteOriginals}
                onCheckedChange={(checked) => {
                  setDeleteChosen(true);
                  setDeleteOriginals(checked);
                }}
              />
              <label
                htmlFor="merge-delete-originals"
                className="cursor-pointer select-none text-xs font-medium"
              >
                Delete original {ruleCount} rule{ruleCount !== 1 ? "s" : ""} after merging
              </label>
            </div>
            <p className="text-xs text-muted-foreground">
              Default is to keep the originals. You can delete them manually at any time.
            </p>
            {deleteOriginals && (
              <div className="flex gap-2 rounded-md border border-amber-200 bg-amber-50 px-3 py-2.5 text-xs text-amber-800 dark:border-amber-900/50 dark:bg-amber-950/20 dark:text-amber-400">
                <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                <p>
                  When you save, the new merged rule will be created on the server{" "}
                  <strong>first</strong>. The original {ruleCount} rule
                  {ruleCount !== 1 ? "s" : ""} will only be deleted if the new rule is
                  created successfully. If the creation fails, the originals are automatically
                  restored so no data is lost.
                </p>
              </div>
            )}
          </div>
        </RuleEditorFields>

        <div className="shrink-0 flex items-center justify-end gap-2 border-t px-5 py-3">
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button onClick={handleConfirm}>
            <Merge className="mr-1.5 h-3.5 w-3.5" />
            Create Merged Rule
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
