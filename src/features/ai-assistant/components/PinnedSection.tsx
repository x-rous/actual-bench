"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Loader2, PinOff } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { localToday } from "@/features/assets-debt/lib/calendarDate";
import type { AiPin } from "@/lib/ai/pins";
import type { ToolResult } from "@/lib/ai/tools/definitions";
import { readableDates } from "@/lib/ai/tools/readable";
import { runAiTool } from "@/lib/ai/tools/run";
import type { ConnectionInstance } from "@/store/connection";
import { useChangeAiPins } from "../api";
import { createBudgetSource } from "../lib/budgetSource";
import { useRowTransactions } from "./DrawnResult";
import { Visual } from "./ResultView";

export const pinnedKey = (connectionId: string) => ["aiPinned", connectionId];

function PinnedCard({ pin, result, unpin }: { pin: AiPin; result: ToolResult; unpin: React.ReactNode }) {
  const { onRow, dialog } = useRowTransactions(pin.tool, pin.input, result), { period, currency } = result;
  const about = [period && `${readableDates(period.from)} to ${readableDates(period.to)}${period.partial ? ", not over yet" : ""}`, currency && `Amounts in ${currency}`].filter(Boolean).join(" · ");
  return <><Visual result={result.display ? result : { ...result, display: "table" }} withTotals withKept about={about} onRow={onRow} action={() => unpin} />{dialog}</>;
}

/** What was pinned from the assistant, looked up again from the budget. No model is asked, and nothing leaves Bench. */
export function PinnedSection({ connection, pins }: { connection: ConnectionInstance; pins: AiPin[] }) {
  const queryClient = useQueryClient(), change = useChangeAiPins(connection.budgetSyncId ?? ""), today = localToday();
  const { data } = useQuery({
    queryKey: [...pinnedKey(connection.id), today, pins.map((p) => p.id).join(" ")], retry: false,
    // One after the other from one source, which reads what several of them need only once.
    queryFn: async () => {
      const source = createBudgetSource(connection, today, queryClient), read: Record<string, ToolResult | null> = {};
      for (const pin of pins) { const answer = await runAiTool(source, pin.tool, pin.input); read[pin.id] = answer.ok ? answer.result : null; }
      return read;
    },
    // Read again on every visit, because anything in Bench or Actual may have changed them; what was there stays in sight meanwhile.
    staleTime: 0, refetchOnMount: "always",
    // Adding or removing one does not blank the others.
    placeholderData: (before) => before,
  });
  return (
    <section aria-labelledby="overview-pinned" className="space-y-2">
      <h2 id="overview-pinned" className="text-sm font-semibold">Pinned</h2>
      <div className="grid items-start gap-3 lg:grid-cols-2">
        {pins.map((pin) => {
          const result = data?.[pin.id], title = readableDates(result?.title ?? pin.title);
          const unpin = <Button variant="ghost" size="icon-sm" className="text-muted-foreground" aria-label={`Remove from Overview: ${title}`} title="Remove from Overview" disabled={change.isPending} onClick={() => change.mutate({ remove: pin.id }, { onError: (error) => toast.error(error.message) })}><PinOff /></Button>;
          if (result) return <PinnedCard key={pin.id} pin={pin} result={result} unpin={unpin} />;
          return (
            <div key={pin.id} className="rounded-lg border border-border text-xs">
              <div className="flex min-h-10 items-center justify-between gap-3 border-b border-border py-1 pr-1.5 pl-3"><p className="min-w-0 font-medium">{title}</p>{unpin}</div>
              {result === null ? <p role="alert" className="p-3 text-muted-foreground">This could not be looked up. Something it names may have been renamed or deleted. Remove it and pin it again from the assistant.</p>
                : <p className="flex items-center gap-1.5 p-3 text-muted-foreground"><Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden />Looking it up…</p>}
            </div>
          );
        })}
      </div>
    </section>
  );
}
