"use client";

import { useState, useSyncExternalStore } from "react";
import Link from "next/link";
import { useChat } from "@ai-sdk/react";
import { ArrowLeft, Download, History as HistoryIcon, ListChecks, Loader2, Plus, Settings, Sparkles } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import { PageLayout } from "@/components/layout/PageLayout";
import { localToday } from "@/features/assets-debt/lib/calendarDate";
import type { AiProvider } from "@/lib/ai/providers";
import { cn } from "@/lib/utils";
import { selectActiveInstance, useConnectionStore, type ConnectionInstance } from "@/store/connection";
import { useAiProviders, usePendingChanges } from "../api";
import { conversationText, downloadText, fileName } from "../lib/exports";
import { isLookup, titleOf, type AssistantSession } from "../lib/session";
import { useAddressedAssistant } from "../lib/useAssistant";
import { CHANGES_HREF, conversationHref, SETTINGS_HREF, SKILLS_HREF, useAssistantStore } from "../store";
import { AssistantChat } from "./AssistantChat";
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

const Experimental = () => <Badge variant="status-warning" className="h-4 px-1.5 text-[9px]">Experimental</Badge>;
const TOP_ROW = "flex min-h-12 shrink-0 items-center gap-2 border-b border-border";

/** The title bar above the chat: the open conversation and what can be done with it. */
function TitleBar({ connection, session, onList, onNew }: { connection: ConnectionInstance; session: AssistantSession; /** On a narrow screen, where the list takes the place of the conversation. */ onList: () => void; onNew: () => void }) {
  const { messages, status } = useChat({ chat: session.chat });
  const saved = useConversations(connection.budgetSyncId).data?.conversations.find((c) => c.id === session.savedId())?.title;
  const title = messages.length ? saved ?? titleOf(messages) : null, answered = messages.some((m) => m.role === "assistant");
  const save = () => { const today = localToday(), name = title ?? "Conversation"; downloadText(fileName(name, today, "md"), conversationText(name, connection.label, today, messages)); };
  return (
    <div className={cn(TOP_ROW, "flex-wrap px-3 py-1 sm:flex-nowrap sm:px-4")}>
      <Button variant="ghost" size="icon-sm" className="-ml-1.5 lg:hidden" aria-label="Saved conversations" title="Saved conversations" onClick={onList}><HistoryIcon /></Button>
      <h1 className="shrink-0 text-sm font-semibold">AI Assistant</h1>
      <Experimental />
      {title && <><span className="hidden text-muted-foreground/60 sm:inline" aria-hidden>/</span><h2 className="hidden min-w-0 truncate text-[13px] text-muted-foreground sm:block" title={title}>{title}</h2></>}
      <div className="ml-auto flex shrink-0 items-center gap-1">
        {answered && <Button variant="ghost" size="sm" aria-label="Export conversation" disabled={status === "streaming" || status === "submitted"} title="Save this conversation as a Markdown file" onClick={save}><Download /><span className="hidden sm:inline">Export conversation</span></Button>}
        <Button variant="ghost" size="icon-sm" className="lg:hidden" aria-label="New conversation" title="New conversation" onClick={onNew}><Plus /></Button>
      </div>
    </div>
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
  const pending = usePendingChanges(connection.budgetSyncId);
  // The same rows as at the foot of the sidebar beside it, so the two feet line up.
  const footLink = "flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-xs text-muted-foreground transition-colors hover:bg-accent/50 hover:text-accent-foreground focus-visible:outline-2 focus-visible:outline-ring";
  return (
    <div className="flex min-h-0 flex-1">
      <div className={cn("min-h-0 w-full shrink-0 flex-col border-border lg:flex lg:w-64 lg:border-r xl:w-72 2xl:w-80", listOpen ? "flex" : "hidden")}>
        <div className="flex h-12 shrink-0 items-center gap-1 px-3">
          <Button variant="ghost" size="icon" className="-ml-1 lg:hidden" aria-label="Back to conversation" title="Back to conversation" onClick={() => setListOpen(false)}><ArrowLeft /></Button>
          <Button variant="outline" className="min-w-0 flex-1 text-[13px]" onClick={begin}><Plus /><span className="truncate">New conversation</span></Button>
        </div>
        <History budgetSyncId={connection.budgetSyncId} currentId={session?.savedId()} onOpen={(id) => { setListOpen(false); open(id); }} onDeleted={deleted} />
        <div className="flex shrink-0 flex-col gap-0.5 border-t border-border p-2">
          <Link href={SKILLS_HREF} className={footLink} title="Requests you can run again, for the assistant and connected apps"><Sparkles className="h-4 w-4 shrink-0" aria-hidden />Assistant Skills</Link>
          <Link href={CHANGES_HREF} className={footLink} title="What the assistant and connected apps prepared for this budget"><ListChecks className="h-4 w-4 shrink-0" aria-hidden />Assistant Changes{pending > 0 && <Badge variant="status-warning" className="ml-auto h-4 px-1.5 text-[10px]">{pending} pending</Badge>}</Link>
          <Link href={SETTINGS_HREF} className={footLink}><Settings className="h-4 w-4 shrink-0" aria-hidden />Assistant Settings</Link>
        </div>
      </div>
      <div className={cn("min-h-0 min-w-0 flex-1 flex-col lg:flex", listOpen ? "hidden" : "flex")}>
        {session ? <>
          <TitleBar key={`title ${session.chat.id}`} connection={connection} session={session} onList={() => setListOpen(true)} onNew={begin} />
          <div className="flex min-h-0 flex-1"><ChatArea key={session.chat.id} session={session} providers={providers} onAsked={asked} /></div>
        </> : <>
          <div className={cn(TOP_ROW, "px-3 sm:px-4")}><h1 className="text-sm font-semibold">AI Assistant</h1><Experimental /></div>
          <p className="flex items-center gap-2 p-4 text-sm text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" aria-hidden />Opening the conversation…</p>
        </>}
      </div>
    </div>
  );
}

const HEADINGS = { settings: "Assistant Settings", changes: "Assistant Changes", skills: "Assistant Skills" };

export function AssistantPage({ view }: { /** Its settings, its skills or the prepared changes, in place of the conversation. */ view?: keyof typeof HEADINGS }) {
  const { data, error, refetch } = useAiProviders();
  const connection = useConnectionStore(selectActiveInstance);
  // From the settings, back to the conversation that was open.
  const current = useAssistantStore((s) => (s.connectionId === connection?.id ? s.session : null));
  const say = (text: string) => <p className="p-4 text-sm text-muted-foreground">{text}</p>;
  // The conversation brings a title bar of its own.
  const own = !view && data?.available && !!connection?.budgetSyncId;
  return (
    <PageLayout scrollManaged isError={!!error && !data} error={error} onRetry={() => void refetch()} header={own ? <></> : (
      <div className={cn(TOP_ROW, "flex-wrap px-4 py-1")}>
        {view && <><Link href={conversationHref(current)} title="Back to the conversation" className={cn(buttonVariants({ variant: "ghost", size: "sm" }), "-ml-2 text-muted-foreground")}><ArrowLeft aria-hidden />AI Assistant</Link><span className="-ml-1 text-muted-foreground/60" aria-hidden>/</span></>}
        <h1 className="text-sm font-semibold">{view ? HEADINGS[view] : "AI Assistant"}</h1>
        {!view && <Experimental />}
      </div>
    )}>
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
