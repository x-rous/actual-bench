import { convertToModelMessages, jsonSchema, createUIMessageStreamResponse, InvalidToolInputError, NoSuchToolError, streamText, tool, toUIMessageStream, type LanguageModel, type ToolSet, type UIMessage, type UIMessageChunk } from "ai";
import { z } from "zod";
import { isIsoDate } from "@/lib/financial-models/calendar/dates";
import { CHANGE_TOOLS, isChangeTool, PREPARE, PREPARE_TOOL, subjectOfTool, subjectsIn } from "../changes/tools";
import { CHANGE_STATES } from "../changes/types";
import type { Skill } from "../skills/skill";
import { AI_TOOLS, isAiToolName, optionsOf, tidied, type AiToolName, type ToolResult } from "../tools/definitions";
import { resultText } from "../tools/readable";
import { MAX_STEPS, SPENDING_LEADS, type AssistantMetadata } from "../chatTypes";
import type { AiProvider } from "../providers";
import type { ModelUse } from "../usage";
import { messagesToSend } from "../window";
import { describeAiError, detailOf } from "./errors";
import { supportsToolChoice, tellingWhatFailed } from "./model";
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
  /** The day this one request is sent, for the usage: a question can go on past midnight. */
  sentOn: z.string().refine(isIsoDate).optional(),
  budgetName: z.string().max(300).default(""),
  budgetSyncId: z.string().max(200).default(""),
  hasUnsavedChanges: z.boolean().default(false),
  page: z.string().max(100).optional(),
  record: z.string().max(100).optional(),
  lead: z.enum(SPENDING_LEADS).optional(),
  /** Whether changes may be prepared, and what became of those of this conversation. */
  changes: z.boolean().default(false),
  /** Figures of the answer just given that are in no result: it has to be written again. */
  unfounded: z.array(z.string().max(60)).min(1).max(20).optional(),
  /** Tools that answer names, which mean nothing to the user. */
  named: z.array(z.string().max(60)).min(1).max(20).optional(),
  /** It asked how to prepare a change and then prepared none. */
  unprepared: z.literal(true).optional(),
  /** The question runs a skill already, so none has to be chosen. */
  runsSkill: z.literal(true).optional(),
  /** Changes are switched on, though this question may prepare none. */
  ableTo: z.boolean().optional(),
  /** It said that a change is made, which it only prepared. */
  claimed: z.literal(true).optional(),
  prepared: z.array(z.object({ title: z.string().max(500), state: z.enum(CHANGE_STATES) })).max(20).default([]),
});
export type ChatRequest = z.infer<typeof chatRequest>;

/** How many model steps the current question has already taken. */
export function stepsTaken(messages: ChatRequest["messages"]): number {
  const last = messages[messages.length - 1];
  return last?.role === "assistant" ? last.parts.filter((p) => p.type === "step-start").length : 0;
}

/** The options of a tool as every provider reads them, checked by the same rules on the way back. */
function inputOf(schema: z.ZodType, tidy: (value: unknown) => unknown) {
  // That the names in an object are text and that its values can be anything goes without saying, and is said with every request. So is that only the options listed are options:
  // any other is refused when it comes, with the names of those there are.
  const shape = z.toJSONSchema(schema, { io: "input", override: ({ jsonSchema: part }) => { delete part.propertyNames; if (part.additionalProperties === false || (typeof part.additionalProperties === "object" && !Object.keys(part.additionalProperties).length)) delete part.additionalProperties; } });
  delete shape.$schema;
  return jsonSchema(shape as Parameters<typeof jsonSchema>[0], {
    validate: (value) => { const read = schema.safeParse(tidy(value)); return read.success ? { success: true, value: read.data } : { success: false, error: read.error }; },
  });
}

/** A result as short plain text. It comes from the page, so anything that is not one of our results goes on as it is. */
function outputText(output: unknown): string {
  try { return resultText(output as ToolResult); } catch { return JSON.stringify(output) ?? ""; }
}

export const lookups = Object.fromEntries(Object.entries(AI_TOOLS).map(([name, t]) => [
  name, tool({ description: t.description, inputSchema: inputOf(t.input, (value) => tidied(name as AiToolName, value)), toModelOutput: ({ output }: { output: unknown }) => ({ type: "text" as const, value: outputText(output) }) } as never),
])) as unknown as ToolSet;

const asText = ({ output }: { output: unknown }) => ({ type: "text" as const, value: outputText(output) });
/** Preparing a change is checked again where it runs (`plan.ts`), which also has the better words for a mistake. */
const prepare = tool({ description: PREPARE.description, inputSchema: inputOf(PREPARE.input, (v) => v), toModelOutput: asText } as never);
const changeTools = Object.fromEntries(Object.values(CHANGE_TOOLS).map((t) => {
  const shape = z.toJSONSchema(t.input, { io: "input" }); delete shape.$schema;
  return [t.name, tool({ description: t.description, inputSchema: jsonSchema(shape as Parameters<typeof jsonSchema>[0]), toModelOutput: asText } as never)];
})) as unknown as ToolSet;

/** What goes along with this step: the lookups, the way to a change, and the tools of the changes this conversation is about. */
export function toolsFor({ changes, messages }: Pick<ChatRequest, "changes" | "messages">): ToolSet {
  if (!changes) return lookups;
  return { ...lookups, [PREPARE_TOOL]: prepare as ToolSet[string], ...Object.fromEntries(subjectsIn(messages).map((s) => [CHANGE_TOOLS[s].name, changeTools[CHANGE_TOOLS[s].name]])) };
}

function usageSoFar(messages: ChatRequest["messages"]): AssistantMetadata {
  const last = messages[messages.length - 1];
  const usage = last?.role === "assistant" ? (last.metadata as Partial<AssistantMetadata> | undefined) : undefined;
  const count = (value: unknown) => (typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : 0);
  return { model: "", inputTokens: count(usage?.inputTokens), outputTokens: count(usage?.outputTokens), cachedTokens: count(usage?.cachedTokens), cost: typeof usage?.cost === "number" ? usage.cost : null };
}

/** Said to the model once, as a message of its own, because an answer cannot be the last thing in a conversation with every provider. */
function rewrite({ unfounded, named, unprepared, claimed, messages }: Pick<ChatRequest, "unfounded" | "named" | "unprepared" | "claimed" | "messages">): string {
  // Preparing the same thing again would leave the user with two of it.
  const parts = (messages[messages.length - 1]?.parts ?? []) as { type: string; state?: string }[], prepared = parts.some((p) => p.state === "output-available" && p.type.startsWith("tool-") && p.type !== `tool-${PREPARE_TOOL}` && isChangeTool(p.type.slice(5)));
  return `[From Actual Bench, not from the user] ${[...(unfounded ? [wrongFigures(unfounded)] : []), ...(named ? [`Your last answer names ${list(named)}, which the user cannot see or use. ${prepared ? "What you prepared is there already, so do not prepare it again." : "If the user asked for something that needs it, use it now, with the likeliest choices, instead of describing it. Otherwise"} ${prepared ? "Write" : "write"} the whole answer again in plain words, without names of tools or their options.`] : []), ...(claimed ? ["Your last answer says that the change is made. It is only prepared, and takes effect when the user applies it. Write the whole answer again and say that."] : []), ...(unprepared ? ["You read how to prepare a change but prepared none. If the user asked for a change, prepare it now with the likeliest choices. If something is missing that only the user knows, or it cannot be done, say that in one or two sentences."] : [])].join(" ")} Do not mention this message or a correction.`;
}
const isRewrite = (input: ChatRequest) => !!(input.unfounded || input.named || input.unprepared || input.claimed);
const list = (items: readonly string[]) => items.map((f) => f.replace(/[\r\n\t"`]+/g, " ")).join(", ");
const wrongFigures = (figures: readonly string[]) => `Your last answer has ${list(figures)}, which ${figures.length === 1 ? "is" : "are"} in no result. Write the whole answer again, with only figures that a result gives. Look again at the totals of the results first: what was asked is often there. If a figure has to be worked out, use calculate. Leave out what you cannot base on a result.`;

/** A lookup the model asked for wrongly, in words it can correct itself by; null for any other error. */
function toolMistake(error: unknown): string | null {
  if (NoSuchToolError.isInstance(error)) return subjectOfTool(error.toolName) ? `Call ${PREPARE_TOOL} first.` : "This lookup is not available now.";
  if (!InvalidToolInputError.isInstance(error)) return null;
  const options = isAiToolName(error.toolName) ? ` ${optionsOf(error.toolName)}` : "";
  for (let e: unknown = error; e; e = (e as { cause?: unknown }).cause) {
    if (e instanceof z.core.$ZodError) return `The input was not valid. ${e.issues.slice(0, 3).map((i) => `${i.path.join(".") || "input"}: ${i.message}`).join("; ")}.${options}`;
  }
  return `The input was not valid.${options}`;
}

export async function chatResponse(input: ChatRequest & { /** What the user wants known about this budget. */ facts?: readonly string[]; skills?: readonly Skill[]; /** Told once what a request used, when the provider says so. */ onUse?: (use: ModelUse, isQuestion: boolean) => void }, provider: AiProvider, model: LanguageModel, signal: AbortSignal, timeout: { totalMs: number; chunkMs?: number } = TIME_LIMITS): Promise<Response> {
  const messages = messagesToSend(input.messages) as unknown as UIMessage[], tools = toolsFor({ changes: input.changes, messages: messages as unknown as ChatRequest["messages"] });
  const began = Date.now();
  const lastStep = stepsTaken(input.messages) >= MAX_STEPS - 1;
  const before = usageSoFar(input.messages);
  const prompt = systemPrompt(input);
  const now = `${prompt.now}${lastStep ? "\n\nYou have used all the lookups for this question. Answer now with what you have, and say what is missing." : ""}`;
  // Anthropic remembers up to a mark: one after what never changes, and one after the conversation so far, for the next step.
  const remember = { anthropic: { cacheControl: { type: "ephemeral" } } };
  const conversation = await convertToModelMessages(messages, { tools: { ...lookups, [PREPARE_TOOL]: prepare as ToolSet[string], ...changeTools }, ignoreIncompleteToolCalls: true });
  if (isRewrite(input)) conversation.push({ role: "user", content: rewrite(input) });
  if (provider.kind === "anthropic" && conversation.length) conversation[conversation.length - 1] = { ...conversation[conversation.length - 1], providerOptions: remember };
  const result = streamText({
    model: tellingWhatFailed(model), abortSignal: signal, maxRetries: 2, maxOutputTokens: 16_000, timeout,
    // Two parts only for Anthropic: some local models accept a single instruction message.
    instructions: provider.kind === "anthropic" ? [{ role: "system", content: prompt.fixed, providerOptions: remember }, { role: "system", content: now }] : `${prompt.fixed}\n\n${now}`,
    messages: conversation,
    ...(lastStep && !supportsToolChoice(provider) ? {} : { tools, ...(lastStep ? { toolChoice: "none" as const } : {}) }),
    onError: ({ error }) => console.warn(`[ai] ${provider.kind} ${input.model}: ${describeAiError(error, provider).code}${detailOf(error)}`),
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
        // From the first moment on, so the page can put the new answer in the place of the one before.
        if (part.type === "start" && isRewrite(input)) return { ...before, model: input.model, rewritten: stepsTaken(input.messages) };
        if (part.type !== "finish") return undefined;
        const reported = part.totalUsage.raw?.cost;
        const use = { inputTokens: part.totalUsage.inputTokens ?? 0, outputTokens: part.totalUsage.outputTokens ?? 0, cachedTokens: part.totalUsage.inputTokenDetails?.cacheReadTokens ?? 0, cost: typeof reported === "number" ? reported : null };
        if (part.finishReason !== "error" || use.inputTokens || use.outputTokens || use.cost) input.onUse?.({ ...use, tookMs: Date.now() - began }, stepsTaken(input.messages) === 0);
        return {
          model: input.model, inputTokens: before.inputTokens + use.inputTokens, outputTokens: before.outputTokens + use.outputTokens,
          cachedTokens: (before.cachedTokens ?? 0) + use.cachedTokens,
          cost: use.cost !== null ? (before.cost ?? 0) + use.cost : before.cost,
          cutShort: part.finishReason === "length",
        };
      },
    }).pipeThrough(timedOut),
  });
}
