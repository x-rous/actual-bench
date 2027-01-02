"use client";
import type { ReactNode } from "react";
import type { LucideIcon } from "lucide-react";
import type { CheckId } from "@/lib/period-close/model";
import { cn } from "@/lib/utils";

/** What can be chosen in the list: the overview, a check, the planning review, the user's tasks, or the record of a closed month. */
export type ItemId = CheckId | "overview" | "planning" | "tasks" | "close";
export type Item<T extends string = ItemId> = { id: T; title: string; /** How it stands: an icon and a word. */ look: { icon: LucideIcon; tone: string; spin?: boolean }; word: string };
export type Group<T extends string = ItemId> = { id: string; title?: string; items: readonly Item<T>[] };
/** The groups of the checks, as questions a month is closed by. */
export const QUESTIONS: readonly { id: string; title: string; checks: readonly CheckId[] }[] = [
  { id: "accurate", title: "Is my data accurate?", checks: ["balances", "unreconciled", "quality"] },
  { id: "obligations", title: "Are my obligations met?", checks: ["schedules", "cards", "loans"] },
];
/** The checks in the order of the list. */
export const IN_ORDER: readonly CheckId[] = [...QUESTIONS.flatMap((q) => q.checks), "budget"];

/** Everything to go through, a line each. What one came to is shown beside the list. */
export function Checklist<T extends string>({ label, groups, selected, onSelect, top }: { label: string; groups: readonly Group<T>[]; selected: T; onSelect: (id: T) => void; /** Above the list, such as the way back. */ top?: ReactNode }) {
  return (
    <nav aria-label={label} className="divide-y divide-border border-b border-border">
      {top}
      {groups.map((g) => (
        // One without a heading is as tall as the heading of the screen beside it, so the two lines meet.
        <section key={g.id} aria-labelledby={g.title && `group-${g.id}`} className={g.title ? "py-1.5" : "h-13"}>
          {g.title && <h2 id={`group-${g.id}`} className="px-4 pt-1 pb-1.5 text-xs text-muted-foreground">{g.title}</h2>}
          <ul className={cn(!g.title && "h-full")}>{g.items.map(({ id, title, look: { icon: Icon, tone, spin }, word }) => {
            const on = id === selected;
            return (
              <li key={id} className={cn(!g.title && "h-full")}>
                <button type="button" aria-current={on ? "true" : undefined} onClick={() => onSelect(id)}
                  className={cn("relative flex w-full items-center gap-x-1.5 px-4 py-2 text-left text-[13px] outline-none hover:bg-muted/50 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset", !g.title && "h-full", on && "bg-accent before:absolute before:inset-y-0 before:left-0 before:w-[3px] before:bg-foreground hover:bg-accent")}>
                  <Icon className={cn("size-4 shrink-0", tone, spin && "animate-spin motion-reduce:animate-none")} aria-hidden />
                  <span className={cn("min-w-0 flex-1 break-words", on && "font-semibold")}>{title}</span>{" "}<span className={cn("shrink-0 text-xs tabular-nums", tone)}>{word}</span>
                </button>
              </li>
            );
          })}</ul>
        </section>
      ))}
    </nav>
  );
}
