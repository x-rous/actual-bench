"use client";
import { useState } from "react";
import { ArrowDown, ArrowUp, ChevronDown, Columns3, MoreHorizontal, Pin } from "lucide-react";
import { Checkbox } from "@/components/ui/checkbox";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { DropdownMenu, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { PillGroup, PILL_GROUP_CLASS, pillClass } from "@/components/ui/pill-group";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { COLUMNS, type ColumnKey, type Density, type SavedView, type ViewDefinition } from "@/lib/transactions/views";
import { cn } from "@/lib/utils";
import { COLUMN_LABEL, withColumn } from "../lib/rows";
import { BUILT_IN } from "../lib/startingViews";
import { Button, MenuContent, MenuItem } from "./controls";

type Saving = { mode: "new" | "rename"; name: string };
/** The views to choose from: those every budget starts with, and the ones that were saved. A changed view stays as it was saved until it is saved again. */
export function ViewBar({ views, current, changed, uncategorized, onOpen, onSave, onRemove, onReset, busy, error, noNew }: {
  views: SavedView[]; current: string; changed: boolean; uncategorized: number | undefined; onOpen: (id: string) => void; busy: boolean; error: string | null; /** Why what is shown cannot be saved as a view. */ noNew?: string;
  /** Without an id a new view is made. */ onSave: (view: { id: string | null; name: string; pinned: boolean }, keepDefinition?: boolean) => void; onRemove: (id: string) => void; onReset: () => void;
}) {
  const [saving, setSaving] = useState<Saving | null>(null), [removing, setRemoving] = useState(false), own = views.find((v) => v.id === current), sorted = [...views].sort((a, b) => Number(b.pinned) - Number(a.pinned) || a.name.localeCompare(b.name));
  // Pinned views have their own place, and so has the one that is open. The others share a list, so the search keeps its room.
  const near = sorted.filter((v) => v.pinned || v.id === current), others = sorted.filter((v) => !near.includes(v));
  const pill = (id: string, name: string, extra?: React.ReactNode) => <button key={id} type="button" aria-pressed={current === id} onClick={() => onOpen(id)} className={cn(pillClass(current === id), "inline-flex max-w-52 items-center gap-1")}><span className="truncate">{name}</span>{extra}{current === id && changed && <span className="text-muted-foreground"> (changed)</span>}</button>;
  return <div className="flex flex-wrap items-center gap-2 text-xs">
    <div role="group" aria-label="Views" className={cn(PILL_GROUP_CLASS, "flex-wrap")}>
      {BUILT_IN.map((v) => pill(v.id, v.name, v.id === "uncategorized" && uncategorized ? <span className="text-muted-foreground tabular-nums">{uncategorized.toLocaleString("en-US")}</span> : undefined))}
      {near.map((v) => pill(v.id, v.name, v.pinned ? <Pin className="size-3 text-muted-foreground" aria-label="Pinned" /> : undefined))}
    </div>
    {others.length > 0 && <DropdownMenu><DropdownMenuTrigger render={<Button size="xs" variant="ghost" />}>More views<ChevronDown aria-hidden /></DropdownMenuTrigger><MenuContent align="start">{others.map((v) => <MenuItem key={v.id} onClick={() => onOpen(v.id)}>{v.name}</MenuItem>)}</MenuContent></DropdownMenu>}
    {changed && own && <Button size="xs" variant="outline" disabled={busy} onClick={() => onSave(own)}>Save changes to this view</Button>}
    {changed && <Button size="xs" variant="ghost" onClick={onReset}>Reset</Button>}
    <Popover open={!!saving} onOpenChange={(o) => { if (!o) setSaving(null); }}>
      <PopoverTrigger render={<Button size="xs" variant="ghost" disabled={!!noNew} title={noNew} onClick={() => setSaving({ mode: "new", name: "" })} />}>Save as view</PopoverTrigger>
      <PopoverContent align="start" className="w-64 p-3"><form className="grid gap-2" onSubmit={(e) => { e.preventDefault(); if (!saving?.name.trim()) return; if (saving.mode === "rename" && own) onSave({ ...own, name: saving.name.trim() }, true); else onSave({ id: null, name: saving.name.trim(), pinned: false }); setSaving(null); }}><label className="grid gap-1 text-xs">Name<Input autoFocus maxLength={60} value={saving?.name ?? ""} onChange={(e) => setSaving((s) => (s ? { ...s, name: e.target.value } : s))} /></label><p className="text-[11px] text-muted-foreground">Keeps the filters, the order, the columns and the row height, for this budget.</p><Button size="sm" type="submit" disabled={!saving?.name.trim()}>{saving?.mode === "rename" ? "Rename" : "Save"}</Button></form></PopoverContent>
    </Popover>
    {own && <DropdownMenu><DropdownMenuTrigger render={<Button size="icon-xs" variant="ghost" aria-label={`More for the view ${own.name}`} />}><MoreHorizontal aria-hidden /></DropdownMenuTrigger><MenuContent align="start"><MenuItem onClick={() => setSaving({ mode: "rename", name: own.name })}>Rename</MenuItem><MenuItem onClick={() => onSave({ ...own, pinned: !own.pinned }, true)}>{own.pinned ? "Do not pin" : "Pin beside the search"}</MenuItem><MenuItem onClick={() => setRemoving(true)}>Delete</MenuItem></MenuContent></DropdownMenu>}
    {error && <span role="alert" className="text-destructive">{error}</span>}
    <ConfirmDialog open={removing} onOpenChange={setRemoving} state={{ title: `Delete the view "${own?.name ?? ""}"?`, message: "Only the view goes. The transactions stay as they are.", onConfirm: () => { if (own) onRemove(own.id); } }} />
  </div>;
}

/** Which columns are shown, in which order, and how high the rows are. */
export function ColumnsMenu({ definition, onChange }: { definition: ViewDefinition; onChange: (patch: Partial<ViewDefinition>) => void }) {
  const { columns, density } = definition, order = [...columns, ...COLUMNS.filter((c) => !columns.includes(c))];
  const move = (c: ColumnKey, by: number) => { const at = columns.indexOf(c), next = [...columns]; next.splice(at, 1); next.splice(at + by, 0, c); onChange({ columns: next }); };
  return <Popover><PopoverTrigger render={<Button size="icon-sm" variant="outline" aria-label="Columns" title="Columns and row height" />}><Columns3 aria-hidden /></PopoverTrigger>
    <PopoverContent align="end" className="w-60 p-3 text-xs"><ul className="grid gap-1">{order.map((c) => { const at = columns.indexOf(c); return <li key={c} className="flex items-center gap-1"><label className="flex flex-1 items-center gap-2"><Checkbox checked={at >= 0} disabled={at >= 0 && columns.length === 1} onCheckedChange={(on) => onChange({ columns: on ? withColumn(columns, c) : columns.filter((x) => x !== c) })} />{COLUMN_LABEL[c]}</label>
      <Button size="icon-xs" variant="ghost" aria-label={`Move ${COLUMN_LABEL[c]} to the left`} disabled={at < 1} onClick={() => move(c, -1)}><ArrowUp aria-hidden /></Button><Button size="icon-xs" variant="ghost" aria-label={`Move ${COLUMN_LABEL[c]} to the right`} disabled={at < 0 || at === columns.length - 1} onClick={() => move(c, 1)}><ArrowDown aria-hidden /></Button></li>; })}</ul>
      <div className="mt-3 flex items-center justify-between"><span>Rows</span><PillGroup<Density> value={density} onChange={(d) => onChange({ density: d })} options={[{ value: "compact", label: "Compact" }, { value: "comfortable", label: "Roomy" }]} /></div>
    </PopoverContent></Popover>;
}
