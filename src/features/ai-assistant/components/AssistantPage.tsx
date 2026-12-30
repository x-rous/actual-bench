"use client";

import { useState, useSyncExternalStore } from "react";
import { useChat } from "@ai-sdk/react";
import { ArrowLeft, Download, History as HistoryIcon, Loader2, Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { PageLayout } from "@/components/layout/PageLayout";
import { localToday } from "@/features/assets-debt/lib/calendarDate";
import type { AiProvider } from "@/lib/ai/providers";
import { cn } from "@/lib/utils";
import { selectActiveInstance, useConnectionStore, type ConnectionInstance } from "@/store/connection";
import { useAiProviders } from "../api";
import { conversationText, downloadText, fileName } from "../lib/exports";
import { isLookup, titleOf, type AssistantSession } from "../lib/session";
import { useAddressedAssistant } from "../lib/useAssistant";
import { AssistantChat } from "./AssistantChat";
import { AssistantHeader, type AssistantView } from "./AssistantHeader";
import { AssistantSettings } from "./AssistantSettings";
import { Changes } from "./Changes";
import { History, useConversations } from "./History";
import { Skills } from "./Skills";
import { SourceDetails } from "./Sources";
import { SplitHandle, useSplit } from "./SplitHandle";

/** From this width there is room for a source beside the conversation; below it, sources open under the answer. */
const ROOMY = "(min-width: 1280px)";
const useRoomy = () => useSyncExternalStore(
  (changed) => { const query = window.matchMedia(ROOMY); query.addEventListener("change", changed); return () => query.removeEventListener("change", changed); },
  () => window.matchMedia(ROOMY).matches, () => false,
);

/** The top of the chat: the open conversation and what can be done with it, beside the tabs. */
function ChatHeader({ connection, session, onList, onNew, onAsk }: { connection: ConnectionInstance; session: AssistantSession; /** On a narrow screen, where the list takes the place of the conversation. */ onList: () => void; onNew: () => void; /** The question box has something new in it. */ onAsk: () => void }) {
  const { messages, status } = useChat({ chat: session.chat });
  const saved = useConversations(connection.budgetSyncId).data?.conversations.find((c) => c.id === session.savedId())?.title;
  const title = messages.length ? saved ?? titleOf(messages) : null, answered = messages.some((m) => m.role === "assistant");
  const save = () => { const today = localToday(), name = title ?? "Conversation"; downloadText(fileName(name, today, "md"), conversationText(name, connection.label, today, messages)); };
  return (
    <AssistantHeader view="chat" onAsk={onAsk}
      start={<Button variant="ghost" size="icon-sm" className="-ml-1.5 lg:hidden" aria-label="Saved conversations" title="Saved conversations" onClick={onList}><HistoryIcon /></Button>}
      actions={<>
        {title && <h2 className="hidden min-w-0 truncate text-[13px] text-muted-foreground sm:block" title={title}>{title}</h2>}
        {answered && <Button variant="ghost" size="sm" className="shrink-0" aria-label="Export conversation" disabled={status === "streaming" || status === "submitted"} title="Save this conversation as a Markdown file" onClick={save}><Download /><span className="hidden xl:inline">Export conversation</span></Button>}
        <Button variant="ghost" size="icon-sm" className="shrink-0 lg:hidden" aria-label="New conversation" title="New conversation" onClick={onNew}><Plus /></Button>
      </>} />
  );
}

/** The open conversation, and beside it the source that was opened. */
function ChatArea({ session, providers, onAsked }: { session: AssistantSession; providers: AiProvider[]; onAsked: () => void }) {
  const roomy = useRoomy();
  const { messages } = useChat({ chat: session.chat });
  const [openId, setOpenId] = useState<string | null>(null);
  const split = useSplit("source", 42, 28, 60);
  const part = roomy && openId ? messages.flatMap((m) => m.parts).find((p) => isLookup(p) && p.toolCallId === openId) : undefined;
  const source = part && isLookup(part) && part.state === "output-available" ? part : undefined;
  const close = () => { document.querySelector<HTMLElement>(`[data-source="${CSS.escape(openId ?? "")}"]`)?.focus(); setOpenId(null); };
  return (
    <>
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        <AssistantChat session={session} providers={providers} onPage onAsked={onAsked} sources={roomy ? { openId, onOpen: (id) => setOpenId(id === openId ? null : id) } : undefined} />
      </div>
      {source && <>
        <SplitHandle split={split} sizes="right" label="Resize the source" />
        <div className="flex min-h-0 shrink-0 flex-col border-l border-border" style={{ width: `${split.value}%` }}><SourceDetails key={source.toolCallId} part={source} onClose={close} /></div>
      </>}
    </>
  );
}

function Chat({ connection, providers }: { connection: ConnectionInstance; providers: AiProvider[] }) {
  const { session, startNew, open, asked, deleted } = useAddressedAssistant(connection);
  // On a narrow screen the list and the conversation take turns; from 1024px both are there.
  const [listOpen, setListOpen] = useState(false);
  const begin = () => { startNew(); setListOpen(false); };
  return (
    <>
    {session ? <ChatHeader key={`title ${session.chat.id}`} connection={connection} session={session} onList={() => setListOpen(true)} onNew={begin} onAsk={() => setListOpen(false)} /> : <AssistantHeader view="chat" />}
    <div className="flex min-h-0 flex-1">
      <div className={cn("min-h-0 w-full shrink-0 flex-col border-border lg:flex lg:w-64 lg:border-r xl:w-72 2xl:w-80", listOpen ? "flex" : "hidden")}>
        <div className="flex h-12 shrink-0 items-center gap-1 px-3">
          <Button variant="ghost" size="icon" className="-ml-1 lg:hidden" aria-label="Back to conversation" title="Back to conversation" onClick={() => setListOpen(false)}><ArrowLeft /></Button>
          <Button variant="outline" className="min-w-0 flex-1 text-[13px]" onClick={begin}><Plus /><span className="truncate">New conversation</span></Button>
        </div>
        <History budgetSyncId={connection.budgetSyncId} currentId={session?.savedId()} onOpen={(id) => { setListOpen(false); open(id); }} onDeleted={deleted} />
      </div>
      <div className={cn("min-h-0 min-w-0 flex-1 flex-col lg:flex", listOpen ? "hidden" : "flex")}>
        {session ? <div className="flex min-h-0 flex-1"><ChatArea key={session.chat.id} session={session} providers={providers} onAsked={asked} /></div>
          : <p className="flex items-center gap-2 p-4 text-sm text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" aria-hidden />Opening the conversation…</p>}
      </div>
    </div>
    </>
  );
}

export function AssistantPage({ view = "chat" }: { /** Its settings, its skills or the prepared changes, in place of the conversation. */ view?: AssistantView }) {
  const { data, error, refetch } = useAiProviders();
  const connection = useConnectionStore(selectActiveInstance);
  const say = (text: string) => <p className="p-4 text-sm text-muted-foreground">{text}</p>;
  // The conversation adds what can be done with it to the header, so it brings its own.
  const own = view === "chat" && data?.available && !!connection?.budgetSyncId;
  return (
    <PageLayout scrollManaged isError={!!error && !data} error={error} onRetry={() => void refetch()} header={own ? <></> : <AssistantHeader view={view} />}>
      {!data || !connection ? <p className="flex items-center gap-2 p-4 text-sm text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" aria-hidden />Loading…</p>
        : !data.available ? say("The AI Assistant is switched off on this Bench server.")
        : !connection.budgetSyncId ? say("Open a budget to use the AI Assistant.")
        : view === "changes" ? <Changes key={connection.id} connection={connection} />
        : view === "skills" ? <Skills key={connection.id} connection={connection} />
        : view === "settings" ? <AssistantSettings connection={connection} providers={data.providers} />
        : <Chat key={connection.id} connection={connection} providers={data.providers} />}
    </PageLayout>
  );
}
