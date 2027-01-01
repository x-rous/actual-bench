import { useQuery } from "@tanstack/react-query";
import type { MonthState, PeriodCloseWatch } from "@/lib/period-close/model";
import type { ConnectionInstance } from "@/store/connection";
import { readMonthMarks } from "../lib/reads";

export const WATCH_KEY = ["periodClose", "watch"];
/** How far each month is, and the closed months in which something changed in Actual since. One small read for all of them. */
export function useWatch(connection: ConnectionInstance) {
  return useQuery({
    queryKey: [...WATCH_KEY, connection.id, connection.budgetSyncId], retry: false, staleTime: 0, refetchOnMount: "always", refetchOnWindowFocus: false,
    queryFn: async (): Promise<{ months: Record<string, MonthState>; changed: string[] }> => {
      const response = await fetch(`/api/period-close?${new URLSearchParams({ budgetSyncId: connection.budgetSyncId, part: "watch" })}`, { cache: "no-store" });
      if (!response.ok) throw new Error("Bench could not be reached.");
      const { months, watched = {} } = (await response.json()) as Partial<PeriodCloseWatch>, closed = Object.keys(watched).sort(), now = closed.length ? await readMonthMarks(connection, closed) : {};
      return { months: months ?? {}, changed: closed.filter((m) => now[m] !== undefined && watched[m] !== now[m]) };
    },
  });
}
