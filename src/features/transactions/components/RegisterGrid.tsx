"use client";
import { useEffect, useId, useMemo, useRef, type KeyboardEvent, type MouseEvent, type ReactNode } from "react";
import { observeElementRect, useVirtualizer, type Virtualizer } from "@tanstack/react-virtual";
import { ArrowDown, ArrowLeftRight, ArrowUp, CalendarClock, ChevronDown, ChevronRight, CircleAlert, LoaderCircle, Lock, PanelRight } from "lucide-react";
import { Checkbox } from "@/components/ui/checkbox";
import { ClearedHeader, ClearedStatus } from "@/components/ui/cleared-status";
import { formatAmount } from "@/features/assets-debt/lib/money";
import { useBudgetDateFormat } from "@/hooks/useBudgetDateFormat";
import { formatTypedDate } from "@/lib/dates/typedDate";
import type { LedgerRow, LedgerSort } from "@/lib/transactions/ledger";
import { payeeLabel, takesCategory, type Patch } from "@/lib/transactions/planEdit";
import type { ColumnKey, Density } from "@/lib/transactions/views";
import { cn } from "@/lib/utils";
import type { Budget } from "../hooks/useLedger";
import { COLUMN_LABEL, gridTemplate, ROW_HEIGHT, type GridRow } from "../lib/rows";
import type { Draft } from "../lib/drafts";
import { CellEditor, type Move } from "./CellEditor";

export type Cell = { id: string; column: ColumnKey };
type Props = {
  rows: GridRow[]; columns: ColumnKey[]; density: Density; budget: Budget; sort: LedgerSort; onSort: (sort: LedgerSort) => void;
  selected: ReadonlySet<string>; onSelect: (rows: LedgerRow[], on: boolean) => void; onSelectAll: (on: boolean) => void; allSelected: boolean;
  active: Cell | null; onActive: (cell: Cell) => void; editing: boolean; onEdit: (cell: Cell | null) => void; onCommit: (row: LedgerRow, column: ColumnKey, patch: Patch | null, move: Move) => void;
  drafts: ReadonlyMap<string, Draft>; onTurn: (entryId: string) => void; onDetails: (id: string) => void; onNearEnd: () => void; onKey: (event: KeyboardEvent, row: GridRow | null) => void;
  /** An entry that was just saved left the list, and the next one is where it was. */ onLeft: (id: string) => void; empty: ReactNode; stale: boolean;
};
const FALLBACK = { width: 1200, height: 600 };
/** Before the browser has laid the list out there is no height to go by. */
const observe = (instance: Virtualizer<HTMLDivElement, Element>, tell: (rect: { width: number; height: number }) => void) => observeElementRect(instance, (rect) => tell(rect.height ? rect : FALLBACK));

/** What a cell shows, with a change on its way already in it. */
function shown(row: LedgerRow, draft: Draft | undefined, budget: Budget): LedgerRow & { payeeText: string } {
  const p = draft?.patch ?? {}, payeeId = p.payeeId !== undefined ? p.payeeId : row.payeeId, categoryId = p.categoryId !== undefined ? p.categoryId : row.categoryId;
  return {
    ...row, payeeId, categoryId, date: p.date ?? row.date, amountMinor: p.amount ?? row.amountMinor, notes: p.notes !== undefined ? p.notes : row.notes, cleared: p.cleared ?? row.cleared,
    payeeText: p.newPayee ?? (payeeId ? (budget.names.payees.has(payeeId) ? payeeLabel(budget.names, payeeId) : row.payeeName ?? "Unknown payee") : "-"),
    categoryName: categoryId ? budget.names.categories.get(categoryId)?.name ?? row.categoryName : null,
  };
}

export function RegisterGrid(props: Props) {
  const { rows, columns, density, budget, sort, onSort, selected, onSelect, onSelectAll, allSelected, active, onActive, editing, onEdit, onCommit, drafts, onTurn, onDetails, onNearEnd, onKey, onLeft, empty, stale } = props;
  const scroll = useRef<HTMLDivElement>(null), base = useId(), format = useBudgetDateFormat(), height = ROW_HEIGHT[density], template = gridTemplate(columns), anchor = useRef<number | null>(null), wasAt = useRef(0);
  const at = useMemo(() => new Map(rows.map((r, i) => [r.row.id, i])), [rows]);
  const index = active ? at.get(active.id) ?? -1 : -1, column = active && columns.includes(active.column) ? active.column : columns[0];
  const virtualizer = useVirtualizer({ count: rows.length, getScrollElement: () => scroll.current, estimateSize: () => height, overscan: 14, initialRect: FALLBACK, observeElementRect: observe, scrollPaddingStart: 32 });
  useEffect(() => { virtualizer.measure(); }, [virtualizer, height]);
  const items = virtualizer.getVirtualItems(), last = items.at(-1)?.index ?? -1;
  useEffect(() => { if (rows.length && last >= rows.length - 40) onNearEnd(); }, [rows.length, last, onNearEnd]);
  // The one that was worked on left the list: work goes on at the place it had.
  useEffect(() => {
    if (index >= 0) { wasAt.current = index; return; }
    if (!active || !rows.length || stale) return;
    onLeft(active.id);
    onActive({ id: rows[Math.min(wasAt.current, rows.length - 1)].row.id, column: active.column });
  }, [index, active, rows, stale, onLeft, onActive]);
  // A cell editor that closes gives the keyboard back to the grid.
  const wasEditing = useRef(false);
  useEffect(() => { if (wasEditing.current && !editing && (!document.activeElement || document.activeElement === document.body || scroll.current?.contains(document.activeElement))) scroll.current?.focus({ preventScroll: true }); wasEditing.current = editing; }, [editing]);

  const go = (to: number, col: ColumnKey = column) => { if (!rows.length) return; const next = Math.max(0, Math.min(rows.length - 1, to)); onActive({ id: rows[next].row.id, column: col }); virtualizer.scrollToIndex(next, { align: "auto" }); };
  const select = (i: number, range: boolean) => {
    const from = range && anchor.current !== null ? anchor.current : i, picked = rows.slice(Math.min(from, i), Math.max(from, i) + 1).map((r) => r.row);
    onSelect(picked, range || !selected.has(rows[i].row.id)); anchor.current = i;
  };
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.target !== event.currentTarget || event.nativeEvent.isComposing) return;
    const now = index < 0 ? 0 : index, page = Math.max(1, Math.floor((scroll.current?.clientHeight ?? 600) / height) - 2), col = columns.indexOf(column), mod = event.ctrlKey || event.metaKey, current = rows[index] ?? null;
    const does: Record<string, () => void> = {
      ArrowDown: () => go(index < 0 ? 0 : now + 1), ArrowUp: () => go(now - 1), PageDown: () => go(now + page), PageUp: () => go(now - page),
      ArrowRight: () => go(now, columns[Math.min(columns.length - 1, col + 1)]), ArrowLeft: () => go(now, columns[Math.max(0, col - 1)]),
      Home: () => (mod ? go(0) : go(now, columns[0])), End: () => (mod ? go(rows.length - 1) : go(now, columns.at(-1))),
    };
    if (does[event.key] && !event.altKey) {
      event.preventDefault();
      if (event.shiftKey && (event.key === "ArrowDown" || event.key === "ArrowUp") && index >= 0) { anchor.current ??= index; const to = Math.max(0, Math.min(rows.length - 1, now + (event.key === "ArrowDown" ? 1 : -1))); onSelect(rows.slice(Math.min(anchor.current, to), Math.max(anchor.current, to) + 1).map((r) => r.row), true); }
      else if (event.key.startsWith("Arrow")) anchor.current = null;
      return does[event.key]();
    }
    if (current && event.key === " ") { event.preventDefault(); return select(index, event.shiftKey); }
    if (current && !event.shiftKey && !mod && (event.key === "Enter" || event.key === "F2")) { event.preventDefault(); return onEdit({ id: current.row.id, column }); }
    if (current?.row.isParent && ((event.key === "+" && !current.open) || (event.key === "-" && current.open))) { event.preventDefault(); return onTurn(current.entry.id); }
    onKey(event, current);
  };
  const cellId = (id: string, c: ColumnKey) => `${base}-${id}-${c}`;

  const cell = (g: GridRow, c: ColumnKey) => {
    const draft = drafts.get(g.row.id), r = shown(g.row, draft, budget), { row, entry, line } = g;
    if (editing && active?.id === row.id && column === c) return <CellEditor key={`${row.id}-${c}`} row={r} column={c} budget={budget} onCommit={(patch, move) => onCommit(row, c, patch, move)} onCancel={() => onEdit(null)} />;
    const words = (text: string | null, muted = false) => <span className={cn("truncate", (muted || !text || text === "-") && "text-muted-foreground")} title={text ?? undefined}>{text || "-"}</span>;
    switch (c) {
      case "date": return line ? <span className="pl-5 text-muted-foreground">Line</span> : <>
        {row.isParent && <button type="button" tabIndex={-1} aria-label={`${g.open ? "Hide" : "Show"} the ${entry.lines.length} lines of this split`} aria-expanded={g.open} onClick={(e) => { e.stopPropagation(); onTurn(entry.id); }} className="-ml-1 inline-flex size-5 shrink-0 items-center justify-center rounded hover:bg-muted">{g.open ? <ChevronDown className="size-3.5" aria-hidden /> : <ChevronRight className="size-3.5" aria-hidden />}</button>}
        <span className="truncate tabular-nums">{formatTypedDate(r.date, format)}</span></>;
      case "account": return line ? null : words(r.accountName);
      case "payee": return line && row.payeeId === entry.payeeId ? words(r.payeeText, true) : <>{row.transferId && <ArrowLeftRight className="size-3 shrink-0 text-muted-foreground" aria-hidden />}{words(r.payeeText)}{row.scheduleId && !line && <span title="From a schedule" className="shrink-0"><CalendarClock className="size-3 text-muted-foreground" aria-label="From a schedule" /></span>}</>;
      case "category": {
        if (row.isParent) return <span className="truncate text-muted-foreground">Split into {entry.lines.length}</span>;
        const none = r.categoryId ? null : takesCategory(budget.names, r);
        return r.categoryId ? words(r.categoryName ?? "Unknown category") : none ? <span className="truncate text-muted-foreground" title={none}>-</span> : <span className="truncate text-muted-foreground italic">Uncategorized</span>;
      }
      case "notes": return words(r.notes);
      case "amount": return <span className="ml-auto truncate tabular-nums">{formatAmount(r.amountMinor, 2)}</span>;
      case "cleared": return line ? null : row.reconciled
        ? <span title="Reconciled: the date, amount and state stay" className="mx-auto inline-flex"><Lock className="size-3.5 text-muted-foreground" aria-label="Reconciled" /></span>
        : <button type="button" tabIndex={-1} className="mx-auto inline-flex size-6 items-center justify-center rounded hover:bg-muted" aria-label={r.cleared ? "Mark as not cleared" : "Mark as cleared"} onClick={(e) => { e.stopPropagation(); onActive({ id: row.id, column: "cleared" }); onCommit(row, "cleared", { cleared: !r.cleared }, "stay"); }}><ClearedStatus cleared={r.cleared} /></button>;
    }
  };
  const header = (c: ColumnKey) => {
    if (c === "cleared") return <div key={c} role="columnheader" className="flex items-center justify-center px-1"><ClearedHeader /></div>;
    const on = sort.key === c, next = on && sort.direction === "desc" ? "asc" : on ? "desc" : c === "date" || c === "amount" ? "desc" : "asc", Icon = sort.direction === "asc" ? ArrowUp : ArrowDown;
    return <div key={c} role="columnheader" aria-sort={on ? (sort.direction === "asc" ? "ascending" : "descending") : "none"} className={cn("flex min-w-0 items-center px-2", c === "amount" && "justify-end")}>
      <button type="button" className={cn("inline-flex h-full items-center gap-1 rounded hover:text-foreground", on && "text-foreground")} onClick={() => onSort({ key: c, direction: next })}>{COLUMN_LABEL[c]}{on && <Icon className="size-3" aria-hidden />}</button>
    </div>;
  };
  /** What was typed cannot be read yet, and going elsewhere would lose it. */
  const held = () => {
    const wrong = editing && scroll.current?.querySelector<HTMLInputElement>("input[aria-invalid=true]");
    if (wrong) wrong.focus();
    return !!wrong;
  };
  const press = (event: MouseEvent, g: GridRow, i: number, c: ColumnKey) => {
    if (editing && active?.id === g.row.id && column === c) return;
    if (held()) { event.preventDefault(); return; }
    if (event.shiftKey) { event.preventDefault(); select(i, true); } else anchor.current = i;
    onActive({ id: g.row.id, column: c }); scroll.current?.focus({ preventScroll: true });
  };
  return (
    <div ref={scroll} role="grid" aria-label="Transactions" aria-rowcount={rows.length + 1} aria-colcount={columns.length + 2} aria-multiselectable aria-busy={stale || undefined} tabIndex={0} aria-activedescendant={index >= 0 ? cellId(rows[index].row.id, column) : undefined}
      onKeyDown={onKeyDown} className="group/grid min-h-0 flex-1 overflow-auto text-xs outline-none">
      <div style={{ minWidth: template.minWidth }}>
        <div role="row" aria-rowindex={1} style={template} className="sticky top-0 z-10 grid h-8 border-b border-border bg-background font-medium text-muted-foreground">
          <div role="columnheader" className="flex items-center justify-center"><Checkbox aria-label="Select all entries that are loaded" checked={allSelected} indeterminate={selected.size > 0 && !allSelected} onCheckedChange={onSelectAll} disabled={!rows.length} /></div>
          {columns.map(header)}
          <div role="columnheader"><span className="sr-only">Details</span></div>
        </div>
        {!rows.length ? empty : <div role="rowgroup" className={cn("relative", stale && "opacity-60")} style={{ height: virtualizer.getTotalSize() }}>
          {items.map((item) => {
            const g = rows[item.index], { row, line } = g, on = selected.has(row.id), isActive = index === item.index, draft = drafts.get(row.id);
            return (
              <div key={row.id} role="row" aria-rowindex={item.index + 2} aria-selected={on} data-row={row.id} style={{ ...template, height, transform: `translateY(${item.start}px)` }}
                className={cn("group absolute inset-x-0 top-0 grid border-b border-border/50 hover:bg-muted/40", line && "bg-muted/20", g.entry.isParent && line && !row.matched && "text-muted-foreground", isActive && "bg-muted/60", on && "bg-accent/60 hover:bg-accent/60", draft?.state === "failed" && "bg-destructive/10")}>
                <div role="gridcell" className={cn("flex items-center justify-center", line && "pl-3")}><Checkbox tabIndex={-1} aria-label={`Select ${row.payeeName ?? "no payee"}, ${row.date}${line ? ", line of a split" : ""}`} checked={on} onClick={(e) => { if (e.shiftKey) { e.preventDefault(); select(item.index, true); } }} onCheckedChange={() => select(item.index, false)} /></div>
                {columns.map((c) => {
                  const here = isActive && column === c, edit = here && editing;
                  return <div key={c} id={cellId(row.id, c)} role="gridcell" data-column={c} onClick={(e) => press(e, g, item.index, c)} onDoubleClick={() => { if (c !== "cleared" && !held()) onEdit({ id: row.id, column: c }); }}
                    className={cn("flex min-w-0 cursor-default items-center gap-1 px-2 select-none", edit && "px-0.5", here && "ring-1 ring-foreground/30 ring-inset group-focus/grid:ring-2 group-focus/grid:ring-ring")}>{cell(g, c)}</div>;
                })}
                <div role="gridcell" className="flex items-center justify-center">
                  {draft?.state === "saving" ? <LoaderCircle className="size-3.5 animate-spin text-muted-foreground motion-reduce:animate-none" aria-label="Saving" />
                    : draft ? <span title={draft.reason}><CircleAlert className="size-3.5 text-destructive" aria-label={`Not saved: ${draft.reason}`} /></span>
                      : <button type="button" tabIndex={-1} aria-label={`Details of ${row.payeeName ?? "no payee"}, ${row.date}`} title="Details" onClick={() => { if (held()) return; onActive({ id: row.id, column }); onDetails(row.id); }} className="inline-flex size-6 items-center justify-center rounded text-muted-foreground/60 hover:bg-muted hover:text-foreground"><PanelRight className="size-3.5" aria-hidden /></button>}
                </div>
              </div>
            );
          })}
        </div>}
      </div>
    </div>
  );
}
