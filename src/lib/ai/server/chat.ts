import { convertToModelMessages, jsonSchema, createUIMessageStreamResponse, InvalidToolInputError, NoSuchToolError, streamText, tool, toUIMessageStream, type LanguageModel, type ToolSet, type UIMessage, type UIMessageChunk } from "ai";
import { z } from "zod";
import { AI_TOOLS, isAiToolName, optionsOf, tidied, type AiToolName, type ToolResult } from "../tools/definitions";
import { resultText } from "../tools/readable";
import { MAX_STEPS, SPENDING_LEADS, type AssistantMetadata } from "../chatTypes";
import type { AiProvider } from "../providers";
import { messagesToSend } from "../window";
import { describeAiError } from "./errors";
import { supportsToolChoice } from "./model";
import { systemPrompt } from "./prompt";

/**
 * One model step. The tools run in the browser, where the budget is open: a tool call is streamed there, and the page posts the
 * conversation back with the result until the model answers. Nothing of the conversation is kept or logged here.
 */

export const CHAT_MAX_BYTES = 4_000_000;
const TIME_LIMITS = { totalMs: 10 * 60_000, chunkMs: 3 * 60_000 };

export const chatRequest = z.object({
  providerId: z.string().min(1).max(100),
  /** The address the user agreed to. */
  baseUrl: z.string().max(500),
  model: z.string().trim().min(1, "Choose a model").max(200),
  messages: z.array(z.looseObject({ id: z.string(), role: z.enum(["user", "assistant"]), parts: z.array(z.looseObject({ type: z.string() })) })).min(1).max(1000),
  today: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  budgetName: z.string().max(300).default(""),
  hasUnsavedChanges: z.boolean().default(false),
  page: z.string().max(100).optional(),
  lead: z.enum(SPENDING_LEADS).optional(),
});
export type ChatRequest = z.infer<typeof chatRequest>;

/** How many model steps the current question has already taken. */
export function stepsTaken(messages: ChatRequest["messages"]): number {
  const last = messages[messages.length - 1];
  return last?.role === "assistant" ? last.parts.filter((p) => p.type === "step-start").length : 0;
}

/** The options of a tool as every provider reads them, checked by the same rules on the way back. */
function inputOf(name: AiToolName, schema: z.ZodType) {
  const shape = z.toJSONSchema(schema, { io: "input" });
  delete shape.$schema;
  return jsonSchema(shape as Parameters<typeof jsonSchema>[0], {
    validate: (value) => { const read = schema.safeParse(tidied(name, value)); return read.success ? { success: true, value: read.data } : { success: false, error: read.error }; },
  });
}

/** A result as short plain text. It comes from the page, so anything that is not one of our results goes on as it is. */
function outputText(output: unknown): string {
  try { return resultText(output as ToolResult); } catch { return JSON.stringify(output) ?? ""; }
}

export const lookups = Object.fromEntries(Object.entries(AI_TOOLS).map(([name, t]) => [
  name, tool({ description: t.description, inputSchema: inputOf(name as AiToolName, t.input), toModelOutput: ({ output }: { output: unknown }) => ({ type: "text" as const, value: outputText(output) }) } as never),
])) as unknown as ToolSet;

function usageSoFar(messages: ChatRequest["messages"]): AssistantMetadata {
  const last = messages[messages.length - 1];
  const usage = last?.role === "assistant" ? (last.metadata as Partial<AssistantMetadata> | undefined) : undefined;
  const count = (value: unknown) => (typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : 0);
  return { model: "", inputTokens: count(usage?.inputTokens), outputTokens: count(usage?.outputTokens), cachedTokens: count(usage?.cachedTokens), cost: typeof usage?.cost === "number" ? usage.cost : null };
}

/** A lookup the model asked for wrongly, in words it can correct itself by; null for any other error. */
function toolMistake(error: unknown): string | null {
  if (NoSuchToolError.isInstance(error)) return "This lookup is not available now.";
  if (!InvalidToolInputError.isInstance(error)) return null;
  const options = isAiToolName(error.toolName) ? ` ${optionsOf(error.toolName)}` : "";
  for (let e: unknown = error; e; e = (e as { cause?: unknown }).cause) {
    if (e instanceof z.core.$ZodError) return `The input was not valid. ${e.issues.slice(0, 3).map((i) => `${i.path.join(".") || "input"}: ${i.message}`).join("; ")}.${options}`;
  }
  return `The input was not valid.${options}`;
}

export async function chatResponse(input: ChatRequest, provider: AiProvider, model: LanguageModel, signal: AbortSignal, timeout: { totalMs: number; chunkMs?: number } = TIME_LIMITS): Promise<Response> {
  const messages = messagesToSend(input.messages) as unknown as UIMessage[];
  const lastStep = stepsTaken(input.messages) >= MAX_STEPS - 1;
  const before = usageSoFar(input.messages);
  const prompt = systemPrompt(input);
  const now = `${prompt.now}${lastStep ? "\n\nYou have used all the lookups for this question. Answer now with what you have, and say what is missing." : ""}`;
  // Anthropic remembers up to a mark: one after what never changes, and one after the conversation so far, for the next step.
  const remember = { anthropic: { cacheControl: { type: "ephemeral" } } };
  const conversation = await convertToModelMessages(messages, { tools: lookups, ignoreIncompleteToolCalls: true });
  if (provider.kind === "anthropic" && conversation.length) conversation[conversation.length - 1] = { ...conversation[conversation.length - 1], providerOptions: remember };
  const result = streamText({
    model, abortSignal: signal, maxRetries: 2, maxOutputTokens: 16_000, timeout,
    // Two parts only for Anthropic: some local models accept a single instruction message.
    instructions: provider.kind === "anthropic" ? [{ role: "system", content: prompt.fixed, providerOptions: remember }, { role: "system", content: now }] : `${prompt.fixed}\n\n${now}`,
    messages: conversation,
    ...(lastStep && !supportsToolChoice(provider) ? {} : { tools: lookups, ...(lastStep ? { toolChoice: "none" as const } : {}) }),
    onError: ({ error }) => console.warn(`[ai] ${provider.kind} ${input.model}: ${describeAiError(error, provider).code}`),
  });
  // A time limit ends the stream like Stop does, without a word. Only the page's own Stop may do that.
  const timedOut = new TransformStream<UIMessageChunk, UIMessageChunk>({
    transform(chunk, controller) { controller.enqueue(chunk.type === "abort" && !signal.aborted ? { type: "error", errorText: describeAiError(new DOMException("", "TimeoutError"), provider).message } : chunk); },
  });
  return createUIMessageStreamResponse({
    stream: toUIMessageStream({
      stream: result.stream, sendReasoning: true,
      onError: (error) => toolMistake(error) ?? describeAiError(error, provider).message,
      messageMetadata: ({ part }): AssistantMetadata | undefined => {
        if (part.type !== "finish") return undefined;
        const cost = part.totalUsage.raw?.cost;
        return {
          model: input.model, inputTokens: before.inputTokens + (part.totalUsage.inputTokens ?? 0), outputTokens: before.outputTokens + (part.totalUsage.outputTokens ?? 0),
          cachedTokens: (before.cachedTokens ?? 0) + (part.totalUsage.inputTokenDetails?.cacheReadTokens ?? 0),
          cost: typeof cost === "number" ? (before.cost ?? 0) + cost : before.cost,
          cutShort: part.finishReason === "length",
        };
      },
    }).pipeThrough(timedOut),
  });
}
