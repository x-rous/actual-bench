"use client";
import { Check, ChevronDown } from "lucide-react";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";
import { CardMark } from "./CardIdentity";
import type { CardEntry } from "./cardEntry";
import { cardAttention } from "./cardAttention";
import type { Workspace } from "../lib/models";
import { money, shortDate } from "./primitives/format";
import { TONES } from "./primitives/StatusBadge";

/** How a card stands, in a few words and with the icon of its last bill. */
function standOf(entry: CardEntry, workspace: Workspace) {
  const { view, today } = entry, bank = view.bank, status = view.rows.find((row) => row.statement.id === bank?.id)?.status, left = view.nextPayment?.leftToPayMinor ?? null;
  const open = cardAttention(entry, workspace).length, tone = status?.overdue ? "danger" as const : open ? "attention" as const : status?.tone ?? "muted" as const;
  // These say more than a due date: the payment is on its way, or the rest was left for the next bill.
  const settled = status?.key === "pending" || status?.key === "minimum-paid";
  const words = !bank || !status ? "No statement" : settled ? [status.label, left ? `${money(left)} left` : ""].filter(Boolean).join(" · ") : left && !status.paid ? `${money(left)} ${status.overdue ? "overdue since" : "due"} ${shortDate(bank.dueDate, today)}` : status.label;
  return { tone, words, note: open ? `${open} to check` : null };
}

/** The name of the card on screen. With more cards it opens a list of them, each with where it stands, and keeps the tab. */
export function CardSwitcher({ entries, workspace, selected, onSelect }: { entries: CardEntry[]; workspace: Workspace; selected: CardEntry; onSelect: (id: string) => void }) {
  if (entries.length < 2) return <>{selected.name}</>;
  return <DropdownMenu>
    <DropdownMenuTrigger title="Switch to another card" className="-mx-1.5 inline-flex max-w-full items-center gap-1 rounded-md px-1.5 text-left hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none aria-expanded:bg-muted">
      <span className="truncate">{selected.name}</span><ChevronDown className="size-4 shrink-0 text-muted-foreground" aria-hidden />
    </DropdownMenuTrigger>
    <DropdownMenuContent className="w-96 p-1">
      {entries.map((entry) => {
        const { tone, words, note } = standOf(entry, workspace), { Icon, text } = TONES[tone], on = entry.card.id === selected.card.id;
        return <DropdownMenuItem key={entry.card.id} aria-current={on ? "true" : undefined} className="gap-3 px-2 py-1.5" onClick={() => { if (!on) onSelect(entry.card.id); }}>
          <CardMark card={entry.card} />
          <span className="min-w-0 flex-1">
            <span className="block truncate text-[13px] font-medium">{entry.name}</span>
            <span className="flex items-center gap-1 text-xs text-muted-foreground tabular-nums"><Icon className={cn("size-3.5 shrink-0", text)} aria-hidden /><span className="truncate">{words}{note && ` · ${note}`}</span></span>
          </span>
          {on && <Check className="size-4 shrink-0" aria-hidden />}
        </DropdownMenuItem>;
      })}
    </DropdownMenuContent>
  </DropdownMenu>;
}
