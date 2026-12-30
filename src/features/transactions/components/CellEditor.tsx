"use client";
import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { Plus } from "lucide-react";
import { CategoryPicker, PayeePicker } from "@/components/ui/entity-picker";
import { Input } from "@/components/ui/input";
import { useBudgetDateFormat } from "@/hooks/useBudgetDateFormat";
import { dateFormatHint, formatTypedDate, parseTypedDate } from "@/lib/dates/typedDate";
import type { LedgerRow } from "@/lib/transactions/ledger";
import { typedAmount, type Patch } from "@/lib/transactions/planEdit";
import type { ColumnKey } from "@/lib/transactions/views";
import type { Budget } from "../hooks/useLedger";
import { COLUMN_LABEL } from "../lib/rows";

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
  return <TextEditor row={row} column={column} label={label} onCommit={commit} onCancel={() => closed(false)} />;
}

function TextEditor({ row, column, label, onCommit, onCancel }: { row: LedgerRow; column: ColumnKey; label: string; onCommit: (patch: Patch | null, move?: Move) => void; onCancel: () => void }) {
  const format = useBudgetDateFormat(), ref = useRef<HTMLInputElement>(null);
  const start = column === "date" ? formatTypedDate(row.date, format) : column === "amount" ? (row.amountMinor / 100).toFixed(2) : row.notes ?? "";
  const [text, setText] = useState(start), [wrong, setWrong] = useState(false);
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
    if (event.key === "Enter") { event.preventDefault(); keep("stay"); }
    else if (event.key === "Tab") { event.preventDefault(); keep(event.shiftKey ? "previous" : "next"); }
    else if (event.key === "Escape") { event.preventDefault(); onCancel(); }
  };
  const hint = column === "date" ? `Type a date, as ${dateFormatHint(format)}.` : "Type an amount, such as -12.50.";
  return <div className="relative w-full">
    <Input ref={ref} size="sm" aria-label={label} aria-invalid={wrong || undefined} title={wrong ? hint : undefined} className={column === "amount" ? "text-right tabular-nums" : undefined} value={text} onChange={(e) => { setText(e.target.value); setWrong(false); }} onKeyDown={onKeyDown} onBlur={() => { const patch = read(); if (patch === undefined) onCancel(); else onCommit(patch); }} />
    {wrong && <p role="alert" className="absolute top-full left-0 z-20 mt-0.5 rounded border border-destructive bg-background px-1.5 py-0.5 text-[11px] whitespace-nowrap text-destructive">{hint}</p>}
  </div>;
}
