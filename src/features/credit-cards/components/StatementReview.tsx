"use client";

import { useDeferredValue, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ArrowLeft, CircleCheck, Info, Landmark, LockKeyhole, TriangleAlert } from "lucide-react";
import { ClearedHeader, ClearedStatus } from "@/components/ui/cleared-status";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { PillGroup } from "@/components/ui/pill-group";
import { SearchInput } from "@/components/ui/search-input";
import { Select } from "@/components/ui/select";
import { cn } from "@/lib/utils";
import { activityCategoryLabel, type ActivityRow, type ActivitySnapshot } from "../lib/activity";
import type { Statement, TransactionType, TypeCorrection, Workspace } from "../lib/models";
import { formatCardDate, formatStatementPeriod } from "../lib/displayDates";
import { planEligibleKinds, typeLabel } from "../lib/classifications";
import { statementBreakdown } from "../lib/derive/breakdown";
import { planForTransaction } from "../lib/derive/indexes";
import { bankMatchFor } from "../lib/derive/status";
import { transactionType, type TypeResolution } from "../lib/derive/types";
import { creditCardStore, type ReviewAnswer, type TypeChange } from "../lib/store/store";
import { draftDecisions, statementReview, sumMinor, type Membership, type StatementMove } from "../lib/statements";
import { useDiscardChanges } from "../hooks/useDiscardChanges";
import { useHandlers } from "../hooks/useHandlers";
import { TypeChip } from "./TypeChip";
import { amountClass, PlanMark, planOf, type PlanLink } from "./planLink";
import { TypeMenu } from "./TypeMenu";
import type { CardEntry } from "./cardEntry";
import { DataTable, Notes, Text, type Column } from "./primitives/DataTable";
import { RowMenu } from "./primitives/RowMenu";
import { Stepper, stepKeys } from "./primitives/Stepper";
import { MISSING, money, plural, shortDate } from "./primitives/format";

type Props = {
  budget: string;
  statement: Statement;
  entry: CardEntry;
  workspace: Workspace;
  snapshot: ActivitySnapshot;
  available: boolean;
  /** Actual is being read again: figures stay, the strip says so (UI-2). */
  refreshing?: boolean;
  onClose: () => void;
  /** Open the saved statements before and after this one; missing at either end. */
  older?: () => void;
  newer?: () => void;
  /** Whether this statement is still the one under review, asked after a save. */
  isShown?: () => boolean;
  /** Opens the bank figures editor for this statement (after discarding unsaved answers). */
  onEditFigures?: () => void;
  onMakePlan?: (rowId: string) => void;
  onOpenPlan?: (planId: string) => void;
  /** Workspace tools (read status, Refresh, Help) shown at the end of the title row. */
  tools?: ReactNode;
};

type Decision = ReviewAnswer["decision"];
type Filter = "review" | "included" | "excluded" | "all";
const ANSWERS: { value: Decision; label: string; text: string }[] = [
  { value: "included", label: "Yes", text: "On this statement" },
  { value: "excluded", label: "No", text: "Not on this statement" },
  { value: "review", label: "?", text: "Unsure" },
];

type Item = {
  row: ActivityRow;
  membership: Membership;
  shown: Decision;
  locked: boolean;
  type: TypeResolution;
  link: PlanLink;
  note: string;
  /** Its type was changed and not saved yet. */
  staged: boolean;
  editing: boolean;
  canPlan: boolean;
};
const itemsByRow = new WeakMap<ActivityRow, Item>();
const sameValues = (a: object, b: object) => Object.entries(b).every(([key, value]) => Object.is((a as Record<string, unknown>)[key], value));
/** The item as it was when nothing in it changed, so an answer draws one row again and not all of them. */
function keptItem(item: Item): Item {
  const old = itemsByRow.get(item.row);
  const next = old ? { ...item, ...(sameValues(old.membership, item.membership) && { membership: old.membership }), ...(sameValues(old.type, item.type) && { type: old.type }), ...(sameValues(old.link, item.link) && { link: old.link }) } : item;
  if (old && sameValues(old, next)) return old;
  itemsByRow.set(item.row, next);
  return next;
}
const rowName = (row: ActivityRow) => `${row.label} · ${formatCardDate(row.date)} · ${money(row.amountMinor)}`;

/** Staged type changes as they would be saved, so the strip and badge reflect them before Save. */
function stagedTypes(workspace: Workspace, cardId: string, snapshot: ActivitySnapshot, types: Record<string, TypeChange>): Workspace {
  const changes = Object.values(types);
  if (!changes.length) return workspace;
  const ids = new Set(changes.map((change) => change.transactionId));
  const corrections = changes.flatMap((change): TypeCorrection[] => {
    const row = snapshot.rows.find((item) => item.id === change.transactionId);
    if (!row || !change.kind) return [];
    return [{ cardId, transactionId: row.id, kind: change.kind, identityHash: row.identity, sourceHash: row.fingerprint, note: change.note ?? null }];
  });
  const kept = workspace.typeCorrections.filter((item) => item.cardId !== cardId || !ids.has(item.transactionId));
  return { ...workspace, typeCorrections: [...kept, ...corrections] };
}

/**
 * Statement review (§9.11, UI-10): the reconciliation strip, a To decide view, a Yes / No / ?
 * answer per transaction (Y, N and ? keys) and one Save for decisions and types (D29). A
 * statement whose transactions add up to its balance is saved as Matches bank (D26).
 */
export function StatementReview(props: Props) {
  const { budget, statement, entry, workspace, snapshot, available, refreshing = false, isShown = () => true, onClose, older, newer, onEditFigures, onMakePlan, onOpenPlan, tools } = props;
  const card = entry.card;
  const heading = useRef<HTMLHeadingElement>(null);
  const [initialRevision] = useState(statement.revision);
  const [drafts, setDrafts] = useState<Record<string, ReviewAnswer>>({});
  const [types, setTypes] = useState<Record<string, TypeChange>>({});
  const [moves, setMoves] = useState<StatementMove[]>([]);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  // Opens on every transaction, in date order like the bank statement; the Difference box links to the undecided ones.
  const [filter, setFilter] = useState<Filter>("all");
  const [search, setSearch] = useState("");
  const [typeFilter, setTypeFilter] = useState("");
  const [menu, setMenu] = useState<{ row: ActivityRow; anchor: Element } | null>(null);
  const [editingNote, setEditingNote] = useState<string | null>(null);
  const [moving, setMoving] = useState<string[]>([]);
  const [moveTarget, setMoveTarget] = useState("");
  useEffect(() => { heading.current?.focus(); }, []);

  const saved = statementReview(statement, workspace, snapshot);
  const typed = stagedTypes(workspace, card.id, snapshot, types);
  const answers = (): ReviewAnswer[] => saved.rows.map((row, index) => {
    const membership = saved.memberships[index];
    return drafts[row.id] ?? {
      transactionId: row.id,
      decision: membership.origin === "suggested" ? "review" : membership.decision,
      bankPostingDate: membership.bankPostingDate,
      note: membership.note,
    };
  }).filter((answer) => answer.decision !== "review" || drafts[answer.transactionId]);
  const decisions = draftDecisions(statement, typed, snapshot, answers().flatMap((answer) => (answer.decision === "review" ? [] : [{
    statementId: statement.id, cardId: card.id, transactionId: answer.transactionId, decision: answer.decision, origin: "user" as const,
    bankPostingDate: answer.bankPostingDate, sourceHash: snapshot.rows.find((row) => row.id === answer.transactionId)?.fingerprint ?? "", note: answer.note,
  }])), moves);
  const draft = { ...typed, decisions };
  const review = statementReview(statement, draft, snapshot);
  const match = bankMatchFor(statement, review);
  const breakdown = statementBreakdown(card, statement, draft, snapshot);
  const unsaved = Object.keys(drafts).length + Object.keys(types).length + moves.length;
  const { requestClose, confirmThen, discardDialog } = useDiscardChanges(unsaved > 0, onClose);
  // Not while saving: what follows the save would leave the statement opened meanwhile, with its answers.
  const step = (to: (() => void) | undefined) => (to && !saving ? () => confirmThen(to) : undefined);
  const steps = { older: step(older), newer: step(newer) };
  // An explicit Unsure overrides the suggestion on screen; it is saved as no answer.
  const items = review.rows.map((row, index) => {
    const membership = review.memberships[index], type = transactionType(row, card, typed, snapshot);
    return keptItem({
      row, membership, type, shown: drafts[row.id]?.decision ?? membership.decision, locked: Boolean(membership.ownerId), link: planOf(row, card, typed, snapshot),
      note: drafts[row.id]?.note ?? membership.note ?? "", staged: Boolean(types[row.id]), editing: editingNote === row.id,
      canPlan: Boolean(onMakePlan) && row.amountMinor < 0 && planEligibleKinds.includes(type.kind) && !planForTransaction(workspace, row.id),
    });
  });
  const targets = workspace.statements
    .filter((item) => item.cardId === card.id && item.id !== statement.id && !item.estimate)
    .sort((a, b) => a.closingDate.localeCompare(b.closingDate));

  function answer(transactionId: string, decision: Decision) {
    const item = items.find((entry) => entry.row.id === transactionId);
    if (!item || item.locked) return;
    setMoves((current) => current.filter((move) => move.transactionId !== transactionId));
    setDrafts((current) => ({
      ...current,
      [transactionId]: {
        ...(current[transactionId] ?? { transactionId, bankPostingDate: item.membership.bankPostingDate, note: item.membership.note }),
        decision,
      },
    }));
  }
  function note(transactionId: string, text: string) {
    const item = items.find((entry) => entry.row.id === transactionId)!;
    // Undecided answers are never saved, so a note needs Yes or No first; on a suggested row it confirms the suggestion.
    if ((drafts[transactionId]?.decision ?? item.membership.decision) === "review") {
      setError("Answer Yes or No before adding a note");
      return;
    }
    setError("");
    setDrafts((current) => ({
      ...current,
      [transactionId]: {
        ...(current[transactionId] ?? { transactionId, decision: item.membership.decision, bankPostingDate: item.membership.bankPostingDate }),
        note: text || null,
      },
    }));
  }
  async function save(then: () => void) {
    setSaving(true);
    try {
      if (!available) throw new Error("Refresh Actual before saving");
      // Unchanged suggestions stay suggestions; only answered rows are saved.
      const toSave = review.rows.flatMap((row, index): ReviewAnswer[] => {
        const membership = review.memberships[index];
        if (membership.ownerId || moves.some((move) => move.transactionId === row.id)) return [];
        const value = drafts[row.id];
        if (value) return [value];
        if (membership.origin === "suggested") return [];
        return [{ transactionId: row.id, decision: membership.decision, bankPostingDate: membership.bankPostingDate, note: membership.note }];
      });
      await creditCardStore.getState().saveReview(budget, statement.id, initialRevision, snapshot, toSave, moves, Object.values(types));
      // Saving raises the revision, which opens this review anew: only the address tells whether the user went elsewhere.
      if (isShown()) then();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Couldn't save the review");
    } finally {
      setSaving(false);
    }
  }
  function stageMove() {
    const target = targets.find((item) => item.id === moveTarget);
    if (!target) return;
    setMoves((current) => [
      ...current.filter((move) => !moving.includes(move.transactionId)),
      ...moving.map((transactionId) => ({ transactionId, targetStatementId: target.id, expectedTargetRevision: target.revision })),
    ]);
    setMoving([]);
    setMoveTarget("");
  }

  const needle = useDeferredValue(search).trim().toLowerCase();
  const counts = {
    review: items.filter((item) => item.shown === "review").length,
    included: items.filter((item) => item.shown === "included").length,
    excluded: items.filter((item) => item.shown === "excluded").length,
    all: items.length,
  };
  const typeOf = ({ row, type }: Item) => typeLabel(type.kind, row.amountMinor);
  const kinds = [...new Set(items.map(typeOf))].sort();
  const visible = items.filter((item) => { const { row, membership, shown } = item; return (filter === "all" || shown === filter)
    && (!typeFilter || typeOf(item) === typeFilter)
    && (!needle || [row.label, row.notes ?? "", formatCardDate(row.date), money(row.amountMinor), membership.reason].join(" ").toLowerCase().includes(needle)); })
    .sort((a, b) => a.row.date.localeCompare(b.row.date) || a.row.id.localeCompare(b.row.id));
  const selectedItems = items.filter(({ row, locked }) => selected.has(row.id) && !locked);
  // Select all covers the rows shown by the current search and filters, never locked ones.
  const selectable = visible.filter(({ locked }) => !locked).map(({ row }) => row.id);
  const allShownSelected = selectable.length > 0 && selectable.every((id) => selected.has(id));
  const someShownSelected = selectable.some((id) => selected.has(id));

  const act = useHandlers({
    answer, setMenu, setEditingNote, note,
    move: (rowId: string) => { setMoving([rowId]); setMoveTarget(""); },
    makePlan: (rowId: string) => onMakePlan?.(rowId),
    openPlan: (planId: string) => onOpenPlan?.(planId),
    select: (rowId: string, checked: boolean) => setSelected((current) => {
      const next = new Set(current);
      if (checked) next.add(rowId); else next.delete(rowId);
      return next;
    }),
  });
  const canMove = targets.length > 0, canOpenPlan = Boolean(onOpenPlan), today = entry.today;
  const base = useMemo((): Column<Item>[] => [
    {
      key: "select", header: "Select all", hiddenHeader: true, width: 36, align: "center",
      cell: ({ row, locked }, ticked) => <Checkbox tabIndex={-1} aria-label={`Select ${rowName(row)}`} disabled={locked} checked={ticked}
        onCheckedChange={(checked) => act.select(row.id, checked)} />,
    },
    { key: "date", header: "Date", width: 96, cell: ({ row }) => shortDate(row.date, today) },
    { key: "payee", header: "Payee", width: 200, cell: ({ row }) => <Text className="font-medium">{row.label}</Text> },
    { key: "notes", header: "Notes", width: 340, cell: ({ row }) => <Notes notes={row.notes} /> },
    { key: "category", header: "Category", width: 240, cell: ({ row }) => <Text>{activityCategoryLabel(row, snapshot)}</Text> },
    {
      key: "type", header: "Type", width: 115,
      // The plan mark is its own button, so it sits beside the type chip's button, never inside it.
      cell: ({ row, type, link, staged }) => <span className="inline-flex max-w-full items-center gap-1">
        <button type="button" tabIndex={-1} data-type-chip className="min-w-0 text-left" aria-label={`Change type of ${rowName(row)}`}
          onClick={(event) => act.setMenu({ row, anchor: event.currentTarget })}>
          <TypeChip type={type} amountMinor={row.amountMinor} />
        </button>
        <PlanMark link={link} onOpen={canOpenPlan ? act.openPlan : undefined} />
        {staged && <span className="text-[11px] text-muted-foreground">unsaved</span>}
      </span>,
    },
    {
      key: "amount", header: "Amount", width: 120, align: "right",
      cell: ({ row, type }) => <span className={amountClass(type.kind, row.amountMinor)}>{money(row.amountMinor)}</span>,
    },
    {
      key: "cleared", header: "Cleared", headerIcon: <ClearedHeader />, width: 44, align: "center",
      cell: ({ row }) => <ClearedStatus cleared={row.cleared} />,
    },
    {
      key: "answer", header: "On this statement?", width: 170,
      cell: ({ row, membership, shown, locked }) => (locked
        ? <span className="inline-flex items-center gap-1 text-xs text-muted-foreground" title={membership.reason}>
          <LockKeyhole className="size-3.5" aria-hidden /><span className="truncate">{membership.reason}</span>
        </span>
        : <span className="inline-flex items-center gap-1.5"><div role="radiogroup" aria-label={`On this statement? ${rowName(row)}`} className="inline-flex overflow-hidden rounded-md border">
          {ANSWERS.map((choice) => {
            const on = shown === choice.value;
            return <button
              key={choice.value}
              type="button"
              role="radio"
              tabIndex={-1}
              aria-checked={on}
              aria-label={choice.text}
              onClick={() => act.answer(row.id, choice.value)}
              className={cn("h-6 min-w-9 border-r px-2 text-xs font-medium last:border-r-0",
                on && choice.value === "review" ? "bg-amber-100 text-amber-900 dark:bg-amber-950 dark:text-amber-200"
                  : on ? "bg-foreground text-background" : "text-muted-foreground hover:bg-muted")}
            >{choice.label}</button>;
          })}
        </div><Reason text={why(membership)} /></span>),
    },
    {
      key: "note", header: "Your note", width: 220, description: "Click the cell, or press Enter on the row, to write a note. It is saved with the review.",
      cell: ({ row, note: current, editing, locked }) => {
        if (editing) {
          return <NoteInput
            label={`Note for ${rowName(row)}`}
            initial={current}
            onDone={(text) => { if (text !== null && text !== current) act.note(row.id, text); act.setEditingNote(null); }}
          />;
        }
        return <button type="button" tabIndex={-1} disabled={locked} onClick={() => act.setEditingNote(row.id)}
          aria-label={`${current ? "Edit" : "Add"} note for ${rowName(row)}`}
          className="block w-full truncate rounded px-1 text-left hover:bg-muted disabled:hover:bg-transparent" title={current || undefined}>
          {current || <span className="text-muted-foreground">{locked ? "-" : "Add a note"}</span>}
        </button>;
      },
    },
    {
      key: "actions", header: "Actions", hiddenHeader: true, width: 44, align: "center", sticky: "end",
      cell: ({ row, locked, canPlan }) => <RowMenu label={`Actions for ${rowName(row)}`}>
        <DropdownMenuItem disabled={locked || !canMove} onClick={() => act.move(row.id)}>Move to another statement</DropdownMenuItem>
        {canPlan && <DropdownMenuItem onClick={() => act.makePlan(row.id)}>Make this a plan</DropdownMenuItem>}
      </RowMenu>,
    },
  ], [act, canMove, canOpenPlan, snapshot, today]);
  const selectAll = <Checkbox
        aria-label="Select all shown transactions"
        checked={allShownSelected}
        indeterminate={someShownSelected && !allShownSelected}
        disabled={!selectable.length}
        onCheckedChange={() => setSelected((current) => {
          const next = new Set(current);
          for (const id of selectable) if (allShownSelected) next.delete(id); else next.add(id);
          return next;
        })}
      />;
  const columns = base.map((column) => (column.key === "select" ? { ...column, headerIcon: selectAll } : column));

  return <section aria-label={`Review statement · ${formatCardDate(statement.closingDate)}`} className="flex min-h-0 flex-1 flex-col" onKeyDown={(event) => stepKeys(event, steps)}>
    <div className="shrink-0 space-y-2 border-b px-4 py-2">
      <div className="flex flex-wrap items-center gap-3">
        <Button variant="outline" size="xs" onClick={requestClose}><ArrowLeft className="size-3.5" aria-hidden />Statements</Button>
        <h2 ref={heading} tabIndex={-1} className="text-base font-semibold whitespace-nowrap outline-none">
          Review statement · {shortDate(statement.closingDate, entry.today)}
        </h2>
        <Stepper noun="statement" {...steps} />
        <p className="min-w-0 truncate text-xs text-muted-foreground">
          {entry.name} · {formatStatementPeriod(statement.periodStart, statement.closingDate)} · due {formatCardDate(statement.dueDate)}
        </p>
        {tools && <div className="ml-auto flex items-center gap-2">{tools}</div>}
      </div>
      {refreshing
        ? <p role="status" aria-label="Reconciliation" className="-mx-4 border-y bg-muted/30 px-4 py-3 text-sm text-muted-foreground">Refreshing…</p>
        : <Reconciliation
          statement={statement}
          review={review}
          breakdown={breakdown}
          match={match}
          undecided={items.filter((item) => item.shown === "review").map((item) => item.row.amountMinor)}
          onShowUndecided={() => setFilter("review")}
        />}
      <div className="flex flex-wrap items-center gap-2">
        <SearchInput size="sm" className="w-56" aria-label="Search statement transactions" value={search} onValueChange={setSearch} />
        <PillGroup<Filter>
          value={filter}
          onChange={setFilter}
          options={[
            { value: "all", label: "All", count: counts.all },
            { value: "review", label: "To decide", count: counts.review },
            { value: "included", label: "On this statement", count: counts.included },
            { value: "excluded", label: "Not on this statement", count: counts.excluded },
          ]}
        />
        <Select size="sm" className="w-44" aria-label="Type" value={typeFilter} onValueChange={setTypeFilter}
          options={[{ value: "", label: "All types" }, ...kinds.map((kind) => ({ value: kind, label: kind }))]} />
        {/* Save and Discard live in the toolbar, as on the other screens; they stay visible while rows are selected. */}
        <div className="ml-auto flex flex-wrap items-center gap-2">
          {error && <p role="alert" className="text-xs text-destructive">{error}</p>}
          {moves.length > 0 && <span className="text-xs text-muted-foreground">{plural(moves.length, "move")} staged; the other statement will need review.</span>}
          <span className="text-xs text-muted-foreground" role="status">{unsaved ? plural(unsaved, "unsaved change") : "No unsaved changes"}</span>
          {onEditFigures && <Button size="sm" variant="ghost" onClick={() => confirmThen(() => { setDrafts({}); setTypes({}); setMoves([]); onEditFigures(); })}>
            <Landmark className="size-3.5" aria-hidden />Edit bank figures
          </Button>}
          <Button variant="outline" size="sm" disabled={!unsaved} onClick={() => { setDrafts({}); setTypes({}); setMoves([]); }}>Discard</Button>
          <Button size="sm" disabled={!available || saving} onClick={() => { void save(onClose); }}>{saving ? "Saving…" : "Save"}</Button>
          {newer && <Button size="sm" variant="outline" disabled={!available || saving} title="Save, then review the next statement" onClick={() => { void save(newer); }}>Save and next</Button>}
        </div>
      </div>
      {/* The selection bar of the other tables (/payees): a light tint, the count in the primary colour,
          outline actions and Clear selection. Filters stay usable, so a selection can span them. */}
      {selectedItems.length > 0 && <div role="region" aria-label="Selected transactions"
        className="-mx-4 -mb-2 flex flex-wrap items-center gap-2 border-t border-border/40 bg-primary/5 px-4 py-1.5">
        <span className="text-xs font-medium text-primary">{selectedItems.length} selected</span>
        {/* The three answers are one choice, joined like the row's Yes / No / ? control. */}
        <span role="group" aria-label="Answer for the selected transactions" className="inline-flex divide-x overflow-hidden rounded-md border bg-background">
          {ANSWERS.map((choice) => <button key={choice.value} type="button" className="h-6 px-2.5 text-xs font-medium hover:bg-muted"
            onClick={() => { for (const { row } of selectedItems) answer(row.id, choice.value); }}>{choice.text}</button>)}
        </span>
        <Button size="xs" variant="outline" disabled={!targets.length} onClick={() => setMoving(selectedItems.map(({ row }) => row.id))}>Move</Button>
        <button type="button" onClick={() => setSelected(new Set())} className="ml-auto text-xs text-muted-foreground hover:text-foreground">Clear selection</button>
      </div>}
    </div>
    <DataTable<Item>
      label="Transactions on this statement"
      dense={34}
      columns={columns}
      rows={visible}
      rowKey={({ row }) => row.id}
      rowLabel={({ row }) => rowName(row)}
      selectedKeys={selected}
      onRowKeys={(event, { row }) => {
        const key = event.key.toLowerCase();
        if (key === "y" || key === "n" || event.key === "?") {
          // These bare keys are statement-review decisions, not app-wide
          // shortcuts such as Quick Create (N).
          event.stopPropagation();
          answer(row.id, key === "y" ? "included" : key === "n" ? "excluded" : "review");
          return true;
        }
        if (event.key === "Enter") {
          setEditingNote(row.id);
          return true;
        }
        if (key === "t") {
          const anchor = event.currentTarget.querySelector("[data-type-chip]");
          if (anchor) setMenu({ row, anchor });
          return true;
        }
        return false;
      }}
      empty={items.length ? "Nothing in this view." : "No activity in this statement's window."}
    />
    {discardDialog}
    {menu && <TypeMenu
      budget={budget}
      card={card}
      row={menu.row}
      workspace={typed}
      snapshot={snapshot}
      available={available}
      anchor={menu.anchor}
      onClose={() => setMenu(null)}
      onMakePlan={onMakePlan}
      onStage={(kind: TransactionType | null, text) => setTypes((current) => ({ ...current, [menu.row.id]: { transactionId: menu.row.id, kind, note: text } }))}
    />}
    <Dialog open={moving.length > 0} onOpenChange={(open) => { if (!open) setMoving([]); }}>
      <DialogContent>
        <DialogTitle>Move to another statement</DialogTitle>
        <DialogDescription>
          {plural(moving.length, "transaction")} will leave {formatCardDate(statement.closingDate)} and go on the statement you choose.
          Both statements update together when you save; the other one will need review.
        </DialogDescription>
        <Select aria-label="Destination statement" value={moveTarget} onValueChange={setMoveTarget}
          options={[{ value: "", label: "Choose a statement" }, ...targets.map((item) => ({ value: item.id, label: formatCardDate(item.closingDate) }))]} />
        <div className="flex justify-end gap-2">
          <Button variant="outline" onClick={() => setMoving([])}>Cancel</Button>
          <Button disabled={!moveTarget} onClick={stageMove}>Move</Button>
        </div>
      </DialogContent>
    </Dialog>
  </section>;
}

/** One figure in the reconciliation strip. */
type ReconciliationProps = {
  statement: Statement;
  review: ReturnType<typeof statementReview>;
  breakdown: ReturnType<typeof statementBreakdown>;
  match: ReturnType<typeof bankMatchFor>;
  /** Amounts of the rows still to decide (signed, as in Actual). */
  undecided: number[];
  /** Switches the table to the transactions still to decide. */
  onShowUndecided: () => void;
};

/**
 * The statement as an equation (§9.13): previous, the three headline columns and any plan change, the
 * calculated balance beside the bank's, and the difference. While rows are undecided the figures are the
 * decided rows so far, and the difference says what deciding the rest as Yes would do.
 */
function Reconciliation({ statement, review, breakdown, match, undecided, onShowUndecided }: ReconciliationProps) {
  const partial = undecided.length > 0;
  const figures = breakdown.known ? breakdown : { ...breakdown, ...breakdown.soFar };
  // Each term's sign comes from its direction, so a figure never carries two signs.
  const terms: { label: string; minor: number | null; sign: 1 | -1 }[] = [
    { label: "Payments & credits", minor: figures.paymentsAndCreditsMinor, sign: -1 },
    { label: "Charges", minor: figures.chargesMinor, sign: 1 },
    { label: "Interest & fees", minor: figures.interestAndFeesMinor, sign: 1 },
    ...(review.planChangeMinor ? [{ label: "Plan balances", minor: review.planChangeMinor, sign: 1 as const }] : []),
  ];
  const variance = review.varianceMinor;
  // Including every undecided row lowers the calculated balance by their amounts (charges are negative in Actual).
  const undecidedMinor = sumMinor(undecided);
  const closesGap = partial && variance !== null && sumMinor([variance, undecidedMinor]) === 0;
  const tone = variance === null ? "muted" : partial ? "attention" : match.key === "matches" ? "success" : "attention";
  // One status line: what is left to do, or the match; a plain difference needs none.
  const status: ReactNode = partial
    ? <><button type="button" className="underline-offset-2 hover:text-foreground hover:underline" onClick={onShowUndecided}>
      {plural(undecided.length, "transaction")} to decide
    </button>{closesGap ? " · would match the bank" : ""}</>
    : review.duplicate ? "On two statements"
      : variance === null || match.key === "matches" ? match.label : "";
  return <div role="group" aria-label="Reconciliation"
    className="-mx-4 flex flex-wrap items-end gap-x-3 gap-y-2 border-y bg-muted/30 px-4 py-1.5">
    <Figure label="Previous" value={review.startingBalanceMinor === null ? "Not entered" : money(review.startingBalanceMinor)}
      line={review.startingBalanceMinor === null ? "Enter the previous balance in the bank figures"
        : review.carriedFrom ? `Carried forward from ${formatCardDate(review.carriedFrom)}` : undefined} muted={review.startingBalanceMinor === null} />
    {terms.map((term) => {
      const signed = term.minor === null ? null : term.minor * term.sign;
      return <span key={term.label} className="flex items-end gap-3">
        <Operator symbol={(signed === null || signed === 0 ? term.sign : Math.sign(signed)) < 0 ? "−" : "+"} />
        <Figure label={term.label} value={term.minor === null ? MISSING : money(Math.abs(term.minor))} muted={partial && term.label !== "Plan balances"} />
      </span>;
    })}
    <Operator symbol="=" />
    <Figure label="Calculated" value={money(review.calculatedMinor)} strong muted={partial} />
    <span className="mx-1 self-stretch border-l" aria-hidden />
    <Figure label="Bank" value={money(statement.balanceMinor)} strong />
    <span className="ml-auto flex items-end gap-2">
      <span className={cn("flex w-[260px] flex-col rounded-md border px-3 py-1",
        tone === "success" && "border-green-200 bg-green-50 dark:border-green-900 dark:bg-green-950/30",
        tone === "attention" && "border-amber-200 bg-amber-50 dark:border-amber-900 dark:bg-amber-950/30",
        tone === "muted" && "bg-background")}>
        <span className="flex items-center justify-between gap-2">
          <span className="text-[11px] text-muted-foreground" title="Bank balance minus calculated balance">Difference</span>
          <span className="inline-flex items-center gap-1 text-[15px] font-semibold tabular-nums">
            {variance === null ? MISSING : <>
              {tone === "success" ? <CircleCheck className="size-4 text-green-600" aria-hidden /> : <TriangleAlert className="size-4 text-amber-600" aria-hidden />}
              {money(variance)}
            </>}
          </span>
        </span>
        <span role="status" className="min-h-4 truncate text-[11px] text-muted-foreground">{status}</span>
      </span>
    </span>
  </div>;
}

function Figure({ label, value, line, strong = false, muted = false }: { label: string; value: ReactNode; line?: string; strong?: boolean; muted?: boolean }) {
  return <span className="flex min-w-0 flex-col">
    <span className="text-[11px] text-muted-foreground">{label}</span>
    <span className={cn("text-[15px] tabular-nums", strong && "font-semibold", muted && "text-muted-foreground")}>{value}</span>
    {line && <span className="text-[11px] text-muted-foreground">{line}</span>}
  </span>;
}

const Operator = ({ symbol }: { symbol: string }) => <span aria-hidden className="pb-0.5 text-base text-muted-foreground">{symbol}</span>;

const why = (membership: Membership) => [membership.reason,
  membership.previous ? `was ${membership.previous === "included" ? "on" : "not on"} this statement` : ""].filter(Boolean).join(" · ");

/** Why Bench suggests this answer: an icon with the reason as its tooltip and accessible name. */
function Reason({ text }: { text: string }) {
  if (!text) return null;
  return <span role="img" aria-label={`Why: ${text}`} title={text} className="inline-flex text-muted-foreground"><Info className="size-3.5" aria-hidden /></span>;
}

/** Inline note editor: Enter or leaving the cell keeps the text, Esc cancels (null). */
function NoteInput({ label, initial, onDone }: { label: string; initial: string; onDone: (text: string | null) => void }) {
  const [text, setText] = useState(initial);
  return <Input
    autoFocus
    size="sm"
    aria-label={label}
    value={text}
    maxLength={500}
    className="h-7"
    onChange={(event) => setText(event.target.value)}
    onBlur={() => onDone(text)}
    onKeyDown={(event) => {
      if (event.key === "Enter") { event.preventDefault(); onDone(text); }
      if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); onDone(null); }
    }}
  />;
}
