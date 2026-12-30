import { Chat } from "@ai-sdk/react";
import { DefaultChatTransport, lastAssistantMessageIsCompleteWithToolCalls, type UIMessage } from "ai";
import { MAX_STEPS, type AssistantMetadata, type SpendingLead } from "@/lib/ai/chatTypes";
import { FigureCheck } from "@/lib/ai/figures";
import { CHANGE_TOOLS, isChangeTool, PREPARE_TOOL } from "@/lib/ai/changes/tools";
import type { ChangeState } from "@/lib/ai/changes/types";
import { AI_TOOLS, type ToolResult } from "@/lib/ai/tools/definitions";
import { runAiTool, type ToolAnswer } from "@/lib/ai/tools/run";
import type { ToolSource } from "@/lib/ai/tools/source";
import { SKILL_PART, type SkillRun } from "@/lib/ai/skills/skill";
import { STATEMENT_PART, type StatementFile } from "@/lib/ai/statement";
import { messagesToSend } from "@/lib/ai/window";

export type AssistantMessage = UIMessage<AssistantMetadata>;

export type SessionOptions = {
  id: string;
  messages?: AssistantMessage[];
  /** Read for every request, so unsaved work counts at once. The provider and the model stay those the question was asked with. */
  settings: () => { providerId: string; model: string; /** Where the provider is, as the user agreed to it. */ baseUrl: string; budgetName: string; hasUnsavedChanges: boolean; /** The page that is open, by its name in the menu. */ page?: string; /** The one loan, card or asset open on it. */ record?: string; lead?: SpendingLead; /** Changes may be prepared. */ changes?: boolean };
  /** Prepares a change and keeps it for the user to decide on. Nothing is written to the budget. */
  prepare?: (tool: string, input: unknown, source: ToolSource, today: string, /** The changes prepared before in this conversation. */ earlier: string[]) => Promise<ToolAnswer>;
  /** What became of the changes with these ids, as far as it is known here. */
  stateOf?: (ids: string[]) => { title: string; state: ChangeState }[];
  today: () => string;
  /** The day a request is sent, for the usage, when `today` is not the real one. */
  sentOn?: () => string;
  source: (today: string) => ToolSource;
  /** An answer is complete, or ended early: worth keeping either way. With the model that was asked. */
  onSettled: (messages: AssistantMessage[], asked: { providerId: string; model: string }) => void;
  /** A question was sent, and nothing is answered yet: worth keeping, in case the page is closed before the answer is complete. */
  onAsked?: (messages: AssistantMessage[], asked: { providerId: string; model: string }) => void;
  fetch?: typeof fetch;
};

/** What the lookups and changes are called between Bench and the model. */
const TOOL_NAMES = new RegExp(`\\b(?:${[...Object.keys(AI_TOOLS).filter((n) => n.includes("_")), ...Object.values(CHANGE_TOOLS).map((t) => t.name), PREPARE_TOOL].join("|")})\\b`, "g");
export const toolsNamedIn = (text: string): string[] => [...new Set(text.match(TOOL_NAMES) ?? [])];

const stepsOf = (message: AssistantMessage | undefined) => message?.parts.filter((p) => p.type === "step-start").length ?? 0;

/**
 * One conversation. The model runs on the server one step at a time; its lookups run here, one after another, against the open
 * budget. Stopping is final for a question: a lookup still under way is dropped, not sent.
 */
const DONE = "set|changed|updated|added|created|deleted|removed|moved|increased|decreased|raised|lowered|reduced|renamed|merged|split|recorded|applied|closed";
const CLAIMS = new RegExp(`\\bI(?:['’]ve| have)?(?: (?:now|just|already|successfully))* (?:${DONE})\\b|\\b(?:has|have) (?:now |already |successfully )?been (?:successfully )?(?:${DONE})\\b`, "i");
/** Whether an answer says that a change is made. The assistant only ever prepares one. */
export const claimsDone = (text: string): boolean => CLAIMS.test(text);

export function createSession(options: SessionOptions) {
  let today = options.today();
  let source = options.source(today);
  // Goes up with every question and every stop, so late results of an earlier one are recognised.
  let turn = 0;
  let stopped = false;
  // A question is being worked on. Only then is there anything to stop, or to save.
  let working = false;
  let queue: Promise<unknown> = Promise.resolve();
  let discarded = false, savedId = options.id;
  // The question was not sent yet.
  let fresh = false;
  // Its answer was sent back once because of a figure that no result has, or because it names a tool. Once is enough: after that the page points the figure out.
  let sentBack = false;
  // Chosen when a question is asked: the rest of its answer never goes to a provider picked meanwhile, or to another address of the same one.
  // So are the page and what is open on it: "this" is what was open when it was asked.
  let asked: { providerId: string; model: string; baseUrl: string; page?: string; record?: string } = { providerId: "", model: "", baseUrl: "" };
  const settle = (messages: AssistantMessage[]) => { if (working) { working = false; options.onSettled(messages, asked); } };
  const begin = () => {
    turn += 1; stopped = false; working = true; sentBack = false;
    const { providerId, model, baseUrl, page, record } = options.settings();
    asked = { providerId, model, baseUrl, page, record };
    // A lookup of an earlier question that never ends must not hold this one up.
    queue = Promise.resolve();
    today = options.today(); source = options.source(today);
  };

  /** Whether changes may be prepared for the question that is open: not when it runs a skill that only looks things up. */
  const mayChange = (messages: AssistantMessage[]) => { const question = messages.findLast((m) => m.role === "user"); return !!options.settings().changes && ((question && skillOf(question))?.changes ?? true); };

  /** What is wrong with a finished answer, while there is still a try left to write it again: figures that no result has, and names only the model knows. */
  const faults = (messages: AssistantMessage[]): { unfounded?: string[]; named?: string[]; unprepared?: true; claimed?: true } | null => {
    const last = messages[messages.length - 1];
    if (stopped || sentBack || !working || last?.role !== "assistant" || stepFollows(last) || stepsOf(last) >= MAX_STEPS || last.metadata?.cutShort || !textOf(last).trim()) return null;
    const figures = lookupsOf(last).some((p) => p.state === "output-available") ? checkFigures(messages).get(last.id)?.slice(0, 20).map((f) => f.slice(0, 60)) : undefined;
    const question = messages.findLast((m) => m.role === "user"), named = toolsNamedIn(textOf(last)).filter((name) => !question || !textOf(question).includes(name)).slice(0, 20);
    // It read how to prepare a change, and then prepared none.
    const calls = lookupsOf(last).map(lookupName).filter(isChangeTool), unprepared = calls.length > 0 && calls.every((name) => name === PREPARE_TOOL);
    const claimed = claimsDone(textOf(last)) && lookupsOf(last).some((p) => p.state === "output-available" && isChangeTool(lookupName(p)) && lookupName(p) !== PREPARE_TOOL);
    return figures?.length || named.length || unprepared || claimed ? { ...(claimed ? { claimed } : {}), ...(unprepared ? { unprepared } : {}), ...(figures?.length ? { unfounded: figures } : {}), ...(named.length ? { named } : {}) } : null;
  };
  const goesOn = (messages: AssistantMessage[]) => !stopped && stepsOf(messages[messages.length - 1]) < MAX_STEPS && (lastAssistantMessageIsCompleteWithToolCalls({ messages }) || !!faults(messages));

  const chat = new Chat<AssistantMessage>({
    id: options.id, messages: options.messages ?? [],
    transport: new DefaultChatTransport<AssistantMessage>({ api: "/api/ai/chat", body: () => ({ ...options.settings(), ...asked, today, sentOn: (options.sentOn ?? options.today)() }), prepareSendMessagesRequest: ({ body, messages }) => { if (fresh) { fresh = false; options.onAsked?.(messages, asked); } const again = faults(messages); if (again) sentBack = true; const question = messages.findLast((m) => m.role === "user"); return { body: { ...body, changes: mayChange(messages), ...(question && skillOf(question) ? { runsSkill: true, ableTo: !!options.settings().changes } : {}), ...again, prepared: options.stateOf?.(changesOf(messages)).slice(-20) ?? [], messages: messagesToSend(messages.map(withoutReplaced)) } }; }, ...(options.fetch ? { fetch: options.fetch } : {}) }),
    sendAutomaticallyWhen: ({ messages }) => goesOn(messages),
    onToolCall: ({ toolCall }) => {
      if (toolCall.dynamic) return;
      const mine = turn, reader: ToolSource = { ...source, statements: () => chat.messages.flatMap(filesOf) };
      queue = queue.then(async () => {
        if (mine !== turn) return;
        const change = isChangeTool(toolCall.toolName);
        // Switched off while the model was still answering.
        const answer = change && !mayChange(chat.messages) ? { ok: false as const, error: options.settings().changes ? "This skill only looks things up, so no change can be prepared now." : "The user has switched off preparing changes." } : options.prepare && change ? await options.prepare(toolCall.toolName, toolCall.input, reader, today, changesOf(chat.messages)) : await runAiTool(reader, toolCall.toolName, toolCall.input);
        if (mine !== turn) return;
        const call = { tool: toolCall.toolName as never, toolCallId: toolCall.toolCallId };
        void chat.addToolOutput(answer.ok ? { ...call, output: answer.result as never } : { ...call, state: "output-error", errorText: answer.error });
      });
    },
    onFinish: ({ messages, isAbort, isError }) => {
      const last = messages[messages.length - 1];
      const waiting = !stopped && last?.role === "assistant" && (stepFollows(last) || (!isAbort && !isError && !!faults(messages)));
      if (isAbort || isError || !waiting) settle(messages);
    },
  });

  const opened = new Set((options.messages ?? []).map((m) => m.id));

  return {
    chat,
    /** The name it is kept under: another one than its chat has, once it goes on in a copy. */
    savedId: () => savedId,
    keptAs(id: string) { savedId = id; },
    /** The last answer was ended by the user. */
    wasStopped: () => stopped,
    /** An answer is being worked on, also between two steps. */
    isWorking: () => working,
    /** False for an answer loaded from history: nothing is running for it. */
    isRunning: (messageId: string) => !stopped && !opened.has(messageId),
    /** `skill`: the skill the question runs, as it is now. */
    ask(text: string, file?: StatementFile | null, skill?: SkillRun) {
      begin(); fresh = true;
      return chat.sendMessage(file || skill ? { role: "user", parts: [{ type: "text", text }, ...(skill ? [{ type: SKILL_PART, data: skill } as const] : []), ...(file ? [{ type: STATEMENT_PART, data: file } as const] : [])] } : { text });
    },
    /** Asks a question again in other words. What was answered to it goes, and so does everything after it. */
    edit(messageId: string, text: string, skill?: SkillRun) {
      begin(); fresh = true;
      const file = chat.messages.find((m) => m.id === messageId)?.parts.find((p) => p.type === STATEMENT_PART);
      return chat.sendMessage(file || skill ? { role: "user", messageId, parts: [{ type: "text", text }, ...(skill ? [{ type: SKILL_PART, data: skill } as const] : []), ...(file ? [file] : [])] } : { text, messageId });
    },
    /** Asks the last question again, after a failure or for another answer: with another model, for example. */
    retry() {
      begin(); fresh = false;
      return chat.regenerate();
    },
    stop() {
      if (!working) return;
      const streaming = chat.status === "streaming" || chat.status === "submitted";
      turn += 1; stopped = true;
      void chat.stop();
      // Between two steps nothing is streaming, so nothing else would report the end.
      if (!streaming) settle(chat.messages);
    },
    /** It was deleted: a save still waiting must not bring it back. */
    isDiscarded: () => discarded,
    /** Ends it without saving, for a conversation that was deleted: saving it would bring it back. */
    discard() {
      turn += 1; stopped = true; working = false; discarded = true;
      void chat.stop();
    },
  };
}
export type AssistantSession = ReturnType<typeof createSession>;

/** Whether another step follows: the newest step asked for a lookup, also when words came after it, and there are steps left. */
export function stepFollows(message: AssistantMessage): boolean {
  const step = message.parts.slice(message.parts.findLastIndex((p) => p.type === "step-start") + 1);
  return step.some(isLookup) && stepsOf(message) < MAX_STEPS;
}

export type LookupPart = { type: string; toolCallId: string; toolName?: string; state: string; input?: unknown; output?: unknown; errorText?: string };
export const isLookup = (part: { type: string }): part is LookupPart => part.type.startsWith("tool-") || part.type === "dynamic-tool";
export const lookupsOf = (message: AssistantMessage) => message.parts.filter(isLookup) as unknown as LookupPart[];
export const lookupName = (part: LookupPart) => (part.type === "dynamic-tool" ? part.toolName ?? "" : part.type.slice(5));

/** The id of the change a call prepared. */
export const changeOf = (part: LookupPart): string | undefined => (part.state === "output-available" ? (part.output as ToolResult | undefined)?.change : undefined);
const changesOf = (messages: readonly AssistantMessage[]): string[] => messages.flatMap((m) => lookupsOf(m).flatMap((p) => changeOf(p) ?? []));

/** The statement files that came with a message. */
export const filesOf = (message: AssistantMessage): StatementFile[] => message.parts.flatMap((p) => (p.type === STATEMENT_PART ? [(p as unknown as { data: StatementFile }).data] : []));

const skillIn = (part: { type: string }): SkillRun | undefined => (part.type === SKILL_PART ? (part as unknown as { data: SkillRun }).data : undefined);
/** The skill a question ran. */
export const skillOf = (message: AssistantMessage): SkillRun | undefined => message.parts.map(skillIn).find(Boolean);

/** The words of a message. What a model says beside a lookup that failed is about its own trouble, so it goes once there are later words. */
export function textOf(message: AssistantMessage): string {
  const steps: { words: string[]; failed: boolean }[] = [{ words: [], failed: false }];
  for (const part of message.parts) {
    const step = steps[steps.length - 1];
    if (part.type === "step-start") steps.push({ words: [], failed: false });
    else if (part.type === "text") step.words.push(part.text);
    else if (isLookup(part) && part.state === "output-error") step.failed = true;
  }
  const last = steps.findLastIndex((s) => s.words.some((w) => w.trim())), replaced = message.metadata?.rewritten ?? 0;
  return steps.flatMap((s, i) => ((s.failed && i < last) || (i <= replaced && last > replaced) ? [] : s.words)).join("\n\n");
}

/** A message without the words that were sent back and written again: they are not shown, so they are not kept or sent on either. Its lookups and steps stay. */
export function withoutReplaced(message: AssistantMessage): AssistantMessage {
  const replaced = message.metadata?.rewritten ?? 0;
  if (!replaced) return message;
  const steps: AssistantMessage["parts"][] = [[]];
  for (const part of message.parts) { if (part.type === "step-start") steps.push([part]); else steps[steps.length - 1].push(part); }
  // Until there are new words, the model still needs the old ones to correct them.
  if (!steps.slice(replaced + 1).some((step) => step.some((p) => p.type === "text" && p.text.trim()))) return message;
  return { ...message, parts: steps.flatMap((step, i) => (i > replaced ? step : step.filter((p) => p.type !== "text" && (p.type !== "reasoning" || step.some(isLookup))))) };
}

/** What is saved: everything but the model's reasoning, which is only of use while it works. */
export function toSave(messages: readonly AssistantMessage[]) {
  return messages.map(withoutReplaced).flatMap((m) => {
    const parts = m.parts.filter((p) => p.type !== "reasoning").map((p) => Object.fromEntries(Object.entries(p).filter(([key]) => !/providerMetadata$/i.test(key))));
    return parts.length ? [{ ...m, parts }] : [];
  });
}

/** The figures of each finished answer that no lookup so far accounts for, by message id. */
export function checkFigures(messages: readonly AssistantMessage[]): Map<string, string[]> {
  const found = new Map<string, string[]>();
  const figures = new FigureCheck();
  // Today may always be named.
  figures.question(new Date().toDateString());
  for (const message of messages) {
    if (message.role === "user") { figures.question([textOf(message), skillOf(message)?.request ?? ""].join("\n")); continue; }
    for (const part of message.parts) if (isLookup(part) && part.state === "output-available") figures.lookup({ name: lookupName(part), input: part.input, result: part.output as ToolResult });
    const missing = figures.unmatched(textOf(message));
    if (missing.length) found.set(message.id, missing);
  }
  return found;
}

/** The first question, cut to fit a list. */
export function titleOf(messages: readonly AssistantMessage[]): string {
  const first = messages.find((m) => m.role === "user");
  const text = first ? textOf(first).replace(/\s+/g, " ").trim() : "";
  return !text ? "Conversation" : text.length > 80 ? `${text.slice(0, 79)}…` : text;
}
