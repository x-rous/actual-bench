import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { Decision } from "@/lib/transactions/findings";
import type { SavedView, ViewRequest } from "@/lib/transactions/views";

async function call<T>(path: string, budget: string, more: Record<string, string> = {}, method = "GET", body?: unknown): Promise<T> {
  const response = await fetch(`/api/transactions/${path}?${new URLSearchParams({ budgetSyncId: budget, ...more })}`, { method, ...(body === undefined ? {} : { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }) });
  const data = (await response.json().catch(() => ({}))) as T & { error?: string };
  if (!response.ok) throw new Error(data.error ?? "Bench could not be reached.");
  return data;
}
/** What Bench itself keeps for this page. A change to the budget does not touch it. */
export const OWN_KEYS: readonly unknown[] = ["transactionViews", "transactionDecisions"];

export function useViews(budget: string) {
  const client = useQueryClient(), queryKey = ["transactionViews", budget];
  const list = useQuery({ queryKey, queryFn: () => call<{ views: SavedView[] }>("views", budget), enabled: !!budget, retry: false });
  const save = useMutation({ mutationFn: ({ id, ...view }: ViewRequest & { id: string | null }) => call<{ id: string; views: SavedView[] }>("views", budget, id ? { id } : {}, "PUT", view), onSuccess: ({ views }) => client.setQueryData(queryKey, { views }) });
  const remove = useMutation({ mutationFn: (id: string) => call<{ views: SavedView[] }>("views", budget, { id }, "DELETE"), onSuccess: (data) => client.setQueryData(queryKey, data) });
  return { views: list.data?.views ?? [], failed: list.isError, save, remove };
}
export function useDecisions(budget: string) {
  const client = useQueryClient(), queryKey = ["transactionDecisions", budget], keep = (data: { decisions: Decision[] }) => client.setQueryData(queryKey, data);
  const list = useQuery({ queryKey, queryFn: () => call<{ decisions: Decision[] }>("findings", budget), enabled: !!budget, retry: false });
  const decide = useMutation({ mutationFn: async (all: readonly Decision[]) => {
    let last: { decisions: Decision[] } | null = null;
    for (const d of all) last = await call<{ decisions: Decision[] }>("findings", budget, {}, "PUT", d);
    return last;
  }, onSuccess: (data) => { if (data) keep(data); }, /* Those before the one that failed are kept. */ onError: () => void client.invalidateQueries({ queryKey }) });
  const reopen = useMutation({ mutationFn: (key: string | null) => call<{ decisions: Decision[] }>("findings", budget, key ? { key } : {}, "DELETE"), onSuccess: keep });
  return { decisions: list.data?.decisions, failed: list.isError, retry: () => void list.refetch(), decide, reopen };
}
