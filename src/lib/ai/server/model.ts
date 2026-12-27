import { createAnthropic } from "@ai-sdk/anthropic";
import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import { APICallError, generateText, tool, wrapLanguageModel, type LanguageModel } from "ai";
import { z } from "zod";
import { readBoundedBody } from "@/lib/http/boundedBody";
import { guardedFetch } from "@/lib/security/outboundGuard";
import type { AiModel, AiProvider } from "../providers";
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
 * Asks again, up to twice, when the provider's own error comes before the first word or lookup. The library asks again only when a request
 * is refused at the start, but OpenRouter also reports such errors inside an answer that began well.
 */
export function askingAgain(model: LanguageModel, waitMs = 1000): LanguageModel {
  if (typeof model === "string" || model.specificationVersion !== "v4") return model;
  return wrapLanguageModel({ model, middleware: { specificationVersion: "v4", wrapStream: async ({ doStream, params }) => {
    let first = await doStream(), reader = first.stream.getReader(), held: Part[] = [];
    for (let again = 1; ;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value.type === "error" && again <= 2 && (statusOf(value.error) ?? 0) >= 500 && !params.abortSignal?.aborted) {
        void reader.cancel().catch(() => {});
        await new Promise((resolve) => setTimeout(resolve, waitMs * again));
        again += 1; first = await doStream(); reader = first.stream.getReader(); held = [];
        continue;
      }
      held.push(value);
      if (!BEFORE_ANSWER.has(value.type)) break;
    }
    return { ...first, stream: new ReadableStream<Part>({
      start(controller) { for (const part of held) controller.enqueue(part); },
      async pull(controller) { const { done, value } = await reader.read(); if (done) controller.close(); else controller.enqueue(value); },
      cancel: (reason) => reader.cancel(reason),
    }) };
  } } });
}
type Part = Awaited<ReturnType<Extract<LanguageModel, { specificationVersion: "v4" }>["doStream"]>>["stream"] extends ReadableStream<infer P> ? P : never;
const BEFORE_ANSWER = new Set<string>(["stream-start", "response-metadata", "raw"]);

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
export async function testModel(provider: AiProvider, apiKey: string | null, modelId: string, model: LanguageModel = languageModel(provider, apiKey, modelId)): Promise<AiTestResult> {
  try {
    const result = await generateText({
      model, maxRetries: 0, maxOutputTokens: 2000, abortSignal: AbortSignal.timeout(90_000),
      instructions: "You are being tested. Use the tool you are given; never answer from memory.",
      prompt: "What is the stock level of the item called blue? Look it up with the tool.",
      tools: { look_up_stock: tool({ description: "Returns the stock level of an item", inputSchema: z.object({ item: z.string().describe("The item's name") }) }) },
    });
    const call = result.toolCalls.find((c) => c.toolName === "look_up_stock");
    if (call && !call.invalid && /blue/i.test(JSON.stringify(call.input))) return { ok: true };
    return { ok: false, code: "NO_TOOLS", message: "The model answered, but did not use the lookup it was given, so it cannot read your budget reliably. Choose another model." };
  } catch (error) {
    return { ok: false, ...describeAiError(error, provider) };
  }
}
