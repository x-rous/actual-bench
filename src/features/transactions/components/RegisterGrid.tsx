"use client";
import { memo, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent, type MouseEvent, type ReactNode } from "react";
import { observeElementRect, useVirtualizer, type Virtualizer } from "@tanstack/react-virtual";
import { ArrowDown, ArrowLeftRight, ArrowUp, CalendarClock, ChevronDown, ChevronRight, CircleAlert, LoaderCircle, PanelRight } from "lucide-react";
import { Checkbox } from "@/components/ui/checkbox";
import { ClearedHeader, ClearedStatus } from "@/components/ui/cleared-status";
import { formatAmount } from "@/features/assets-debt/lib/money";
import { useBudgetDateFormat } from "@/hooks/useBudgetDateFormat";
import { formatTypedDate } from "@/lib/dates/typedDate";
import type { LedgerEntry, LedgerRow, LedgerSort } from "@/lib/transactions/ledger";
import { payeeLabel, takesCategory, type Patch } from "@/lib/transactions/planEdit";
import type { ColumnKey, Density } from "@/lib/transactions/views";
import { cn } from "@/lib/utils";
import { splitText, transferLabel, type Budget } from "../hooks/useLedger";
import { COLUMN_LABEL, gridTemplate, payeeHint, ROW_HEIGHT, type GridRow } from "../lib/rows";
import type { Draft } from "../lib/drafts";
import { CellEditor, type Move } from "./CellEditor";
import { hasPieces, NoteText } from "./Notes";

export type Cell = { id: string; column: ColumnKey };
type Props = {
  rows: GridRow[]; columns: ColumnKey[]; density: Density; budget: Budget; sort: LedgerSort; onSort: (sort: LedgerSort) => void;
  selected: ReadonlySet<string>; onSelect: (rows: LedgerRow[], on: boolean) => void; onSelectAll: (on: boolean) => void; allSelected: boolean;
  active: Cell | null; onActive: (cell: Cell) => void; editing: boolean; onEdit: (cell: Cell | null, /** A first click: what cannot be edited says nothing. */ quietly?: boolean) => void; onCommit: (row: LedgerRow, column: ColumnKey, patch: Patch | null, move: Move) => void;
  drafts: ReadonlyMap<string, Draft>; onTurn: (entryId: string) => void; onDetails: (id: string) => void; onNearEnd: () => void; onKey: (event: KeyboardEvent, row: GridRow | null) => void;
  empty: ReactNode; stale: boolean; /** Rows for new entries, under the header. */ adding?: ReactNode;
};
/** So many rows before the end the next ones are fetched, so that a quick scroll does not run into it. */
const AHEAD = 150;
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

const Words = ({ text, muted = false, hint }: { text: string | null; muted?: boolean; hint?: string }) => <span className={cn("truncate", (muted || !text || text === "-") && "text-muted-foreground")} title={hint ?? text ?? undefined}>{text || "-"}</span>;
const cellId = (base: string, id: string, c: ColumnKey) => `${base}-${id}-${c}`;
/** What a row can ask for. It stays the same object, so that nothing is drawn again because of it. */
type Act = {
  press: (event: MouseEvent, row: LedgerRow, index: number, c: ColumnKey) => void; edit: (id: string, c: ColumnKey) => void; select: (index: number, range: boolean) => void; turn: (entryId: string) => void; details: (id: string) => void;
  clear: (row: LedgerRow, cleared: boolean) => void; untag: (row: LedgerRow, notes: string | null) => void; commit: (row: LedgerRow, c: ColumnKey, patch: Patch | null, move: Move) => void; cancel: () => void;
};
type LineProps = {
  row: LedgerRow; entry: LedgerEntry; line: boolean; open: boolean; index: number; height: number; template: CSSProperties; columns: ColumnKey[]; budget: Budget; format: ReturnType<typeof useBudgetDateFormat>; base: string;
  on: boolean; /** The active cell, when it is in this row. */ here: ColumnKey | null; editing: boolean; draft: Draft | undefined; act: Act;
};
/** The first click opened a list, so the second one of a double click does not close it again. */
const onlyOnce = (event: MouseEvent) => { if (event.detail > 1 && event.target instanceof Element && event.target.closest("[aria-haspopup=listbox]")) { event.preventDefault(); event.stopPropagation(); } };
/** One row. It is drawn again only when something of its own changed: moving, scrolling and saving leave all the others alone. */
const GridLine = memo(function GridLine({ row, entry, line, open, index, height, template, columns, budget, format, base, on, here, editing, draft, act }: LineProps) {
  const r = shown(row, draft, budget), words = (text: string | null, muted = false, hint?: string) => <Words text={text} muted={muted} hint={hint} />;
  const cell = (c: ColumnKey) => {
    if (editing && here === c) return <CellEditor row={r} column={c} budget={budget} onCommit={(patch, move) => act.commit(row, c, patch, move)} onCancel={act.cancel} />;
    switch (c) {
      case "date": return line ? <span className="text-muted-foreground">Line</span> : <span className="truncate tabular-nums">{formatTypedDate(r.date, format)}</span>;
      case "account": return line ? null : words(r.accountName);
      case "payee": return line && row.payeeId === entry.payeeId ? words(r.payeeText, true, payeeHint(r.payeeText, row)) : <>{row.transferId && <ArrowLeftRight className="size-3 shrink-0 text-muted-foreground" aria-hidden />}{words(r.payeeText, false, payeeHint(r.payeeText, row))}{row.scheduleId && !line && <span title="From a schedule" className="shrink-0"><CalendarClock className="size-3 text-muted-foreground" aria-label="From a schedule" /></span>}</>;
      case "category": {
        if (row.isParent) { const text = splitText(budget, entry); return <span className="truncate text-muted-foreground" title={text}>{text}</span>; }
        const none = r.categoryId ? null : takesCategory(budget.names, r), kind = none && transferLabel(budget, r);
        return r.categoryId ? words(r.categoryName ?? "Unknown category") : none ? <span className="truncate text-muted-foreground" title={none}>{kind ?? "-"}</span> : <span className="truncate text-muted-foreground italic">Uncategorized</span>;
      }
      case "group": return words((r.categoryId && budget.groupNames.get(budget.names.categories.get(r.categoryId)?.groupId ?? "")) || null, true);
      case "notes": return hasPieces(r.notes) ? <NoteText notes={r.notes} colors={budget.tagColors} onRemove={(notes) => act.untag(row, notes)} /> : words(r.notes);
      case "amount": return <span className="ml-auto truncate tabular-nums">{formatAmount(r.amountMinor, 2)}</span>;
      case "cleared": return line ? null : row.reconciled
        ? <ClearedStatus cleared reconciled title="Reconciled: the date, amount and state stay" className="mx-auto" />
        : <button type="button" tabIndex={-1} className="mx-auto inline-flex size-6 items-center justify-center rounded hover:bg-muted" aria-label={r.cleared ? "Mark as not cleared" : "Mark as cleared"} onClick={(e) => { e.stopPropagation(); act.clear(row, !r.cleared); }}><ClearedStatus cleared={r.cleared} /></button>;
    }
  };
  return (
    <div role="row" aria-rowindex={index + 2} aria-selected={on} data-row={row.id} style={{ ...template, height, transform: `translateY(${index * height}px)`, contain: here && editing ? undefined : "strict" }}
      className={cn("group absolute inset-x-0 top-0 grid border-b border-border/50 hover:bg-muted/40", here && editing && "z-[5]", line && "bg-muted/20", entry.isParent && line && !row.matched && "text-muted-foreground", here && "bg-muted/60", on && "bg-accent/60 hover:bg-accent/60", draft?.state === "failed" && "bg-destructive/10")}>
      <div role="gridcell" className="flex items-stretch"><span className="flex w-9 items-center justify-center"><Checkbox tabIndex={-1} className="opacity-40 group-hover:opacity-100 checked:opacity-100" aria-label={`Select ${row.payeeName ?? "no payee"}, ${row.date}${line ? ", line of a split" : ""}`} checked={on} onClick={(e) => { if (e.shiftKey) { e.preventDefault(); act.select(index, true); } }} onCheckedChange={() => act.select(index, false)} /></span>
        <span className="flex w-5 items-center justify-center">{row.isParent && <button type="button" tabIndex={-1} aria-label={`${open ? "Hide" : "Show"} the ${entry.lines.length} lines of this split`} aria-expanded={open} onClick={(e) => { e.stopPropagation(); act.turn(entry.id); }} className="inline-flex size-5 items-center justify-center rounded hover:bg-muted">{open ? <ChevronDown className="size-3.5" aria-hidden /> : <ChevronRight className="size-3.5" aria-hidden />}</button>}{line && <span className="h-full w-px bg-border" aria-hidden />}</span></div>
      {columns.map((c) => (
        <div key={c} id={cellId(base, row.id, c)} role="gridcell" data-column={c} onMouseDownCapture={onlyOnce} onClickCapture={onlyOnce} onClick={(e) => act.press(e, row, index, c)} onDoubleClick={() => act.edit(row.id, c)}
          className={cn("flex min-w-0 cursor-default items-center gap-1 px-2 select-none", here === c && editing && "px-0.5", here === c && !editing && "ring-ring ring-inset group-data-keys/grid:group-focus/grid:ring-1")}>{cell(c)}</div>
      ))}
      <div role="gridcell" className="flex items-center justify-center">
        {draft?.state === "saving" ? <LoaderCircle className="size-3.5 animate-spin text-muted-foreground motion-reduce:animate-none" aria-label="Saving" />
          : draft ? <span title={draft.reason}><CircleAlert className="size-3.5 text-destructive" aria-label={`Not saved: ${draft.reason}`} /></span>
            : <button type="button" tabIndex={-1} aria-label={`Details of ${row.payeeName ?? "no payee"}, ${row.date}`} title="Details" onClick={() => act.details(row.id)} className="inline-flex size-6 items-center justify-center rounded text-muted-foreground/60 hover:bg-muted hover:text-foreground"><PanelRight className="size-3.5" aria-hidden /></button>}
      </div>
    </div>
  );
});

export function RegisterGrid(props: Props) {
  const { rows, columns, density, budget, sort, onSort, selected, onSelect, onSelectAll, allSelected, active, onActive, editing, onEdit, onCommit, drafts, onTurn, onDetails, onNearEnd, onKey, empty, stale, adding } = props;
  const scroll = useRef<HTMLDivElement>(null), base = useId(), format = useBudgetDateFormat(), height = ROW_HEIGHT[density], template = useMemo(() => gridTemplate(columns), [columns]), anchor = useRef<number | null>(null), wasAt = useRef(0);
  const at = useMemo(() => new Map(rows.map((r, i) => [r.row.id, i])), [rows]);
  const index = active ? at.get(active.id) ?? -1 : -1, column = active && columns.includes(active.column) ? active.column : columns[0];
  const virtualizer = useVirtualizer({ count: rows.length, getScrollElement: () => scroll.current, estimateSize: () => height, overscan: 10, getItemKey: useCallback((i: number) => rows[i].row.id, [rows]), initialRect: FALLBACK, observeElementRect: observe, scrollPaddingEnd: adding ? 200 : 48 });
  useEffect(() => { virtualizer.measure(); }, [virtualizer, height]);
  const items = virtualizer.getVirtualItems(), last = items.at(-1)?.index ?? -1;
  useEffect(() => { if (rows.length && last >= rows.length - AHEAD) onNearEnd(); }, [rows.length, last, onNearEnd]);
  // Coming back to the page, the list is at the entry one was at.
  const back = useRef(true);
  useEffect(() => { if (!rows.length) return; if (back.current && index > 0) virtualizer.scrollToIndex(index, { align: "center" }); back.current = false; }, [rows.length, index, virtualizer]);
  // The one that was worked on left the list: work goes on at the place it had.
  useEffect(() => {
    if (index >= 0) { wasAt.current = index; return; }
    if (!active || !rows.length || stale) return;
    onActive({ id: rows[Math.min(wasAt.current, rows.length - 1)].row.id, column: active.column });
  }, [index, active, rows, stale, onActive]);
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
      event.preventDefault(); event.currentTarget.dataset.keys = "";
      if (event.shiftKey && (event.key === "ArrowDown" || event.key === "ArrowUp") && index >= 0) { anchor.current ??= index; const to = Math.max(0, Math.min(rows.length - 1, now + (event.key === "ArrowDown" ? 1 : -1))); onSelect(rows.slice(Math.min(anchor.current, to), Math.max(anchor.current, to) + 1).map((r) => r.row), true); }
      else if (event.key.startsWith("Arrow")) anchor.current = null;
      return does[event.key]();
    }
    if (current && event.key === " ") { event.preventDefault(); return select(index, event.shiftKey); }
    if (current && !event.shiftKey && !mod && (event.key === "Enter" || event.key === "F2")) { event.preventDefault(); return onEdit({ id: current.row.id, column }); }
    if (current?.row.isParent && ((event.key === "+" && !current.open) || (event.key === "-" && current.open))) { event.preventDefault(); return onTurn(current.entry.id); }
    onKey(event, current);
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
  /** A press that only closes a filter opens no cell. */
  const closing = useRef(false);
  const now = useRef<Act>(null!), latest: Act = {
    press: (event, row, i, c) => {
      const same = active?.id === row.id && column === c;
      if (editing && same) return;
      if (held()) { event.preventDefault(); return; }
      if (event.shiftKey) { event.preventDefault(); select(i, true); } else anchor.current = i;
      const quietly = !same || scroll.current !== document.activeElement;
      onActive({ id: row.id, column: c }); scroll.current?.focus({ preventScroll: true });
      // One click opens a cell. On one that is locked the second says why.
      if (!event.shiftKey && c !== "cleared" && !closing.current) onEdit({ id: row.id, column: c }, quietly);
    },
    edit: (id, c) => { if (c !== "cleared" && !(editing && active?.id === id && column === c) && !held()) onEdit({ id, column: c }); },
    select, turn: onTurn, details: (id) => { if (held()) return; onActive({ id, column }); onDetails(id); },
    untag: (row, notes) => { if (!held()) onCommit(row, "notes", { notes }, "stay"); },
    clear: (row, cleared) => { if (held()) return; onActive({ id: row.id, column: "cleared" }); onCommit(row, "cleared", { cleared }, "stay"); }, commit: onCommit, cancel: () => onEdit(null),
  };
  useLayoutEffect(() => { now.current = latest; });
  const [act] = useState<Act>(() => ({
    press: (...a) => now.current.press(...a), edit: (...a) => now.current.edit(...a), select: (...a) => now.current.select(...a), turn: (...a) => now.current.turn(...a), details: (...a) => now.current.details(...a),
    clear: (...a) => now.current.clear(...a), untag: (...a) => now.current.untag(...a), commit: (...a) => now.current.commit(...a), cancel: () => now.current.cancel(),
  }));
  return (
    <div ref={scroll} role="grid" aria-label="Transactions" aria-rowcount={rows.length + 1} aria-colcount={columns.length + 2} aria-multiselectable aria-busy={stale || undefined} tabIndex={0} aria-activedescendant={index >= 0 ? cellId(base, rows[index].row.id, column) : undefined}
      onFocus={(e) => { if (e.target === e.currentTarget && e.relatedTarget && !e.currentTarget.contains(e.relatedTarget) && e.currentTarget.matches(":focus-visible")) e.currentTarget.dataset.keys = ""; }} onPointerDownCapture={(e) => { /* The frame around the cell is for the keyboard: a click opens the cell. */ delete e.currentTarget.dataset.keys; closing.current = !editing && !!document.querySelector("[data-slot=popover-content][data-open]"); }} onKeyDown={onKeyDown} className="group/grid min-h-0 flex-1 overflow-auto text-xs outline-none">
      <div style={{ minWidth: template.minWidth }}>
        <div className="sticky top-0 z-10 bg-background">
        <div role="row" aria-rowindex={1} style={template} className="grid h-8 border-b border-border font-medium text-muted-foreground">
          <div role="columnheader" className="flex w-9 items-center justify-center"><Checkbox aria-label="Select all entries that are loaded" checked={allSelected} indeterminate={selected.size > 0 && !allSelected} onCheckedChange={onSelectAll} disabled={!rows.length} /></div>
          {columns.map(header)}
          <div role="columnheader"><span className="sr-only">Details</span></div>
        </div>
        {adding}
        </div>
        {!rows.length ? empty : <div role="rowgroup" className={cn("relative", stale && "opacity-60")} style={{ height: rows.length * height }}>
          {items.map(({ index: i }) => {
            const g = rows[i], { row } = g, isActive = index === i;
            return <GridLine key={row.id} row={row} entry={g.entry} line={g.line} open={g.open} index={i} height={height} template={template} columns={columns} budget={budget} format={format} base={base} on={selected.has(row.id)} here={isActive ? column : null} editing={isActive && editing} draft={drafts.get(row.id)} act={act} />;
          })}
        </div>}
      </div>
    </div>
  );
}
