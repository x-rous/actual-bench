"use client";
import { cn } from "@/lib/utils";
import type { CardEntry } from "./cardEntry";
import { cardAttention } from "./cardAttention";
import type { Workspace } from "../lib/models";
import { money, shortDate } from "./primitives/format";
import { TONES } from "./primitives/StatusBadge";

/** How a card stands, in a few words and with the icon of its last bill. */
function standOf(entry: CardEntry, workspace: Workspace) {
  const { view, today } = entry, bank = view.bank, status = view.rows.find((row) => row.statement.id === bank?.id)?.status, left = view.nextPayment?.leftToPayMinor ?? null;
  const open = cardAttention(entry, workspace).length, tone = status?.overdue ? "danger" as const : open ? "attention" as const : status?.tone ?? "muted" as const;
  const words = !bank || !status ? "No statement" : left && !status.paid ? `${money(left)} ${status.overdue ? "overdue since" : "due"} ${shortDate(bank.dueDate, today)}` : status.label;
  return { tone, words, note: open ? `${open} to check` : null };
}

/** Every card in one low row, as the months are on Monthly Close: where each stands, and the way to go to it. */
export function CardStrip({ entries, workspace, selected, onSelect }: { entries: CardEntry[]; workspace: Workspace; selected: string; onSelect: (id: string) => void }) {
  return <nav aria-label="Your cards" className="flex shrink-0 overflow-x-auto border-b border-border">
    {entries.map((entry) => {
      const { tone, words, note } = standOf(entry, workspace), { Icon, text } = TONES[tone], on = entry.card.id === selected;
      return <button key={entry.card.id} type="button" aria-current={on ? "true" : undefined} title={[entry.name, words, note].filter(Boolean).join(" · ")} onClick={() => onSelect(entry.card.id)}
        className={cn("relative flex min-h-11 max-w-80 min-w-44 flex-1 flex-col justify-center border-r border-border px-3 py-1 text-left text-[13px] last:border-r-0 hover:bg-muted/50 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none focus-visible:ring-inset",
          on && "bg-accent font-semibold before:absolute before:inset-x-0 before:bottom-0 before:h-0.5 before:bg-foreground hover:bg-accent")}>
        <span className="flex min-w-0 items-center gap-1.5"><Icon className={cn("size-3.5 shrink-0", text)} aria-hidden /><span className="truncate">{entry.name}</span></span>
        <span className="truncate text-[11px] leading-4 font-normal text-muted-foreground tabular-nums">{words}{note && ` · ${note}`}</span>
      </button>;
    })}
  </nav>;
}
