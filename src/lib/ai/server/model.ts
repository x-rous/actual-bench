import { createAnthropic } from "@ai-sdk/anthropic";
import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import { APICallError, generateText, tool, wrapLanguageModel, type LanguageModel } from "ai";
import { z } from "zod";
import { readBoundedBody } from "@/lib/http/boundedBody";
import { guardedFetch } from "@/lib/security/outboundGuard";
import type { AiModel, AiProvider } from "../providers";
import type { ModelUse } from "../usage";
import { describeAiError, statusOf } from "./errors";

/** Requests to AI providers. Node-only: the key is used here and nowhere else. */

const providerFetch: typeof fetch = (input, init) => guardedFetch(input instanceof Request ? input.url : String(input), init, { samePort: true });

const PRIVACY = {
  "zero-retention": { zdr: true, data_collection: "deny" },
  "no-collection": { data_collection: "deny" },
  any: {},
} as const;

export function languageModel(provider: AiProvider, apiKey: string | null, modelId: string): LanguageModel {
  if (provider.kind === "anthropic") return createAnthropic({ apiKey: apiKey ?? "", baseURL: provider.baseUrl, fetch: providerFetch })(modelId);
  return createOpenAICompatible({
    name: provider.kind, baseURL: provider.baseUrl, ...(apiKey ? { apiKey } : {}), fetch: providerFetch, includeUsage: true,
    transformRequestBody: (body) => {
      // Only companies that support tools, and that keep to the chosen privacy level, may receive the request.
      if (provider.kind === "openrouter") {
        // Claude keeps the start of a request only when asked to; the other companies do it by themselves.
        const keep = modelId.startsWith("anthropic/") ? { cache_control: { type: "ephemeral" } } : {};
        return { ...body, ...keep, provider: { require_parameters: true, ...PRIVACY[provider.privacy] } };
      }
      if (provider.kind === "openai" && "max_tokens" in body) {
        const { max_tokens, ...rest } = body;
        return { ...rest, max_completion_tokens: max_tokens };
      }
      return body;
    },
  })(modelId);
}

/**
 * For one step of an answer, which the library asks for again by itself when the provider reports an error before the first word or
 * lookup. OpenRouter gives the same number for a server that is down and for a model that wrote nothing it could read, and the same
 * request tends to end the same way: so from the second time on the model is told. The library also drops the reason that comes with
 * such an error; it is put back here, for the log and for telling a bad call from an outage.
 */
export function tellingWhatFailed(model: LanguageModel): LanguageModel {
  if (typeof model === "string" || model.specificationVersion !== "v4") return model;
  let unreadable = false;
  return wrapLanguageModel({ model, middleware: { specificationVersion: "v4", wrapStream: async ({ model: asked, params }) => {
    const prompt = unreadable ? [...params.prompt, { role: "user" as const, content: [{ type: "text" as const, text: UNREADABLE }] }] : params.prompt;
    const answer = await asked.doStream({ ...params, prompt, includeRawChunks: true });
    let last: { error?: { metadata?: unknown }; choices?: { native_finish_reason?: unknown }[] } | undefined;
    return { ...answer, stream: answer.stream.pipeThrough(new TransformStream<Part, Part>({ transform(part, controller) {
      if (part.type === "raw") { last = part.rawValue as typeof last; if (params.includeRawChunks) controller.enqueue(part); return; }
      if (part.type !== "error") { controller.enqueue(part); return; }
      if ((statusOf(part.error) ?? 0) >= 500) unreadable = true;
      const plain = !!part.error && typeof part.error === "object" && !(part.error instanceof Error), reason = last?.choices?.[0]?.native_finish_reason;
      controller.enqueue(plain ? { ...part, error: { ...(part.error as object), ...(last?.error?.metadata ? { metadata: last.error.metadata } : {}), ...(reason ? { native_finish_reason: reason } : {}) } } : part);
    } })) };
  } } });
}
type Part = Awaited<ReturnType<Extract<LanguageModel, { specificationVersion: "v4" }>["doStream"]>>["stream"] extends ReadableStream<infer P> ? P : never;
const UNREADABLE = "[From Actual Bench, not from the user] Your last try ended without anything that could be read. If you need a tool, call one now with plain, valid JSON as its input and no code. Otherwise answer in words. Do not mention this message.";

/** Whether the server understands "do not call a tool now". Local servers ignore or refuse it. */
export const supportsToolChoice = (provider: AiProvider) => provider.kind === "openrouter" || provider.kind === "anthropic" || provider.kind === "openai";

const MODELS_MAX_BYTES = 8_000_000;
const modelList = z.object({ data: z.array(z.looseObject({ id: z.string(), name: z.string().optional(), display_name: z.string().optional(), context_length: z.number().nullish() })) });

/** Not for a conversation: OpenAI lists every kind of model together. */
const NOT_CHAT = /embed|whisper|tts|dall-e|image|audio|realtime|moderation|transcri|sora|davinci|babbage|instruct/i;

export async function listModels(provider: AiProvider, apiKey: string | null): Promise<AiModel[]> {
  const path = provider.kind === "openrouter" ? "/models?supported_parameters=tools" : provider.kind === "anthropic" ? "/models?limit=1000" : "/models";
  const url = `${provider.baseUrl}${path}`;
  const headers: Record<string, string> = !apiKey ? {} : provider.kind === "anthropic" ? { "x-api-key": apiKey, "anthropic-version": "2023-06-01" } : { Authorization: `Bearer ${apiKey}` };
  const response = await guardedFetch(url, { headers, signal: AbortSignal.timeout(20_000) }, { samePort: true });
  if (!response.ok) throw new APICallError({ message: "The model list could not be read", url, requestBodyValues: {}, statusCode: response.status });
  const { data } = modelList.parse(JSON.parse(new TextDecoder().decode(await readBoundedBody(new Request("http://localhost", { method: "POST", body: response.body, duplex: "half" } as RequestInit), MODELS_MAX_BYTES))));
  return data
    .filter((m) => provider.kind !== "openai" || !NOT_CHAT.test(m.id))
    .map((m) => ({ id: m.id, name: m.name ?? m.display_name ?? m.id, contextLength: m.context_length ?? null }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

export type AiTestResult = { ok: true } | { ok: false; code: string; message: string };

/** One small real request that has to use a tool: a model that cannot look things up is no use here, and only trying tells. No budget data is sent. */
export async function testModel(provider: AiProvider, apiKey: string | null, modelId: string, model: LanguageModel = languageModel(provider, apiKey, modelId), onUse?: (use: ModelUse) => void): Promise<AiTestResult> {
  const began = Date.now();
  try {
    const result = await generateText({
      model, maxRetries: 0, maxOutputTokens: 2000, abortSignal: AbortSignal.timeout(90_000),
      instructions: "You are being tested. Use the tool you are given; never answer from memory.",
      prompt: "What is the stock level of the item called blue? Look it up with the tool.",
      tools: { look_up_stock: tool({ description: "Returns the stock level of an item", inputSchema: z.object({ item: z.string().describe("The item's name") }) }) },
    });
    const used = result.usage, reported = used.raw?.cost;
    onUse?.({ inputTokens: used.inputTokens ?? 0, outputTokens: used.outputTokens ?? 0, cachedTokens: used.inputTokenDetails?.cacheReadTokens ?? 0, cost: typeof reported === "number" ? reported : null, tookMs: Date.now() - began });
    const call = result.toolCalls.find((c) => c.toolName === "look_up_stock");
    if (call && !call.invalid && /blue/i.test(JSON.stringify(call.input))) return { ok: true };
    return { ok: false, code: "NO_TOOLS", message: "The model answered, but did not use the lookup it was given, so it cannot read your budget reliably. Choose another model." };
  } catch (error) {
    return { ok: false, ...describeAiError(error, provider) };
  }
}
