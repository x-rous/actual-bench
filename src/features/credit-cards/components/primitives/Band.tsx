import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

/** The heading of a part, from edge to edge, as on Monthly Close: flat, with thin lines and no boxes. */
export function Band({ title, actions, className }: { title: ReactNode; actions?: ReactNode; className?: string }) {
  return <div className={cn("flex min-h-10 shrink-0 flex-wrap items-center gap-x-3 gap-y-1 border-b border-border bg-muted/60 px-4 py-1.5", className)}>
    <h2 className="min-w-0 text-sm font-semibold">{title}</h2>
    {actions && <div className="ml-auto flex flex-wrap items-center gap-2 empty:hidden">{actions}</div>}
  </div>;
}
