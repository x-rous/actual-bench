"use client";

import { useEffect } from "react";
import { usePathname } from "next/navigation";
import { BotMessageSquare } from "lucide-react";
import { Button } from "@/components/ui/button";
import { lazyChart } from "@/features/credit-cards/components/charts/lazyChart";
import type { AiProvider } from "@/lib/ai/providers";
import type { ConnectionInstance } from "@/store/connection";
import { useAiProviders } from "../api";
import { isAssistantPage, useAssistantStore } from "../store";

/** Fetched when it is first opened: every page of Bench has the button, and most visits never use it. */
const { Chart: AssistantPanel } = lazyChart<{ connection: ConnectionInstance; providers: AiProvider[] }>(() => import("./AssistantPanel").then((m) => ({ default: m.AssistantPanel })));

/** Opens and closes the assistant beside any page but its own. */
export function AssistantButton() {
  const { data } = useAiProviders();
  const { isOpen, setOpen } = useAssistantStore();
  const onPage = isAssistantPage(usePathname());
  if (!data?.available || onPage) return null;
  return (
    <Button id="assistant-toggle" variant="ghost" size="sm" className="h-7 gap-1.5 text-xs text-muted-foreground aria-pressed:bg-accent aria-pressed:text-accent-foreground" aria-pressed={isOpen} aria-label="AI Assistant" title="Ask about your budget" onClick={() => setOpen(!isOpen)}>
      <BotMessageSquare className="h-3.5 w-3.5" />
      <span className="hidden sm:inline">AI Assistant</span>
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
  const onPage = isAssistantPage(usePathname());
  if (!data?.available || !connection.budgetSyncId) return null;
  return <><EndWithBudget connectionId={connection.id} />{isOpen && !onPage && <AssistantPanel key={connection.id} connection={connection} providers={data.providers} />}</>;
}
