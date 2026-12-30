"use client";

import { useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { MessageSquare, Trash2 } from "lucide-react";
import { Button, buttonVariants } from "@/components/ui/button";
import { ConfirmDialog, type ConfirmState } from "@/components/ui/confirm-dialog";
import { PillGroup } from "@/components/ui/pill-group";
import { SearchInput } from "@/components/ui/search-input";
import { plural } from "@/lib/ai/changes/directory";
import type { ChangeRecord, ChangeState } from "@/lib/ai/changes/types";
import { readableDates } from "@/lib/ai/tools/readable";
import { cn } from "@/lib/utils";
import type { ConnectionInstance } from "@/store/connection";
import { aiApi, changeKey, changesKey, conversationsKey } from "../api";
import { ASSISTANT_HREF } from "../store";
import { changeTime, ChangeDetails, shortTime, StateBadge, useUnrecorded } from "./ChangeCard";
import { SplitHandle, useSplit } from "./SplitHandle";

const STEP = 100;
const FILTERS = { all: null, pending: ["waiting", "applying", "undoing"], applied: ["applied"], incomplete: ["partly", "failed"], declined: ["declined", "replaced"], undone: ["undone"] } satisfies Record<string, ChangeState[] | null>;
const isOver = (c: ChangeRecord) => !["waiting", "applying", "undoing"].includes(c.state);
type Filter = keyof typeof FILTERS;
const fits = (c: ChangeRecord, filter: Filter) => (FILTERS[filter] as ChangeState[] | null)?.includes(c.state) ?? true;
const says = (c: ChangeRecord, text: string) => !text || [c.plan.title, readableDates(c.plan.title), c.app ?? "AI Assistant", ...c.plan.items.flatMap((i) => [i.what, i.now ?? "", i.next ?? ""])].some((t) => t.toLowerCase().includes(text));

/** The conversation a change was prepared in, while that is still saved. */
function ConversationLink({ budget, id }: { budget: string; id: string }) {
  const { data } = useQuery({ queryKey: [...conversationsKey(budget), "change", id], queryFn: () => aiApi.conversationOfChange(budget, id), staleTime: 60_000, retry: false });
  if (!data?.conversation) return null;
  return <Link href={`${ASSISTANT_HREF}?c=${encodeURIComponent(data.conversation.id)}`} title={data.conversation.title} className={cn(buttonVariants({ variant: "ghost", size: "sm" }), "text-muted-foreground")}><MessageSquare aria-hidden />Open the conversation</Link>;
}

/** Everything the assistant and connected apps have prepared for this budget, with what became of it. */
export function Changes({ connection }: { connection: ConnectionInstance }) {
  const queryClient = useQueryClient(), budget = connection.budgetSyncId;
  const [shown, setShown] = useState(STEP);
  const { data, error, isLoading } = useQuery({ queryKey: [...changesKey(budget), shown], queryFn: () => aiApi.changes(budget, shown), staleTime: 0, refetchInterval: 60_000, placeholderData: keepPreviousData });
  const wanted = useSearchParams().get("id");
  const [picked, setPicked] = useState<string | null>(wanted), [followed, setFollowed] = useState(wanted);
  // Another change was asked for by its address while this page was open.
  if (wanted !== followed) { setFollowed(wanted); setPicked(wanted); }
  const [search, setSearch] = useState(""), [filter, setFilter] = useState<Filter>("all");
  const [confirm, setConfirm] = useState<ConfirmState | null>(null);
  const unrecorded = useUnrecorded();
  const split = useSplit("changes", 35, 24, 60);
  const clear = useMutation({ mutationFn: () => aiApi.clearChanges(budget), onSuccess: () => {
    // What was read of them one by one is gone too, and so is the one that is open if it was among them.
    queryClient.removeQueries({ predicate: ({ queryKey, state }) => queryKey[0] === changeKey(budget, "")[0] && !!(state.data as { change?: ChangeRecord } | undefined)?.change && isOver((state.data as { change: ChangeRecord }).change) });
    if (open && isOver(open)) setPicked(null);
    return queryClient.invalidateQueries({ queryKey: changesKey(budget) });
  } });
  const changes = data?.changes ?? [], text = search.trim().toLowerCase(), list = changes.filter((c) => fits(c, filter) && says(c, text));
  // One that was opened from a conversation can be older than what is listed.
  const older = useQuery({ queryKey: changeKey(budget, picked ?? ""), queryFn: () => aiApi.change(budget, picked!), enabled: !!picked && !!data && !changes.some((c) => c.id === picked), staleTime: 0, refetchInterval: 60_000, refetchOnWindowFocus: "always", retry: false });
  const open = picked ? changes.find((c) => c.id === picked) ?? older.data?.change : list[0];
  const finished = changes.some(isOver);
  if (isLoading) return <p className="p-4 text-xs text-muted-foreground">Loading…</p>;
  if (error) return <p role="alert" className="p-4 text-xs text-destructive">{error.message}</p>;
  if (!changes.length) return (
    <div className="max-w-2xl space-y-2 p-4 text-[13px]">
      <p>Nothing has been prepared for this budget yet.</p>
      <p className="text-muted-foreground">Ask the AI Assistant to change something, such as &ldquo;Budget the average of the last 3 months for Groceries&rdquo;, or let a connected app suggest it. You see every line before and after here, and decide.</p>
    </div>
  );
  return (
    <div className="flex min-h-0 flex-1 flex-col lg:flex-row">
      <div className="flex max-h-[45%] min-h-0 shrink-0 flex-col border-b border-border lg:max-h-none lg:w-(--list) xl:min-w-[27.5rem] lg:border-r lg:border-b-0" style={{ "--list": `${split.value}%` } as React.CSSProperties}>
        <div className="shrink-0 space-y-2 border-b border-border px-3 py-2">
          <div className="flex items-center gap-2">
            <SearchInput size="default" className="min-w-0 flex-1" aria-label="Search changes" placeholder="Search changes" value={search} onValueChange={setSearch} />
            {finished && <Button variant="ghost" size="sm" className="shrink-0 text-muted-foreground" disabled={clear.isPending} onClick={() => setConfirm({ title: "Clear the finished changes?", message: "The list of what was applied, declined or undone is deleted from Bench, and those changes can no longer be undone from here. Your budget stays as it is.", destructiveLabel: "Clear", onConfirm: () => clear.mutate() })}><Trash2 />Clear finished</Button>}
          </div>
          <div role="group" aria-label="Status" className="flex overflow-x-auto"><PillGroup value={filter} onChange={(next) => { setFilter(next); /* One that is not recorded yet stays open. */ setPicked(unrecorded && open ? open.id : null); }} options={[{ value: "all", label: "All" }, { value: "pending", label: "Pending", count: data?.pending || undefined }, { value: "applied", label: "Applied" }, { value: "incomplete", label: "Not completed" }, { value: "declined", label: "Declined" }, { value: "undone", label: "Undone" }]} /></div>
          {clear.error && <p role="alert" className="text-xs text-destructive">{clear.error.message}</p>}
        </div>
        <ul aria-label="Changes" className="@container min-h-0 flex-1 overflow-y-auto">
          {list.map((c) => (
            <li key={c.id} className="border-b border-border/60">
              <button type="button" aria-current={c.id === open?.id ? "true" : undefined} onClick={() => setPicked(c.id)} className={cn("flex h-10 w-full items-center gap-3 border-l-3 pr-3 pl-2.5 text-left text-xs focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring", c.id === open?.id ? "border-l-blue-600 bg-accent dark:border-l-blue-400" : "border-l-transparent hover:bg-accent/50")}>
                <span className={cn("min-w-0 flex-1 truncate text-[13px]", c.state === "waiting" && "font-medium")} title={readableDates(c.plan.title)}>{readableDates(c.plan.title)}</span>
                <span className="hidden w-14 shrink-0 text-right text-muted-foreground tabular-nums @lg:block">{plural(c.plan.items.length, "line")}</span>
                <span className="hidden w-30 shrink-0 whitespace-nowrap text-muted-foreground tabular-nums @md:block" title={changeTime(c.createdAt)}>{shortTime(c.createdAt)}</span>
                <span className="flex w-24 shrink-0 justify-end"><StateBadge state={c.state} /></span>
              </button>
            </li>
          ))}
          {!list.length && <li className="p-4 text-xs text-muted-foreground">No change matches. Clear the search or choose All.</li>}
          {changes.length >= shown && <li className="p-2"><Button variant="ghost" size="sm" onClick={() => setShown(shown + STEP)}>Show older ones</Button></li>}
        </ul>
      </div>
      <SplitHandle split={split} sizes="left" label="Resize the list" className="hidden lg:block" />
      {/* Once something is done with a change it stays open, also when its new state no longer fits the filter. */}
      <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-2 p-4" onClickCapture={() => { if (open) setPicked(open.id); }}>
        {open ? <>
          <p className="shrink-0 text-xs text-muted-foreground">Prepared by {open.app ?? "the AI Assistant"} on {changeTime(open.createdAt)}</p>
          <ChangeDetails key={open.id} record={open} connection={connection} tall link={open.app === null ? <ConversationLink budget={budget} id={open.id} /> : undefined} />
        </> : <p className="text-xs text-muted-foreground">{older.isLoading ? "Loading the change…" : older.error ? `The change that was asked for could not be opened. ${older.error.message}` : "Choose a change to see its lines."}</p>}
      </div>
      <ConfirmDialog open={!!confirm} onOpenChange={(next) => { if (!next) setConfirm(null); }} state={confirm} />
    </div>
  );
}
