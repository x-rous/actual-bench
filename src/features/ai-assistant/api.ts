import { useMutation, useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import type { AiModel, AiProvider, AiProviderInput, AiProviderPatch } from "@/lib/ai/providers";
import type { McpClient, McpClientInput } from "@/lib/mcp/clients";
import type { AiConversation, AiConversationSummary } from "@/lib/app-db/aiConversationRepository";

async function call<T>(url: string, method = "GET", body?: unknown): Promise<T> {
  const response = await fetch(url, { method, ...(body === undefined ? {} : { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }) });
  const data = (await response.json().catch(() => ({}))) as T & { error?: string };
  if (!response.ok) throw new Error(data.error ?? "Bench could not be reached");
  return data;
}

const provider = (id: string) => `/api/ai/providers/${encodeURIComponent(id)}`;
const conversation = (budget: string, id?: string) => `/api/ai/conversations${id ? `/${encodeURIComponent(id)}` : ""}?budgetSyncId=${encodeURIComponent(budget)}`;

export type ProvidersAnswer = { available: boolean; providers: AiProvider[] };
export const PROVIDERS_KEY = ["aiProviders"];
export const MCP_CLIENTS_KEY = ["mcpClients"];
export const conversationsKey = (budget: string) => ["aiConversations", budget];

export const aiApi = {
  providers: () => call<ProvidersAnswer>("/api/ai/providers"),
  addProvider: (input: AiProviderInput) => call<{ provider: AiProvider }>("/api/ai/providers", "POST", input),
  changeProvider: (id: string, patch: AiProviderPatch) => call<{ provider: AiProvider }>(provider(id), "PATCH", patch),
  removeProvider: (id: string) => call(provider(id), "DELETE"),
  models: (id: string) => call<{ models: AiModel[] }>(`${provider(id)}/models`),
  test: (id: string, model: string) => call<{ ok: true } | { ok: false; code: string; message: string }>(`${provider(id)}/test`, "POST", { model }),
  conversations: (budget: string) => call<{ conversations: AiConversationSummary[] }>(conversation(budget)),
  conversation: (budget: string, id: string) => call<{ conversation: AiConversation }>(conversation(budget, id)),
  saveConversation: (budget: string, id: string, body: { title: string; providerId: string | null; model: string; messages: unknown[]; /** False once it was saved: then it is only updated, never made again. */ isNew: boolean }) => call(conversation(budget, id), "PUT", body),
  changeConversation: (budget: string, id: string, patch: { title?: string; pinned?: boolean }) => call<{ conversation: AiConversationSummary }>(conversation(budget, id), "PATCH", patch),
  removeConversation: (budget: string, id: string) => call(conversation(budget, id), "DELETE"),
  removeAllConversations: (budget: string) => call(conversation(budget), "DELETE"),
  /** `budget` is null when the budget is no longer enrolled. */
  apps: () => call<{ clients: (McpClient & { budget: string | null })[] }>("/api/mcp-clients"),
  connectApp: (input: McpClientInput) => call<{ client: McpClient; token: string }>("/api/mcp-clients", "POST", input),
  disconnectApp: (id: string) => call(`/api/mcp-clients/${encodeURIComponent(id)}`, "DELETE"),
};

export const useAiProviders = () => useQuery({ queryKey: PROVIDERS_KEY, queryFn: aiApi.providers, staleTime: 5 * 60_000 });
const modelsOf = (id: string) => ({ queryKey: ["aiModels", id], queryFn: () => aiApi.models(id), staleTime: 60 * 60_000, retry: false });
export const useAiModels = (id: string, enabled = true) => useQuery({ ...modelsOf(id), enabled });
/** The models of several providers, in the same order. */
export const useAllAiModels = (ids: string[]) => useQueries({ queries: ids.map(modelsOf) });

/** A change to the providers: afterwards the list is read again, and the models of the one that changed too, unless it is switched off. */
export function useProviderChange<I, O>(run: (input: I) => Promise<O>, after?: (result: O) => void) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: run,
    onSuccess: async (result) => {
      const changed = (result as { provider?: AiProvider } | undefined)?.provider;
      await queryClient.invalidateQueries({ queryKey: PROVIDERS_KEY });
      if (changed?.enabled) void queryClient.invalidateQueries({ queryKey: ["aiModels", changed.id] });
      after?.(result);
    },
  });
}
