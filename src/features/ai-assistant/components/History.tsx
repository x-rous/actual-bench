"use client";

import { useEffect, useRef, useState } from "react";
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Pencil, Pin, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ConfirmDialog, type ConfirmState } from "@/components/ui/confirm-dialog";
import { Input } from "@/components/ui/input";
import { SearchInput } from "@/components/ui/search-input";
import { OverlayScrollArea } from "@/features/budget-management/components/OverlayScrollArea";
import { localToday } from "@/features/assets-debt/lib/calendarDate";
import type { AiConversationSummary } from "@/lib/app-db/aiConversationRepository";
import { formatDay } from "@/lib/financial-insights/period";
import { cn } from "@/lib/utils";
import { aiApi, conversationsKey } from "../api";

export const useConversations = (budget: string) => useQuery({ queryKey: conversationsKey(budget), queryFn: () => aiApi.conversations(budget), staleTime: 0 });

/** Deletes one saved conversation, or all of this budget's when given null. */
export function useDeleteConversations(budget: string, onDeleted: (id: string | null) => void) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (id: string | null) => { await (id ? aiApi.removeConversation(budget, id) : aiApi.removeAllConversations(budget)); return id; },
    onSuccess: (id) => { onDeleted(id); return queryClient.invalidateQueries({ queryKey: conversationsKey(budget) }); },
  });
}

/** The day that many days before another. */
const daysBefore = (day: string, count: number) => new Date(Date.parse(`${day}T00:00:00Z`) - count * 86_400_000).toISOString().slice(0, 10);

/** The year is left out while it is this one, so the title has more room. */
const shortDay = (day: string, today: string) => (day.slice(0, 4) === today.slice(0, 4) ? formatDay(day).slice(0, -5) : formatDay(day));

type Saved = AiConversationSummary & { day: string };
function grouped(rows: Saved[], today: string): { label: string; dated: boolean; rows: Saved[] }[] {
  const yesterday = daysBefore(today, 1), week = daysBefore(today, 7), rest = rows.filter((c) => !c.pinned);
  return [
    { label: "Pinned", dated: false, rows: rows.filter((c) => c.pinned) },
    { label: "Today", dated: false, rows: rest.filter((c) => c.day >= today) },
    { label: "Yesterday", dated: false, rows: rest.filter((c) => c.day === yesterday) },
    { label: "Last 7 days", dated: true, rows: rest.filter((c) => c.day < yesterday && c.day >= week) },
    { label: "Older", dated: true, rows: rest.filter((c) => c.day < week) },
  ].filter((g) => g.rows.length);
}

/** The title as a field, in its own place in the list. Enter or leaving it saves, Escape does not. */
function TitleField({ title, onDone }: { title: string; onDone: (title: string | null) => void }) {
  const [text, setText] = useState(title);
  const done = useRef(false);
  const finish = (next: string | null) => { if (done.current) return; done.current = true; onDone(next && next.trim() && next.trim() !== title ? next.trim() : null); };
  return <Input autoFocus aria-label="Title" maxLength={200} value={text} className="h-7 flex-1" onFocus={(e) => e.currentTarget.select()} onChange={(e) => setText(e.target.value)} onBlur={() => finish(text)}
    onKeyDown={(e) => { if (e.key === "Enter" && !e.nativeEvent.isComposing) finish(text); else if (e.key === "Escape") { e.stopPropagation(); finish(null); } }} />;
}

/** The saved conversations of this budget: pinned ones, then the newest first. */
export function History({ budgetSyncId, currentId, onOpen, onDeleted }: { budgetSyncId: string; currentId?: string; onOpen: (id: string) => void; /** One was deleted; null when all were. */ onDeleted: (id: string | null) => void }) {
  const [confirm, setConfirm] = useState<ConfirmState | null>(null);
  const [search, setSearch] = useState("");
  const [renaming, setRenaming] = useState<string | null>(null);
  const queryClient = useQueryClient();
  const query = useConversations(budgetSyncId);
  const remove = useDeleteConversations(budgetSyncId, onDeleted);
  const change = useMutation({
    mutationFn: ({ id, ...patch }: { id: string; title?: string; pinned?: boolean }) => aiApi.changeConversation(budgetSyncId, id, patch),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: conversationsKey(budgetSyncId) }),
  });
  const all = query.data?.conversations ?? [], text = search.trim().toLowerCase();
  // What was said is searched on the server, once typing rests; titles match at once.
  const [settled, setSettled] = useState("");
  useEffect(() => { const timer = setTimeout(() => setSettled(text), 250); return () => clearTimeout(timer); }, [text]);
  const inside = useQuery({ queryKey: [...conversationsKey(budgetSyncId), "search", settled], queryFn: () => aiApi.searchConversations(budgetSyncId, settled), enabled: settled.length > 1, placeholderData: keepPreviousData });
  const said = new Map(text.length > 1 && settled.length > 1 ? inside.data?.found.filter((f) => (settled === text && !inside.isPlaceholderData) || f.snippet.toLowerCase().includes(text)).map((f) => [f.id, f.snippet]) : []);
  const today = localToday();
  const found = all.filter((c) => c.title.toLowerCase().includes(text) || said.has(c.id)).map((c) => ({ ...c, day: localToday(new Date(c.updatedAt)) }));
  const groups = grouped(found, today), failed = remove.error ?? change.error;
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="shrink-0 px-3 py-2"><SearchInput size="default" className="w-full" aria-label="Search conversations" placeholder="Search conversations" value={search} onValueChange={setSearch} /></div>
      <OverlayScrollArea className="flex-1"><div className="space-y-3 px-3 pb-3">
        {query.isLoading ? <p className="px-2 text-xs text-muted-foreground">Loading…</p> : query.error ? <p role="alert" className="px-2 text-xs text-destructive">{query.error.message}</p>
          : !groups.length ? <p className="px-2 text-xs text-muted-foreground">{text ? settled !== text || inside.isFetching ? "Searching…" : inside.isError ? "What was said could not be searched. No title has this." : "No conversation says this." : "No saved conversations for this budget."}</p>
          : groups.map((group) => (
            <section key={group.label} aria-label={group.label}>
              <h3 className="px-2 pb-1 text-[11px] font-medium text-muted-foreground">{group.label}</h3>
              <ul className="space-y-0.5">
                {group.rows.map((c) => (
                  <li key={c.id} className={cn("group/row relative flex min-h-8 items-center rounded-md", c.id === currentId ? "bg-accent font-medium" : "hover:bg-accent/50 has-focus-visible:bg-accent/50")}>
                    {renaming === c.id ? <TitleField title={c.title} onDone={(title) => { setRenaming(null); if (title) change.mutate({ id: c.id, title }); }} /> : <>
                    <button type="button" aria-current={c.id === currentId ? "true" : undefined} onClick={() => onOpen(c.id)} className="flex min-w-0 flex-1 items-center gap-2 self-stretch rounded-md px-2 text-left text-[13px] focus-visible:outline-2 focus-visible:outline-ring">
                      <span className="min-w-0 flex-1"><span className="block truncate" title={c.title}>{c.title}</span>{said.has(c.id) && <span className="block truncate pb-1 text-xs font-normal text-muted-foreground" title={said.get(c.id)}>{said.get(c.id)}</span>}</span>
                      {group.dated && <span className="shrink-0 text-xs font-normal text-muted-foreground tabular-nums" title={formatDay(c.day)}>{shortDay(c.day, today)}</span>}
                    </button>
                    {/* Over the end of the row, so the title stays where it is. Without a mouse there is no hovering: there they have a place of their own. */}
                    <div className={cn("absolute inset-y-0 right-0 flex items-center rounded-md px-1 opacity-0 group-hover/row:opacity-100 group-has-focus-visible/row:opacity-100 pointer-coarse:static pointer-coarse:opacity-100", /* The same colour as the row, but solid, to cover the title. */ c.id === currentId ? "bg-accent" : "bg-background bg-linear-to-r from-accent/50 to-accent/50 pointer-coarse:bg-none")}>
                    <Button variant="ghost" size="icon-xs" className={c.pinned ? "text-foreground" : "text-muted-foreground"} aria-pressed={c.pinned} aria-label={`Pin "${c.title}"`} title={c.pinned ? "Unpin" : "Pin to the top"} onClick={() => change.mutate({ id: c.id, pinned: !c.pinned })}><Pin className={c.pinned ? "fill-current" : undefined} /></Button>
                    <Button variant="ghost" size="icon-xs" className="text-muted-foreground" aria-label={`Rename "${c.title}"`} title="Rename" onClick={() => setRenaming(c.id)}><Pencil /></Button>
                    <Button variant="ghost" size="icon-xs" className="text-muted-foreground" aria-label={`Delete "${c.title}"`} title="Delete" onClick={() => setConfirm({ title: "Delete this conversation?", message: `"${c.title}" is deleted from your Bench server.`, onConfirm: () => remove.mutate(c.id) })}><Trash2 /></Button>
                    </div>
                    </>}
                  </li>
                ))}
              </ul>
            </section>
          ))}
        {!!text && !!groups.length && inside.isError && <p role="status" className="px-2 text-xs text-muted-foreground">What was said could not be searched. These are found by their title.</p>}
        {failed && <p role="alert" className="px-2 text-xs text-destructive">{failed.message}</p>}
      </div></OverlayScrollArea>
      <ConfirmDialog open={!!confirm} onOpenChange={(open) => { if (!open) setConfirm(null); }} state={confirm} />
    </div>
  );
}
