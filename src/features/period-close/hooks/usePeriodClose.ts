import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { WATCH_KEY } from "./useWatch";
import type { CloseCommand, PeriodCloseState } from "@/lib/period-close/model";

export async function callPeriodClose(budget: string, month: string, command?: CloseCommand): Promise<PeriodCloseState> {
  const response = await fetch(`/api/period-close?${new URLSearchParams({ budgetSyncId: budget, month })}`, command ? { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(command) } : { cache: "no-store" });
  const data = (await response.json().catch(() => ({}))) as PeriodCloseState & { error?: string };
  if (!response.ok) throw new Error(data.error ?? "Bench could not be reached.");
  return data;
}
const changeKey = (budget: string) => ["periodClose", "change", budget];
export const stateKey = (budget: string, month: string) => ["periodClose", "state", budget, month];

/** What Bench keeps about a month, and the way to change it. The budget and the month go with each request, so an answer that comes late never lands elsewhere. */
export function usePeriodClose(budget: string, month: string) {
  const client = useQueryClient();
  const state = useQuery({ queryKey: stateKey(budget, month), queryFn: () => callPeriodClose(budget, month), enabled: !!budget, retry: false, staleTime: 0, refetchOnMount: "always" });
  const change = useMutation({
    // One after the other, so an answer never puts back what was changed after it.
    mutationKey: changeKey(budget), scope: { id: `period-close:${budget}` },
    mutationFn: (command: CloseCommand) => callPeriodClose(budget, command.month, command),
    onSuccess: async (data, command) => {
      // A read that began before this was saved must not put the older state back.
      await client.cancelQueries({ queryKey: stateKey(budget, data.month) });
      client.setQueryData(stateKey(budget, data.month), data);
      if (command.action === "close" || command.action === "reopen" || command.action === "accept") void client.invalidateQueries({ queryKey: WATCH_KEY });
      // Every other month that was looked at has the same settings and months, and must know which entries are taken.
      if (command.action === "settings" || command.action === "choice" || command.action === "close" || command.action === "reopen") void client.invalidateQueries({ queryKey: stateKey(budget, data.month).slice(0, 3), predicate: (q) => q.queryKey[3] !== data.month });
    },
    // The others say it where they are asked for.
    onError: (error: Error, command) => { if (command.action === "task" || command.action === "review" || command.action === "reopen") toast.error(error.message); void client.invalidateQueries({ queryKey: stateKey(budget, command.month) }); },
  });
  /** What is kept, after everything that is still being saved. */
  const latest = async (): Promise<PeriodCloseState> => {
    for (let waited = 0; client.isMutating({ mutationKey: changeKey(budget) }) > 0; waited += 50) {
      if (waited > 15_000) throw new Error("Something is still being saved. Try again in a moment.");
      await new Promise((done) => setTimeout(done, 50));
    }
    const data = await callPeriodClose(budget, month);
    client.setQueryData(stateKey(budget, month), data);
    if (data.close) throw new Error("This month was closed in another tab.");
    return data;
  };
  return { state, change, latest };
}
