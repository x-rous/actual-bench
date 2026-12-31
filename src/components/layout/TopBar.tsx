"use client";

import Image from "next/image";
import { createPortal } from "react-dom";
import { usePendingPanel } from "./PendingPanelContext";
import { useRouter, usePathname } from "next/navigation";
import { useState } from "react";
import { cn } from "@/lib/utils";
import { Save, X, Undo2, Redo2, RefreshCw, Search, RotateCcw } from "lucide-react";
import { toast } from "sonner";
import { useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from "@/components/ui/dialog";
import {
  useConnectionStore,
  selectActiveInstance,
  isHttpApiConnection,
  isBrowserApiConnection,
} from "@/store/connection";
import { useGlobalSearchStore } from "@/features/global-search/store/useGlobalSearchStore";
import { ensureTransportReady, getTransport } from "@/lib/actual";
import { connectFailureMessage } from "@/features/connect/savedBudgets";
import { refreshFromServer } from "@/lib/refreshFromServer";
import { useConnectionHealthContext } from "@/hooks/useConnectionHealth";
import { ConnectionSwitcher } from "./ConnectionSwitcher";
import type { SavedBudget } from "@/features/connect/savedBudgets";
import { useSavedBudgetSwitcher } from "@/features/connect/useSavedBudgetSwitcher";
import { useSavedServersStore } from "@/store/savedServers";
import { removeSavedServerIfUnused } from "@/lib/savedServerCleanup";
import {
  useStagedStore,
  selectHasChanges,
  selectCanUndo,
  selectCanRedo,
} from "@/store/staged";
import { useBudgetEditsStore } from "@/store/budgetEdits";
import { useBudgetSavePipeline } from "./useBudgetSavePipeline";
import { useBudgetSave } from "@/features/budget-management/hooks/useBudgetSave";
import {
  countStagedRisk,
  describeRiskyChange,
  shouldTakeRecoveryPoint,
  takeRecoveryPoint,
} from "@/features/backups/lib/safetyPoint";
import { BudgetSaveProgressDialog } from "@/features/budget-management/components/BudgetSaveProgressDialog";
import { AccountMenu, signOut } from "@/components/auth/AccountMenu";
import { BudgetSaveReviewDialog } from "@/features/budget-management/components/BudgetSaveReviewDialog";
import {
  readBudgetSaveReviewSkip,
  writeBudgetSaveReviewSkip,
} from "@/features/budget-management/lib/budgetSaveReview";
import type { BudgetCellKey, StagedBudgetEdit, StagedHold } from "@/features/budget-management/types";
import { clearBudgetQueries } from "@/lib/queryClient";
import { hasUnsavedDrafts } from "@/lib/unsavedDrafts";
import { getFeatureForPath } from "@/lib/features/catalogue";
import { getFeatureEntryState } from "@/lib/features/pendingChanges";
import { UncategorizedButton } from "@/features/transactions/components/UncategorizedButton";
import { AssistantButton } from "@/features/ai-assistant/components/AssistantDock";
import { HelpMenu } from "./HelpMenu";
import { ThemeToggle } from "./ThemeToggle";
import { FeatureInformation } from "./FeatureInformation";

type PendingAction =
  | { kind: "switch"; id: string }
  | { kind: "openSaved"; saved: SavedBudget }
  | { kind: "addConnection" }
  | { kind: "disconnect" }
  | { kind: "disconnectAll" }
  | { kind: "clearAllData" }
  | { kind: "signOut" };

/** A thin divider between groups of top-bar controls. */
function TopBarSeparator() {
  return <div role="separator" aria-orientation="vertical" className="mx-1.5 h-5 w-px shrink-0 bg-border" />;
}

function TopBarVersionChip({
  label,
  value,
  title,
  tone = "neutral",
}: {
  label: string;
  value?: string;
  title: string;
  tone?: "neutral" | "direct";
}) {
  return (
    <span
      title={title}
      aria-label={title}
      className={cn(
        "inline-flex items-center gap-1 rounded-sm px-1.5 py-0.5 ring-1",
        tone === "direct"
          ? "bg-emerald-100 text-emerald-700 ring-emerald-200"
          : "bg-muted/55 ring-border/50"
      )}
    >
      <span
        className={cn(
          "text-[10px] font-semibold uppercase leading-none tracking-wide",
          tone === "direct" ? "text-emerald-700" : "text-muted-foreground/80"
        )}
      >
        {label}
      </span>
      {value && (
        <span className="font-mono text-[11px] leading-none text-foreground/85">
          {value}
        </span>
      )}
    </span>
  );
}

export function TopBar() {
  const { actionsTarget, requestCollapse } = usePendingPanel();
  const router = useRouter();
  const pathname = usePathname();
  const feature = getFeatureForPath(pathname);
  const queryClient = useQueryClient();
  const [isRefreshing, setIsRefreshing] = useState(false);
  // A connected Direct budget being opened before it becomes active.
  const [switchingTo, setSwitchingTo] = useState<string | null>(null);
  const [pendingAction, setPendingAction] = useState<PendingAction | null>(null);
  // Set when a recovery point could not be taken before a risky save, so the
  // user can decide whether to go ahead without one.
  const [recoveryPointWarning, setRecoveryPointWarning] = useState<string | null>(null);
  const [takingRecoveryPoint, setTakingRecoveryPoint] = useState(false);
  const [budgetSaveReviewSkipped, setBudgetSaveReviewSkipped] = useState(
    () => readBudgetSaveReviewSkip()
  );
  const [budgetSaveReviewEdits, setBudgetSaveReviewEdits] = useState<Record<BudgetCellKey, StagedBudgetEdit> | null>(null);
  const [budgetSaveReviewHolds, setBudgetSaveReviewHolds] = useState<Record<string, StagedHold>>({});
  const [budgetSaveEdits, setBudgetSaveEdits] = useState<Record<BudgetCellKey, StagedBudgetEdit> | null>(null);
  const [budgetSaveHolds, setBudgetSaveHolds] = useState<Record<string, StagedHold>>({});

  const openSearch = useGlobalSearchStore((s) => s.open);
  const searchShortcutLabel = "Ctrl+k";

  const { status: healthStatus } = useConnectionHealthContext();
  const isOffline = healthStatus === "offline";

  const activeInstance = useConnectionStore(selectActiveInstance);
  const activeHttpInstance = isHttpApiConnection(activeInstance) ? activeInstance : null;
  const activeDirectInstance = isBrowserApiConnection(activeInstance) ? activeInstance : null;
  const activeActualServerVersion = activeInstance?.serverVersion;
  const instances = useConnectionStore((s) => s.instances);
  const setActive = useConnectionStore((s) => s.setActiveInstance);
  const clearAll = useConnectionStore((s) => s.clearAll);
  const clearServers = useSavedServersStore((s) => s.clearServers);
  const savedServers = useSavedServersStore((s) => s.servers);
  const removeServer = useSavedServersStore((s) => s.removeServer);
  const removeInstance = useConnectionStore((s) => s.removeInstance);

  // Entity pages store
  const stagedHasChanges = useStagedStore(selectHasChanges);
  const stagedCanUndo = useStagedStore(selectCanUndo);
  const stagedCanRedo = useStagedStore(selectCanRedo);
  const stagedUndo = useStagedStore((s) => s.undo);
  const stagedRedo = useStagedStore((s) => s.redo);
  const stagedDiscardAll = useStagedStore((s) => s.discardAll);
  const clearHistory = useStagedStore((s) => s.clearHistory);
  const { saveAll, isSaving: isEntitySaving } = useBudgetSavePipeline();

  // Budget page store (always called — hooks cannot be conditional)
  const budgetHasChanges = useBudgetEditsStore(
    (s) => Object.keys(s.edits).length > 0 || Object.keys(s.holds).length > 0
  );
  const budgetCanUndo = useBudgetEditsStore((s) => s.undoStack.length > 0);
  const budgetCanRedo = useBudgetEditsStore((s) => s.redoStack.length > 0);
  const budgetUndo = useBudgetEditsStore((s) => s.undo);
  const budgetRedo = useBudgetEditsStore((s) => s.redo);
  const budgetDiscardAll = useBudgetEditsStore((s) => s.discardAll);
  const { isSaving: isBudgetSaving } = useBudgetSave();

  // Route-aware resolution
  const { usesBudgetActions, showStagedActions } = getFeatureEntryState(feature, stagedHasChanges, budgetHasChanges);
  const hasChanges = usesBudgetActions ? budgetHasChanges : stagedHasChanges;
  const canUndo = usesBudgetActions ? budgetCanUndo : stagedCanUndo;
  const canRedo = usesBudgetActions ? budgetCanRedo : stagedCanRedo;
  const isSaving = isEntitySaving || isBudgetSaving || budgetSaveEdits !== null;
  const saveDisabled =
    !hasChanges ||
    isSaving ||
    isOffline ||
    (usesBudgetActions && budgetSaveReviewEdits !== null);

  function handleDiscardAll() {
    if (usesBudgetActions) {
      budgetDiscardAll();
    } else {
      stagedDiscardAll();
    }
  }

  // Saved budgets not connected yet (PR-071b). Staged edits are dropped and
  // the caches cleared only once the chosen one is known to work.
  const savedBudgets = useSavedBudgetSwitcher({
    prepare: () => {
      handleDiscardAll();
      clearBudgetQueries(queryClient);
    },
  });

  // ── Guarded action helpers ────────────────────────────────────────────────────

  function requestAction(action: PendingAction) {
    if (hasChanges || hasUnsavedDrafts()) {
      setPendingAction(action);
    } else {
      void executeAction(action);
    }
  }

  async function executeAction(action: PendingAction) {
    if (action.kind === "openSaved") {
      await savedBudgets.open(action.saved);
    } else if (action.kind === "switch") {
      const target = instances.find((instance) => instance.id === action.id);
      if (isBrowserApiConnection(target)) {
        // Open it before switching, as a saved budget is: the tab holds one
        // Direct budget, and this makes it the newest open, so one still on
        // its way stops and this budget's pages load against an open budget.
        setSwitchingTo(target.label);
        try {
          await ensureTransportReady(target);
        } catch (err) {
          toast.error(connectFailureMessage(target.label, err));
          return;
        } finally {
          setSwitchingTo(null);
        }
      }
      handleDiscardAll();
      clearBudgetQueries(queryClient);
      setActive(action.id);
    } else if (action.kind === "addConnection") {
      handleDiscardAll();
      await queryClient.cancelQueries();
      clearBudgetQueries(queryClient);
      setActive(null);
      router.push("/connect");
    } else if (action.kind === "disconnect") {
      handleDiscardAll();
      clearBudgetQueries(queryClient);
      if (activeInstance) {
        removeSavedServerIfUnused({
          instance: activeInstance,
          instances,
          savedServers,
          removeServer,
        });
        removeInstance(activeInstance.id);
      }
      if (useConnectionStore.getState().instances.length === 0) {
        router.push("/connect");
      }
    } else if (action.kind === "disconnectAll") {
      handleDiscardAll();
      clearBudgetQueries(queryClient);
      clearAll();
      clearServers();
      router.push("/connect");
    } else if (action.kind === "clearAllData") {
      handleDiscardAll();
      queryClient.clear();
      clearAll();
      clearServers();
      router.push("/connect");
    } else if (action.kind === "signOut") {
      await signOut({ beforeLeave: handleDiscardAll });
    }
  }

  async function handleConfirmDiscard() {
    const action = pendingAction;
    setPendingAction(null);
    if (action) await executeAction(action);
  }

  /**
   * What is about to be written, read at save time rather than subscribed to.
   *
   * `getState()` on purpose: a selector building this object would return a new
   * one on every call, so the store's snapshot would never compare equal and
   * React would re-render forever. Nothing on screen depends on these numbers —
   * only the decision about whether to take a recovery point does.
   */
  function describeStagedRisk() {
    const state = useStagedStore.getState();
    return countStagedRisk({
      slices: [
        state.accounts,
        state.accountGroups,
        state.payees,
        state.categoryGroups,
        state.categories,
        state.rules,
        state.schedules,
        state.tags,
      ],
      pendingPayeeMerges: state.pendingPayeeMerges,
    });
  }

  // ── Handlers ──────────────────────────────────────────────────────────────────

  async function handleSave() {
    if (usesBudgetActions) {
      const { edits, holds } = useBudgetEditsStore.getState();
      const editSnapshot = { ...edits };
      const holdSnapshot = { ...holds };
      if (Object.keys(editSnapshot).length === 0 && Object.keys(holdSnapshot).length === 0) return;

      if (budgetSaveReviewSkipped) {
        setBudgetSaveEdits(editSnapshot);
        setBudgetSaveHolds(holdSnapshot);
        return;
      }

      setBudgetSaveReviewEdits(editSnapshot);
      setBudgetSaveReviewHolds(holdSnapshot);
    } else {
      const change = describeStagedRisk();

      // A recovery point before the change, not after it — the whole point is
      // to have something from five minutes ago rather than from last night.
      if (shouldTakeRecoveryPoint(change)) {
        setTakingRecoveryPoint(true);
        const outcome = await takeRecoveryPoint(describeRiskyChange(change), activeInstance ?? null).finally(() =>
          setTakingRecoveryPoint(false)
        );
        if (outcome.status === "taken") toast.success(outcome.message);
        // Said out loud, so nobody saves believing a copy was taken when one
        // was reused, or when no rule covers this budget at all.
        if (outcome.status === "reused" || outcome.status === "unavailable") toast.info(outcome.message);
        if (outcome.status === "failed") {
          // Ask rather than decide. Proceeding silently would remove the safety
          // net the user thinks they have; refusing outright would hold their
          // work hostage to a backup problem they may already know about.
          setRecoveryPointWarning(outcome.message);
          return;
        }
      }

      await performSave();
    }
  }

  async function performSave() {
    try {
      const { totalSucceeded, totalFailed } = await saveAll();
      clearHistory();
      if (totalFailed === 0) {
        toast.success(`Saved ${totalSucceeded} item${totalSucceeded !== 1 ? "s" : ""} successfully.`);
        requestCollapse();
      } else {
        toast.error(`${totalSucceeded} saved, ${totalFailed} failed.`);
      }
    } catch (err) {
      const msg =
        err instanceof Error
          ? err.message
          : typeof err === "object" && err !== null && "message" in err
            ? String((err as { message: unknown }).message)
            : "Save failed.";
      toast.error(msg);
    }
  }

  /**
   * Disconnect one budget. The active one goes through the unsaved-changes
   * guard, as before; another one holds no staged edits, so it just goes.
   */
  function handleDisconnect(id: string) {
    if (id === activeInstance?.id) {
      requestAction({ kind: "disconnect" });
      return;
    }
    const instance = instances.find((entry) => entry.id === id);
    if (!instance) return;
    removeSavedServerIfUnused({ instance, instances, savedServers, removeServer });
    removeInstance(id);
  }

  function handleSwitchConnection(id: string) {
    if (id === activeInstance?.id) return;
    requestAction({ kind: "switch", id });
  }

  /**
   * Pull the budget from the server, then drop the caches in front of it.
   *
   * Until now this only invalidated the query cache. In Direct mode the
   * transport reads a copy of the budget held in the browser, so clearing the
   * cache in front of that copy re-read the same stale data - the button
   * appeared to work whenever nothing had changed elsewhere, and could not help
   * whenever something had. A no-op in HTTP mode, where reads already reach the
   * server.
   *
   * The ordering lives in `refreshFromServer`, which has its own tests: doing
   * these two the other way round is the original bug, and a comment is not
   * enough to stop someone reordering them.
   */
  function refresh(invalidate: () => Promise<unknown>) {
    return refreshFromServer({
      sync: async () => {
        if (activeInstance) await getTransport(activeInstance).sync();
      },
      invalidate,
      // Said out loud, unlike the same failure during a reconciliation. There it
      // is one step inside a larger operation with its own guardrails; here it
      // is the entire point of the press.
      onSyncFailed: () =>
        toast.warning("Could not reach the server. Showing the data already loaded."),
    });
  }

  async function handleRefresh() {
    if (hasChanges) {
      toast.warning("Unsaved changes will be lost.", {
        action: {
          label: "Discard & Refresh",
          onClick: async () => {
            handleDiscardAll();
            setIsRefreshing(true);
            await refresh(() => queryClient.resetQueries());
            setIsRefreshing(false);
          },
        },
      });
      return;
    }
    setIsRefreshing(true);
    await refresh(() => queryClient.invalidateQueries());
    setIsRefreshing(false);
  }

  function handleResetBudgetSaveReview() {
    writeBudgetSaveReviewSkip(false);
    setBudgetSaveReviewSkipped(false);
    toast.success("Budget save review re-enabled.");
  }

  return (
    <>
      <header className="flex h-12 shrink-0 items-center justify-between border-b border-border bg-background px-4">
        {/* Left: branding */}
        <div className="flex items-center gap-2">
          <Image src="/icon.png" alt="Actual Bench" height={24} width={24} className="object-contain" />
          <span className="text-sm font-semibold tracking-tight">
            Actual Bench
          </span>

          {activeInstance && (
            <ConnectionSwitcher
              active={activeInstance}
              instances={instances}
              saved={savedBudgets.saved}
              locked={savedBudgets.locked}
              connectingTo={savedBudgets.connectingTo ?? switchingTo}
              onSwitch={handleSwitchConnection}
              onOpenSaved={(saved) => requestAction({ kind: "openSaved", saved })}
              onUnlock={savedBudgets.unlock}
              onAdd={() => requestAction({ kind: "addConnection" })}
              onDisconnect={handleDisconnect}
              onDisconnectAll={() => requestAction({ kind: "disconnectAll" })}
            />
          )}

          {activeInstance && (activeDirectInstance || activeHttpInstance?.apiVersion || activeActualServerVersion) && (
            <div
              className="inline-flex items-center gap-2 text-xs select-none"
              title="Server versions are fetched when the connection is established or reconnected."
              aria-label="Current server versions"
            >
              {activeDirectInstance && (
                <TopBarVersionChip
                  label="Direct"
                  title="Direct Actual Server connection"
                  tone="direct"
                />
              )}
              {activeHttpInstance?.apiVersion && (
                <TopBarVersionChip
                  label="API"
                  value={activeHttpInstance.apiVersion}
                  title={`actual-http-api v${activeHttpInstance.apiVersion}`}
                />
              )}
              {activeActualServerVersion && (
                <TopBarVersionChip
                  label="Actual"
                  value={activeActualServerVersion}
                  title={`Actual Budget v${activeActualServerVersion}`}
                />
              )}
            </div>
          )}

        </div>

        {/* Right: search, refresh, help, theme and account */}
        <div className="flex items-center gap-1">
          {activeInstance && <UncategorizedButton key={activeInstance.id} connection={activeInstance} enabled={!isOffline} />}
          {activeInstance && (
            <Button
              variant="ghost"
              size="sm"
              className="h-7 justify-start gap-1.5 sm:w-28 lg:w-36 text-xs text-muted-foreground"
              onClick={openSearch}
              title={`Search (${searchShortcutLabel})`}
            >
              <Search className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">Search</span>
              <kbd className="ml-auto hidden sm:inline pointer-events-none rounded border border-border bg-muted px-1 py-0.5 font-mono text-[10px] text-muted-foreground">
                {searchShortcutLabel}
              </kbd>
            </Button>
          )}
          {activeInstance && <AssistantButton budgetSyncId={activeInstance.budgetSyncId} />}
          <Button
            variant="ghost"
            size="icon"
            className="h-7 w-7"
            disabled={isRefreshing}
            onClick={handleRefresh}
            title="Refresh budget from Actual"
            aria-label="Refresh budget from Actual"
          >
            <RefreshCw className={`h-3.5 w-3.5${isRefreshing ? " animate-spin" : ""}`} />
          </Button>
          {activeInstance && feature && (
            <FeatureInformation key={feature.id} feature={feature} />
          )}
          <TopBarSeparator />
          <HelpMenu />
          <ThemeToggle />
          <AccountMenu
            onSignOut={() => requestAction({ kind: "signOut" })}
            onClearAllData={() => requestAction({ kind: "clearAllData" })}
          />
        </div>
      </header>

      {actionsTarget && (showStagedActions || canUndo || canRedo) && createPortal(
        <>
          <Button
            variant="ghost"
            size="icon"
            className="h-6 w-6"
            disabled={!canUndo}
            onClick={usesBudgetActions ? budgetUndo : stagedUndo}
            title="Undo"
            aria-label="Undo"
          >
            <Undo2 className="h-3.5 w-3.5" />
          </Button>
          <Button
            variant="ghost"
            size="icon"
            className="h-6 w-6"
            disabled={!canRedo}
            onClick={usesBudgetActions ? budgetRedo : stagedRedo}
            title="Redo"
            aria-label="Redo"
          >
            <Redo2 className="h-3.5 w-3.5" />
          </Button>

          <Button
            variant="ghost"
            size="sm"
            className="h-6 w-6 p-0 text-xs"
            title="Discard all pending changes"
            aria-label="Discard"
            disabled={!hasChanges}
            onClick={() => {
              handleDiscardAll();
              if (!usesBudgetActions) void queryClient.resetQueries();
            }}
          >
            <X className="h-3.5 w-3.5" />
          </Button>

          {usesBudgetActions && budgetSaveReviewSkipped && (
            <Button
              variant="ghost"
              size="sm"
              className="h-6 w-6 p-0 text-xs"
              aria-label="Reset budget save review"
              onClick={handleResetBudgetSaveReview}
              title="Show the budget save review dialog before saving again"
            >
              <RotateCcw className="h-3.5 w-3.5" />
            </Button>
          )}
          <Button
            size="sm"
            className={cn(
              "h-7 px-2 text-xs bg-action text-action-foreground hover:bg-action-hover"
            )}
            disabled={saveDisabled}
            onClick={handleSave}
            title={isOffline ? "Cannot save - server is unreachable" : takingRecoveryPoint ? "Taking a recovery point before saving" : isSaving ? "Saving changes" : "Save changes"}
            aria-label={takingRecoveryPoint ? "Backing up before saving" : isSaving ? "Saving changes" : "Save"}
          >
            {takingRecoveryPoint || isSaving ? <RefreshCw className="h-3.5 w-3.5 animate-spin" aria-hidden="true" /> : <Save className="h-3.5 w-3.5" aria-hidden="true" />}
            Save
          </Button>
        </>, actionsTarget
      )}

      {budgetSaveReviewEdits !== null && (
        <BudgetSaveReviewDialog
          edits={budgetSaveReviewEdits}
          holds={budgetSaveReviewHolds}
          onCancel={() => {
            setBudgetSaveReviewEdits(null);
            setBudgetSaveReviewHolds({});
          }}
          onConfirm={(skipReviewNextTime) => {
            if (skipReviewNextTime) {
              writeBudgetSaveReviewSkip(true);
              setBudgetSaveReviewSkipped(true);
            }
            setBudgetSaveEdits(budgetSaveReviewEdits);
            setBudgetSaveHolds(budgetSaveReviewHolds);
            setBudgetSaveReviewEdits(null);
            setBudgetSaveReviewHolds({});
          }}
        />
      )}

      {budgetSaveEdits !== null && (
        <BudgetSaveProgressDialog
          edits={budgetSaveEdits}
          holds={budgetSaveHolds}
          onClose={() => {
            setBudgetSaveEdits(null);
            setBudgetSaveHolds({});
          }}
        />
      )}

      {/* Asked, not assumed: the user decides whether to change their budget
          without the recovery point they were expecting. */}
      <Dialog
        open={recoveryPointWarning !== null}
        onOpenChange={(open) => {
          if (!open) setRecoveryPointWarning(null);
        }}
      >
        <DialogContent showCloseButton={false}>
          <DialogHeader>
            <DialogTitle>Bench could not take a recovery point</DialogTitle>
            <DialogDescription>
              {recoveryPointWarning} Your changes have not been saved yet. You can save anyway, or
              fix the backup problem first and try again.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setRecoveryPointWarning(null)}>
              Cancel
            </Button>
            <Button
              onClick={() => {
                setRecoveryPointWarning(null);
                void performSave();
              }}
            >
              Save anyway
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={pendingAction !== null} onOpenChange={(open) => { if (!open) setPendingAction(null); }}>
        <DialogContent showCloseButton={false}>
          <DialogHeader>
            <DialogTitle>Discard unsaved changes?</DialogTitle>
            <DialogDescription>
              You have unsaved changes. Continuing will discard these edits.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setPendingAction(null)}>
              Cancel
            </Button>
            <Button variant="destructive" onClick={handleConfirmDiscard}>
              Discard & Continue
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {savedBudgets.dialog}
    </>
  );
}
