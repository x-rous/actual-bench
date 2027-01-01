"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useConnectionStore, selectActiveInstance } from "@/store/connection";
import type {
  BudgetOverviewSnapshot,
  OverviewRefreshResult,
  UseBudgetOverviewResult,
} from "../types";
import { fetchAllOverviewStats } from "../lib/overviewQueries";

export function hasPartialFailure(snapshot: BudgetOverviewSnapshot | null | undefined): boolean {
  if (!snapshot) return false;

  return (
    snapshot.budgetMode === null ||
    snapshot.budgetingSince === null ||
    Object.values(snapshot.stats).some((value) => value === null) ||
    // The breakdowns under the counts are part of the read: one missing is an incomplete refresh too.
    Object.values(snapshot.details ?? {}).some((value) => value === null)
  );
}

export function useBudgetOverview(): UseBudgetOverviewResult {
  const connection = useConnectionStore(selectActiveInstance);
  const queryClient = useQueryClient();

  const query = useQuery({
    queryKey: ["budget-overview", connection?.id],
    queryFn: () => fetchAllOverviewStats(connection!),
    enabled: !!connection,
  });

  const snapshot = query.data ?? null;
  const snapshotHasPartialFailure = hasPartialFailure(snapshot);

  return {
    snapshot,
    isLoading: query.isLoading,
    isError: query.isError,
    hasPartialFailure: snapshotHasPartialFailure,
    dataUpdatedAt: query.dataUpdatedAt || null,
    refresh: async (): Promise<OverviewRefreshResult> => {
      // What is pinned there is read again too, on its own time.
      void queryClient.invalidateQueries({ queryKey: ["aiPins", connection?.budgetSyncId] });
      void queryClient.invalidateQueries({ queryKey: ["aiPinned", connection?.id] });
      // And whether a closed month changed (see WATCH_KEY of Monthly Close).
      void queryClient.invalidateQueries({ queryKey: ["periodClose", "watch"] });
      const result = await query.refetch();
      const refreshedSnapshot = result.data ?? null;
      const refreshedHasPartialFailure = hasPartialFailure(refreshedSnapshot);

      return {
        ok: !result.error && !!refreshedSnapshot && !refreshedHasPartialFailure,
        hasPartialFailure: refreshedHasPartialFailure,
      };
    },
  };
}
