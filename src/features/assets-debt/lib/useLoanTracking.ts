"use client";

import { useMemo } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { getTransport } from "@/lib/actual";
import type { DebtDetail } from "@/lib/assets-debt/services/debtConfigService";
import { modelFromDetail } from "@/lib/assets-debt/model/buildModel";
import { planTracking, type TrackingDebt, type TrackingResult } from "@/lib/assets-debt/tracking/plan";
import { selectActiveInstance, useConnectionStore } from "@/store/connection";
import { localToday } from "./calendarDate";
import { getTrackingBundle, type TrackingBundle } from "./trackingApi";
import { readTracking, ruleAccounts, savedInputs, type TrackingReads } from "./trackingReads";
import { readWindowStart, trackingDebtOf, trackingDetail } from "./trackingSettings";
import { useAccountDirectory } from "./useAccountDirectory";

export type LoanTracking = {
  tracked: boolean;
  debt: TrackingDebt | null;
  bundle: TrackingBundle | undefined;
  reads: TrackingReads | undefined;
  result: TrackingResult | null;
  loading: boolean;
  refreshing: boolean;
  error: string | null;
  today: string;
  /** Read Actual again (with a sync) and re-plan. */
  refresh: () => Promise<void>;
  /** Re-read Bench's saved decisions only (after a classification or a rule changed). */
  reloadBundle: () => Promise<void>;
};

export function useLoanTracking(detail: DebtDetail | undefined): LoanTracking {
  const connection = useConnectionStore(selectActiveInstance);
  const directory = useAccountDirectory();
  const queryClient = useQueryClient();
  const today = localToday();
  const debt = useMemo(() => (detail ? trackingDebtOf(detail) : null), [detail]);
  // Saved rules and decisions belong to any active loan (rules are set up before tracking starts).
  const bundle = useQuery({ queryKey: ["assets-debt", "tracking", detail?.debt.id], queryFn: () => getTrackingBundle(detail!.debt.id), enabled: !!detail && detail.debt.status === "active" });
  const openAccounts = useMemo(() => directory.data?.accounts.filter((a) => !a.closed && !a.offBudget).map((a) => a.id) ?? [], [directory.data]);
  const rulesKey = JSON.stringify(bundle.data?.rules.map((r) => r.conditions) ?? []);
  const saved = useMemo(() => (bundle.data && directory.data ? savedInputs(bundle.data, directory.data.accounts) : null), [bundle.data, directory.data]);
  const sameBudget = !!connection && connection.budgetSyncId === detail?.debt.budgetSyncId;
  const reads = useQuery({
    queryKey: ["assets-debt", "tracking-reads", connection?.id, detail?.debt.id, debt?.trackingStartDueDate, debt?.liabilityAccountId, rulesKey, saved?.interestAccountIds],
    queryFn: () => readTracking(getTransport(connection!), {
      loanAccountId: debt!.liabilityAccountId, from: readWindowStart(debt!.trackingStartDueDate), today,
      ruleAccountIds: [...new Set([...ruleAccounts(bundle.data?.rules ?? [], openAccounts, debt!.liabilityAccountId), ...(saved?.interestAccountIds ?? [])])],
    }),
    enabled: !!debt && sameBudget && !!bundle.data && !!directory.data,
    staleTime: 60_000,
  });
  const result = useMemo((): TrackingResult | null => {
    if (!detail || !debt || !reads.data || !bundle.data || !directory.data) return null;
    const built = modelFromDetail(trackingDetail(detail, debt.trackingStartDueDate));
    if (!built.ok) return { ok: false, message: built.blocked.message };
    return planTracking({
      debt, model: built.model, today, openingStatement: bundle.data.openingStatement, anchors: bundle.data.anchors,
      accounts: directory.data.accounts, transferPayeeByAccount: reads.data.transferPayeeByAccount,
      loanRows: reads.data.loanRows, bankRows: reads.data.bankRows, entries: bundle.data.entries, rules: bundle.data.rules, accountKinds: saved?.accountKinds,
    });
  }, [detail, debt, reads.data, bundle.data, saved, directory.data, today]);
  const error = !sameBudget && debt ? "Connect to this loan's budget to see it in Actual." : reads.error instanceof Error ? reads.error.message : bundle.error instanceof Error ? bundle.error.message : null;
  return {
    tracked: !!debt, debt, bundle: bundle.data, reads: reads.data, result, today, error,
    loading: !!debt && (bundle.isLoading || reads.isLoading || directory.isLoading),
    refreshing: reads.isFetching,
    // The decisions first: they say which accounts to read.
    refresh: async () => { await bundle.refetch(); await queryClient.invalidateQueries({ queryKey: ["assets-debt", "tracking-reads", connection?.id, detail?.debt.id] }); },
    reloadBundle: async () => { await bundle.refetch(); },
  };
}
