"use client";

import { useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { toast } from "sonner";
import { Button, buttonVariants } from "@/components/ui/button";
import { MAX_QUESTIONS, questionText } from "@/lib/ai/memory";
import { AI_PROVIDER_PRESETS, type AiProvider } from "@/lib/ai/providers";
import { getFeatureForPath } from "@/lib/features/catalogue";
import { useBudgetEditsStore } from "@/store/budgetEdits";
import { selectActiveInstance, useConnectionStore } from "@/store/connection";
import { selectHasChanges, useStagedStore } from "@/store/staged";
import { useAiMemory, useAiSkills, useSaveAiMemory } from "../api";
import { choiceOf, modelKey, readModelKey } from "../lib/choice";
import { startsFor } from "../lib/pageStarts";
import { startWith } from "../lib/startWith";
import type { AssistantSession } from "../lib/session";
import { agree, hasAgreed, recordOf, SETTINGS_HREF, useAssistantStore } from "../store";
import { ChangeCard } from "./ChangeCard";
import { Conversation, type SourceView } from "./Conversation";
import { ModelSelect } from "./ModelSelect";

const settingsLink = (text: string) => <Link href={SETTINGS_HREF} className={buttonVariants({ size: "sm" })}>{text}</Link>;

/** What leaves Bench when a question is asked, in the same words before the first question and in the settings. */
export function WhatIsSent({ provider }: { provider?: AiProvider }) {
  const to = provider && (provider.kind === "openrouter" ? ", which passes it to the company that runs the model you chose" : AI_PROVIDER_PRESETS[provider.kind].fixedUrl ? "" : ` at ${provider.baseUrl}`);
  return (
    <>
      <p>To answer, the assistant sends your question, the conversation so far, what you asked it to remember and the budget data it looks up to {provider ? <><span className="font-medium">{provider.label}</span>{to}</> : "the provider of the model you use"}.</p>
      <p>That can include account names and balances, categories, payees, amounts, dates and notes, the budget, rules and schedules, your loans, credit cards, assets and cashflow plans, the name of the page you are on and of the loan, card or asset open there, and entries of a bank statement you attach. Your Actual password, encryption password and API keys are never sent.</p>
      <p>Conversations, prepared changes and what the assistant knows are saved on your Bench server, where you can delete them.</p>
    </>
  );
}

/** The open conversation with everything around it: what is still missing before a question can be asked, the model, and unsaved work. The page and the panel both show this. */
export function AssistantChat({ session, providers, sources, onPage, onAsked }: { session: AssistantSession; providers: AiProvider[]; /** On the full page, where a new conversation starts in the middle. */ onPage?: boolean; onAsked?: () => void; /** Opens sources beside the conversation instead of under the answer. */ sources?: SourceView }) {
  const { providerId, model: picked, choose } = useAssistantStore();
  const here = usePathname(), path = useAssistantStore((s) => s.path), record = useAssistantStore(recordOf);
  // Beside a page it is that page; on its own page, the one it was opened from.
  const feature = getFeatureForPath(onPage ? path : here);
  const { provider, model } = choiceOf(providers, providerId, picked);
  const [agreed, setAgreed] = useState<string | null>(null);
  const unsaved = useStagedStore(selectHasChanges);
  const unsavedBudget = useBudgetEditsStore((s) => Object.keys(s.edits).length > 0 || Object.keys(s.holds).length > 0);
  const connection = useConnectionStore(selectActiveInstance);
  const { data: memory } = useAiMemory(connection?.budgetSyncId), save = useSaveAiMemory(connection?.budgetSyncId ?? "");
  const { data: library } = useAiSkills(connection?.budgetSyncId);
  const questions = memory?.questions ?? [];
  const saved = (text: string) => {
    const question = questionText.safeParse(text), on = question.success && questions.includes(question.data);
    if (!memory || !question.success || (!on && questions.length >= MAX_QUESTIONS)) return undefined;
    return { on, toggle: () => save.mutate({ do: on ? "remove" : "add", list: "questions", text: question.data }, { onError: (error) => toast.error((error as Error).message) }) };
  };
  const standard = providers.find((p) => p.isDefault);
  const anyOn = providers.some((p) => p.enabled);

  const blocked = !providers.length
    ? <><p>Ask questions about your budget in your own words. Every answer lists the data it is based on. The assistant can also prepare changes, which you check and apply yourself.</p><p>It needs an AI provider: OpenRouter, Anthropic, OpenAI, or a model on your own computer with Ollama or LM Studio.</p>{settingsLink("Set up a provider")}</>
    : !anyOn ? <><p>{providers.length === 1 ? `${providers[0].label} is` : "All your AI providers are"} switched off. Switch one on to ask a question.</p>{settingsLink("Open settings")}</>
    : !provider && providerId && picked ? <p>The model you picked is from a provider that is switched off or removed. Pick another model below.</p>
    : !provider && standard?.model ? <><p>Your default model is from {standard.label}, which is switched off. Pick another model below, or change the default.</p>{settingsLink("Open settings")}</>
    : !provider || !model ? <><p>Choose a model to start.</p>{settingsLink("Choose a model")}</>
    : agreed !== `${provider.id} ${provider.baseUrl}` && !hasAgreed(provider) ? <><p className="font-medium">Before your first question</p><WhatIsSent provider={provider} /><Button size="sm" onClick={() => { agree(provider); setAgreed(`${provider.id} ${provider.baseUrl}`); }}>Agree and continue</Button></>
    : null;

  return (
    <Conversation key={session.chat.id} session={session} sources={sources} onPage={onPage} onAsked={onAsked} renderChange={(id) => connection && <ChangeCard id={id} connection={connection} />} starts={startWith({ saved: questions, skills: library?.skills, here: startsFor(feature?.href, record), onPage })} saved={saved} skills={library?.skills} connection={connection}
      blocked={blocked && <div className="space-y-3 text-[13px]">{blocked}</div>}
      notice={unsaved || unsavedBudget ? "You have unsaved changes. Answers use only what is saved." : null}
      picker={anyOn ? <><div className="flex max-w-72 min-w-0"><ModelSelect quiet ariaLabel="Model" providers={providers} value={provider && model ? modelKey(provider.id, model) : ""} onChange={(key) => { const next = readModelKey(key); if (next) choose(next.providerId, next.model); }} /></div>{provider && providers.filter((p) => p.enabled).length > 1 && <span className="hidden max-w-28 shrink-0 truncate pl-1 text-xs text-muted-foreground sm:block" title={provider.label}>{provider.label}</span>}</> : null} />
  );
}
