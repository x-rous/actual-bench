"use client";
import { useState } from "react";
import { ChevronDown, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { AccountPicker, CategoryPicker, PayeePicker } from "@/components/ui/entity-picker";
import { Input } from "@/components/ui/input";
import { PillGroup } from "@/components/ui/pill-group";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { formatAmount } from "@/features/assets-debt/lib/money";
import { sums, type LedgerRow } from "@/lib/transactions/ledger";
import type { Patch } from "@/lib/transactions/planEdit";
import type { Budget } from "../hooks/useLedger";
import { count } from "../lib/jobs";
import { NewPayee } from "./CellEditor";

type NoteMode = "tag" | "untag" | "add" | "replace";
const MODES: { value: NoteMode; label: string }[] = [{ value: "tag", label: "Add tags" }, { value: "untag", label: "Remove tags" }, { value: "add", label: "Add text" }, { value: "replace", label: "Replace" }];
const notePatch = (mode: NoteMode, text: string): Patch => mode === "tag" || mode === "untag" ? { [mode === "tag" ? "addTags" : "removeTags"]: text.split(/[\s,]+/).filter(Boolean) } : mode === "add" ? { addNote: text.trim() } : { notes: text.trim() || null };

/** What can be done with everything that is selected. Each opens a preview first. */
export function BulkBar({ rows, budget, more, most, onMore, moreBusy, onEdit, onRules, onTransfer, onMerge, onDelete, onExport, onClear }: {
  rows: LedgerRow[]; budget: Budget; /** All that match, when not all of them are selected. */ more: number | null; /** The most that can be selected. */ most: number; onMore: () => void; moreBusy: boolean;
  onEdit: (patch: Patch) => void; onRules: () => void; onTransfer: (accountId: string) => void; onMerge: () => void; onDelete: () => void; onExport: () => void; onClear: () => void;
}) {
  const [notes, setNotes] = useState<{ mode: NoteMode; text: string } | null>(null), [asking, setAsking] = useState(false), { inMinor, outMinor } = sums(rows), accounts = new Set(rows.map((r) => r.accountId));
  const mergeable = rows.length === 2 && accounts.size === 1 && rows[0].amountMinor === rows[1].amountMinor && rows.every((r) => !r.parentId);
  return <div role="region" aria-label="Selected entries" className="flex flex-wrap items-center gap-2 border-b border-border bg-accent/40 px-4 py-1.5 text-xs">
    <span role="status" className="font-medium tabular-nums">{count(rows.length, "entry", "entries")} selected, {formatAmount(inMinor + outMinor, 2)}</span>
    {more !== null && <Button size="xs" variant="link" disabled={moreBusy} onClick={onMore}>{moreBusy ? "Reading…" : more > most ? `Select the first ${most} of ${more.toLocaleString("en-US")}` : `Select all ${more.toLocaleString("en-US")} that match`}</Button>}
    <span className="mx-1 h-4 w-px bg-border" aria-hidden />
    <div className="w-40"><CategoryPicker size="sm" ariaLabel="Category for the selected entries" placeholder="Set a category…" categories={budget.categories} groups={budget.groups} hidden="exclude" value="" extra={[{ id: "none", name: "No category" }]} onChange={(id) => { if (id) onEdit({ categoryId: id === "none" ? null : id }); }} /></div>
    <div className="w-40"><PayeePicker size="sm" ariaLabel="Payee for the selected entries" placeholder="Set a payee…" payees={budget.payees} transfers="exclude" value="" onChange={(id) => { if (id) onEdit({ payeeId: id }); }} footer={(search) => <NewPayee search={search} budget={budget} onNew={(newPayee) => onEdit({ newPayee })} />} /></div>
    <Popover open={!!notes} onOpenChange={(o) => setNotes(o ? { mode: "tag", text: "" } : null)}><PopoverTrigger render={<Button size="sm" variant="outline" />}>Notes and tags</PopoverTrigger>
      <PopoverContent align="start" className="w-80 p-3">{notes && <form className="grid gap-2 text-xs" onSubmit={(e) => { e.preventDefault(); if (!notes.text.trim() && notes.mode !== "replace") return; onEdit(notePatch(notes.mode, notes.text)); setNotes(null); }}><PillGroup<NoteMode> options={MODES} value={notes.mode} onChange={(mode) => setNotes({ ...notes, mode })} /><Input autoFocus aria-label={notes.mode === "tag" || notes.mode === "untag" ? "Tags" : "Text"} placeholder={notes.mode === "tag" || notes.mode === "untag" ? "#holiday #shared" : ""} value={notes.text} onChange={(e) => setNotes({ ...notes, text: e.target.value })} />{notes.mode === "replace" && !notes.text.trim() && <p className="text-muted-foreground">Left empty, this removes the notes.</p>}<Button size="sm" type="submit" disabled={!notes.text.trim() && notes.mode !== "replace"}>Look at the result</Button></form>}</PopoverContent></Popover>
    <DropdownMenu><DropdownMenuTrigger render={<Button size="sm" variant="outline" />}>Cleared<ChevronDown aria-hidden /></DropdownMenuTrigger><DropdownMenuContent align="start"><DropdownMenuItem onClick={() => onEdit({ cleared: true })}>Mark as cleared</DropdownMenuItem><DropdownMenuItem onClick={() => onEdit({ cleared: false })}>Mark as not cleared</DropdownMenuItem></DropdownMenuContent></DropdownMenu>
    <Button size="sm" variant="outline" onClick={onRules}>Run rules</Button>
    {asking ? <div className="w-44"><AccountPicker autoFocus size="sm" ariaLabel="The other account" placeholder="The other account…" accounts={budget.accounts} exclude={[...accounts]} closed="exclude" value="" onOpenChange={(o) => { if (!o) setAsking(false); }} onChange={(id) => { if (id) onTransfer(id); }} /></div> : <Button size="sm" variant="outline" onClick={() => setAsking(true)}>Make transfers</Button>}
    {rows.length === 2 && <Button size="sm" variant="outline" disabled={!mergeable} title={mergeable ? undefined : "Two entries of one account with the same amount can be merged"} onClick={onMerge}>Merge</Button>}
    <Button size="sm" variant="outline" onClick={onExport}>Export</Button>
    <Button size="sm" variant="outline" className="text-destructive" onClick={onDelete}>Delete</Button>
    <Button size="icon-sm" variant="ghost" className="ml-auto" aria-label="Clear the selection" onClick={onClear}><X aria-hidden /></Button>
  </div>;
}
