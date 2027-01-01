"use client";
import { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState, useSyncExternalStore, type KeyboardEvent } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { ArrowLeft, ChartNoAxesColumn, ClipboardCheck, Download, ListChecks, Plus, Undo2, X } from "lucide-react";
import { PageLayout } from "@/components/layout/PageLayout";
import { Select } from "@/components/ui/select";
import { SearchInput } from "@/components/ui/search-input";
import { Sheet, SheetContent, SheetTitle } from "@/components/ui/sheet";
import { CHOSEN } from "@/components/transactions/filterChips";
import { PickerInsights, pickChips } from "@/components/transactions/PickerInsights";
import { ALL_FILTERS, TransactionFilterBar } from "@/components/transactions/TransactionFilterBar";
import { emptyFilterState, emptyPicks, fetchNoteTags, hasPicks, tagChoices, type PickerConstraints } from "@/components/transactions/transactionPickerQuery";
import { useTransactionReference } from "@/components/transactions/useTransactionReference";
import { Button as PageButton, buttonVariants } from "@/components/ui/button";
import { SyncBanksButton } from "@/features/accounts/components/SyncBanksButton";
import { formatAmount } from "@/features/assets-debt/lib/money";
import { localToday } from "@/features/assets-debt/lib/calendarDate";
import { useBudgetDateFormat } from "@/hooks/useBudgetDateFormat";
import { downloadCsv } from "@/lib/csv";
import { cn } from "@/lib/utils";
import { findFindings, findingsFor, openFindings } from "@/lib/transactions/findings";
import { fetchLedger, ledgerConstraints, type LedgerFilter, type LedgerRow } from "@/lib/transactions/ledger";
import { useTransactionsLink, type LinkOrigin } from "@/lib/transactions/link";
import { payeeLabel, whyNot, type Patch } from "@/lib/transactions/planEdit";
import { COLUMNS, FIRST_COLUMNS, missingIn, sameView, type ColumnKey, type ViewDefinition } from "@/lib/transactions/views";
import { selectActiveInstance, useConnectionStore, type ConnectionInstance } from "@/store/connection";
import { useBalance, useCheckedEntries, useLedger, useNames } from "../hooks/useLedger";
import { useUncategorized } from "../hooks/useUncategorized";
import { useDecisions, useViews } from "../lib/api";
import { withDates } from "../lib/dates";
import { exportRows, linesOf } from "../lib/exportRows";
import { count, deleteJob, editJob, mergeJob, rulesJob, transferJob, unlinkJob, type Context, type JobMaker } from "../lib/jobs";
import { gridRows, selectable, withPicked } from "../lib/rows";
import { begun, notSaved, saved, type Draft } from "../lib/drafts";
import { PartlySaved, saveCell } from "../lib/save";
import { BUILT_IN, emptyFilter, plainView } from "../lib/startingViews";
import { findingsKey, leftToUndo, ledgerKey, reasonsOf, undoChange, type UndoRecord } from "../lib/write";
import type { LedgerEntry } from "@/lib/transactions/ledger";
import { BulkBar } from "./BulkBar";
import type { Move } from "./CellEditor";
import { AddRows, newRow, typedRows, type AddHandle, type EntryStart, type NewRow } from "./AddRows";
import { SplitDialog } from "./EntryDialog";
import { Inspector, PanelHead, type EntryActions } from "./Inspector";
import { PlanDialog } from "./PlanDialog";
import { RegisterGrid, type Cell } from "./RegisterGrid";
import { ReviewPanel } from "./ReviewPanel";
import { ColumnsMenu, ViewBar } from "./ViewBar";
import { Button } from "./controls";

/** Entries that are changed together at most: more than this nobody looks through first. */
const MOST = 500, EXPORT_MOST = 30_000, NOTICE_MS = 12_000, HINT_MS = 6_000;
/** The search has its own place, beside the views. */
const FILTERS = ALL_FILTERS.filter((f) => f !== "search");
type Tab = "list" | "review";
type Given = { title: string; constraints: PickerConstraints; labels?: Record<string, string>; back?: string; /** Asked for from Review. */ review?: boolean };
type Open = { kind: "split"; entry: LedgerEntry } | { kind: "plan"; make: JobMaker; action: string };
type Notice = { text: string; bad?: boolean; /** Says why nothing happened, which is no error, and goes with the next move. */ hint?: boolean; record?: UndoRecord | null };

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

/** What is looked at in a budget. It stays while Bench is open, so that a look at another page does not cost the filters. */
type Look = { def: ViewDefinition; viewId: string; active: Cell | null };
const looks = new Map<string, Look>();
type Starting = Look & { given: Given | null; origin?: LinkOrigin; /** The findings Review is opened for. */ review?: string[] };
/** What another page, or an address with an account, asks to be shown; otherwise what was shown before. */
function starting(connectionId: string, budget: string): Starting {
  const { columns, density } = readKept(), look = (filter: LedgerFilter): Look => ({ viewId: "all", active: null, def: plainView({ filter, ...(columns ? { columns } : {}), ...(density ? { density } : {}) }) });
  const { link, asked } = useTransactionsLink.getState();
  if (asked?.budgetSyncId === budget) return { ...look(emptyFilter(asked.filter)), ...(asked.view ? { viewId: asked.view } : {}), given: null, origin: asked.origin, review: asked.review };
  if (link?.budgetSyncId === budget) {
    const { namedIds, ...rest } = link.constraints, where = namedIds ? (rest.where ? { $and: [rest.where, idsWhere(namedIds)] } : idsWhere(namedIds)) : rest.where;
    return { ...look(emptyFilter({ base: link.base, picks: link.picks, closed: true })), given: { title: link.title, constraints: { ...rest, ...(where ? { where } : {}) }, labels: link.labels, back: link.origin ? undefined : link.back }, origin: link.origin };
  }
  const account = new URLSearchParams(window.location.search).get("account");
  return { ...(account ? look(emptyFilter({ base: emptyFilterState({ accounts: { ids: [account], not: false } }) })) : looks.get(connectionId) ?? look(emptyFilter())), given: null };
}

function Workspace({ connection }: { connection: ConnectionInstance }) {
  const client = useQueryClient(), budgetId = connection.budgetSyncId, [today] = useState(() => localToday()), budget = useNames(), roomy = useRoomy(), format = useBudgetDateFormat();
  const [start] = useState(() => starting(connection.id, budgetId)), [def, setDef] = useState(start.def);
  const [given, setGiven] = useState<Given | null>(start.given), [viewId, setViewId] = useState(start.viewId), /* Review has its own address, so Back and the menu leave it. */ tab: Tab = useSearchParams().get("view") === "review" ? "review" : "list", [reviewed, setReviewed] = useState(false);
  const [origin, setOrigin] = useState(start.origin ?? null), [scope, setScope] = useState<readonly string[] | null>(start.review ?? null);
  if (tab === "review" && !reviewed) setReviewed(true);
  const [selection, setSelection] = useState<ReadonlyMap<string, LedgerRow>>(new Map()), [turned, setTurned] = useState<ReadonlySet<string>>(new Set()), [active, setActive] = useState<Cell | null>(start.active), [editing, setEditing] = useState(false);
  const [drafts, setDrafts] = useState<ReadonlyMap<string, Draft>>(new Map()), [open, setOpen] = useState<Open | null>(null), [notice, setNotice] = useState<Notice | null>(null), [details, setDetails] = useState(() => readKept().details !== false), [sheet, setSheet] = useState(false);
  const [adding, setAdding] = useState<NewRow[] | null>(() => typedRows(connection.id)), addRows = useRef<AddHandle>(null), [charts, setCharts] = useState(false), [advanced, setAdvanced] = useState(!!start.def.filter.base.advanced), [gathering, setGathering] = useState(false);
  useEffect(() => { useTransactionsLink.getState().take(budgetId); }, [budgetId]);
  // Other pages, bank syncs and automations write entries too. What was kept from the last visit is shown at once, and read again behind it.
  useEffect(() => { for (const queryKey of [ledgerKey(connection), findingsKey(connection)]) void client.invalidateQueries({ queryKey }, { cancelRefetch: false }); }, [client, connection]);
  // A list from another page is that page's, and does not replace what was looked at here.
  useEffect(() => { if (!given && !origin) looks.set(connection.id, { def, viewId, active }); }, [connection.id, def, viewId, active, given, origin]);
  const setTab = (to: Tab) => {
    if (to === tab) return;
    const url = new URL(window.location.href); if (to === "review") url.searchParams.set("view", to); else url.searchParams.delete("view");
    window.history.pushState(null, "", url);
  };

  const ledger = useLedger(connection, def.filter, given?.constraints, def.sort, today), uncategorized = useUncategorized(connection, today), views = useViews(budgetId), { entries } = ledger;
  const reference = useTransactionReference(), used = useQuery({ queryKey: ["transactionPickerTags", connection.id], queryFn: () => fetchNoteTags(connection) });
  const tagOptions = useMemo(() => tagChoices(reference.tags, used.data ?? []), [reference.tags, used.data]);
  const context: Context = useMemo(() => ({ connection, client, names: budget.names, today }), [connection, client, budget.names, today]);
  const rows = useMemo(() => gridRows(entries, turned), [entries, turned]), byId = useMemo(() => new Map(entries.flatMap((e) => [[e.id, { row: e as LedgerRow, entry: e }] as const, ...e.lines.map((l) => [l.id, { row: l, entry: e }] as const)])), [entries]);
  const { filter } = def, accountId = filter.base.accounts.ids.length === 1 && !filter.base.accounts.not ? filter.base.accounts.ids[0] : null, balance = useBalance(connection, accountId);

  // ── Views and filters ──
  const own = views.views.find((v) => v.id === viewId), builtIn = BUILT_IN.find((v) => v.id === viewId), /* All with filters is only a filtered list, and Clear all takes them away. */ changed = own ? !sameView(def, own.definition) : !!builtIn && builtIn.id !== "all" && !sameView(plainView({ filter }), plainView({ filter: builtIn.filter }));
  const change = (patch: Partial<ViewDefinition>) => { setDef((d) => ({ ...d, ...patch })); if (patch.columns || patch.density) keep({ ...(patch.columns ? { columns: patch.columns } : {}), ...(patch.density ? { density: patch.density } : {}) }); };
  // What is selected is always in the list, so a change never touches an entry that is out of sight.
  const setFilter = (next: Partial<LedgerFilter>) => { setDef((d) => ({ ...d, filter: { ...d.filter, ...next } })); setSelection(new Map()); };
  const openView = (id: string) => {
    const saved = views.views.find((v) => v.id === id), basic = BUILT_IN.find((v) => v.id === id);
    if (saved) { setDef(saved.definition); setAdvanced(!!saved.definition.filter.base.advanced); } else if (basic) { setDef((d) => ({ ...d, filter: basic.filter })); setAdvanced(false); }
    setViewId(id); setGiven(null); setOrigin(null); setScope(null); setSelection(new Map()); setTab("list");
  };
  // The count in the top bar opens its view here too, while the page is open.
  useEffect(() => useTransactionsLink.subscribe(({ asked }) => { if (asked?.view && asked.budgetSyncId === budgetId) { useTransactionsLink.getState().take(budgetId); openView(asked.view); } }));
  const showIds = (ids: string[], title: string, review = false) => { setDef((d) => ({ ...d, filter: emptyFilter({ closed: true }) })); setViewId(""); setAdvanced(false); setGiven({ title, constraints: { where: idsWhere(ids) }, review }); setSelection(new Map()); setTab("list"); };
  const missing = useMemo(() => (own && reference.ready ? missingIn(def, { accounts: new Set(budget.accounts.map((a) => a.id)), categories: new Set(budget.categories.map((c) => c.id)), payees: new Set(budget.payees.map((p) => p.id)) }) : []), [own, reference.ready, def, budget]);

  /** What is asked for and selected now, for answers that come later. */
  const now = useRef({ filter: def.filter, given, selection });
  useEffect(() => { now.current = { filter: def.filter, given, selection }; }, [def.filter, given, selection]);
  const shown = useRef(ledger);
  useEffect(() => { shown.current = ledger; });

  // What went well is said for a while; Ctrl+Z still takes it back afterwards. What went wrong stays.
  useEffect(() => { if (!notice || notice.bad || notice.text.endsWith("…")) return; const timer = setTimeout(() => setNotice((n) => (n === notice ? null : n)), notice.hint ? HINT_MS : NOTICE_MS); return () => clearTimeout(timer); }, [notice]);

  // ── Saving single cells ──
  const chains = useRef(new Map<string, { turn: object; ends: Promise<LedgerRow> }>()), latest = useRef(byId);
  useEffect(() => { latest.current = byId; }, [byId]);
  /** What was changed in this visit, the last one at the end. */
  const past = useRef<UndoRecord[]>([]);
  const remember = (record: UndoRecord | null) => { if (record?.undo.length) past.current = [...past.current.slice(-49), record]; };
  /** Something failed, and what was written before that can still be taken back. */
  const rescue = (error: unknown) => { if (error instanceof PartlySaved) remember(error.record); };
  const tell = (record: UndoRecord | null, text: string) => { remember(record); setNotice({ text, record: record?.undo.length ? record : null }); };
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
        if (done.changed) tell(done.record, `${done.title}: ${payeeLabel(budget.names, done.row.payeeId)}, ${done.row.date}. Saved.`);
        return done.row;
      } catch (error) {
        rescue(error);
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
  const begin = (cell: Cell | null, /** By the first click on it: one that cannot be edited is only looked at. */ quietly = false) => {
    if (!cell) { setEditing(false); return; }
    const at = byId.get(cell.id);
    if (!at) return;
    const { row, entry } = at;
    // The group is that of the category, so that is what is chosen.
    if (quietly && (cell.column === "group" || cell.column === "account" || cell.column === "cleared")) return;
    if (cell.column === "group") { if (def.columns.includes("category")) begin({ id: cell.id, column: "category" }); else setNotice({ text: "The group is that of the category. Show the Category column to change it.", hint: true }); return; }
    setActive(cell);
    if (cell.column === "account") { setNotice({ text: "An entry cannot be moved to another account from here. In Actual you can.", hint: true }); return; }
    const field = FIELD[cell.column], splitOf = (row.isParent && (field === "amount" || field === "categoryId")) || (row.parentId && field === "amount"), why = whyNot(budget.names, row, field);
    if (quietly && (splitOf || why)) return;
    if (splitOf && !entry.reconciled && !budget.names.accounts.get(row.accountId)?.closed) { setOpen({ kind: "split", entry }); return; }
    if (why) { setNotice({ text: why, hint: true }); return; }
    if (cell.column === "cleared") { save(row, { cleared: !row.cleared }); return; }
    setEditing(true);
  };
  const commit = (row: LedgerRow, column: ColumnKey, patch: Patch | null, move: Move) => {
    if (active?.id === row.id) setEditing(false);
    if (patch) {
      const to = patch.payeeId ? budget.names.payees.get(patch.payeeId)?.transferAccountId : null, field = column === "account" || column === "group" ? null : FIELD[column], why = field && whyNot(budget.names, row, field);
      if (why) setNotice({ text: why, hint: true });
      else if (to) plan(transferJob(context, [row.id], to), "Change");
      else save(row, patch);
    }
    if (move === "stay") return;
    const by = move === "next" ? 1 : -1;
    for (let i = def.columns.indexOf(column) + by; i >= 0 && i < def.columns.length; i += by) { const c = def.columns[i]; if (c !== "account" && c !== "cleared" && c !== "group" && !whyNot(budget.names, row, FIELD[c])) { begin({ id: row.id, column: c }); return; } }
  };
  const undo = async (record: UndoRecord) => {
    setNotice({ text: `Undoing: ${record.title}…` });
    try {
      const outcome = await undoChange(connection, client, record), bad = !outcome.items.every((i) => i.ok);
      // What was refused stays refused, so the next Ctrl+Z goes to the change before it. What never reached Actual can be tried again.
      if (!outcome.items.some((i) => !i.ok && i.unchanged)) past.current = past.current.filter((r) => r.id !== record.id);
      setNotice({ text: bad ? `Not all of it could be undone. ${reasonsOf(outcome).join(" ")}` : `Undone: ${record.title}.`, bad });
    } catch (error) { setNotice({ text: `It was not undone: ${error instanceof Error ? error.message : "Actual could not be reached."}`, bad: true }); }
    finally { if (!leftToUndo(record).length) past.current = past.current.filter((r) => r.id !== record.id); }
  };

  /** One entry is marked at once, as in the list. Undo takes it back. */
  const clearOne = async (entry: LedgerEntry) => {
    setNotice({ text: "Saving…" });
    try { const done = await saveCell(context, client, connection, entry, { cleared: true }); if (done.changed) tell(done.record, `${done.title}: ${payeeLabel(budget.names, entry.payeeId)}, ${entry.date}. Saved.`); else setNotice({ text: "It was cleared already." }); }
    catch (error) { rescue(error); setNotice({ text: `It was not saved: ${error instanceof Error ? error.message : "Actual could not be reached."}`, bad: true }); }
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

  /** Rows for new entries at the top of the list; one more when they are open already. */
  const startAdding = (start: EntryStart) => {
    const known = budget.accounts.filter((a) => !a.closed), from = { ...start, accountId: known.some((a) => a.id === start.accountId) ? start.accountId : known.length === 1 ? known[0].id : null };
    setTab("list"); setSheet(false);
    if (adding && addRows.current) { addRows.current.add(from); return; }
    setAdding([...(adding ?? []), newRow(from)]);
  };
  const endAdding = useCallback(() => { setAdding(null); }, []);
  // While something is added every column has to be there.
  const columns = useMemo(() => (adding ? [...def.columns, ...FIRST_COLUMNS.filter((c) => !def.columns.includes(c))] : def.columns), [adding, def.columns]);

  // The details follow a moment later, so that moving through the list never waits for them.
  const looked = useDeferredValue(active), at = looked ? byId.get(looked.id) : undefined;
  const actions: EntryActions = {
    duplicate: (copy) => startAdding({ accountId: copy.accountId, date: today, copy }), split: (entry) => setOpen({ kind: "split", entry }), categorize: (row, categoryId) => save(row, { categoryId }), remove: (ids) => plan(deleteJob(context, ids), "Delete"),
    transfer: (ids, to) => plan(transferJob(context, ids, to), "Change"), unlink: (id) => plan(unlinkJob(context, id), "Change"), rules: (ids) => plan(rulesJob(context, ids), "Change"),
    showPayee: (id, accountId) => { setGiven(null); setAdvanced(false); setViewId("all"); setFilter(emptyFilter({ closed: true, base: emptyFilterState({ payees: { ids: [id], not: false, none: false }, ...(accountId ? { accounts: { ids: [accountId], not: false } } : {}) }) })); }, show: showIds,
  };
  const named = budget.accounts.length > 0, add = () => { if (named) startAdding({ accountId, date: today }); };
  const toggleDetails = () => { if (!roomy) { setSheet((s) => !s); return; } setDetails((d) => { keep({ details: !d }); return !d; }); };
  // Ctrl+Z works wherever the keyboard is on the page, in Review too, but leaves the text of a field to the browser.
  const undoLast = useRef<() => boolean>(() => false);
  useEffect(() => { undoLast.current = () => { const last = past.current.at(-1); if (last) void undo(last); return !!last; }; });
  useEffect(() => {
    const press = (event: globalThis.KeyboardEvent) => {
      if (!event.key || event.defaultPrevented || event.shiftKey || !(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== "z") return;
      if ((event.target instanceof HTMLElement && (event.target.isContentEditable || event.target.matches("input:not([type=checkbox]), textarea, select"))) || document.querySelector("[role=dialog]")) return;
      if (undoLast.current()) event.preventDefault();
    };
    window.addEventListener("keydown", press);
    return () => window.removeEventListener("keydown", press);
  }, []);
  const onKey = (event: KeyboardEvent, at: { row: LedgerRow; entry: LedgerEntry } | null) => {
    const mod = event.ctrlKey || event.metaKey, key = event.key.toLowerCase();
    if (mod && key === "a") { event.preventDefault(); pick(all, true); }
    else if (event.shiftKey && event.key === "Enter" && at) { event.preventDefault(); toggleDetails(); }
    else if (event.key === "Escape") { if (selection.size) setSelection(new Map()); else setNotice(null); }
    else if (event.key === "Delete" && at) { event.preventDefault(); actions.remove(selection.size ? [...selection.keys()] : [at.entry.id]); }
    else if (!mod && !event.altKey && key === "a") { event.preventDefault(); add(); }
  };
  const onActive = useCallback((cell: Cell) => { setActive(cell); setEditing(false); setNotice((n) => (n?.hint ? null : n)); }, []);
  const done = (record: UndoRecord | null, title: string) => { if (record) tell(record, `${title}. Saved.`); setSelection(new Map()); };

  const { totals } = ledger, money = (minor: number) => <span className="tabular-nums">{formatAmount(minor, 2)}</span>, insight = useMemo(() => ledgerConstraints({ ...ledger.filter, picks: emptyPicks() }, { ...given?.constraints, searchParentIds: ledger.constraints.searchParentIds }), [ledger.filter, ledger.constraints, given]);
  const offBudget = budget.accounts.some((a) => a.offBudget), extraActive = hasPicks(filter.picks) || filter.bank !== "any" || filter.scope !== "all" || filter.closed || filter.uncategorized || filter.scheduled;
  const inspector = at && <Inspector connection={connection} budget={budget} row={at.row} entry={at.entry} actions={actions} onClose={toggleDetails} />;
  const flag = (on: boolean, label: string, off: () => void) => on && <span className="inline-flex h-7 items-center gap-1 rounded-md border border-foreground/30 bg-accent/40 pl-2 text-xs">{label}<button type="button" aria-label={`Remove the filter ${label}`} onClick={off} className="mr-1 inline-flex size-5 items-center justify-center rounded hover:bg-muted"><X className="size-3" aria-hidden /></button></span>;

  /** A total that narrows the list to what is in it, and opens it again. */
  const way = (type: "income" | "expenses", label: string, minor: number) => { const on = filter.base.type === type; return <button type="button" aria-pressed={on} disabled={!!given?.constraints.amountSign} title={on ? "Show money in and money out again" : `Show only money ${label.toLowerCase()}`} onClick={() => setFilter({ base: { ...filter.base, type: on ? "all" : type } })} className={cn("-mx-1.5 rounded border px-1.5 py-0.5 enabled:hover:bg-muted enabled:hover:text-foreground", on ? `${CHOSEN} text-foreground` : "border-transparent underline decoration-dotted underline-offset-4 disabled:no-underline")}>{label} {money(minor)}</button>; };

  // On a small screen the filters take most of it, so the whole page scrolls and the list keeps a height one can work with.
  const list = <div hidden={tab !== "list"} className={cn("min-h-0 flex-1 flex-col overflow-y-auto", tab === "list" && "flex")}>
    <div className="grid shrink-0 gap-2 border-b border-border px-4 py-2">
      <div className="flex flex-wrap items-center gap-2">
      <ViewBar views={views.views} current={viewId} changed={changed} uncategorized={uncategorized.data?.entries} onOpen={openView} busy={views.save.isPending} error={(views.save.error ?? views.remove.error)?.message ?? (views.failed ? "The saved views could not be read." : null)} onReset={() => openView(viewId)} noNew={given ? `A view cannot keep "Only: ${given.title}". Remove it to save the other filters.` : undefined}
        onSave={({ id, name, pinned }, keepDefinition) => views.save.mutate({ id, name, pinned, definition: keepDefinition && own ? own.definition : def }, { onSuccess: (r) => { if (!id) { setViewId(r.id); setGiven(null); } } })} onRemove={(id) => views.remove.mutate(id, { onSuccess: () => openView("all") })} />
      <SearchInput size="sm" className="min-w-64 flex-1" aria-label="Search transactions" placeholder="Search payee, notes, category, account or amount" value={filter.base.search} onValueChange={(search) => setFilter({ base: { ...filter.base, search } })} />
      <div className="flex items-center gap-1.5">
        <Button size="icon-sm" variant="outline" aria-label="Charts" title={charts ? "Hide the charts" : "Show charts"} aria-pressed={charts} onClick={() => setCharts(!charts)}><ChartNoAxesColumn aria-hidden /></Button>
        <ColumnsMenu definition={def} onChange={change} />
        <Button size="icon-sm" variant="outline" aria-label="Export" title="Export this list as CSV" disabled={!ledger.isReady} onClick={() => void saveFile()}><Download aria-hidden /></Button>
      </div>
      </div>
      {missing.length > 0 && <p role="alert" className="text-xs text-destructive">This view names {missing.join(" and ")} that {missing.length === 1 && missing[0].startsWith("1 ") ? "is" : "are"} not in the budget any more, so it may show less than you expect. Correct the filters below and save it again.</p>}
      {given && <div className="flex flex-wrap items-center gap-2 text-xs"><span className="inline-flex h-7 max-w-full items-center gap-1 rounded-md border border-foreground/30 bg-accent/40 pl-2"><span className="truncate">Only: {given.title}</span><button type="button" aria-label="Show all entries again" onClick={() => openView("all")} className="mr-1 inline-flex size-5 items-center justify-center rounded hover:bg-muted"><X className="size-3" aria-hidden /></button></span>{given.back && <Link href={given.back} className="underline underline-offset-2">Go back</Link>}{given.review && <Button size="sm" variant="outline" onClick={() => setTab("review")}><ArrowLeft aria-hidden />Back to possible issues</Button>}</div>}
      <TransactionFilterBar today={today} state={filter.base} onChange={(base) => setFilter({ base })} onClear={() => { setFilter(emptyFilter()); setAdvanced(false); }} offered={FILTERS} constraints={given ? { ...given.constraints, where: undefined } : undefined} lockedLabels={given?.labels}
        reference={{ accountOptions: reference.accountOptions, categoryOptions: reference.categoryOptions, payeeOptions: reference.payeeOptions, tagOptions, names: reference.names }} advancedOpen={advanced} onAdvancedOpen={setAdvanced} extraActive={extraActive}
        extra={<>
          <Select size="sm" className={cn("w-auto", filter.bank !== "any" && CHOSEN)} aria-label="State" value={filter.bank} onValueChange={(bank) => setFilter({ bank: bank as LedgerFilter["bank"] })} options={[{ value: "any", label: "Any state" }, { value: "cleared", label: "Cleared" }, { value: "uncleared", label: "Not cleared" }, { value: "reconciled", label: "Reconciled" }, { value: "unreconciled", label: "Not reconciled" }]} />
          {offBudget && <Select size="sm" className={cn("w-auto", filter.scope !== "all" && CHOSEN)} aria-label="On or off budget" value={filter.scope} onValueChange={(scope) => setFilter({ scope: scope as LedgerFilter["scope"] })} options={[{ value: "all", label: "On and off budget" }, { value: "on", label: "On budget" }, { value: "off", label: "Off budget" }]} />}
          {budget.accounts.some((a) => a.closed) && <Select size="sm" className={cn("w-auto", filter.closed && CHOSEN)} aria-label="Closed accounts" value={filter.closed ? "yes" : "no"} onValueChange={(v) => setFilter({ closed: v === "yes" })} options={[{ value: "no", label: "Without closed accounts" }, { value: "yes", label: "With closed accounts" }]} />}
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
          : <RegisterGrid rows={rows} columns={columns} adding={adding && <AddRows ref={addRows} connection={connection} budget={budget} columns={columns} start={adding} onSaved={(record, what) => tell(record, `${what}.`)} onClose={endAdding} />} density={def.density} budget={budget} sort={def.sort} onSort={(sort) => change({ sort })} selected={selected} onSelect={pick} onSelectAll={(on) => (on ? pick(all, true) : setSelection(new Map()))} allSelected={all.length > 0 && (selection.size >= MOST || all.every((r) => selected.has(r.id)))}
            active={active} onActive={onActive} editing={editing} onEdit={begin} onCommit={commit} drafts={drafts} onTurn={(id) => setTurned((t) => { const next = new Set(t); if (!next.delete(id)) next.add(id); return next; })} onDetails={() => { if (roomy) { setDetails(true); keep({ details: true }); } else setSheet(true); }} onNearEnd={ledger.loadMore} onKey={onKey} stale={ledger.isStale}
            empty={<div className="p-10 text-center text-muted-foreground">{ledger.isPending || ledger.hasMore ? "Reading the transactions…" : viewId === "uncategorized" && !changed ? "Everything has a category." : <>No results match your filters. <Button size="xs" variant="link" onClick={() => openView("all")}>Show all</Button></>}</div>} />}
        <div className="flex min-h-9 shrink-0 flex-wrap items-center gap-x-4 gap-y-1 border-t border-border px-4 py-1.5 text-xs text-muted-foreground lg:flex-nowrap lg:whitespace-nowrap">
          <span>{totals === undefined ? (ledger.totalsFailed ? "The totals could not be read." : "Adding up…") : totals === null ? "Too many entries to add up with these filters." : <><span className="font-medium text-foreground tabular-nums">{totals.entries.toLocaleString("en-US")}</span> {totals.entries === 1 ? "entry" : "entries"}{totals.lines !== totals.entries ? `, ${totals.lines.toLocaleString("en-US")} with the lines of splits` : ""}</>}</span>
          {totals && <>{way("income", "In", totals.inMinor)}{way("expenses", "Out", totals.outMinor)}<span>Net <span className="font-medium text-foreground">{money(totals.inMinor + totals.outMinor)}</span></span></>}
          {accountId && balance.data && <span className="border-l border-border pl-4">Balance <span className="font-medium text-foreground">{money(balance.data.total)}</span>, cleared {money(balance.data.cleared)}, not cleared {money(balance.data.total - balance.data.cleared)}</span>}
          <span role="status" className="ml-auto flex min-w-0 items-center gap-2">{waiting ? "Saving…" : tab === "list" && notice && <NoticeLine notice={notice} onUndo={(r) => void undo(r)} onClose={() => setNotice(null)} />}</span>
        </div>
      </div>
      {roomy && details && <div className="w-[360px] shrink-0 border-l border-border">{inspector || <aside aria-label="Details of the entry" className="text-xs"><PanelHead onClose={toggleDetails} /><p className="p-3 text-muted-foreground">Choose an entry to see its details, what else this payee took and the rules that fit. A click or Enter edits a cell, Space selects, A adds an entry, Shift+Enter hides this panel.</p></aside>}</div>}
    </div>
  </div>;

  const left = checked.data && choices.decisions ? openOnes.length : 0; const asked = scope && findingsFor(scope), here = left && asked ? openOnes.filter(asked).length : left;
  return <PageLayout scrollManaged title="Transactions" header={tab === "review" ? <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-border px-4 py-2"><PageButton size="sm" variant="outline" onClick={() => setTab("list")}><ArrowLeft aria-hidden />Transactions</PageButton><h1 className="text-sm font-semibold">Possible issues</h1>{here > 0 && <span role="status" className="ml-auto text-xs text-muted-foreground tabular-nums">{here.toLocaleString("en-US")} left</span>}</div> : undefined} actions={<>
    <PageButton size="sm" variant="outline" title="Possible duplicates, unlinked transfers, unusual amounts and other things to check" onClick={() => setTab("review")}><ListChecks aria-hidden />Possible issues{left > 0 && <span className="text-muted-foreground tabular-nums">{left.toLocaleString("en-US")}</span>}</PageButton>
    <SyncBanksButton />
    <Link href="/reconciliation" className={cn(buttonVariants({ variant: "outline", size: "sm" }))}><ClipboardCheck aria-hidden />Import or reconcile</Link>
    <PageButton size="sm" disabled={!named} onClick={add}><Plus aria-hidden />Add Transaction</PageButton>
  </>}>
    {(origin || (scope && tab === "review")) && <nav aria-label="Where you came from" className="flex shrink-0 flex-wrap items-center gap-x-2 gap-y-1 border-b border-border bg-muted/40 px-4 py-1.5 text-xs">
      {origin && <><Link href={origin.back} className="inline-flex items-center gap-1 font-medium underline-offset-2 hover:underline"><ArrowLeft className="size-3.5" aria-hidden />Back to {origin.to}</Link><span className="text-muted-foreground" aria-hidden>/</span><span className="min-w-0 text-muted-foreground">{origin.about}</span></>}
      {scope && tab === "review" && <Button size="xs" variant="ghost" className="ml-auto" onClick={() => setScope(null)}>Show all possible issues</Button>}
    </nav>}
    {/* Only hidden meanwhile, so that it is where it was left. */}{list}
    {tab === "review" && <ReviewPanel key={scope ? "asked" : "all"} scoped={!!scope} findings={asked ? findings.filter(asked) : findings} open={asked ? openOnes.filter(asked) : openOnes} decisions={choices.decisions ?? []} entries={checkedById} budget={budget} today={today} more={!!checked.data?.more} most={MOST} pending={checked.isPending || (!choices.decisions && !choices.failed)} error={checked.error?.message ?? (choices.failed ? "What you decided before could not be read." : null)} onRetry={() => { if (checked.isError) void checked.refetch(); if (choices.failed) choices.retry(); }} deciding={choices.decide.isPending || choices.reopen.isPending} decideError={(choices.decide.error ?? choices.reopen.error)?.message ?? null}
        onDecide={(d) => choices.decide.mutate(d)} onReopen={(keys) => void (async () => { for (const key of keys) await choices.reopen.mutateAsync(key); })().catch(() => undefined)} actions={{ show: (ids, title) => showIds(ids, title, true), merge: (ids) => plan(mergeJob(context, ids), "Merge"), link: ([out, side], to) => plan(transferJob(context, [out], to, side), "Link"), clear: (ids) => { const one = ids.length === 1 && checkedById.get(ids[0]); if (one) void clearOne(one); else plan(editJob(context, ids.slice(0, MOST), { cleared: true }), "Clear"); }, split: (entry) => setOpen({ kind: "split", entry }) }} />}
    {tab !== "list" && notice && <div role="status" className="flex shrink-0 items-center justify-end gap-2 border-t border-border px-4 py-1.5 text-xs"><NoticeLine notice={notice} onUndo={(r) => void undo(r)} onClose={() => setNotice(null)} /></div>}
    {!roomy && <Sheet open={sheet && !!at} onOpenChange={setSheet}><SheetContent showCloseButton={false} className="w-full gap-0 p-0 sm:max-w-md"><SheetTitle className="sr-only">Details of the entry</SheetTitle>{inspector}</SheetContent></Sheet>}
    {open?.kind === "split" && <SplitDialog connection={connection} budget={budget} entry={open.entry} onSaved={(record, what) => tell(record, `${what}. Saved.`)} onClose={() => setOpen(null)} />}
    {open?.kind === "plan" && <PlanDialog connection={connection} make={open.make} action={open.action} onWritten={(record, title) => tell(record, `${title}, a part of it. Saved.`)} onDone={done} onClose={() => setOpen(null)} />}
  </PageLayout>;
}

function NoticeLine({ notice, onUndo, onClose }: { notice: Notice; onUndo: (record: UndoRecord) => void; onClose: () => void }) {
  const text = withDates(notice.text, useBudgetDateFormat());
  return <><span className={cn("min-w-0 truncate", notice.bad ? "text-destructive" : "text-foreground")} title={text}>{text}</span>{notice.record && <Button size="xs" variant="outline" onClick={() => onUndo(notice.record!)}><Undo2 aria-hidden />Undo</Button>}<Button size="icon-xs" variant="ghost" aria-label="Dismiss this message" title="Dismiss" onClick={onClose}><X aria-hidden /></Button></>;
}
