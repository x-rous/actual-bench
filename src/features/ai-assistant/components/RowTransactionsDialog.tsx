"use client";

import { useState } from "react";
import { useInfiniteQuery, useQueryClient } from "@tanstack/react-query";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { PillGroup } from "@/components/ui/pill-group";
import { localToday } from "@/features/assets-debt/lib/calendarDate";
import type { ToolResult } from "@/lib/ai/tools/definitions";
import { readableCell, readableDates } from "@/lib/ai/tools/readable";
import { runAiTool } from "@/lib/ai/tools/run";
import { selectActiveInstance, useConnectionStore } from "@/store/connection";
import { createBudgetSource } from "../lib/budgetSource";
import { sharesName, type RowTransactions } from "../lib/rowTransactions";
import { minorOf } from "../lib/visuals";
import { ResultTable, SaveCsv } from "./ResultView";

const PAGE = 50;
class SameName extends Error {}

/** The transactions behind one row of an answer, read from the budget as it is now. */
export function RowTransactionsDialog({ row, onClose }: { row: RowTransactions; onClose: () => void }) {
  const connection = useConnectionStore(selectActiveInstance), queryClient = useQueryClient();
  const [at, setAt] = useState(0), span = row.spans[at];
  const list = useInfiniteQuery({
    queryKey: ["aiRowTransactions", connection?.id, row.search, span.from, span.to], enabled: !!connection, retry: false, gcTime: 0, initialPageParam: 0,
    queryFn: async ({ pageParam }): Promise<ToolResult> => {
      const source = createBudgetSource(connection!, localToday(), queryClient);
      if (await sharesName(row, source)) throw new SameName();
      const answer = await runAiTool(source, "search_transactions", { ...row.search, period: `${span.from} to ${span.to}`, limit: PAGE, ...(pageParam ? { skip: pageParam } : {}) });
      if (!answer.ok) throw new Error(answer.error);
      return answer.result;
    },
    getNextPageParam: (last, pages) => { const shown = pages.reduce((n, p) => n + (p.rows?.length ?? 0), 0); return last.rows?.length && shown < Number(last.totals?.matching_transactions ?? 0) ? shown : undefined; },
  });
  const first = list.data?.pages[0], rows = list.data?.pages.flatMap((p) => p.rows ?? []) ?? [];
  const total = first?.totals?.total_of_all_matches ?? null, count = Number(first?.totals?.matching_transactions ?? 0);
  const differs = first && minorOf(total) !== null && minorOf(span.figure) !== null && Math.abs(minorOf(total)!) !== Math.abs(minorOf(span.figure)!);
  const all: ToolResult = { title: `Transactions ${row.label || readableDates(span.label)}`.trim(), columns: first?.columns, rows };
  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent className="flex max-h-[90dvh] max-w-[calc(100vw-2rem)] flex-col gap-0 overflow-hidden p-0 text-xs sm:max-w-[min(100vw-4rem,1200px)]">
        <div className="flex min-h-12 shrink-0 flex-wrap items-center justify-between gap-x-3 gap-y-1 border-b border-border py-1.5 pr-11 pl-4">
          <div className="min-w-0 flex-[1_1_12rem] leading-tight">
            <DialogTitle className="text-sm font-semibold break-words">{row.label || readableDates(span.label)}</DialogTitle>
            <DialogDescription className="text-[11px]">Transactions, {readableDates(span.from)} to {readableDates(span.to)}</DialogDescription>
          </div>
          <div className="flex shrink-0 items-center gap-1">
            {row.spans.length > 1 && <PillGroup value={String(at)} onChange={(v) => setAt(Number(v))} options={row.spans.map((s, i) => ({ value: String(i), label: readableDates(s.label) }))} />}
            {rows.length > 0 && <SaveCsv result={all} />}
          </div>
        </div>
        {list.isPending ? <p className="flex items-center gap-1.5 p-4 text-muted-foreground"><Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden />Reading the transactions…</p>
          : list.error && !first ? <p role="alert" className="p-4">{list.error instanceof SameName ? `There are several ${row.one}s with this name, so their transactions cannot be told apart here. Give them different names in Actual, then ask the question again.` : "These transactions could not be listed. The name may have changed since this was looked up. Ask the question again to see it as it is now."}</p>
          : <>
            <div className="shrink-0 space-y-1 border-b border-border px-4 py-2">
              <p>{count === 1 ? "1 transaction" : `${count.toLocaleString("en-US")} transactions`}, <span className="font-medium tabular-nums">{readableCell(total)}</span> together.</p>
              {differs && <p className="text-muted-foreground">The figure you opened is <span className="tabular-nums">{readableCell(span.figure)}</span>. It can differ because {row.search.direction === "purchase" ? "refunds are taken off there and are not listed here" : "money moved to another account of yours, or received, may be listed here and is not counted there"}, or because the budget was changed since.</p>}
            </div>
            <div className="flex min-h-0 flex-col overflow-auto">{rows.length ? <ResultTable result={all} full framed /> : <p className="p-4 text-muted-foreground">There is nothing here now.</p>}</div>
            {list.hasNextPage && <div className="flex shrink-0 items-center gap-3 border-t border-border px-4 py-2"><span className="text-muted-foreground">{rows.length} of {count.toLocaleString("en-US")} listed.</span><Button variant="outline" size="xs" disabled={list.isFetchingNextPage} onClick={() => void list.fetchNextPage()}>{list.isFetchingNextPage && <Loader2 className="animate-spin" />}Show more</Button></div>}
            {list.isFetchNextPageError && <p role="alert" className="shrink-0 px-4 pb-2 text-destructive">More could not be read. Try again.</p>}
          </>}
      </DialogContent>
    </Dialog>
  );
}
