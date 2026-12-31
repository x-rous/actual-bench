"use client";
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type KeyboardEvent } from "react";
import { useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { ChartNoAxesColumn, PanelRight, Plus, RefreshCw, Undo2, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { PageLayout } from "@/components/layout/PageLayout";
import { PillGroup } from "@/components/ui/pill-group";
import { Select } from "@/components/ui/select";
import { Sheet, SheetContent, SheetTitle } from "@/components/ui/sheet";
import { PickerInsights, pickChips } from "@/components/transactions/PickerInsights";
import { ALL_FILTERS, TransactionFilterBar } from "@/components/transactions/TransactionFilterBar";
import { emptyFilterState, emptyPicks, fetchNoteTags, hasPicks, type PickerConstraints } from "@/components/transactions/transactionPickerQuery";
import { useTransactionReference } from "@/components/transactions/useTransactionReference";
import { useQuery } from "@tanstack/react-query";
import { useBankSync } from "@/features/accounts/hooks/useBankSync";
import { formatAmount } from "@/features/assets-debt/lib/money";
import { localToday } from "@/features/assets-debt/lib/calendarDate";
import { useBudgetDateFormat } from "@/hooks/useBudgetDateFormat";
import { downloadCsv } from "@/lib/csv";
import { findFindings, openFindings } from "@/lib/transactions/findings";
import { fetchLedger, ledgerConstraints, type LedgerFilter, type LedgerRow } from "@/lib/transactions/ledger";
import { useTransactionsLink } from "@/lib/transactions/link";
import { payeeLabel, whyNot, type Patch } from "@/lib/transactions/planEdit";
import { COLUMNS, missingIn, sameView, type ColumnKey, type HistoryRecord, type ViewDefinition } from "@/lib/transactions/views";
import { selectActiveInstance, useConnectionStore, type ConnectionInstance } from "@/store/connection";
import { useBalance, useCheckedEntries, useLedger, useNames, useUncategorized } from "../hooks/useLedger";
import { useDecisions, useViews } from "../lib/api";
import { withDates } from "../lib/dates";
import { exportRows, linesOf } from "../lib/exportRows";
import { count, deleteJob, editJob, mergeJob, rulesJob, transferJob, unlinkJob, type Context, type JobMaker } from "../lib/jobs";
import { gridRows, selectable, withPicked } from "../lib/rows";
import { begun, notSaved, saved, type Draft } from "../lib/drafts";
import { saveCell } from "../lib/save";
import { BUILT_IN, emptyFilter, plainView } from "../lib/startingViews";
import { ledgerKey, reasonsOf, undoChange } from "../lib/write";
import type { LedgerEntry } from "@/lib/transactions/ledger";
import { BulkBar } from "./BulkBar";
import type { Move } from "./CellEditor";
import { AddDialog, SplitDialog, type EntryStart } from "./EntryDialog";
import { HistoryPanel } from "./HistoryPanel";
import { Inspector, type EntryActions } from "./Inspector";
import { PlanDialog } from "./PlanDialog";
import { RegisterGrid, type Cell } from "./RegisterGrid";
import { ReviewPanel } from "./ReviewPanel";
import { ColumnsMenu, ViewBar } from "./ViewBar";

/** Entries that are changed together at most: more than this nobody looks through first. */
const MOST = 500, EXPORT_MOST = 30_000;
type Tab = "list" | "review" | "changes";
type Given = { title: string; constraints: PickerConstraints; labels?: Record<string, string>; back?: string };
type Open = { kind: "add"; start: EntryStart } | { kind: "split"; entry: LedgerEntry } | { kind: "plan"; make: JobMaker; action: string };
type Notice = { text: string; bad?: boolean; record?: HistoryRecord | null };

const ROOMY = "(min-width: 1440px)";
const useRoomy = () => useSyncExternalStore((changed) => { const q = window.matchMedia(ROOMY); q.addEventListener("change", changed); return () => q.removeEventListener("change", changed); }, () => window.matchMedia(ROOMY).matches, () => false);
const KEPT = "actual-bench:transactions";
type Kept = { columns?: ColumnKey[]; density?: ViewDefinition["density"]; details?: boolean };
function readKept(): Kept {
  try { const kept = JSON.parse(localStorage.getItem(KEPT) ?? "{}") as Kept; return { ...(Array.isArray(kept.columns) && kept.columns.length && kept.columns.every((c) => COLUMNS.includes(c)) ? { columns: kept.columns } : {}), ...(kept.density === "comfortable" ? { density: "comfortable" } : {}), details: kept.details !== false }; } catch { return {}; }
}
const keep = (patch: Kept) => { try { localStorage.setItem(KEPT, JSON.stringify({ ...readKept(), ...patch })); } catch { /* A browser that keeps nothing still shows the page. */ } };
/** Entries by id, and the lines of the splits among them. */
const idsWhere = (ids: string[]) => ({ $or: [{ id: { $oneof: ids } }, { parent_id: { $oneof: ids } }] });

export function TransactionsView() {
  const connection = useConnectionStore(selectActiveInstance);
  return connection ? <Workspace key={connection.id} connection={connection} /> : null;
}

/** What another page, or an address with an account, asks to be shown. */
function starting(budget: string): { filter: LedgerFilter; given: Given | null } {
  const { link } = useTransactionsLink.getState();
  if (link?.budgetSyncId === budget) {
    const { namedIds, ...rest } = link.constraints, where = namedIds ? (rest.where ? { $and: [rest.where, idsWhere(namedIds)] } : idsWhere(namedIds)) : rest.where;
    return { filter: emptyFilter({ base: link.base, picks: link.picks, closed: true }), given: { title: link.title, constraints: { ...rest, ...(where ? { where } : {}) }, labels: link.labels, back: link.back } };
  }
  const account = new URLSearchParams(window.location.search).get("account");
  return { filter: account ? emptyFilter({ base: emptyFilterState({ accounts: { ids: [account], not: false } }) }) : emptyFilter(), given: null };
}

function Workspace({ connection }: { connection: ConnectionInstance }) {
  const client = useQueryClient(), budgetId = connection.budgetSyncId, [today] = useState(() => localToday()), budget = useNames(), roomy = useRoomy(), format = useBudgetDateFormat();
  const [start] = useState(() => starting(budgetId)), [def, setDef] = useState<ViewDefinition>(() => { const { columns, density } = readKept(); return plainView({ filter: start.filter, ...(columns ? { columns } : {}), ...(density ? { density } : {}) }); });
  const [given, setGiven] = useState<Given | null>(start.given), [viewId, setViewId] = useState("all"), [tab, setTab] = useState<Tab>("list"), [reviewed, setReviewed] = useState(false);
  const [selection, setSelection] = useState<ReadonlyMap<string, LedgerRow>>(new Map()), [turned, setTurned] = useState<ReadonlySet<string>>(new Set()), [active, setActive] = useState<Cell | null>(null), [editing, setEditing] = useState(false);
  const [drafts, setDrafts] = useState<ReadonlyMap<string, Draft>>(new Map()), [open, setOpen] = useState<Open | null>(null), [notice, setNotice] = useState<Notice | null>(null), [details, setDetails] = useState(() => readKept().details !== false), [sheet, setSheet] = useState(false);
  const [charts, setCharts] = useState(false), [advanced, setAdvanced] = useState(!!start.filter.base.advanced), [gathering, setGathering] = useState(false);
  useEffect(() => { useTransactionsLink.getState().take(budgetId); }, [budgetId]);

  const ledger = useLedger(connection, def.filter, given?.constraints, def.sort, today), uncategorized = useUncategorized(connection, today), views = useViews(budgetId), { entries } = ledger;
  const reference = useTransactionReference(), used = useQuery({ queryKey: ["transactionPickerTags", connection.id], queryFn: () => fetchNoteTags(connection) }), bank = useBankSync();
  const tagOptions = useMemo(() => { const all = new Map(reference.tags.map((t) => [t.id, t.name])); for (const t of used.data ?? []) if (!all.has(t)) all.set(t, t); return [...all].sort((a, b) => a[1].localeCompare(b[1])).map(([id, name]) => ({ id, name })); }, [reference.tags, used.data]);
  const context: Context = useMemo(() => ({ connection, client, names: budget.names, today }), [connection, client, budget.names, today]);
  const rows = useMemo(() => gridRows(entries, turned), [entries, turned]), byId = useMemo(() => new Map(entries.flatMap((e) => [[e.id, { row: e as LedgerRow, entry: e }] as const, ...e.lines.map((l) => [l.id, { row: l, entry: e }] as const)])), [entries]);
  const { filter } = def, accountId = filter.base.accounts.ids.length === 1 && !filter.base.accounts.not ? filter.base.accounts.ids[0] : null, balance = useBalance(connection, accountId);

  // ── Views and filters ──
  const own = views.views.find((v) => v.id === viewId), builtIn = BUILT_IN.find((v) => v.id === viewId), changed = own ? !sameView(def, own.definition) : !!builtIn && !sameView(plainView({ filter }), plainView({ filter: builtIn.filter }));
  const change = (patch: Partial<ViewDefinition>) => { setDef((d) => ({ ...d, ...patch })); if (patch.columns || patch.density) keep({ ...(patch.columns ? { columns: patch.columns } : {}), ...(patch.density ? { density: patch.density } : {}) }); };
  // What is selected is always in the list, so a change never touches an entry that is out of sight.
  const setFilter = (next: Partial<LedgerFilter>) => { setDef((d) => ({ ...d, filter: { ...d.filter, ...next } })); setSelection(new Map()); };
  const openView = (id: string) => {
    const saved = views.views.find((v) => v.id === id), basic = BUILT_IN.find((v) => v.id === id);
    if (saved) { setDef(saved.definition); setAdvanced(!!saved.definition.filter.base.advanced); } else if (basic) { setDef((d) => ({ ...d, filter: basic.filter })); setAdvanced(false); }
    setViewId(id); setGiven(null); setSelection(new Map()); setTab("list");
  };
  const showIds = (ids: string[], title: string) => { setDef((d) => ({ ...d, filter: emptyFilter({ closed: true }) })); setViewId(""); setAdvanced(false); setGiven({ title, constraints: { where: idsWhere(ids) } }); setSelection(new Map()); setTab("list"); };
  const missing = useMemo(() => (own && reference.ready ? missingIn(def, { accounts: new Set(budget.accounts.map((a) => a.id)), categories: new Set(budget.categories.map((c) => c.id)), payees: new Set(budget.payees.map((p) => p.id)) }) : []), [own, reference.ready, def, budget]);

  /** What is asked for and selected now, for answers that come later. */
  const now = useRef({ filter: def.filter, given, selection });
  useEffect(() => { now.current = { filter: def.filter, given, selection }; }, [def.filter, given, selection]);
  const shown = useRef(ledger);
  useEffect(() => { shown.current = ledger; });

  // ── Saving single cells ──
  const chains = useRef(new Map<string, { turn: object; ends: Promise<LedgerRow> }>()), latest = useRef(byId);
  useEffect(() => { latest.current = byId; }, [byId]);
  const lastRecord = useRef<HistoryRecord | null>(null);
  const tell = (record: HistoryRecord | null, text: string) => { if (record) lastRecord.current = record; setNotice({ text, record: record?.undo.length ? record : null }); };
  const save = (row: LedgerRow, patch: Patch) => {
    const before = chains.current.get(row.id)?.ends, turn = {}, isLast = () => chains.current.get(row.id)?.turn === turn;
    setDrafts((d) => new Map(d).set(row.id, begun(d.get(row.id), row, patch)));
    const ends = (async () => {
      // A cell saved just before belongs to the same entry: this one starts from what that made of it.
      const from = before ? await before : row;
      try {
        const done = await saveCell(context, client, connection, from, patch);
        const last = isLast();
        setDrafts((d) => { const all = new Map(d), was = d.get(row.id), left = was && saved(was, patch, last); if (left) all.set(row.id, left); else all.delete(row.id); return all; });
        if (done.changed) void recheck(done.row);
        if (done.changed) tell(done.record, `${done.title}: ${payeeLabel(budget.names, done.row.payeeId)}, ${done.row.date}. Saved${done.record ? "" : ", but Bench could not keep it to undo later"}.`);
        return done.row;
      } catch (error) {
        const reason = error instanceof Error ? error.message : "It could not be saved.", last = isLast();
        setDrafts((d) => new Map(d).set(row.id, notSaved(d.get(row.id) ?? begun(undefined, from, patch), from, patch, reason, last)));
        return from;
      } finally { if (isLast()) chains.current.delete(row.id); }
    })();
    chains.current.set(row.id, { turn, ends });
  };
  /** A selected entry that was just changed stays selected only while the filter still shows it. */
  const recheck = async (row: LedgerRow) => {
    const { selection: picked, filter: at } = now.current, held = picked.get(row.id), { filter: asked, constraints, isReady } = shown.current;
    if (!held) return;
    // The list is about to be another one, and whether the entry is in it is not known.
    if (!isReady) { setSelection((s) => { if (s.get(row.id) !== held) return s; const next = new Map(s); next.delete(row.id); return next; }); return; }
    const own = idsWhere([row.parentId ?? row.id]);
    const found = await fetchLedger(connection, asked.base, { ...constraints, where: constraints.where ? { $and: [constraints.where, own] } : own }, def.sort, 1, today).then(({ entries: [e] }) => (e ? [e, ...e.lines.filter((l) => l.matched)].find((r) => r.id === row.id) ?? null : null), () => null);
    // Another filter or a new choice meanwhile: this says nothing about those.
    if (now.current.filter !== at) return;
    setSelection((s) => { if (s.get(row.id) !== held) return s; const next = new Map(s); if (found) next.set(row.id, found); else next.delete(row.id); return next; });
  };
  const failed = [...drafts].filter(([, d]) => d.state === "failed"), waiting = [...drafts].some(([, d]) => d.state === "saving");
  const drop = (id: string) => setDrafts((d) => { const all = new Map(d); all.delete(id); return all; });
  const unsaved = drafts.size > 0;
  useEffect(() => { if (!unsaved) return; const stay = (e: BeforeUnloadEvent) => { e.preventDefault(); }; window.addEventListener("beforeunload", stay); return () => window.removeEventListener("beforeunload", stay); }, [unsaved]);

  const plan = (make: JobMaker, action: string) => setOpen({ kind: "plan", make, action });
  const FIELD = { date: "date", payee: "payeeId", category: "categoryId", notes: "notes", amount: "amount", cleared: "cleared" } as const;
  /** Whether a cell can be edited, and what happens instead when it cannot. */
  const begin = (cell: Cell | null) => {
    if (!cell) { setEditing(false); return; }
    const at = byId.get(cell.id);
    if (!at) return;
    const { row, entry } = at;
    setActive(cell);
    if (cell.column === "account") { setNotice({ text: "An entry cannot be moved to another account from here. In Actual you can.", bad: true }); return; }
    const field = FIELD[cell.column], splitOf = (row.isParent && (field === "amount" || field === "categoryId")) || (row.parentId && field === "amount"), why = whyNot(budget.names, row, field);
    if (splitOf && !entry.reconciled && !budget.names.accounts.get(row.accountId)?.closed) { setOpen({ kind: "split", entry }); return; }
    if (why) { setNotice({ text: why, bad: true }); return; }
    if (cell.column === "cleared") { save(row, { cleared: !row.cleared }); return; }
    setEditing(true);
  };
  const commit = (row: LedgerRow, column: ColumnKey, patch: Patch | null, move: Move) => {
    setEditing(false);
    if (patch) {
      const to = patch.payeeId ? budget.names.payees.get(patch.payeeId)?.transferAccountId : null, field = column === "account" ? null : FIELD[column], why = field && whyNot(budget.names, row, field);
      if (why) setNotice({ text: why, bad: true });
      else if (to) plan(transferJob(context, [row.id], to), "Change");
      else save(row, patch);
    }
    if (move === "stay") return;
    const by = move === "next" ? 1 : -1;
    for (let i = def.columns.indexOf(column) + by; i >= 0 && i < def.columns.length; i += by) { const c = def.columns[i]; if (c !== "account" && c !== "cleared" && !whyNot(budget.names, row, FIELD[c])) { begin({ id: row.id, column: c }); return; } }
  };
  const undo = async (record: HistoryRecord) => {
    setNotice({ text: `Undoing: ${record.title}…` });
    try {
      const outcome = await undoChange(connection, client, record), bad = !outcome.items.every((i) => i.ok);
      if (lastRecord.current?.id === record.id) lastRecord.current = null;
      setNotice({ text: bad ? `Not all of it could be undone. ${reasonsOf(outcome).join(" ")}` : `Undone: ${record.title}.`, bad });
    } catch (error) { setNotice({ text: `It was not undone: ${error instanceof Error ? error.message : "Actual could not be reached."}`, bad: true }); }
  };

  // ── Selection, export, checks ──
  const selected = useMemo(() => new Set(selection.keys()), [selection]), selectedRows = [...selection.values()], all = useMemo(() => selectable(entries), [entries]);
  const pick = (picked: LedgerRow[], on: boolean) => {
    // These rows are still those of the filter before, and may not be in the list that comes.
    if (on && ledger.isStale) { setNotice({ text: "The list is being read again. Select entries when it is there." }); return; }
    const next = withPicked(selection, picked, on, MOST);
    if (next.full) setNotice({ text: `${MOST} are selected, the most that can be changed at once.` });
    setSelection(next.selection);
  };
  const gather = async (most: number) => { if (!ledger.isReady) throw new Error("The search is not finished yet. Try again in a moment."); return fetchLedger(connection, ledger.filter.base, ledger.constraints, def.sort, most, today); };
  const selectAll = async () => {
    setGathering(true);
    const asked = now.current;
    try {
      const { entries: found, more } = await gather(MOST), next = withPicked(new Map(), selectable(found), true, MOST);
      // The filter or the selection was changed while it was read, so this is not what is wanted any more.
      if (now.current !== asked) return;
      setSelection(next.selection); if (more || next.full) setNotice({ text: `The first ${MOST} are selected, the most that can be changed at once.` });
    } catch (error) { setNotice({ text: error instanceof Error ? error.message : "The entries could not be read.", bad: true }); } finally { setGathering(false); }
  };
  const saveFile = async (which?: LedgerRow[]) => {
    try {
      if (which) {
        const wanted = which.flatMap((row) => (row.isParent ? linesOf([row as LedgerEntry], true) : [{ row, split: !!row.parentId }]));
        downloadCsv(`transactions-${today}.csv`, exportRows(budget.names, wanted)); return;
      }
      const { entries: found, more } = await gather(EXPORT_MOST);
      downloadCsv(`transactions-${today}.csv`, exportRows(budget.names, linesOf(found)));
      setNotice({ text: more ? `The first ${EXPORT_MOST.toLocaleString("en-US")} entries were exported. Narrow the list for the others.` : `${count(found.length, "entry", "entries")} exported.`, bad: more });
    } catch (error) { setNotice({ text: error instanceof Error ? error.message : "The entries could not be read.", bad: true }); }
  };
  const checked = useCheckedEntries(connection, today, reviewed), choices = useDecisions(budgetId);
  const findings = useMemo(() => (checked.data ? findFindings({ entries: checked.data.entries, accounts: budget.names.accounts, schedules: budget.schedules, payeeName: (id) => payeeLabel(budget.names, id), today }) : []), [checked.data, budget, today]);
  const openOnes = useMemo(() => openFindings(findings, choices.decisions ?? [], today), [findings, choices.decisions, today]), checkedById = useMemo(() => new Map((checked.data?.entries ?? []).map((e) => [e.id, e])), [checked.data]);

  const at = active ? byId.get(active.id) : undefined;
  const actions: EntryActions = {
    duplicate: (copy) => setOpen({ kind: "add", start: { accountId: copy.accountId, date: today, copy } }), split: (entry) => setOpen({ kind: "split", entry }), remove: (ids) => plan(deleteJob(context, ids), "Delete"),
    transfer: (ids, to) => plan(transferJob(context, ids, to), "Change"), unlink: (id) => plan(unlinkJob(context, id), "Change"), rules: (ids) => plan(rulesJob(context, ids), "Change"),
    showPayee: (id) => { setGiven(null); setViewId("all"); setFilter(emptyFilter({ closed: true, base: emptyFilterState({ payees: { ids: [id], not: false, none: false } }) })); }, show: showIds, undo: (r) => void undo(r),
  };
  const add = () => setOpen({ kind: "add", start: { accountId, date: today } });
  const refresh = () => { void client.invalidateQueries({ queryKey: ledgerKey(connection) }); if (reviewed) void checked.refetch(); };
  const toggleDetails = () => { if (!roomy) { setSheet((s) => !s); return; } setDetails((d) => { keep({ details: !d }); return !d; }); };
  const onKey = (event: KeyboardEvent, at: { row: LedgerRow; entry: LedgerEntry } | null) => {
    const mod = event.ctrlKey || event.metaKey, key = event.key.toLowerCase();
    if (mod && !event.shiftKey && key === "z" && lastRecord.current) { event.preventDefault(); void undo(lastRecord.current); }
    else if (mod && key === "a") { event.preventDefault(); pick(all, true); }
    else if (event.shiftKey && event.key === "Enter" && at) { event.preventDefault(); toggleDetails(); }
    else if (event.key === "Escape") { if (selection.size) setSelection(new Map()); else setNotice(null); }
    else if (event.key === "Delete" && at) { event.preventDefault(); actions.remove(selection.size ? [...selection.keys()] : [at.entry.id]); }
    else if (!mod && !event.altKey && key === "a") { event.preventDefault(); add(); }
  };
  const onActive = useCallback((cell: Cell) => { setActive(cell); setEditing(false); }, []), onLeft = useCallback(() => undefined, []);
  const done = (record: HistoryRecord | null, title: string) => { if (record) tell(record, `${title}. Saved.`); setSelection(new Map()); };

  const { totals } = ledger, money = (minor: number) => <span className="tabular-nums">{formatAmount(minor, 2)}</span>, insight = useMemo(() => ledgerConstraints({ ...ledger.filter, picks: emptyPicks() }, { ...given?.constraints, searchParentIds: ledger.constraints.searchParentIds }), [ledger.filter, ledger.constraints, given]);
  const offBudget = budget.accounts.some((a) => a.offBudget), extraActive = hasPicks(filter.picks) || filter.bank !== "any" || filter.scope !== "all" || filter.closed || filter.uncategorized || filter.scheduled;
  const inspector = at && <Inspector connection={connection} budget={budget} row={at.row} entry={at.entry} actions={actions} onClose={toggleDetails} />;
  const flag = (on: boolean, label: string, off: () => void) => on && <span className="inline-flex h-7 items-center gap-1 rounded-md border border-foreground/30 bg-accent/40 pl-2 text-xs">{label}<button type="button" aria-label={`Remove the filter ${label}`} onClick={off} className="mr-1 inline-flex size-5 items-center justify-center rounded hover:bg-muted"><X className="size-3" aria-hidden /></button></span>;

  // On a small screen the filters take most of it, so the whole page scrolls and the list keeps a height one can work with.
  const list = <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
    <div className="grid shrink-0 gap-2 border-b border-border px-4 py-2">
      <ViewBar views={views.views} current={viewId} changed={changed} uncategorized={uncategorized.data?.entries} onOpen={openView} busy={views.save.isPending} error={(views.save.error ?? views.remove.error)?.message ?? (views.failed ? "The saved views could not be read." : null)} onReset={() => openView(viewId)} noNew={given ? `A view cannot keep "Only: ${given.title}". Remove it to save the other filters.` : undefined}
        onSave={({ id, name, pinned }, keepDefinition) => views.save.mutate({ id, name, pinned, definition: keepDefinition && own ? own.definition : def }, { onSuccess: (r) => { if (!id) { setViewId(r.id); setGiven(null); } } })} onRemove={(id) => views.remove.mutate(id, { onSuccess: () => openView("all") })} />
      {missing.length > 0 && <p role="alert" className="text-xs text-destructive">This view names {missing.join(" and ")} that {missing.length === 1 && missing[0].startsWith("1 ") ? "is" : "are"} not in the budget any more, so it may show less than you expect. Correct the filters below and save it again.</p>}
      {given && <div className="flex flex-wrap items-center gap-2 text-xs"><span className="inline-flex h-7 max-w-full items-center gap-1 rounded-md border border-foreground/30 bg-accent/40 pl-2"><span className="truncate">Only: {given.title}</span><button type="button" aria-label="Show all entries again" onClick={() => openView("all")} className="mr-1 inline-flex size-5 items-center justify-center rounded hover:bg-muted"><X className="size-3" aria-hidden /></button></span>{given.back && <Link href={given.back} className="underline underline-offset-2">Go back</Link>}</div>}
      <TransactionFilterBar state={filter.base} onChange={(base) => setFilter({ base })} onClear={() => { setFilter(emptyFilter()); setAdvanced(false); }} offered={ALL_FILTERS} constraints={given ? { ...given.constraints, where: undefined } : undefined} lockedLabels={given?.labels}
        reference={{ accountOptions: reference.accountOptions, categoryOptions: reference.categoryOptions, payeeOptions: reference.payeeOptions, tagOptions, names: reference.names }} advancedOpen={advanced} onAdvancedOpen={setAdvanced} extraActive={extraActive}
        extra={<>
          <Select size="sm" className="w-auto" aria-label="State" value={filter.bank} onValueChange={(bank) => setFilter({ bank: bank as LedgerFilter["bank"] })} options={[{ value: "any", label: "Any state" }, { value: "cleared", label: "Cleared" }, { value: "uncleared", label: "Not cleared" }, { value: "reconciled", label: "Reconciled" }, { value: "unreconciled", label: "Not reconciled" }]} />
          {offBudget && <Select size="sm" className="w-auto" aria-label="On or off budget" value={filter.scope} onValueChange={(scope) => setFilter({ scope: scope as LedgerFilter["scope"] })} options={[{ value: "all", label: "On and off budget" }, { value: "on", label: "On budget" }, { value: "off", label: "Off budget" }]} />}
          {budget.accounts.some((a) => a.closed) && <Select size="sm" className="w-auto" aria-label="Closed accounts" value={filter.closed ? "yes" : "no"} onValueChange={(v) => setFilter({ closed: v === "yes" })} options={[{ value: "no", label: "Without closed accounts" }, { value: "yes", label: "With closed accounts" }]} />}
          {flag(filter.uncategorized, "Needs a category", () => setFilter({ uncategorized: false }))}{flag(filter.scheduled, "From a schedule", () => setFilter({ scheduled: false }))}
          {pickChips(filter.picks, (picks) => setFilter({ picks }), reference.names).map((c) => <span key={c.key}>{flag(true, c.label, c.remove)}</span>)}
        </>} />
    </div>
    {charts && <div className="max-h-[45vh] shrink-0 overflow-y-auto border-b border-border p-3">{!ledger.isReady && !ledger.isStale ? <p role="status" className="text-xs text-muted-foreground">{ledger.error ? "The charts need the search, which could not be finished." : "Searching…"}</p> : <PickerInsights options={{ kind: filter.base.type === "expenses" ? "spending" : filter.base.type === "income" ? "income" : "mixed" }} state={ledger.filter.base} constraints={insight} picks={filter.picks} onPicks={(picks) => setFilter({ picks })} reference={{ names: reference.names, groupOf: reference.groupOf }} today={today} onHide={() => setCharts(false)} />}</div>}
    {selection.size > 0 && <BulkBar rows={selectedRows} budget={budget} more={totals && totals.entries > selection.size && all.length === selection.size && selection.size < MOST ? totals.entries : null} most={MOST} onMore={() => void selectAll()} moreBusy={gathering || !ledger.isReady} onClear={() => setSelection(new Map())}
      onEdit={(patch) => plan(editJob(context, [...selection.keys()], patch), "Change")} onRules={() => actions.rules([...selection.keys()])} onTransfer={(to) => actions.transfer([...selection.keys()], to)} onMerge={() => plan(mergeJob(context, [...selection.keys()]), "Merge")} onDelete={() => actions.remove([...selection.keys()])} onExport={() => void saveFile(selectedRows)} />}
    {failed.length > 0 && <div role="alert" className="max-h-32 shrink-0 overflow-y-auto border-b border-destructive/40 bg-destructive/10 px-4 py-1.5 text-xs">{failed.map(([id, d]) => <div key={id} className="flex items-center gap-2 py-0.5"><span className="min-w-0 truncate"><span className="font-medium">Not saved: {d.row.payeeName ?? "No payee"}, {withDates(d.row.date, format)}.</span> {d.reason}</span><Button size="xs" variant="outline" className="ml-auto" onClick={() => { const now = latest.current.get(id)?.row; if (now) save(now, d.patch); else { drop(id); setNotice({ text: "That entry is not in this list any more, so nothing was saved.", bad: true }); } }}>Try again on the entry as it is now</Button><Button size="xs" variant="ghost" onClick={() => drop(id)}>Discard</Button></div>)}</div>}
    <div className="flex min-h-80 flex-1">
      <div className="flex min-w-0 flex-1 flex-col">
        {ledger.error ? <div className="p-4 text-xs"><p role="alert" className="text-destructive">{ledger.error.message}</p><Button size="sm" variant="outline" className="mt-2" onClick={ledger.retry}>Try again</Button></div>
          : <RegisterGrid rows={rows} columns={def.columns} density={def.density} budget={budget} sort={def.sort} onSort={(sort) => change({ sort })} selected={selected} onSelect={pick} onSelectAll={(on) => (on ? pick(all, true) : setSelection(new Map()))} allSelected={all.length > 0 && (selection.size >= MOST || all.every((r) => selected.has(r.id)))}
            active={active} onActive={onActive} editing={editing} onEdit={begin} onCommit={commit} drafts={drafts} onTurn={(id) => setTurned((t) => { const next = new Set(t); if (!next.delete(id)) next.add(id); return next; })} onDetails={() => { if (roomy) { setDetails(true); keep({ details: true }); } else setSheet(true); }} onNearEnd={ledger.loadMore} onKey={onKey} onLeft={onLeft} stale={ledger.isStale}
            empty={<div className="p-10 text-center text-muted-foreground">{ledger.isPending || ledger.hasMore ? "Reading the transactions…" : viewId === "uncategorized" && !changed ? "Everything has a category." : <>No results match your filters. <Button size="xs" variant="link" onClick={() => openView("all")}>Show all</Button></>}</div>} />}
        <div className="flex min-h-9 shrink-0 flex-wrap items-center gap-x-4 gap-y-1 border-t border-border px-4 py-1.5 text-xs text-muted-foreground">
          <span>{totals === undefined ? (ledger.totalsFailed ? "The totals could not be read." : "Adding up…") : totals === null ? "Too many entries to add up with these filters." : <><span className="font-medium text-foreground tabular-nums">{totals.entries.toLocaleString("en-US")}</span> {totals.entries === 1 ? "entry" : "entries"}{totals.lines !== totals.entries ? `, ${totals.lines.toLocaleString("en-US")} with the lines of splits` : ""}</>}</span>
          {totals && <><span>In {money(totals.inMinor)}</span><span>Out {money(totals.outMinor)}</span><span>Net <span className="font-medium text-foreground">{money(totals.inMinor + totals.outMinor)}</span></span></>}
          {accountId && balance.data && <span className="border-l border-border pl-4">Balance <span className="font-medium text-foreground">{money(balance.data.total)}</span>, cleared {money(balance.data.cleared)}, not cleared {money(balance.data.total - balance.data.cleared)}</span>}
          <span role="status" className="ml-auto flex min-w-0 items-center gap-2">{waiting ? "Saving…" : notice && <><span className={notice.bad ? "text-destructive" : "text-foreground"}>{withDates(notice.text, format)}</span>{notice.record && <Button size="xs" variant="outline" onClick={() => void undo(notice.record!)}><Undo2 aria-hidden />Undo</Button>}</>}</span>
        </div>
      </div>
      {roomy && details && <div className="w-[360px] shrink-0 border-l border-border">{inspector || <p className="p-4 text-xs text-muted-foreground">Choose an entry to see its details, what else this payee took, the rules that fit and what was changed. Enter edits a cell, Space selects, A adds an entry, Shift+Enter hides this panel.</p>}</div>}
    </div>
  </div>;

  return <PageLayout scrollManaged header={<div className="flex shrink-0 flex-wrap items-center gap-1.5 border-b border-border px-4 py-2"><h1 className="mr-auto text-sm font-semibold">Transactions</h1>
    <PillGroup<Tab> value={tab} onChange={(t) => { setTab(t); if (t === "review") setReviewed(true); }} options={[{ value: "list", label: "List" }, { value: "review", label: "To review", ...(checked.data && choices.decisions ? { count: openOnes.length } : {}) }, { value: "changes", label: "Changes" }]} />
    {tab === "list" && <><Button size="sm" variant="outline" aria-pressed={charts} onClick={() => setCharts(!charts)}><ChartNoAxesColumn aria-hidden />Charts</Button><ColumnsMenu definition={def} onChange={change} /><Button size="sm" variant="outline" aria-pressed={roomy ? details : sheet} disabled={!roomy && !at} onClick={toggleDetails}><PanelRight aria-hidden />Details</Button><Button size="sm" variant="outline" disabled={!ledger.isReady} onClick={() => void saveFile()}>Export</Button></>}
    <Button size="icon-sm" variant="outline" aria-label="Refresh" disabled={ledger.isFetching} title={ledger.updatedAt ? `Refresh. Read at ${new Date(ledger.updatedAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}` : undefined} onClick={refresh}><RefreshCw aria-hidden /></Button>
    {bank.supported && <Button size="sm" variant="outline" disabled={bank.isSyncing} onClick={() => bank.syncBanks(accountId ?? undefined, { onSettled: refresh })}>{bank.isSyncing ? "Syncing…" : accountId ? "Sync this account" : "Sync banks"}</Button>}
    <Link href="/reconciliation" className="inline-flex h-7 items-center rounded-md border border-input px-2.5 text-xs font-medium whitespace-nowrap hover:bg-muted">Import or reconcile</Link>
    <Button size="sm" onClick={add}><Plus aria-hidden />Add</Button>
  </div>}>
    {tab === "list" ? list : tab === "changes" ? <HistoryPanel budget={budgetId} onUndo={(r) => void undo(r)} />
      : <ReviewPanel findings={findings} open={openOnes} decisions={choices.decisions ?? []} entries={checkedById} budget={budget} today={today} more={!!checked.data?.more} pending={checked.isPending || (!choices.decisions && !choices.failed)} error={checked.error?.message ?? (choices.failed ? "What you decided before could not be read." : null)} onRetry={() => { if (checked.isError) void checked.refetch(); if (choices.failed) choices.retry(); }} deciding={choices.decide.isPending || choices.reopen.isPending} decideError={(choices.decide.error ?? choices.reopen.error)?.message ?? null}
        onDecide={(d) => choices.decide.mutate(d)} onReopen={(key) => choices.reopen.mutate(key)} actions={{ show: showIds, merge: (ids) => plan(mergeJob(context, ids), "Merge"), link: ([out, side], to) => plan(transferJob(context, [out], to, side), "Link"), clear: (ids) => plan(editJob(context, ids.slice(0, MOST), { cleared: true }), "Clear"), split: (entry) => setOpen({ kind: "split", entry }) }} />}
    {tab !== "list" && notice && <div role="status" className="flex shrink-0 items-center justify-end gap-2 border-t border-border px-4 py-1.5 text-xs"><span className={notice.bad ? "text-destructive" : undefined}>{withDates(notice.text, format)}</span>{notice.record && <Button size="xs" variant="outline" onClick={() => void undo(notice.record!)}><Undo2 aria-hidden />Undo</Button>}</div>}
    {!roomy && <Sheet open={sheet && !!at} onOpenChange={setSheet}><SheetContent showCloseButton={false} className="w-full gap-0 p-0 sm:max-w-md"><SheetTitle className="sr-only">Details of the entry</SheetTitle>{inspector}</SheetContent></Sheet>}
    {open?.kind === "add" && <AddDialog connection={connection} budget={budget} start={open.start} onSaved={(record, what) => tell(record, `${what}.`)} onClose={() => setOpen(null)} />}
    {open?.kind === "split" && <SplitDialog connection={connection} budget={budget} entry={open.entry} onSaved={(record, what) => tell(record, `${what}. Saved.`)} onClose={() => setOpen(null)} />}
    {open?.kind === "plan" && <PlanDialog connection={connection} make={open.make} action={open.action} onDone={done} onClose={() => setOpen(null)} />}
  </PageLayout>;
}
