"use client";
import type { ReactNode } from "react";
import type { LucideIcon } from "lucide-react";
import { Checkbox } from "@/components/ui/checkbox";
import type { CheckId } from "@/lib/period-close/model";
import { cn } from "@/lib/utils";

/** What can be chosen in the list: a check, the planning review, a task, or the record of a closed month. */
export type ItemId = CheckId | "planning" | "close" | `task:${string}`;
export type Item = { id: ItemId; title: string; /** How it stands: an icon and a word. */ look: { icon: LucideIcon; tone: string; spin?: boolean }; word: string; /** A task the user ticks, here in the list. */ tick?: { done: boolean; onDone: (done: boolean) => void } };
export type Group = { id: string; title: string; /** Beside the title. */ note?: string; items: readonly Item[]; /** Said where there is nothing in it. */ empty?: string; actions?: ReactNode };
/** The groups of the checks, as questions a month is closed by. */
export const QUESTIONS: readonly { id: string; title: string; checks: readonly CheckId[] }[] = [
  { id: "accurate", title: "Is my data accurate?", checks: ["balances", "unreconciled", "quality"] },
  { id: "obligations", title: "Are my obligations met?", checks: ["schedules", "cards", "loans"] },
];

/** Everything to go through for a month, a line each. What one came to is shown beside the list. */
export function Checklist({ groups, selected, onSelect }: { groups: readonly Group[]; selected: ItemId; onSelect: (id: ItemId) => void }) {
  return (
    <nav aria-label="Monthly checklist" className="divide-y divide-border">
      {groups.map((g) => (
        <section key={g.id} aria-labelledby={`group-${g.id}`} className="py-2">
          <div className="flex min-h-7 items-center gap-2 px-4"><h2 id={`group-${g.id}`} className="text-xs font-semibold text-muted-foreground">{g.title}</h2>{g.note && <span className="text-xs text-muted-foreground tabular-nums">{g.note}</span>}{g.actions && <div className="ml-auto flex items-center">{g.actions}</div>}</div>
          {g.items.length ? <ul>{g.items.map(({ id, title, look: { icon: Icon, tone, spin }, word, tick }) => {
            const on = id === selected;
            return (
              <li key={id} className={cn("relative flex items-start gap-2.5 px-4 py-1.5 text-[13px] hover:bg-muted/50", on && "bg-accent before:absolute before:inset-y-0 before:left-0 before:w-0.5 before:bg-foreground hover:bg-accent")}>
                {tick ? <Checkbox className="relative z-10 mt-0.5" checked={tick.done} aria-label={`Done: ${title}`} onCheckedChange={tick.onDone} /> : <Icon className={cn("mt-0.5 size-4 shrink-0", tone, spin && "animate-spin motion-reduce:animate-none")} aria-hidden />}
                {/* The whole line chooses it; only the box lies above. */}
                <button type="button" aria-current={on ? "true" : undefined} onClick={() => onSelect(id)} className="flex min-w-0 flex-1 items-start gap-2 text-left outline-none after:absolute after:inset-0 focus-visible:after:ring-2 focus-visible:after:ring-ring focus-visible:after:ring-inset">
                  <span className={cn("min-w-0 flex-1 break-words", on && "font-semibold")}>{title}</span><span className={cn("shrink-0 text-xs leading-5 font-medium", tone)}>{word}</span>
                </button>
              </li>
            );
          })}</ul> : g.empty && <p className="px-4 py-1 text-[13px] text-muted-foreground">{g.empty}</p>}
        </section>
      ))}
    </nav>
  );
}
