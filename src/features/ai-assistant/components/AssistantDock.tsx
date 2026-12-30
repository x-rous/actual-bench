"use client";

import { useEffect, useState, type ComponentType } from "react";
import { usePathname } from "next/navigation";
import { BotMessageSquare } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { AiProvider } from "@/lib/ai/providers";
import type { ConnectionInstance } from "@/store/connection";
import { useAiProviders, useWaitingChanges } from "../api";
import { isAssistantPage, useAssistantStore } from "../store";

type PanelProps = { connection: ConnectionInstance; providers: AiProvider[] };
let loaded: ComponentType<PanelProps> | null = null;

/** Fetched when it is first opened: every page of Bench has the button, and most visits never use it. A download that fails is said, and can be tried again. */
function AssistantPanel(props: PanelProps) {
  const [Panel, setPanel] = useState(() => loaded);
  const [attempt, setAttempt] = useState(0);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (loaded) return;
    let live = true;
    import("./AssistantPanel").then((m) => { loaded = m.AssistantPanel; if (live) setPanel(() => m.AssistantPanel); }, () => { if (live) setFailed(true); });
    return () => { live = false; };
  }, [attempt]);
  if (Panel) return <Panel {...props} />;
  if (!failed) return null;
  return (
    <aside aria-label="AI Assistant" className="w-72 shrink-0 space-y-3 border-l border-border p-4 text-xs">
      <p role="alert">The AI Assistant could not be loaded. Check your connection to Bench.</p>
      <Button size="sm" variant="outline" onClick={() => { setFailed(false); setAttempt((n) => n + 1); }}>Try again</Button>
    </aside>
  );
}

/** Opens and closes the assistant beside any page but its own. */
export function AssistantButton({ budgetSyncId }: { budgetSyncId?: string }) {
  const { data } = useAiProviders();
  const { isOpen, setOpen } = useAssistantStore();
  const onPage = isAssistantPage(usePathname());
  const waiting = useWaitingChanges(budgetSyncId, !!data?.available && !onPage);
  if (!data?.available || onPage) return null;
  return (
    <Button id="assistant-toggle" variant="ghost" size="sm" className="h-7 gap-1.5 text-xs text-muted-foreground aria-pressed:bg-accent aria-pressed:text-accent-foreground" aria-pressed={isOpen} aria-label={waiting ? `AI Assistant, ${waiting} ${waiting === 1 ? "change" : "changes"} waiting` : "AI Assistant"} title={waiting ? "Changes from a connected app are waiting for you" : "Ask about your budget"} onClick={() => setOpen(!isOpen)}>
      <BotMessageSquare className="h-3.5 w-3.5" />
      <span className="hidden sm:inline">AI Assistant</span>
      {waiting > 0 && <span className="flex h-4 min-w-4 items-center justify-center rounded-full bg-amber-500 px-1 text-[10px] font-medium text-white tabular-nums" aria-hidden>{waiting}</span>}
    </Button>
  );
}

/** Leaving the budget ends its conversation, wherever it was shown. */
function EndWithBudget({ connectionId }: { connectionId: string }) {
  useEffect(() => () => useAssistantStore.getState().leave(connectionId), [connectionId]);
  return null;
}

/**
 * The assistant beside the page, for the open budget; its own page takes its place there. Nothing is shown where AI is switched off.
 * The conversation lives in the store, so closing the panel does not end it.
 */
export function AssistantDock({ connection }: { connection: ConnectionInstance }) {
  const { data } = useAiProviders();
  const isOpen = useAssistantStore((s) => s.isOpen);
  const path = usePathname(), onPage = isAssistantPage(path);
  // The assistant's own page offers what fits the page it was opened from.
  useEffect(() => { if (!onPage) useAssistantStore.setState({ path }); }, [path, onPage]);
  if (!data?.available || !connection.budgetSyncId) return null;
  return <><EndWithBudget connectionId={connection.id} />{isOpen && !onPage && <AssistantPanel key={connection.id} connection={connection} providers={data.providers} />}</>;
}
