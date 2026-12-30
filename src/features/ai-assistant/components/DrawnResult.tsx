"use client";

import { useState } from "react";
import { Pin, PinOff } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import type { ToolCell, ToolResult } from "@/lib/ai/tools/definitions";
import { isFixedPeriod, pinInput } from "@/lib/ai/pins";
import { readableDates } from "@/lib/ai/tools/readable";
import { selectActiveInstance, useConnectionStore } from "@/store/connection";
import { useAiPins, useChangeAiPins } from "../api";
import { transactionsOf, type RowTransactions } from "../lib/rowTransactions";
import { Visual } from "./ResultView";
import { RowTransactionsDialog } from "./RowTransactionsDialog";

/** Which rows of a result open their transactions, and the window they open in. */
export function useRowTransactions(tool: string, input: unknown, result: ToolResult) {
  const [open, setOpen] = useState<RowTransactions | null>(null);
  return {
    onRow: (row: readonly ToolCell[]) => { const found = transactionsOf(tool, input, result, row); return found ? () => setOpen(found) : undefined; },
    dialog: open && <RowTransactionsDialog row={open} onClose={() => setOpen(null)} />,
  };
}

/** Puts what is drawn on Overview, or takes it off. */
function PinButton({ tool, input, result, view }: { tool: string; input: unknown; result: ToolResult; view: ToolResult["display"] }) {
  const budget = useConnectionStore(selectActiveInstance)?.budgetSyncId, pins = useAiPins(budget).data?.pins, change = useChangeAiPins(budget ?? "");
  const asked = pinInput(tool, input, view === "figures" ? undefined : view);
  if (!budget || !pins || !asked) return null;
  const same = JSON.stringify(asked), pin = pins.find((p) => p.tool === tool && JSON.stringify(p.input) === same), title = readableDates(result.title);
  const press = () => change.mutate(pin ? { remove: pin.id } : { add: { title: result.title, tool, input: asked } }, {
    onSuccess: () => toast.success(pin ? "Removed from Overview" : "Pinned to Overview", pin ? undefined : { description: isFixedPeriod(asked) ? "It always shows this period, with the figures as they are then." : "Its figures are looked up again each time, without a model." }),
    onError: (error) => toast.error(error.message),
  });
  const words = pin ? "Remove from Overview" : "Pin to Overview";
  return <Button variant="ghost" size="icon-sm" className="text-muted-foreground" aria-label={`${words}: ${title}`} title={words} disabled={change.isPending} onClick={press}>{pin ? <PinOff /> : <Pin />}</Button>;
}

/** A chart or table under an answer: its rows open their transactions, and it can be pinned to Overview. */
export function DrawnResult({ tool, input, ...visual }: { tool: string; input: unknown } & Pick<React.ComponentProps<typeof Visual>, "result" | "withTotals" | "withKept">) {
  const { onRow, dialog } = useRowTransactions(tool, input, visual.result);
  return <><Visual {...visual} onRow={onRow} action={(view) => <PinButton tool={tool} input={input} result={visual.result} view={view} />} />{dialog}</>;
}
