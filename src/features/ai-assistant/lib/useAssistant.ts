"use client";

import { useCallback, useEffect, useLayoutEffect, useRef } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { localToday } from "@/features/assets-debt/lib/calendarDate";
import { getFeatureForPath } from "@/lib/features/catalogue";
import { generateId } from "@/lib/uuid";
import type { ConnectionInstance } from "@/store/connection";
import { aiApi, conversationsKey, PROVIDERS_KEY, type ProvidersAnswer } from "../api";
import { ASSISTANT_HREF, conversationHref, mayPrepareChanges, recordOf, spendingLead, useAssistantStore } from "../store";
import { createBudgetSource } from "./budgetSource";
import { hasUnsavedChanges, knownStates, prepareChange } from "./changes";
import { choiceOf } from "./choice";
import { createSession, titleOf, toSave, type AssistantMessage } from "./session";


/** The page the question is asked beside, and what is open on it. Nothing on the assistant's own page. */
function openPage(): { page?: string; record?: string } {
  const path = window.location.pathname, page = getFeatureForPath(path)?.label;
  return page ? { page, record: recordOf({ path, record: useAssistantStore.getState().record })?.slice(0, 100) } : {};
}

/** The open conversation of this budget, shared by the page and the panel. `active`: it is on screen, so there has to be one. */
export function useAssistant(connection: ConnectionInstance, active: boolean) {
  const queryClient = useQueryClient();
  const session = useAssistantStore((s) => (s.connectionId === connection.id ? s.session : null));
  const show = useAssistantStore((s) => s.show);
  const budget = connection.budgetSyncId;
  // Goes up with every conversation shown or asked for, so a slow read never replaces a newer one.
  const opening = useRef(0);
  useEffect(() => () => { opening.current += 1; }, [connection.id]);

  const start = useCallback((id = generateId(), messages: AssistantMessage[] = [], savedAt?: string) => {
    let saving: Promise<unknown> = Promise.resolve();
    // Only the first save may make the conversation: once it was deleted, in another tab too, a later save must not bring it back.
    let isNew = messages.length === 0;
    // Where it is kept, and since when. Another tab can go on with the same conversation; then this one goes on in a copy.
    let kept = id, basedOn = savedAt, copyOf: string | undefined;
    opening.current += 1;
    // A session outlives many renders, so it looks up the current choice for each question instead of keeping one.
    const using = () => {
      const state = useAssistantStore.getState();
      const choice = choiceOf(queryClient.getQueryData<ProvidersAnswer>(PROVIDERS_KEY)?.providers ?? [], state.providerId, state.model);
      return { providerId: choice.provider?.id ?? "", model: choice.model, baseUrl: choice.provider?.baseUrl ?? "" };
    };
    const save = (all: AssistantMessage[], asked: { providerId: string; model: string }) => {
      const body = { title: titleOf(all), providerId: asked.providerId || null, model: asked.model, messages: toSave(all) };
      const put = async () => { basedOn = (await aiApi.saveConversation(budget, kept, { ...body, isNew, basedOn, copyOf })).conversation.updatedAt; isNew = false; };
      saving = saving.then(async () => {
        if (session.isDiscarded()) return;
        try { await put(); } catch (error) {
          if ((error as { status?: number }).status !== 409) throw error;
          // Deleted while this was on its way: a copy would bring it back.
          if (session.isDiscarded()) return;
          copyOf = kept; kept = generateId(); isNew = true; basedOn = undefined;
          await put();
          // Or while the copy was: nobody has seen it yet, so it goes too.
          if (session.isDiscarded()) { await aiApi.removeConversation(budget, kept); return; }
          // The address and the list name what is on screen now.
          const address = conversationHref(session); session.keptAs(kept);
          if (window.location.pathname + window.location.search === address) window.history.replaceState(null, "", conversationHref(session));
          toast.info("This conversation was continued in another tab, so what you ask here is kept as a conversation of its own.");
        }
      }).then(() => queryClient.invalidateQueries({ queryKey: conversationsKey(budget) }), (error: Error) => { toast.error(`This conversation could not be saved. ${error.message}`); });
    };
    const session = createSession({
      id, messages, today: () => localToday(), source: (today) => createBudgetSource(connection, today, queryClient),
      settings: () => ({ ...using(), budgetName: connection.label, budgetSyncId: budget, hasUnsavedChanges: hasUnsavedChanges(), lead: spendingLead(), changes: mayPrepareChanges(), ...openPage() }),
      prepare: (tool, input, source, today, earlier) => prepareChange(connection, queryClient, { tool, input, source, today, earlier }), stateOf: (ids) => knownStates(queryClient, budget, ids),
      onAsked: save, onSettled: save,
    });
    show(connection.id, session);
  }, [budget, connection, queryClient, show]);

  // Made when it is first shown, not on every page load.
  useEffect(() => { if (active && !session) start(); }, [active, session, start]);

  const read = useCallback(async (id: string) => { const { messages, updatedAt } = (await aiApi.conversation(budget, id)).conversation; return [messages as AssistantMessage[], updatedAt] as const; }, [budget]);

  return {
    session, start, read,
    startNew: () => start(),
    open: async (id: string) => {
      const mine = (opening.current += 1);
      if (id === session?.savedId()) return;
      try { const saved = await read(id); if (mine === opening.current) start(id, ...saved); } catch (error) { if (mine === opening.current) toast.error((error as Error).message); }
    },
    /** One conversation was deleted; null when all were. */
    deleted: (id: string | null) => { if (id === null || id === session?.savedId()) { session?.discard(); start(); } },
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
  // Another conversation was asked for, or a new one: what is still being read must not take its place before the address has changed.
  const leaving = useRef(false);

  useLayoutEffect(() => {
    latest.current = wanted; leaving.current = false;
    const { session: shown, connectionId, setDraft, setFile } = useAssistantStore.getState();
    const own = connectionId === connection.id ? shown : null;
    if (!wanted) {
      if (own?.isWorking()) window.history.replaceState(null, "", conversationHref(own));
      else if (!own || own.chat.messages.length) start();
      return;
    }
    if (own?.savedId() === wanted) return;
    const startOver = () => { window.history.replaceState(null, "", ASSISTANT_HREF); start(); };
    // Another budget was opened on this page: the address still names a conversation of the one before.
    if (shown && !own && shown.savedId() === wanted) { setDraft(""); setFile(null); startOver(); return; }
    let current = true;
    read(wanted).then((saved) => { if (current && !leaving.current && latest.current === wanted) start(wanted, ...saved); }, () => {
      if (!current || leaving.current || latest.current !== wanted) return;
      toast.error("This conversation is not saved for this budget. It may have been deleted.");
      startOver();
    });
    return () => { current = false; };
  }, [wanted, connection.id, start, read]);

  return {
    /** Null while a saved one is being read. */
    session: wanted && session?.savedId() !== wanted ? null : session,
    startNew: () => { leaving.current = !!wanted; start(); if (wanted) router.push(ASSISTANT_HREF); },
    open: (id: string) => { if (id === wanted) return; leaving.current = true; router.push(`${ASSISTANT_HREF}?c=${encodeURIComponent(id)}`); },
    /** The first question gives a new conversation its address. */
    asked: () => { if (!wanted && session) window.history.replaceState(null, "", `${ASSISTANT_HREF}?c=${encodeURIComponent(session.savedId())}`); },
    deleted: (id: string | null) => { if (id === null || id === wanted) { window.history.replaceState(null, "", ASSISTANT_HREF); deleted(id); } },
  };
}
