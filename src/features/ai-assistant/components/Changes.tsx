"use client";

import { useState } from "react";
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ConfirmDialog, type ConfirmState } from "@/components/ui/confirm-dialog";
import { readableDates } from "@/lib/ai/tools/readable";
import { cn } from "@/lib/utils";
import type { ConnectionInstance } from "@/store/connection";
import { aiApi, changesKey } from "../api";
import { changeTime, ChangeDetails, shortTime, StateBadge } from "./ChangeCard";

const STEP = 100;

/** Everything the assistant and connected apps have prepared for this budget, with what became of it. */
export function Changes({ connection }: { connection: ConnectionInstance }) {
  const queryClient = useQueryClient(), budget = connection.budgetSyncId;
  const [shown, setShown] = useState(STEP);
  const { data, error, isLoading } = useQuery({ queryKey: [...changesKey(budget), shown], queryFn: () => aiApi.changes(budget, shown), staleTime: 0, refetchInterval: 60_000, placeholderData: keepPreviousData });
  const [picked, setPicked] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<ConfirmState | null>(null);
  const clear = useMutation({ mutationFn: () => aiApi.clearChanges(budget), onSuccess: () => queryClient.invalidateQueries({ queryKey: changesKey(budget) }) });
  const changes = data?.changes ?? [], open = changes.find((c) => c.id === picked) ?? changes[0], over = changes.filter((c) => !["waiting", "applying", "undoing"].includes(c.state)).length, waiting = changes.filter((c) => c.state === "waiting").length;
  if (isLoading) return <p className="p-4 text-xs text-muted-foreground">Loading…</p>;
  if (error) return <p role="alert" className="p-4 text-xs text-destructive">{error.message}</p>;
  if (!open) return (
    <div className="max-w-2xl space-y-2 p-4 text-[13px]">
      <p>Nothing has been prepared for this budget yet.</p>
      <p className="text-muted-foreground">Ask the AI Assistant to change something, such as &ldquo;Budget the average of the last 3 months for Groceries&rdquo;, or let a connected app suggest it. You see every line before and after here, and decide.</p>
    </div>
  );
  return (
    <div className="flex min-h-0 flex-1 flex-col lg:flex-row">
      <div className="flex max-h-[40%] min-h-0 shrink-0 flex-col border-b border-border lg:max-h-none lg:w-[46%] lg:border-r lg:border-b-0">
        <div className="flex h-10 shrink-0 items-center gap-3 border-b border-border pr-2 pl-4 text-xs">
          <p className="min-w-0 flex-1 truncate text-muted-foreground"><span className={cn(waiting > 0 && "font-medium text-foreground")}>{waiting}{waiting >= shown ? " or more" : ""} not applied yet</span>, {over}{changes.length >= shown ? " or more" : ""} finished</p>
          {clear.error && <p role="alert" className="min-w-0 truncate text-destructive" title={clear.error.message}>{clear.error.message}</p>}
          {over > 0 && <Button variant="ghost" size="sm" className="shrink-0 text-muted-foreground" disabled={clear.isPending} onClick={() => setConfirm({ title: "Clear the finished changes?", message: "The list of what was applied, declined or undone is deleted from Bench, and those changes can no longer be undone from here. Your budget stays as it is.", destructiveLabel: "Clear", onConfirm: () => clear.mutate() })}><Trash2 />Clear finished</Button>}
        </div>
        <ul aria-label="Changes" className="min-h-0 flex-1 overflow-y-auto">
          {changes.map((c) => (
            <li key={c.id} className="border-b border-border/60">
              <button type="button" aria-current={c.id === open.id ? "true" : undefined} onClick={() => setPicked(c.id)} className={cn("flex h-9 w-full items-center gap-3 px-4 text-left text-xs focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring", c.id === open.id ? "bg-accent" : "hover:bg-accent/50")}>
                <span className="min-w-0 flex-1 truncate text-[13px]" title={readableDates(c.plan.title)}>{readableDates(c.plan.title)}</span>
                <span className="hidden w-28 shrink-0 truncate text-muted-foreground 2xl:block" title={c.app ?? undefined}>{c.app ?? "AI Assistant"}</span>
                <span className="hidden w-28 shrink-0 text-muted-foreground tabular-nums sm:block" title={changeTime(c.createdAt)}>{shortTime(c.createdAt)}</span>
                <span className="flex w-24 shrink-0 justify-end"><StateBadge state={c.state} /></span>
              </button>
            </li>
          ))}
          {changes.length >= shown && <li className="p-2"><Button variant="ghost" size="sm" onClick={() => setShown(shown + STEP)}>Show older ones</Button></li>}
        </ul>
      </div>
      <div className="min-h-0 min-w-0 flex-1 space-y-2 overflow-y-auto p-4">
        <p className="text-xs text-muted-foreground">Prepared by {open.app ?? "the AI Assistant"} on {changeTime(open.createdAt)}</p>
        <ChangeDetails key={open.id} record={open} connection={connection} tall />
      </div>
      <ConfirmDialog open={!!confirm} onOpenChange={(next) => { if (!next) setConfirm(null); }} state={confirm} />
    </div>
  );
}
