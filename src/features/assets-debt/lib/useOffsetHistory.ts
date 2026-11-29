"use client";

import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { getTransport } from "@/lib/actual";
import type { AccountDirectory } from "@/lib/assets-debt/actual/ledgerPort";
import { readOffsetHistories, type OffsetHistorySnapshot } from "@/lib/assets-debt/services/offsetHistoryService";
import { selectActiveInstance, useConnectionStore } from "@/store/connection";
import { localToday } from "./calendarDate";
import { linkedOffsetAccountNames, offsetNames, type SimulationState, type TrackingState } from "./simulatorModel";

export type OffsetTracking = {
  asOfDate: string;
  onAsOfDateChange: (date: string) => void;
  /** One per tracked offset, keyed by its simulator placeholder id. */
  snapshots: OffsetHistorySnapshot[] | undefined;
  loading: boolean;
  /** Anything that stops a tracked offset's balance being read: the projection is blocked, never run without it. */
  problems: string[];
};

/**
 * Actual balance history for the offsets being edited, read from the mapping on screen rather than the saved one, so
 * linking an account or switching tracking on shows its balances straight away. Read-only. Undefined when no offset
 * is tracked from Actual.
 */
export function useOffsetHistory(sim: SimulationState | null, tracking: TrackingState | null, budgetSyncId: string | null, directory: AccountDirectory | undefined): OffsetTracking | undefined {
  const connection = useConnectionStore(selectActiveInstance);
  const [asOfDate, setAsOfDate] = useState(localToday);
  const tracked = useMemo(
    () => (sim && tracking ? sim.offsets.filter((o) => o.useActualBalance).map((o) => ({ placeholder: o.placeholderAccountId, accountId: tracking.offsetAccountMap[o.placeholderAccountId] ?? null })) : []),
    [sim, tracking],
  );
  const accountIds = useMemo(() => [...new Set(tracked.flatMap((t) => (t.accountId ? [t.accountId] : [])))].sort(), [tracked]);
  const sameBudget = !!connection && !!budgetSyncId && connection.budgetSyncId === budgetSyncId;
  const history = useQuery({
    queryKey: ["assets-debt", "offset-history", connection?.id, budgetSyncId, asOfDate, accountIds.join("|")],
    queryFn: () => {
      if (!connection) throw new Error("No active connection");
      return readOffsetHistories(getTransport(connection), { accountIds, asOfDate });
    },
    enabled: sameBudget && accountIds.length > 0,
  });
  const names = useMemo(() => {
    if (!sim || !tracking) return new Map<string, string>();
    return offsetNames(sim, linkedOffsetAccountNames(sim, tracking, directory?.accounts ?? []));
  }, [sim, tracking, directory]);
  const snapshots = useMemo((): OffsetHistorySnapshot[] | undefined => {
    if (!history.data?.ok) return undefined;
    const byAccount = new Map(history.data.snapshots.map((s) => [s.accountId, s]));
    return tracked.flatMap((t) => {
      const snapshot = t.accountId ? byAccount.get(t.accountId) : undefined;
      return snapshot ? [{ ...snapshot, accountId: t.placeholder }] : [];
    });
  }, [history.data, tracked]);

  if (!tracked.length) return undefined;
  const accountName = (accountId: string) => directory?.accounts.find((a) => a.id === accountId)?.name ?? "An offset account";
  const problems = [
    ...tracked.filter((t) => !t.accountId).map((t) => `Choose the Actual account for ${names.get(t.placeholder) ?? "the offset account"} in Link to Actual to read its balance.`),
    ...(accountIds.length && !sameBudget ? ["Open this loan's budget to read its offset balances from Actual."] : []),
    ...(history.isError ? [history.error instanceof Error ? history.error.message : "Actual offset history could not be read."] : []),
    ...(history.data && !history.data.ok ? history.data.failures.map((f) => `${accountName(f.accountId)}: ${f.message}`) : []),
  ];
  return { asOfDate, onAsOfDateChange: setAsOfDate, snapshots, loading: history.isLoading || history.isFetching, problems };
}
