"use client";
import { useState } from "react";
import { ChevronDown, ChevronRight, Undo2 } from "lucide-react";
import { useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { useBudgetDateFormat } from "@/hooks/useBudgetDateFormat";
import { MAX_HISTORY, type HistoryRecord } from "@/lib/transactions/views";
import { historyApi, historyKey, useHistory } from "../lib/api";
import { withDates } from "../lib/dates";
import { count } from "../lib/jobs";
import { leftToUndo } from "../lib/write";

const when = (iso: string) => new Date(iso).toLocaleString(undefined, { day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });
export function HistoryList({ records, onUndo, empty }: { records: HistoryRecord[]; onUndo: (record: HistoryRecord) => void; empty: string }) {
  const [open, setOpen] = useState<string | null>(null), format = useBudgetDateFormat();
  if (!records.length) return <p className="text-muted-foreground">{empty}</p>;
  return <ul className="divide-y divide-border/60 text-xs">{records.map((r) => {
    const done = r.lines.filter((l) => l.ok).length, back = r.undo.filter((u) => u.done).length, left = leftToUndo(r).length, unsure = r.undo.length - back - left, isOpen = open === r.id;
    return <li key={r.id} className="py-1.5">
      <div className="flex items-center gap-2">
        <button type="button" aria-expanded={isOpen} className="flex min-w-0 flex-1 items-center gap-1.5 text-left" onClick={() => setOpen(isOpen ? null : r.id)}>{isOpen ? <ChevronDown className="size-3.5 shrink-0" aria-hidden /> : <ChevronRight className="size-3.5 shrink-0" aria-hidden />}<span className="truncate font-medium">{r.title}</span><span className="shrink-0 text-muted-foreground">{when(r.at)}{done < r.lines.length ? `, ${done} of ${r.lines.length} done` : ""}{back && !r.undoneAt ? `, ${back} of ${r.undo.length} undone` : ""}{unsure ? `, ${unsure} not confirmed` : ""}</span></button>
        {r.undoneAt ? <span className="shrink-0 text-muted-foreground">Undone</span> : left ? <Button size="xs" variant="outline" onClick={() => onUndo(r)}><Undo2 aria-hidden />{back ? "Undo the rest" : "Undo"}</Button> : unsure ? <span className="shrink-0 text-muted-foreground" title="The undo was begun, but no answer came. Look at the entries in Actual.">Check in Actual</span> : <span className="shrink-0 text-muted-foreground">Cannot be undone</span>}
      </div>
      {isOpen && <ul className="mt-1 grid gap-1 pl-5">{r.lines.map((l, i) => <li key={i} className="break-words"><span>{withDates(l.what, format)}</span><span className="block text-muted-foreground">{l.ok ? withDates(`${l.now ?? "-"} → ${l.next ?? "deleted"}`, format) : <span className="text-destructive">Not changed: {l.reason}</span>}</span></li>)}</ul>}
    </li>;
  })}</ul>;
}

/** Everything that was changed from this page, newest first. */
export function HistoryPanel({ budget, onUndo }: { budget: string; onUndo: (record: HistoryRecord) => void }) {
  const [shown, setShown] = useState(50), { data, error, isPending, isPlaceholderData } = useHistory(budget, undefined, shown), records = data?.history ?? [], total = data?.total ?? 0, client = useQueryClient(), [asking, setAsking] = useState(false), [failed, setFailed] = useState<string | null>(null);
  return <div className="min-h-0 flex-1 overflow-y-auto p-4"><div className="max-w-4xl">
    <div className="mb-2 flex items-center gap-2"><p className="text-xs text-muted-foreground">What was changed from this page, with its way back. Undoing first looks whether the entry is still as the change left it.</p>{total > 0 && <Button size="xs" variant="ghost" className="ml-auto" onClick={() => setAsking(true)}>Clear the list</Button>}</div>
    {(error || failed) && <p role="alert" className="text-xs text-destructive">{failed ?? error?.message}</p>}
    {!error && <HistoryList records={records} onUndo={onUndo} empty={isPending ? "Reading…" : "Nothing was changed from this page yet."} />}
    {!error && total > shown && <Button size="sm" variant="outline" className="mt-2" disabled={isPlaceholderData} onClick={() => setShown((n) => Math.min(n + 100, MAX_HISTORY))}>Show older changes ({(total - shown).toLocaleString("en-US")} more)</Button>}
    <ConfirmDialog open={asking} onOpenChange={setAsking} state={{ title: "Clear the list?", message: `${count(total, "change")} can no longer be undone from here. The entries in Actual stay as they are.`, destructiveLabel: "Clear", onConfirm: () => { setAsking(false); void historyApi.clear(budget).then(() => client.invalidateQueries({ queryKey: historyKey(budget) }), (e: Error) => setFailed(e.message)); } }} />
  </div></div>;
}
