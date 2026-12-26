"use client";

import { useCallback, useEffect, useLayoutEffect, useRef } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { localToday } from "@/features/assets-debt/lib/calendarDate";
import { getFeatureForPath } from "@/lib/features/catalogue";
import { generateId } from "@/lib/uuid";
import { useBudgetEditsStore } from "@/store/budgetEdits";
import type { ConnectionInstance } from "@/store/connection";
import { selectHasChanges, useStagedStore } from "@/store/staged";
import { aiApi, conversationsKey, PROVIDERS_KEY, type ProvidersAnswer } from "../api";
import { ASSISTANT_HREF, conversationHref, spendingLead, useAssistantStore } from "../store";
import { createBrowserSource } from "./browserSource";
import { choiceOf } from "./choice";
import { createSession, titleOf, toSave, type AssistantMessage } from "./session";

const hasUnsavedChanges = () => { const { edits, holds } = useBudgetEditsStore.getState(); return selectHasChanges(useStagedStore.getState()) || Object.keys(edits).length + Object.keys(holds).length > 0; };

/** The open conversation of this budget, shared by the page and the panel. `active`: it is on screen, so there has to be one. */
export function useAssistant(connection: ConnectionInstance, active: boolean) {
  const queryClient = useQueryClient();
  const session = useAssistantStore((s) => (s.connectionId === connection.id ? s.session : null));
  const show = useAssistantStore((s) => s.show);
  const budget = connection.budgetSyncId;

  const start = useCallback((id = generateId(), messages: AssistantMessage[] = []) => {
    let saving: Promise<unknown> = Promise.resolve();
    // A session outlives many renders, so it looks up the current choice for each question instead of keeping one.
    const using = () => {
      const state = useAssistantStore.getState();
      const choice = choiceOf(queryClient.getQueryData<ProvidersAnswer>(PROVIDERS_KEY)?.providers ?? [], state.providerId, state.model);
      return { providerId: choice.provider?.id ?? "", model: choice.model };
    };
    show(connection.id, createSession({
      id, messages, today: () => localToday(), source: (today) => createBrowserSource(connection, today, queryClient),
      settings: () => ({ ...using(), budgetName: connection.label, hasUnsavedChanges: hasUnsavedChanges(), lead: spendingLead(), page: getFeatureForPath(window.location.pathname)?.label }),
      onSettled: (all, asked) => {
        const body = { title: titleOf(all), providerId: asked.providerId || null, model: asked.model, messages: toSave(all) };
        saving = saving.then(() => aiApi.saveConversation(budget, id, body)).then(() => queryClient.invalidateQueries({ queryKey: conversationsKey(budget) }), (error: Error) => { toast.error(`This conversation could not be saved. ${error.message}`); });
      },
    }));
  }, [budget, connection, queryClient, show]);

  // Made when it is first shown, not on every page load.
  useEffect(() => { if (active && !session) start(); }, [active, session, start]);

  const read = useCallback(async (id: string) => (await aiApi.conversation(budget, id)).conversation.messages as AssistantMessage[], [budget]);

  return {
    session, start, read,
    startNew: () => start(),
    open: async (id: string) => {
      if (id === session?.chat.id) return;
      try { start(id, await read(id)); } catch (error) { toast.error((error as Error).message); }
    },
    /** One conversation was deleted; null when all were. */
    deleted: (id: string | null) => { if (id === null || id === session?.chat.id) { session?.discard(); start(); } },
  };
}

/**
 * The conversation of the full page, which follows the address: `?c=` names one, so refresh, Back and a bookmark work, and the page
 * without it is a new conversation. An answer still being worked on is never thrown away by opening the page.
 */
export function useAddressedAssistant(connection: ConnectionInstance) {
  const router = useRouter();
  const wanted = useSearchParams().get("c");
  const { session, start, read, deleted } = useAssistant(connection, false);
  const latest = useRef(wanted);

  useLayoutEffect(() => {
    latest.current = wanted;
    const { session: shown, connectionId, setDraft } = useAssistantStore.getState();
    const own = connectionId === connection.id ? shown : null;
    if (!wanted) {
      if (own?.isWorking()) window.history.replaceState(null, "", conversationHref(own));
      else if (!own || own.chat.messages.length) start();
      return;
    }
    if (own?.chat.id === wanted) return;
    const startOver = () => { window.history.replaceState(null, "", ASSISTANT_HREF); start(); };
    // Another budget was opened on this page: the address still names a conversation of the one before.
    if (shown && !own && shown.chat.id === wanted) { setDraft(""); startOver(); return; }
    read(wanted).then((messages) => { if (latest.current === wanted) start(wanted, messages); }, () => {
      if (latest.current !== wanted) return;
      toast.error("This conversation is not saved for this budget. It may have been deleted.");
      startOver();
    });
  }, [wanted, connection.id, start, read]);

  return {
    /** Null while a saved one is being read. */
    session: wanted && session?.chat.id !== wanted ? null : session,
    startNew: () => { start(); if (wanted) router.push(ASSISTANT_HREF); },
    open: (id: string) => { if (id !== wanted) router.push(`${ASSISTANT_HREF}?c=${encodeURIComponent(id)}`); },
    /** The first question gives a new conversation its address. */
    asked: () => { if (!wanted && session) window.history.replaceState(null, "", `${ASSISTANT_HREF}?c=${encodeURIComponent(session.chat.id)}`); },
    deleted: (id: string | null) => { if (id === null || id === wanted) { window.history.replaceState(null, "", ASSISTANT_HREF); deleted(id); } },
  };
}
