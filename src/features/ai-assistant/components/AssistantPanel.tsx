"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { History as HistoryIcon, Maximize2, Plus, Settings, X } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import type { AiProvider } from "@/lib/ai/providers";
import { cn } from "@/lib/utils";
import type { ConnectionInstance } from "@/store/connection";
import { useWaitingChanges } from "../api";
import { useAssistant } from "../lib/useAssistant";
import { CHANGES_HREF, conversationHref, PANEL_MAX, PANEL_MIN, SETTINGS_HREF, useAssistantStore } from "../store";
import { AssistantChat } from "./AssistantChat";
import { History } from "./History";

const headerLink = buttonVariants({ variant: "ghost", size: "icon-sm" });

/** The assistant beside a page, while it is open. Loaded by `AssistantDock`. */
export function AssistantPanel({ connection, providers }: { connection: ConnectionInstance; providers: AiProvider[] }) {
  const { setOpen, width, setWidth } = useAssistantStore();
  const { session, startNew, open, deleted } = useAssistant(connection, true);
  const [view, setView] = useState<"chat" | "history">("chat");
  const router = useRouter();
  const waiting = useWaitingChanges(connection.budgetSyncId);
  const closeRef = useRef<HTMLButtonElement>(null);
  useEffect(() => { closeRef.current?.focus({ preventScroll: true }); }, []);

  // Dragging the left edge resizes the panel; the arrow keys do the same for keyboard users.
  const startResize = (event: React.PointerEvent<HTMLDivElement>) => {
    event.preventDefault();
    const startX = event.clientX, startWidth = width;
    const move = (e: PointerEvent) => setWidth(startWidth + startX - e.clientX);
    const up = () => { window.removeEventListener("pointermove", move); window.removeEventListener("pointerup", up); window.removeEventListener("pointercancel", up); };
    window.addEventListener("pointermove", move); window.addEventListener("pointerup", up); window.addEventListener("pointercancel", up);
  };

  return (
    <aside aria-label="AI Assistant" className={cn("flex min-h-0 shrink-0 flex-col border-l border-border bg-background", /* Over the page, below the top bar, until there is room for both side by side. */ "fixed inset-y-0 right-0 z-40 w-full shadow-xl sm:top-12 sm:w-(--assistant-width) sm:max-w-[90vw] 2xl:relative 2xl:top-0 2xl:max-w-[50vw] 2xl:shadow-none")} style={{ "--assistant-width": `${width}px` } as React.CSSProperties}>
      <div role="separator" aria-orientation="vertical" aria-label="Resize the assistant" aria-valuemin={PANEL_MIN} aria-valuemax={PANEL_MAX} aria-valuenow={width} tabIndex={0} onPointerDown={startResize}
        onKeyDown={(e) => { if (e.key === "ArrowLeft" || e.key === "ArrowRight") { e.preventDefault(); setWidth(width + (e.key === "ArrowLeft" ? 20 : -20)); } }}
        className="absolute inset-y-0 -left-1 z-10 hidden w-2 cursor-col-resize outline-none hover:bg-primary/20 focus-visible:bg-primary/30 sm:block" />
      <div className="flex h-[45px] shrink-0 items-center gap-1 border-b border-border px-2">
        <h2 className="min-w-0 truncate px-1 text-sm font-semibold">{view === "history" ? "Conversations" : "AI Assistant"}</h2>
        <Badge variant="status-warning" className="mr-auto h-4 px-1.5 text-[9px]">Experimental</Badge>
        <Button variant="ghost" size="icon-sm" aria-label="New conversation" title="New conversation" onClick={() => { startNew(); setView("chat"); }}><Plus /></Button>
        <Button variant="ghost" size="icon-sm" aria-label="Conversations" title="Conversations" aria-pressed={view === "history"} onClick={() => setView(view === "history" ? "chat" : "history")}><HistoryIcon /></Button>
        <Link href={SETTINGS_HREF} className={headerLink} aria-label="AI Assistant settings" title="AI Assistant settings"><Settings /></Link>
        <Link href={conversationHref(session)} onClick={(e) => { /* The first question may have come after this was drawn. */ if (e.metaKey || e.ctrlKey || e.shiftKey) return; e.preventDefault(); router.push(conversationHref(session)); }} className={headerLink} aria-label="Open full page" title="Open full page"><Maximize2 /></Link>
        <Button ref={closeRef} variant="ghost" size="icon-sm" aria-label="Close assistant" title="Close" onClick={() => { setOpen(false); document.getElementById("assistant-toggle")?.focus(); }}><X /></Button>
      </div>
      {waiting > 0 && <p className="shrink-0 border-b border-border bg-amber-500/10 px-3 py-1.5 text-xs"><Link href={CHANGES_HREF} className="font-medium underline underline-offset-2">{waiting === 1 ? "1 change from a connected app is" : `${waiting} changes from connected apps are`} waiting for you</Link></p>}
      {view === "history" && <History budgetSyncId={connection.budgetSyncId} currentId={session?.savedId()} onOpen={(id) => { setView("chat"); void open(id); }} onDeleted={deleted} />}
      <div className={cn("min-h-0 flex-1 flex-col", view === "chat" ? "flex" : "hidden")}>
        {session && <AssistantChat session={session} providers={providers} />}
      </div>
    </aside>
  );
}
