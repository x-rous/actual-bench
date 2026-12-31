import { Check, CircleCheck, CircleHelp, Lock } from "lucide-react";
import { cn } from "@/lib/utils";

/**
 * A transaction's clearing state, drawn the way Actual draws it: a filled green circle with a check when cleared, the same in a grey
 * outline when not, a green lock when reconciled, and a question mark when unknown. The label is always available to screen readers
 * and as a tooltip (DESIGN.md §4.1).
 */
export function ClearedStatus({ cleared, reconciled = false, title, className }: { cleared: boolean | null; /** Where it is known. */ reconciled?: boolean; /** Says more than the state itself. */ title?: string; className?: string }) {
  const label = reconciled ? "Reconciled" : cleared === true ? "Cleared" : cleared === false ? "Not cleared" : "Clearing unknown";
  return <span role="img" aria-label={label} title={title ?? label} className={cn("inline-flex justify-center", className)}>
    {reconciled
      ? <Lock className="size-3.5 text-green-600 dark:text-green-500" aria-hidden />
      : cleared === true
        ? <CircleCheck className="size-4 fill-green-600 text-background dark:fill-green-500" aria-hidden />
        : cleared === false
          ? <CircleCheck className="size-3.5 text-muted-foreground/70" aria-hidden />
          : <CircleHelp className="size-3.5 text-muted-foreground" aria-hidden />}
  </span>;
}

/** The Cleared column header: a check icon, with "Cleared" for screen readers and as a tooltip. */
export function ClearedHeader() {
  return <span title="Cleared" className="inline-flex justify-center">
    <Check className="size-3.5 text-primary" aria-hidden />
    <span className="sr-only">Cleared</span>
  </span>;
}
