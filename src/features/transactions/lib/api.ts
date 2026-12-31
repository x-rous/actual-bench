import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { Decision } from "@/lib/transactions/findings";
import type { HistoryRecord, HistoryRequest, SavedView, UndoStepRequest, ViewRequest } from "@/lib/transactions/views";

async function call<T>(path: string, budget: string, more: Record<string, string> = {}, method = "GET", body?: unknown): Promise<T> {
  const response = await fetch(`/api/transactions/${path}?${new URLSearchParams({ budgetSyncId: budget, ...more })}`, { method, ...(body === undefined ? {} : { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }) });
  const data = (await response.json().catch(() => ({}))) as T & { error?: string };
  if (!response.ok) throw new Error(data.error ?? "Bench could not be reached.");
  return data;
}
export const historyApi = {
  add: (budget: string, record: HistoryRequest) => call<{ record: HistoryRecord }>("history", budget, {}, "POST", record).then((r) => r.record),
  one: (budget: string, id: string) => call<{ record: HistoryRecord }>("history", budget, { id }).then((r) => r.record),
  /** Claims a step of the way back before it is written, lets go of it, or says that it is done. */
  step: (budget: string, id: string, step: UndoStepRequest) => call<unknown>("history", budget, { id }, "PATCH", step),
  clear: (budget: string) => call<unknown>("history", budget, {}, "DELETE"),
};

/** What Bench itself keeps for this page. A change to the budget does not touch it. */
export const OWN_KEYS: readonly unknown[] = ["transactionViews", "transactionDecisions"];
export const historyKey = (budget: string, entryId?: string) => ["transactionHistory", budget, ...(entryId ? [entryId] : [])];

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
  const decide = useMutation({ mutationFn: (d: Decision) => call<{ decisions: Decision[] }>("findings", budget, {}, "PUT", d), onSuccess: keep });
  const reopen = useMutation({ mutationFn: (key: string | null) => call<{ decisions: Decision[] }>("findings", budget, key ? { key } : {}, "DELETE"), onSuccess: keep });
  return { decisions: list.data?.decisions, failed: list.isError, retry: () => void list.refetch(), decide, reopen };
}
/** The newest changes, and how many there are. */
export const useHistory = (budget: string, entryId?: string, limit = 50) => useQuery({ queryKey: [...historyKey(budget, entryId), limit], queryFn: () => call<{ history: HistoryRecord[]; total: number }>("history", budget, { limit: String(limit), ...(entryId ? { entryId } : {}) }), enabled: !!budget, retry: false, placeholderData: keepPreviousData });
