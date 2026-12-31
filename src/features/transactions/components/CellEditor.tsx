"use client";
import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { format as isoOf, parseISO } from "date-fns";
import { CalendarDays, Plus } from "lucide-react";
import { DatePickerPanel } from "@/components/ui/date-picker-panel";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { CategoryPicker, PayeePicker } from "@/components/ui/entity-picker";
import { Input } from "@/components/ui/input";
import { useBudgetDateFormat } from "@/hooks/useBudgetDateFormat";
import { dateFormatHint, formatTypedDate, parseTypedDate } from "@/lib/dates/typedDate";
import type { LedgerRow } from "@/lib/transactions/ledger";
import { isSum, typedAmount, type Patch } from "@/lib/transactions/planEdit";
import type { ColumnKey } from "@/lib/transactions/views";
import type { Budget } from "../hooks/useLedger";
import { formatAmount } from "@/features/assets-debt/lib/money";
import { COLUMN_LABEL } from "../lib/rows";
import { NotesInput } from "./Notes";

/** Offers to make a payee with the name that was searched for, unless there is one. */
export function NewPayee({ search, budget, onNew }: { search: string; budget: Budget; onNew: (name: string) => void }) {
  const name = search.trim();
  if (!name || budget.payees.some((p) => p.name.trim().toLocaleLowerCase() === name.toLocaleLowerCase())) return null;
  return <button type="button" className="flex w-full items-center gap-2 px-2 py-1.5 text-left text-xs hover:bg-accent" onClick={() => onNew(name)}><Plus className="size-3 shrink-0" aria-hidden /><span className="truncate">New payee &ldquo;{name}&rdquo;</span></button>;
}

export type Move = "stay" | "next" | "previous";
/** Edits one cell in its place. Enter saves, Tab saves and goes on, Escape leaves it as it was. */
export function CellEditor({ row, column, budget, onCommit, onCancel }: { row: LedgerRow; column: ColumnKey; budget: Budget; onCommit: (patch: Patch | null, move: Move) => void; onCancel: () => void }) {
  const done = useRef(false), label = `${COLUMN_LABEL[column]} of ${row.payeeName ?? "no payee"}, ${row.date}`;
  const commit = (patch: Patch | null, move: Move = "stay") => { if (done.current) return; done.current = true; onCommit(patch, move); };
  const closed = (open: boolean) => { if (!open && !done.current) { done.current = true; onCancel(); } };
  if (column === "payee") return <PayeePicker autoFocus size="sm" ariaLabel={label} payees={budget.payees} value={row.payeeId ?? ""} allowNone onChange={(id) => commit(id === (row.payeeId ?? "") ? null : { payeeId: id || null })} onOpenChange={closed} footer={(search) => <NewPayee search={search} budget={budget} onNew={(name) => commit({ newPayee: name })} />} />;
  if (column === "category") return <CategoryPicker autoFocus size="sm" ariaLabel={label} categories={budget.categories} groups={budget.groups} hidden="exclude" value={row.categoryId ?? ""} allowNone noneLabel="No category" onChange={(id) => commit(id === (row.categoryId ?? "") ? null : { categoryId: id || null })} onOpenChange={closed} />;
  return <TextEditor row={row} column={column} label={label} budget={budget} onCommit={commit} onCancel={() => closed(false)} />;
}

function TextEditor({ row, column, label, budget, onCommit, onCancel }: { row: LedgerRow; column: ColumnKey; label: string; budget: Budget; onCommit: (patch: Patch | null, move?: Move) => void; onCancel: () => void }) {
  const format = useBudgetDateFormat(), ref = useRef<HTMLInputElement>(null);
  const start = column === "date" ? formatTypedDate(row.date, format) : column === "amount" ? (row.amountMinor / 100).toFixed(2) : row.notes ?? "";
  const [text, setText] = useState(start), [wrong, setWrong] = useState(false), /** Beside the text the keyboard stays in it, and the calendar follows what is typed. */ [calendar, setCalendar] = useState<"beside" | "own" | null>(column === "date" ? "beside" : null), box = useRef<HTMLDivElement>(null), days = useRef<HTMLDivElement>(null);
  useEffect(() => { ref.current?.focus(); ref.current?.select(); }, []);
  const read = (): Patch | null | undefined => {
    if (text === start) return null;
    if (column === "date") { const date = parseTypedDate(text, format); return date ? { date } : undefined; }
    if (column === "amount") { const amount = typedAmount(text); return amount === null ? undefined : { amount }; }
    return { notes: text.trim() || null };
  };
  const keep = (move: Move) => { const patch = read(); if (patch === undefined) setWrong(true); else onCommit(patch, move); };
  const onKeyDown = (event: KeyboardEvent) => {
    event.stopPropagation();
    // The Enter that ends a composed word belongs to the word.
    if (event.nativeEvent.isComposing) return;
    if (column === "date" && event.altKey && event.key === "ArrowDown") { event.preventDefault(); setCalendar("own"); }
    else if (event.key === "Enter") { event.preventDefault(); keep("stay"); }
    else if (event.key === "Tab") { event.preventDefault(); keep(event.shiftKey ? "previous" : "next"); }
    else if (event.key === "Escape") { event.preventDefault(); onCancel(); }
  };
  const hint = column === "date" ? `Type a date, as ${dateFormatHint(format)}.` : "Type an amount or a sum, such as -12.50 or 8+4.50.";
  // A sum shows what it comes to before it is kept.
  const result = column === "amount" && isSum(text) ? typedAmount(text) : null;
  if (column === "notes") return <div className="w-full"><NotesInput ref={ref} size="sm" budget={budget} aria-label={label} value={text} onValueChange={setText} onKeyDown={onKeyDown} onBlur={() => keep("stay")} /></div>;
  const chosen = column === "date" ? parseTypedDate(text, format) || row.date : null;
  return <div ref={box} className="relative w-full">
    <Input ref={ref} size="sm" aria-label={label} aria-invalid={wrong || undefined} title={wrong ? hint : undefined} className={column === "amount" ? "text-right tabular-nums" : column === "date" ? "pr-6 tabular-nums" : undefined} value={text} onChange={(e) => { setText(e.target.value); setWrong(false); }} onKeyDown={onKeyDown} onBlur={(e) => { if (calendar !== "own" && !box.current?.contains(e.relatedTarget) && !days.current?.contains(e.relatedTarget)) keep("stay"); }} />
    {chosen && <Popover open={!!calendar} onOpenChange={(open, { reason, event }) => {
      // A press in the text is about the text.
      if (!open && reason === "outside-press" && event.target === ref.current) return;
      setCalendar(open ? "own" : null);
      // Escape goes back to the text; a click elsewhere leaves the cell, as it does without the calendar.
      if (!open) { if (reason === "outside-press") keep("stay"); else ref.current?.focus(); }
    }}>
      <PopoverTrigger render={<button type="button" tabIndex={-1} aria-label={`Choose the ${label} from a calendar`} title="Calendar (Alt+Down)" className="absolute top-0.5 right-0.5 inline-flex size-6 items-center justify-center rounded text-muted-foreground hover:text-foreground" />}><CalendarDays className="size-3.5" aria-hidden /></PopoverTrigger>
      <PopoverContent ref={days} anchor={box} align="start" sideOffset={4} className="w-auto p-0" initialFocus={calendar === "beside" ? false : undefined} finalFocus={false} onMouseDown={(e) => { if (calendar === "beside") e.preventDefault(); }}><DatePickerPanel key={`${calendar}:${chosen}`} autoFocus={calendar === "own"} selected={parseISO(chosen)} onSelect={(day) => { const date = isoOf(day, "yyyy-MM-dd"); onCommit(date === row.date ? null : { date }); }} /></PopoverContent>
    </Popover>}
    {result !== null && <p role="status" className="absolute top-full right-0 z-20 mt-0.5 rounded border border-border bg-background px-1.5 py-0.5 whitespace-nowrap tabular-nums shadow-sm">= {formatAmount(result, 2)}</p>}
    {wrong && <p role="alert" className="absolute top-full left-0 z-20 mt-0.5 rounded border border-destructive bg-background px-1.5 py-0.5 text-[11px] whitespace-nowrap text-destructive">{hint}</p>}
  </div>;
}
