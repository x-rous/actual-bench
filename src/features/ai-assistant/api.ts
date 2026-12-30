import { type QueryClient, useMutation, useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import type { AiMemory, MemoryInput } from "@/lib/ai/memory";
import type { AiPin } from "@/lib/ai/pins";
import type { AiUsageRow } from "@/lib/ai/usage";
import type { Skill, SkillAction } from "@/lib/ai/skills/skill";
import type { AiModel, AiProvider, AiProviderInput, AiProviderPatch } from "@/lib/ai/providers";
import type { Choice } from "@/lib/ai/changes/entries";
import type { ChangeOutcome, ChangePlan, ChangeProgress, ChangeRecord } from "@/lib/ai/changes/types";
import type { McpCall, McpClient, McpClientInput } from "@/lib/mcp/clients";
import type { AiConversation, AiConversationSummary } from "@/lib/app-db/aiConversationRepository";

async function call<T>(url: string, method = "GET", body?: unknown): Promise<T> {
  const response = await fetch(url, { method, ...(body === undefined ? {} : { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }) });
  const data = (await response.json().catch(() => ({}))) as T & { error?: string };
  if (!response.ok) throw Object.assign(new Error(data.error ?? "Bench could not be reached"), { status: response.status });
  return data;
}

const provider = (id: string) => `/api/ai/providers/${encodeURIComponent(id)}`;
const conversation = (budget: string, id?: string) => `/api/ai/conversations${id ? `/${encodeURIComponent(id)}` : ""}?budgetSyncId=${encodeURIComponent(budget)}`;

export type ProvidersAnswer = { available: boolean; providers: AiProvider[] };
export const PROVIDERS_KEY = ["aiProviders"];
export const MCP_CLIENTS_KEY = ["mcpClients"];
const change = (budget: string, id?: string) => `/api/ai/changes${id ? `/${encodeURIComponent(id)}` : ""}?budgetSyncId=${encodeURIComponent(budget)}`;
export const changesKey = (budget: string) => ["aiChanges", budget];
export const changeKey = (budget: string, id: string) => ["aiChange", budget, id];
export const waitingKey = (budget: string) => ["aiChangesWaiting", budget];
/** What the assistant itself keeps, apart from the budget's own data. */
export const ASSISTANT_KEYS: readonly unknown[] = ["aiProviders", "aiModels", "aiConversations", "aiChanges", "aiChange", "aiChangesWaiting", "aiPins", "aiUsage", "mcpClients"];
export const conversationsKey = (budget: string) => ["aiConversations", budget];

const memory = (budget: string) => `/api/ai/memory?budgetSyncId=${encodeURIComponent(budget)}`;
const skills = (budget: string) => `/api/ai/skills?budgetSyncId=${encodeURIComponent(budget)}`;
const skillsKey = (budget: string) => ["aiSkills", budget];
const pins = (budget: string) => `/api/ai/pins?budgetSyncId=${encodeURIComponent(budget)}`;
const pinsKey = (budget: string) => ["aiPins", budget];
/** Pins a lookup to Overview, or takes one off. */
export type PinChange = { add: Pick<AiPin, "title" | "input"> & { tool: string } } | { remove: string };
export const memoryKey = (budget: string) => ["aiMemory", budget];

export const aiApi = {
  providers: () => call<ProvidersAnswer>("/api/ai/providers"),
  addProvider: (input: AiProviderInput) => call<{ provider: AiProvider }>("/api/ai/providers", "POST", input),
  changeProvider: (id: string, patch: AiProviderPatch) => call<{ provider: AiProvider }>(provider(id), "PATCH", patch),
  removeProvider: (id: string) => call(provider(id), "DELETE"),
  models: (id: string) => call<{ models: AiModel[] }>(`${provider(id)}/models`),
  test: (id: string, model: string) => call<{ ok: true } | { ok: false; code: string; message: string }>(`${provider(id)}/test`, "POST", { model }),
  searchConversations: (budget: string, text: string) => call<{ found: { id: string; snippet: string }[] }>(`${conversation(budget)}&search=${encodeURIComponent(text)}`),
  conversationOfChange: (budget: string, id: string) => call<{ conversation: { id: string; title: string } | null }>(`${conversation(budget)}&change=${encodeURIComponent(id)}`),
  conversations: (budget: string) => call<{ conversations: AiConversationSummary[] }>(conversation(budget)),
  conversation: (budget: string, id: string) => call<{ conversation: AiConversation }>(conversation(budget, id)),
  saveConversation: (budget: string, id: string, body: { title: string; providerId: string | null; model: string; messages: unknown[]; /** False once it was saved: then it is only updated, never made again. */ isNew: boolean; /** When it was last saved, as far as this page knows. */ basedOn?: string; /** The conversation this one goes on from, in a copy. */ copyOf?: string }) => call<{ conversation: AiConversationSummary }>(conversation(budget, id), "PUT", body),
  changeConversation: (budget: string, id: string, patch: { title?: string; pinned?: boolean }) => call<{ conversation: AiConversationSummary }>(conversation(budget, id), "PATCH", patch),
  removeConversation: (budget: string, id: string) => call(conversation(budget, id), "DELETE"),
  removeAllConversations: (budget: string) => call(conversation(budget), "DELETE"),
  changes: (budget: string, limit: number) => call<{ waiting: number; pending: number; changes: ChangeRecord[] }>(`${change(budget)}&limit=${limit}`),
  waitingChanges: (budget: string) => call<{ waiting: number; pending: number }>(`${change(budget)}&count=1`),
  change: (budget: string, id: string) => call<{ change: ChangeRecord }>(change(budget, id)),
  /** `earlier`: the changes this conversation has already. */
  saveChange: (budget: string, plan: ChangePlan, earlier: readonly string[] = []) => call<{ change: ChangeRecord }>(`${change(budget)}${earlier.slice(-20).map((id) => `&earlier=${encodeURIComponent(id)}`).join("")}`, "POST", plan),
  decideChange: (budget: string, id: string, action: "apply" | "undo" | "decline", choice?: Choice) => call<{ change: ChangeRecord }>(change(budget, id), "POST", { action, ...(choice ? { choice } : {}) }),
  /** `run`: when it was taken up. Sending the same outcome twice does no harm. */
  finishChange: (budget: string, id: string, run: string, outcome: ChangeOutcome) => call<{ change: ChangeRecord }>(change(budget, id), "POST", { action: "finish", run, outcome }),
  /** Nothing was begun: it is as if it had not been taken up. */
  releaseChange: (budget: string, id: string, run: string) => call<{ change: ChangeRecord }>(change(budget, id), "POST", { action: "release", run }),
  reportChange: (budget: string, id: string, run: string, progress?: ChangeProgress) => call<{ kept: boolean }>(change(budget, id), "POST", { action: "progress", run, progress }),
  clearChanges: (budget: string) => call<{ deleted: number }>(change(budget), "DELETE"),
  memory: (budget: string) => call<AiMemory>(memory(budget)),
  saveMemory: (budget: string, change: MemoryInput) => call<AiMemory>(memory(budget), "PATCH", change),
  usage: () => call<{ usage: AiUsageRow[] }>("/api/ai/usage"),
  pins: (budget: string) => call<{ pins: AiPin[] }>(pins(budget)),
  changePins: (budget: string, change: PinChange) => ("add" in change ? call<{ pins: AiPin[] }>(pins(budget), "POST", change.add) : call<{ pins: AiPin[] }>(`${pins(budget)}&id=${encodeURIComponent(change.remove)}`, "DELETE")),
  skills: (budget: string) => call<{ skills: Skill[] }>(skills(budget)),
  changeSkills: (budget: string, action: SkillAction) => call<{ skills: Skill[] }>(skills(budget), "PATCH", action),
  /** `budget` is null when the budget is no longer enrolled. */
  apps: () => call<{ clients: (McpClient & { budget: string | null })[] }>("/api/mcp-clients"),
  appCalls: (id: string) => call<{ calls: McpCall[] }>(`/api/mcp-clients/${encodeURIComponent(id)}/calls`),
  connectApp: (input: McpClientInput) => call<{ client: McpClient; token: string }>("/api/mcp-clients", "POST", input),
  answerSignIn: (input: { query: string; allow: boolean }) => call<{ url: string }>("/api/mcp-sign-in", "POST", input),
  disconnectApp: (id: string) => call(`/api/mcp-clients/${encodeURIComponent(id)}`, "DELETE"),
};

/** Shows what was saved. A read that began before it is dropped: it would put back what was there. */
async function keepSaved(queryClient: QueryClient, queryKey: readonly string[], saved: unknown) {
  await queryClient.cancelQueries({ queryKey, exact: true });
  queryClient.setQueryData(queryKey, saved);
}

/** What the assistant knows about a budget, and the saved questions. */
export const useAiMemory = (budget: string | null | undefined) => useQuery({ queryKey: memoryKey(budget ?? ""), queryFn: () => aiApi.memory(budget!), enabled: !!budget, staleTime: 5 * 60_000 });
export function useSaveAiMemory(budget: string) {
  const queryClient = useQueryClient();
  // One after the other, so an earlier answer never replaces a later one on the screen.
  return useMutation({ scope: { id: `aiMemory:${budget}` }, mutationFn: (change: MemoryInput) => aiApi.saveMemory(budget, change), onSuccess: (saved) => keepSaved(queryClient, memoryKey(budget), saved) });
}

/** What is pinned to the Overview of a budget. */
export const useAiPins = (budget: string | null | undefined) => useQuery({ queryKey: pinsKey(budget ?? ""), queryFn: () => aiApi.pins(budget!), enabled: !!budget, retry: false, /* Another tab can have pinned something. */ staleTime: 0, refetchOnMount: "always" });
export function useChangeAiPins(budget: string) {
  const queryClient = useQueryClient();
  return useMutation({ scope: { id: `aiPins:${budget}` }, mutationFn: (change: PinChange) => aiApi.changePins(budget, change), onSuccess: (saved) => keepSaved(queryClient, pinsKey(budget), saved) });
}

/** What the assistant used so far, read again each time it is opened. */
export const useAiUsage = () => useQuery({ queryKey: ["aiUsage"], queryFn: aiApi.usage, staleTime: 0, refetchOnMount: "always" });

/** The skills of a budget: Bench's own and the user's. */
export const useAiSkills = (budget: string | null | undefined) => useQuery({ queryKey: skillsKey(budget ?? ""), queryFn: () => aiApi.skills(budget!), enabled: !!budget, staleTime: 5 * 60_000 });
export function useChangeAiSkills(budget: string) {
  const queryClient = useQueryClient();
  // One after the other, as with what the assistant knows.
  return useMutation({ scope: { id: `aiSkills:${budget}` }, mutationFn: (action: SkillAction) => aiApi.changeSkills(budget, action), onSuccess: (saved) => keepSaved(queryClient, skillsKey(budget), saved),
    // Refused when it was changed or deleted elsewhere: then what is there now is shown.
    onError: () => queryClient.invalidateQueries({ queryKey: skillsKey(budget) }) });
}

export const useAiProviders = () => useQuery({ queryKey: PROVIDERS_KEY, queryFn: aiApi.providers, staleTime: 5 * 60_000 });
const modelsOf = (id: string) => ({ queryKey: ["aiModels", id], queryFn: () => aiApi.models(id), staleTime: 60 * 60_000, retry: false });
export const useAiModels = (id: string, enabled = true) => useQuery({ ...modelsOf(id), enabled });
/** The models of several providers, in the same order. */
export const useAllAiModels = (ids: string[]) => useQueries({ queries: ids.map(modelsOf) });

/** Looked at now and then, because an app can add one at any time. */
const useChangeCounts = (budget: string | undefined, enabled: boolean) => useQuery({ queryKey: waitingKey(budget ?? ""), queryFn: () => aiApi.waitingChanges(budget!), enabled: enabled && !!budget, refetchInterval: 60_000, staleTime: 30_000, retry: false }).data;
/** How many changes of connected apps wait for an answer. */
export const useWaitingChanges = (budget: string | undefined, enabled = true): number => useChangeCounts(budget, enabled)?.waiting ?? 0;
/** How many changes wait for an answer, whoever prepared them. */
export const usePendingChanges = (budget: string | undefined): number => useChangeCounts(budget, true)?.pending ?? 0;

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
