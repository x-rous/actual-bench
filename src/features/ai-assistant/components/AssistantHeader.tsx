"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { BookOpen, MessageSquare } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import { ConfirmDialog, type ConfirmState } from "@/components/ui/confirm-dialog";
import { ASSISTANT_FEEDBACK_URL } from "@/lib/features/catalogue";
import { cn } from "@/lib/utils";
import { selectActiveInstance, useConnectionStore } from "@/store/connection";
import { usePendingChanges } from "../api";
import { CHANGES_HREF, conversationHref, SETTINGS_HREF, SKILLS_HREF, useAssistantStore } from "../store";
import { AssistantGuide, type AssistantGuideSection } from "./AssistantGuide";

export type AssistantView = "chat" | "skills" | "changes" | "settings";

/** The top of every page of the assistant: its tabs, always in the same place, and the guide. */
export function AssistantHeader({ view, start, actions, onAsk }: { /** A question of the guide was put in the question box. */ onAsk?: () => void; view: AssistantView; /** Before the name, on a narrow screen. */ start?: React.ReactNode; /** What can be done with the open conversation. */ actions?: React.ReactNode }) {
  const router = useRouter();
  const connection = useConnectionStore(selectActiveInstance);
  const current = useAssistantStore((s) => (s.connectionId === connection?.id ? s.session : null));
  const pending = usePendingChanges(connection?.budgetSyncId);
  const [guide, setGuide] = useState<AssistantGuideSection | null>(null), [confirm, setConfirm] = useState<ConfirmState | null>(null);
  const tabs: { id: AssistantView; label: string; href: string; title: string }[] = [
    { id: "chat", label: "Chat", href: conversationHref(current), title: "Ask about your budget" },
    { id: "skills", label: "Skills", href: SKILLS_HREF, title: "Requests you can run again, for the assistant and connected apps" },
    { id: "changes", label: "Changes", href: CHANGES_HREF, title: "What the assistant and connected apps prepared for this budget" },
    { id: "settings", label: "Settings", href: SETTINGS_HREF, title: "Models, answers, connected apps, usage and privacy" },
  ];
  const put = (example: string) => {
    useAssistantStore.getState().setDraft(example);
    setGuide(null); onAsk?.();
    if (view !== "chat") router.push(conversationHref(current));
  };
  // What the user wrote and did not send yet is not lost without asking.
  const ask = (example: string) => {
    const written = useAssistantStore.getState().draft.trim();
    if (written && written !== example) setConfirm({ title: "Replace what is in the question box?", message: `It holds a question you have not sent: "${written.length > 200 ? `${written.slice(0, 200)}…` : written}"`, destructiveLabel: "Replace", onConfirm: () => put(example) });
    else put(example);
  };
  return (
    <div className="flex min-h-12 shrink-0 flex-wrap items-center gap-x-2 border-b border-border px-3 sm:px-4 lg:flex-nowrap">
      {start}
      <h1 className="shrink-0 text-sm font-semibold">AI Assistant</h1>
      <Badge variant="status-warning" className="h-4 px-1.5 text-[9px]">Experimental</Badge>
      {/* Below 1024px the tabs have a row of their own under the name. */}
      <nav aria-label="AI Assistant" className="order-last flex h-10 basis-full overflow-x-auto lg:order-none lg:ml-4 lg:h-12 lg:shrink-0 lg:basis-auto">
        {tabs.map((tab) => (
          <Link key={tab.id} href={tab.href} title={tab.title} aria-current={tab.id === view ? "page" : undefined}
            className={cn("flex shrink-0 items-center gap-1.5 border-b-2 border-transparent px-3 text-[13px] font-medium text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring", tab.id === view && "border-primary text-foreground")}>
            {tab.label}{tab.id === "changes" && pending > 0 && <Badge variant="status-warning" className="h-4 px-1.5 text-[10px]" aria-label={`${pending} pending`} title={`${pending} pending`}>{pending}</Badge>}
          </Link>
        ))}
      </nav>
      <div className="ml-auto flex h-12 min-w-0 items-center gap-2">
        {actions}
        <a href={ASSISTANT_FEEDBACK_URL} target="_blank" rel="noopener noreferrer" aria-label="AI Assistant feedback (opens in a new tab)" title="Tell us what works and what does not" className={cn(buttonVariants({ variant: "ghost", size: "sm" }), "hidden shrink-0 sm:inline-flex")}><MessageSquare className="size-3.5" aria-hidden /><span className="hidden xl:inline">Feedback</span></a>
        <Button size="sm" variant="outline" className="shrink-0" onClick={() => setGuide("start")}><BookOpen className="size-3.5" aria-hidden />Guide</Button>
      </div>
      {guide && <AssistantGuide section={guide} onSection={setGuide} onClose={() => setGuide(null)} onAsk={ask} />}
      <ConfirmDialog open={!!confirm} onOpenChange={(open) => { if (!open) setConfirm(null); }} state={confirm} />
    </div>
  );
}
