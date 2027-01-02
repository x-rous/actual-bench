"use client";

import { Fragment, useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import { usePersistedFilters } from "@/hooks/usePersistedFilters";
import { useRouter } from "next/navigation";
import { useHighlight } from "@/hooks/useHighlight";
import { useTableSelection } from "@/hooks/useTableSelection";
import { Pencil, Trash2, RotateCcw, Copy, AlertTriangle, CalendarDays, RefreshCw } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import type { ConfirmState } from "@/components/ui/confirm-dialog";
import { cn } from "@/lib/utils";
import { useStagedStore } from "@/store/staged";
import { useKnownAccountGroups } from "@/features/accounts/hooks/useAccountGroups";
import { generateId } from "@/lib/uuid";
import { buildRuleDeleteWarning, buildRuleBulkDeleteWarning } from "@/lib/usageWarnings";
import { rulePreview } from "../utils/rulePreview";
import type { EntityMaps } from "../utils/rulePreview";
import { STAGE_LABELS } from "../utils/ruleFields";
import { isScheduleLinkedRule, matchesActionTypeFilter } from "../lib/ruleFilters";
import { findRuleIssues, missingReferenceLabel, RULE_ISSUE_LABELS } from "../lib/ruleHealth";
import { FilterBar } from "./FilterBar";
import type { StageFilter, ActionTypeFilter } from "./FilterBar";
import { ConditionChip, ActionChip } from "./RuleChips";
import type { StagedEntity } from "@/types/staged";
import type { Rule } from "@/types/entities";
import { Checkbox } from "@/components/ui/checkbox";

// ─── Helpers ──────────────────────────────────────────────────────────────────

/** Empty or missing stage is treated as "default". */
function normalizeStage(stage: string | null | undefined): string {
  return stage || "default";
}

function stageBadgeVariant(stage: string) {
  if (stage === "pre") return "status-warning" as const;
  if (stage === "post") return "status-inactive" as const;
  return "status-active" as const;
}

function isScheduleGeneratedRule(rule: Rule | null | undefined): boolean {
  // Shared with the action-type filter so the badge on a row and the filter that
  // selects it cannot disagree.
  return !!rule && isScheduleLinkedRule(rule.actions);
}

// ─── RulesTable ───────────────────────────────────────────────────────────────

type Props = {
  onEdit: (id: string) => void;
  /** Called with the selected rule IDs when the user clicks "Merge selected". */
  onMerge: (ids: string[]) => void;
  /** When set, only rules that reference this payee ID in a condition or action are shown. */
  payeeId?: string | null;
  /** When set, only rules that reference this category ID in a condition or action are shown. */
  categoryId?: string | null;
  /** When set, only rules that reference this account ID in a condition or action are shown. */
  accountId?: string | null;
};

export function RulesTable({ onEdit, onMerge, payeeId, categoryId, accountId }: Props) {
  const [confirmDialog, setConfirmDialog] = useState<ConfirmState | null>(null);

  const stagedRules = useStagedStore((s) => s.rules);
  const payees = useStagedStore((s) => s.payees);
  const categories = useStagedStore((s) => s.categories);
  const accounts = useStagedStore((s) => s.accounts);
  const categoryGroups = useStagedStore((s) => s.categoryGroups);
  const accountGroups = useKnownAccountGroups();
  const schedules = useStagedStore((s) => s.schedules);
  const stageDelete = useStagedStore((s) => s.stageDelete);
  const stageNew = useStagedStore((s) => s.stageNew);
  const revertEntity = useStagedStore((s) => s.revertEntity);
  const clearSaveError = useStagedStore((s) => s.clearSaveError);
  const pushUndo = useStagedStore((s) => s.pushUndo);

  const router        = useRouter();
  const highlightedId = useHighlight();

  const [filters, setFilters, clearFilters] = usePersistedFilters("filters:rules", {
    search: "",
    stageFilter: "all" as StageFilter,
    actionTypeFilter: "all" as ActionTypeFilter,
    issuesOnly: false,
  });
  const { search, stageFilter, actionTypeFilter } = filters;
  const issuesOnly = filters.issuesOnly ?? false;
  const setIssuesOnly = (v: boolean) => setFilters((f) => ({ ...f, issuesOnly: v }));
  // Typing stays responsive on long lists: the rows follow the search a beat later.
  const deferredSearch = useDeferredValue(search);
  const setSearch          = (v: string)           => setFilters((f) => ({ ...f, search: v }));
  const setStageFilter     = (v: StageFilter)      => setFilters((f) => ({ ...f, stageFilter: v }));
  const setActionTypeFilter = (v: ActionTypeFilter) => setFilters((f) => ({ ...f, actionTypeFilter: v }));
  const { selectedIds, toggleSelect, toggleSelectAll: _toggleSelectAll, clearSelection } = useTableSelection();

  const entityMaps = useMemo<EntityMaps>(
    () => ({ payees, categories, accounts, categoryGroups, accountGroups, schedules }),
    [payees, categories, accounts, categoryGroups, accountGroups, schedules]
  );

  // Pre-compute previews once when rules or entity maps change so the search
  // filter doesn't recompute them on every keystroke.
  const rulePreviews = useMemo<Map<string, string>>(() => {
    const map = new Map<string, string>();
    for (const s of Object.values(stagedRules)) {
      if (!s.isDeleted) {
        map.set(s.entity.id, rulePreview(s.entity, entityMaps).toLowerCase());
      }
    }
    return map;
  }, [stagedRules, entityMaps]);

  const ruleIssues = useMemo(() => findRuleIssues(stagedRules, entityMaps), [stagedRules, entityMaps]);

  const rows = useMemo<StagedEntity<Rule>[]>(() => {
    const q = deferredSearch.trim().toLowerCase();
    return Object.values(stagedRules).filter((s) => {
      if (s.isDeleted) return false;
      if (issuesOnly && !ruleIssues.has(s.entity.id)) return false;
      if (stageFilter !== "all" && normalizeStage(s.entity.stage) !== stageFilter) return false;
      if (!matchesActionTypeFilter(s.entity, actionTypeFilter)) return false;
      if (payeeId) {
        const parts = [...s.entity.conditions, ...s.entity.actions];
        const hasPayee = parts.some((part) => {
          if (part.field !== "payee" && part.field !== "imported_payee") return false;
          const ids = Array.isArray(part.value) ? part.value : [part.value];
          return ids.includes(payeeId);
        });
        if (!hasPayee) return false;
      }
      if (categoryId) {
        const parts = [...s.entity.conditions, ...s.entity.actions];
        const hasCategory = parts.some((part) => {
          if (part.field !== "category") return false;
          const ids = Array.isArray(part.value) ? part.value : [part.value];
          return ids.includes(categoryId);
        });
        if (!hasCategory) return false;
      }
      if (accountId) {
        const parts = [...s.entity.conditions, ...s.entity.actions];
        const hasAccount = parts.some((part) => {
          if (part.field !== "account") return false;
          const ids = Array.isArray(part.value) ? part.value : [part.value];
          return ids.includes(accountId);
        });
        if (!hasAccount) return false;
      }
      if (q && !(rulePreviews.get(s.entity.id) ?? "").includes(q)) return false;
      return true;
    });
  }, [stagedRules, stageFilter, actionTypeFilter, payeeId, categoryId, accountId, deferredSearch, rulePreviews, issuesOnly, ruleIssues]);

  /*
   * Only the rows in view are mounted. Long-lived budgets carry thousands of
   * rules, each with several chips, and rendering them all made every
   * keystroke in the search and every staged edit elsewhere slow. Rows measure
   * themselves, since their chips wrap to any number of lines.
   */
  const [scrollEl, setScrollEl] = useState<HTMLDivElement | null>(null);
  const rowVirtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => scrollEl,
    // Heights are cached per key: keyed by rule, a measurement follows its rule
    // when a filter or delete shifts the indices, instead of passing to a neighbour.
    getItemKey: (index) => rows[index]?.entity.id ?? index,
    estimateSize: () => 64,
    overscan: 8,
  });
  const virtualRows = rowVirtualizer.getVirtualItems();
  const paddingTop = virtualRows.length > 0 ? virtualRows[0]!.start : 0;
  const paddingBottom = virtualRows.length > 0 ? rowVirtualizer.getTotalSize() - virtualRows[virtualRows.length - 1]!.end : 0;

  // `useHighlight` scrolls by querying the DOM, which finds nothing for a rule
  // outside the window, so a deep link brings its row into view first (once).
  const revealedHighlightRef = useRef<string | null>(null);
  useEffect(() => {
    if (!highlightedId) {
      revealedHighlightRef.current = null;
      return;
    }
    if (revealedHighlightRef.current === highlightedId || !scrollEl) return;
    const index = rows.findIndex((row) => row.entity.id === highlightedId);
    if (index >= 0) {
      rowVirtualizer.scrollToIndex(index, { align: "center" });
      revealedHighlightRef.current = highlightedId;
    }
    // Keyed to the highlight and the container, not the virtualiser's identity.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [highlightedId, rows, scrollEl]);

  function handleDelete(id: string) {
    setConfirmDialog({
      title: "Delete rule?",
      message: buildRuleDeleteWarning(),
      onConfirm: () => { pushUndo(); stageDelete("rules", id); },
    });
  }

  function handleDuplicate(rule: Rule) {
    pushUndo();
    stageNew("rules", { ...structuredClone(rule), id: generateId() });
  }

  function handleRevert(id: string) {
    revertEntity("rules", id);
  }

  function handleClearError(id: string) {
    clearSaveError("rules", id);
    revertEntity("rules", id);
  }

  // ── Selection helpers ──────────────────────────────────────────────────────
  const selectableIds = useMemo(
    () => new Set(rows.filter((s) => !isScheduleGeneratedRule(s.entity)).map((s) => s.entity.id)),
    [rows]
  );
  const selectableRowCount = selectableIds.size;
  const allSelected = selectableRowCount > 0 && [...selectableIds].every((id) => selectedIds.has(id));
  const someSelected = [...selectableIds].some((id) => selectedIds.has(id));
  const activeSelectedIds = useMemo(
    () => [...selectedIds].filter((id) => selectableIds.has(id)),
    [selectedIds, selectableIds]
  );

  function toggleSelectAll() {
    _toggleSelectAll(selectableIds, allSelected);
  }

  function handleMerge() {
    onMerge(activeSelectedIds);
    clearSelection();
  }

  function handleDeleteSelected() {
    if (activeSelectedIds.length === 0) return;
    const deletableIds = activeSelectedIds.filter(
      (id) => !isScheduleGeneratedRule(stagedRules[id]?.entity)
    );
    const skippedCount = activeSelectedIds.length - deletableIds.length;
    if (deletableIds.length === 0) return;
    const skippedNote = skippedCount > 0
      ? ` ${skippedCount} schedule-linked rule${skippedCount !== 1 ? "s" : ""} skipped.`
      : "";
    setConfirmDialog({
      title: `Delete ${deletableIds.length} rule${deletableIds.length !== 1 ? "s" : ""}?`,
      message: buildRuleBulkDeleteWarning(deletableIds.length) + skippedNote,
      onConfirm: () => {
        pushUndo();
        for (const id of deletableIds) stageDelete("rules", id);
        clearSelection();
      },
    });
  }

  const totalVisible = Object.values(stagedRules).filter((s) => !s.isDeleted).length;

  return (
    <>
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
      <FilterBar
        search={search}
        onSearchChange={setSearch}
        stageFilter={stageFilter}
        onStageFilterChange={setStageFilter}
        actionTypeFilter={actionTypeFilter}
        onActionTypeFilterChange={setActionTypeFilter}
        payeeId={payeeId}
        payeeName={payeeId ? payees[payeeId]?.entity.name : undefined}
        categoryId={categoryId}
        categoryName={categoryId ? categories[categoryId]?.entity.name : undefined}
        accountId={accountId}
        accountName={accountId ? accounts[accountId]?.entity.name : undefined}
        onClearPayee={() => router.push("/rules")}
        onClearCategory={() => router.push("/rules")}
        onClearAccount={() => router.push("/rules")}
        onClearAll={() => {
          clearFilters();
          if (payeeId || categoryId || accountId) router.push("/rules");
        }}
        rowCount={rows.length}
        totalVisible={totalVisible}
        selectedCount={activeSelectedIds.length}
        onDeleteSelected={handleDeleteSelected}
        onMerge={handleMerge}
        onDeselect={clearSelection}
        issuesOnly={issuesOnly}
        onIssuesOnlyChange={setIssuesOnly}
        issueCount={ruleIssues.size}
      />

      {/* Table */}
      <div ref={setScrollEl} className="min-h-0 flex-1 overflow-auto">
        {rows.length === 0 ? (
          <div className="flex flex-col items-center justify-center gap-2 py-20 text-sm text-muted-foreground">
            <span>No rules found.</span>
            {(search || issuesOnly || stageFilter !== "all" || actionTypeFilter !== "all" || payeeId || categoryId || accountId) && (
              <button
                className="text-xs underline hover:text-foreground"
                onClick={() => {
                  clearFilters();
                  if (payeeId || categoryId || accountId) router.push("/rules");
                }}
              >
                Clear filters
              </button>
            )}
          </div>
        ) : (
          <div className="relative">
            <span id="rules-selection-help" className="sr-only">
              Schedule-generated rules are managed by the Schedules page and cannot be merged or bulk deleted.
            </span>
          <table className="w-full text-xs" aria-rowcount={rows.length + 1}>
            <thead className="sticky top-0 z-10 bg-background">
              <tr aria-rowindex={1} className="border-b border-border bg-muted/30 text-muted-foreground">
                <th className="w-8 px-3 py-2">
                  <Checkbox
                    checked={allSelected}
                    indeterminate={someSelected && !allSelected}
                    onCheckedChange={toggleSelectAll}
                    disabled={selectableRowCount === 0}
                    aria-label="Select all visible rules"
                    aria-describedby={selectableRowCount === 0 ? "rules-selection-help" : undefined}
                    title={
                      selectableRowCount === 0
                        ? "No mergeable or deletable rules in the current view"
                        : "Select all visible rules"
                    }
                  />
                </th>
                <th className="w-20 px-3 py-2 text-left font-medium">Stage</th>
                <th className="w-12 px-2 py-2 text-left font-medium">Op</th>
                <th className="w-[45%] px-3 py-2 text-left font-medium">Conditions</th>
                <th className="px-3 py-2 text-left font-medium">Actions</th>
                <th className="w-28 px-3 py-2 text-right font-medium">Actions</th>
              </tr>
            </thead>
            <tbody>
              {paddingTop > 0 && (
                <tr aria-hidden="true"><td colSpan={6} style={{ height: paddingTop }} /></tr>
              )}
              {virtualRows.map((virtualRow) => {
                const s = rows[virtualRow.index];
                if (!s) return null;
                const rule = s.entity;
                const isDirty = s.isNew || s.isUpdated;
                const hasError = !!s.saveError;
                const isScheduleLinked = isScheduleGeneratedRule(rule);
                const issues = ruleIssues.get(rule.id) ?? [];

                return (
                  <Fragment key={rule.id}>
                  <tr
                    ref={rowVirtualizer.measureElement}
                    data-index={virtualRow.index}
                    aria-rowindex={virtualRow.index + 2}
                    data-row-id={rule.id}
                    className={cn(
                      "group cursor-pointer border-b border-border border-l-2 border-l-transparent hover:bg-muted/20 transition-colors align-top",
                      highlightedId === rule.id && "bg-primary/20 ring-2 ring-inset ring-primary/40",
                      highlightedId !== rule.id && selectedIds.has(rule.id) && "bg-primary/10",
                      highlightedId !== rule.id && !selectedIds.has(rule.id) && hasError && "bg-destructive/5 border-l-destructive",
                      highlightedId !== rule.id && !selectedIds.has(rule.id) && !hasError && s.isNew && "bg-green-50/40 dark:bg-green-950/10 border-l-green-500",
                      highlightedId !== rule.id && !selectedIds.has(rule.id) && !hasError && !s.isNew && s.isUpdated && "bg-amber-50/40 dark:bg-amber-950/10 border-l-amber-400",
                    )}
                    onClick={() => onEdit(rule.id)}
                  >
                    {/* Checkbox */}
                    <td className="px-3 py-2.5" onClick={(e) => e.stopPropagation()}>
                      <Checkbox
                        checked={selectedIds.has(rule.id)}
                        onCheckedChange={() => toggleSelect(rule.id)}
                        disabled={isScheduleLinked}
                        aria-label={`Select rule ${rule.id}`}
                        aria-describedby={isScheduleLinked ? "rules-selection-help" : undefined}
                        title={
                          isScheduleLinked
                            ? "Schedule-generated rules are managed by the Schedules page and cannot be merged or bulk deleted"
                            : "Select rule"
                        }
                      />
                    </td>

                    {/* Stage */}
                    <td className="px-3 py-2.5">
                      <div className="flex items-center gap-1">
                        {s.isNew && (
                          <span className="h-1.5 w-1.5 rounded-full bg-green-500 shrink-0" />
                        )}
                        {!s.isNew && s.isUpdated && (
                          <span className="h-1.5 w-1.5 rounded-full bg-amber-400 shrink-0" />
                        )}
                        {hasError && (
                          <AlertTriangle
                            className="h-3.5 w-3.5 text-destructive shrink-0"
                            aria-label={s.saveError}
                          />
                        )}
                        <Badge variant={stageBadgeVariant(normalizeStage(rule.stage))}>
                          {STAGE_LABELS[normalizeStage(rule.stage)]}
                        </Badge>
                        {isScheduleLinked && (
                          <span title="Linked to schedule">
                            <CalendarDays className="h-3 w-3 text-sky-500 shrink-0" aria-label="Linked to schedule" />
                          </span>
                        )}
                      </div>
                    </td>

                    {/* Conditions op */}
                    <td className="px-2 py-2.5">
                      <span className="font-mono text-[11px] uppercase tracking-wide text-muted-foreground">
                        {rule.conditionsOp}
                      </span>
                    </td>

                    {/* Conditions - one chip per line */}
                    <td className="px-3 py-2.5">
                      {rule.conditions.length === 0 ? (
                        <span className="flex items-center gap-1.5">
                          <span className="text-[11px] italic text-muted-foreground">No conditions</span>
                          {/* An empty condition list makes `evalConditions` return false, so the
                              rule never fires — the opposite of a catch-all. */}
                          <Badge variant="status-warning" className="text-[10px] font-normal">never matches</Badge>
                        </span>
                      ) : (
                        <div className="flex flex-col gap-1">
                          {rule.conditions.map((c, i) => (
                            <ConditionChip key={i} condition={c} maps={entityMaps} />
                          ))}
                        </div>
                      )}
                      {issues.some((issue) => issue !== "no-conditions") && (
                        <p className="mt-1 flex items-center gap-1 text-[11px] text-amber-700 dark:text-amber-400">
                          <AlertTriangle className="h-3 w-3 shrink-0" aria-hidden />
                          {issues
                            .filter((issue) => issue !== "no-conditions")
                            .map((issue) => (issue === "missing-reference" ? missingReferenceLabel(rule, entityMaps) : RULE_ISSUE_LABELS[issue]))
                            .join(" · ")}
                        </p>
                      )}
                      {hasError && (
                        <p className="mt-1 text-[11px] text-destructive">{s.saveError}</p>
                      )}
                    </td>

                    {/* Actions - one chip per line */}
                    <td className="px-3 py-2.5">
                      {rule.actions.length === 0 ? (
                        <span className="text-[11px] italic text-muted-foreground">No actions</span>
                      ) : (
                        <div className="flex flex-col gap-1">
                          {rule.actions.map((a, i) => (
                            <ActionChip key={i} action={a} maps={entityMaps} />
                          ))}
                        </div>
                      )}
                    </td>

                    {/* Row buttons */}
                    <td className="px-3 py-2.5" onClick={(e) => e.stopPropagation()}>
                      <div
                        className={cn(
                          "flex items-center justify-end gap-0.5 transition-opacity",
                          hasError
                            ? "opacity-100"
                            : "opacity-0 group-hover:opacity-100 group-focus-within:opacity-100"
                        )}
                      >
                        <Button
                          variant="ghost"
                          size="icon-xs"
                          title="Edit"
                          aria-label="Edit rule"
                          onClick={() => onEdit(rule.id)}
                        >
                          <Pencil />
                        </Button>
                        <Button
                          variant="ghost"
                          size="icon-xs"
                          title="Duplicate"
                          aria-label="Duplicate rule"
                          onClick={() => handleDuplicate(rule)}
                        >
                          <Copy />
                        </Button>
                        {(isDirty || hasError) && (
                          <Button
                            variant="ghost"
                            size="icon-xs"
                            className="text-muted-foreground"
                            title={hasError ? "Clear error and revert" : "Revert changes"}
                            aria-label={hasError ? "Clear error and revert" : "Revert changes"}
                            onClick={() =>
                              hasError ? handleClearError(rule.id) : handleRevert(rule.id)
                            }
                          >
                            {hasError ? <RefreshCw /> : <RotateCcw />}
                          </Button>
                        )}
                        <Button
                          variant="ghost"
                          size="icon-xs"
                          className="text-destructive hover:text-destructive disabled:opacity-30 disabled:cursor-not-allowed"
                          title={isScheduleLinked ? "Rule is linked to a schedule - delete it from the Schedules page" : "Delete rule"}
                          aria-label={isScheduleLinked ? "Delete (managed by schedule)" : "Delete"}
                          disabled={isScheduleLinked}
                          aria-disabled={isScheduleLinked}
                          onClick={isScheduleLinked ? undefined : () => handleDelete(rule.id)}
                        >
                          <Trash2 />
                        </Button>
                      </div>
                    </td>
                  </tr>
                  </Fragment>
                );
              })}
              {paddingBottom > 0 && (
                <tr aria-hidden="true"><td colSpan={6} style={{ height: paddingBottom }} /></tr>
              )}
            </tbody>
          </table>
          </div>
        )}
      </div>
    </div>

    <ConfirmDialog
      open={confirmDialog !== null}
      onOpenChange={(open) => { if (!open) setConfirmDialog(null); }}
      state={confirmDialog}
    />
    </>
  );
}
