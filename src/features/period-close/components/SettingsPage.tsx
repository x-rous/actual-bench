"use client";
import { useEffect, useRef, useState, type ReactNode } from "react";
import Link from "next/link";
import { ArchiveRestore, ArrowDown, ArrowLeft, ArrowUp, Landmark, ListChecks, Plus, SlidersHorizontal, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { SearchInput } from "@/components/ui/search-input";
import { Select } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { accountClassLabel } from "@/lib/account-class";
import { billDays, targetOf } from "@/lib/period-close/days";
import { MAX_TASKS, newTask, type ClosingPreference, type CloseSettings, type PeriodCloseState, type CloseTask } from "@/lib/period-close/model";
import { generateId } from "@/lib/uuid";
import type { ConnectionInstance } from "@/store/connection";
import { useBackupRules } from "../hooks/useCloseBackup";
import { addMonths, formatDay } from "@/lib/financial-insights/period";
import { balanceRows, count, isBankAccount, reasonOf } from "../lib/checks";
import { dayInFull, monthName } from "../lib/months";
import type { PlanningLook } from "../lib/snapshot";
import { dueWords, frequencyWords, KIND_LABEL, scheduleWords, type TaskResult } from "../lib/tasks";
import type { AccountsRead, CloseAccount } from "../lib/reads";
import { planningWords } from "../lib/planningWords";
import { yearEnds, yearEndTasks } from "../lib/yearEnd";
import { Checklist, type Item } from "./Checklist";
import { Details } from "./Details";
import { Band, Figures, Split } from "./parts";
import { TONE } from "./shared";
import { TaskEditor } from "./TaskEditor";

export type SettingsPart = "general" | "accounts" | "tasks" | "backup";
type Props = { connection: ConnectionInstance; settings: CloseSettings; revision: number; accounts: readonly CloseAccount[] | undefined; /** What they held in the month, to say which are left out of it. */ used: AccountsRead | undefined; /** Why the accounts could not be read. */ accountsProblem: string | null; /** The part to begin at. */ at: SettingsPart; /** The month on the page. */ month: string; today: string; /** The days of the card bills each month was closed with. They do not move with the target. */ recorded: PeriodCloseState["recorded"]; onTest: (task: CloseTask, month: string, tags: boolean, skipCards: boolean) => Promise<TaskResult>; onPreviewTags: (skipCards: boolean) => Promise<PlanningLook>; onSave: (settings: CloseSettings, revision: number) => Promise<unknown>; /** Whether something is not saved yet. */ onDirty: (dirty: boolean) => void; /** Asks first where something would be lost. */ ask: (then: () => void) => void; onClose: () => void };
const COLUMNS = "@xl:grid-cols-[minmax(0,1fr)_9rem_7rem_7rem]", hint = "text-xs text-muted-foreground";
/** The same settings, however they were reached. */
const same = (a: CloseSettings, b: CloseSettings) => { const of = (s: CloseSettings) => JSON.stringify([[...s.include].sort(), [...s.exclude].sort(), [...s.reconcile].sort(), s.tasks, s.backup.after, s.backup.policyId, s.closing, s.planningTags, s.planningSkipCards]); return of(a) === of(b); };

const ALL = [{ id: "general", title: "General", icon: SlidersHorizontal }, { id: "accounts", title: "Accounts", icon: Landmark }, { id: "tasks", title: "Custom tasks", icon: ListChecks }, { id: "backup", title: "Backup", icon: ArchiveRestore }] as const;
/** When to be done, which accounts are checked, the user's tasks, and what the closing dialog starts with. Nothing is kept until Save. */
export function SettingsPage({ connection, settings, revision, accounts, used, accountsProblem, at, month, today, recorded, onTest, onPreviewTags, onSave, onDirty, ask, onClose }: Props) {
  // As it was when the page was opened: what another tab saved meanwhile is not written over.
  const [from] = useState({ settings, revision }), [draft, setDraft] = useState(settings), [part, setPart] = useState(at), [saving, setSaving] = useState(false), [problem, setProblem] = useState<string | null>(null), [task, setTask] = useState<{ task: CloseTask; isNew: boolean } | null>(null), [typing, setTyping] = useState(false);
  const set = (more: Partial<CloseSettings>) => { setDraft((d) => ({ ...d, ...more })); setProblem(null); }, dirty = !same(draft, from.settings), back = () => { setTask(null); setTyping(false); }, keep = (next: CloseTask, isNew: boolean) => { set({ tasks: isNew ? [...draft.tasks, next] : draft.tasks.map((t) => (t.id === next.id ? next : t)) }); back(); };
  useEffect(() => { onDirty(dirty || typing); }, [dirty, typing, onDirty]);
  const save = async () => {
    setSaving(true); setProblem(null);
    try { await onSave(draft, from.revision); onClose(); } catch (error) { setProblem(error instanceof Error ? error.message : "The settings could not be saved."); setSaving(false); }
  };
  const words: Record<SettingsPart, string> = { general: "", accounts: accounts ? `${accounts.filter((a) => isVerified(a, draft)).length} to verify` : "", tasks: String(draft.tasks.length), backup: draft.backup.after ? "On" : "Off" };
  const go = (to: SettingsPart) => { const on = () => { back(); setPart(to); }; if (typing) ask(on); else on(); };
  return (
    <Split list={<Checklist label="Settings" selected={part} onSelect={go} groups={[{ id: "settings", title: "Settings", items: ALL.map(({ id, title, icon }): Item<SettingsPart> => ({ id, title, look: { icon, tone: TONE.quiet }, word: words[id] })) }]}
      top={<button type="button" disabled={saving} onClick={() => ask(onClose)} className="flex h-12 w-full items-center gap-2 px-4 text-left text-[13px] outline-none hover:bg-muted/50 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"><ArrowLeft className="size-4" aria-hidden />Back to {monthName(month)}</button>} />}>
      {task ? <TaskEditor key={task.task.id} task={task.task} isNew={task.isNew} month={month} tags={draft.planningTags} onTest={(t, m) => onTest(t, m, draft.planningTags, draft.planningSkipCards)} saveLabel="Keep task" saveNote="Kept here. Press Save settings afterwards to save it." onSave={(next) => keep(next, task.isNew)} onCancel={back} onDirty={setTyping} />
        : <Details sticky title={ALL.find((p) => p.id === part)!.title} summary="For this budget, in every month that is not closed" actions={<>
          {problem ? <p role="alert" className="text-[13px] text-destructive">Not saved: {problem}</p> : dirty && <p className="text-xs text-muted-foreground">Unsaved changes</p>}
          <Button size="sm" variant="outline" disabled={saving} onClick={() => ask(onClose)}>Cancel</Button><Button size="sm" disabled={saving || !dirty} onClick={() => void save()}>Save settings</Button></>}>
          {/* What is changed while it is being saved would be lost when the page closes. */}
          <div inert={saving}>
            {part === "general" && <General draft={draft} set={set} month={month} today={today} recorded={recorded} onPreviewTags={onPreviewTags} />}
            {part === "accounts" && <Accounts draft={draft} accounts={accounts} used={used} month={month} problem={accountsProblem} set={set} />}
            {part === "tasks" && <Tasks draft={draft} set={set} month={month} today={today} onEdit={(t) => setTask({ task: t, isNew: false })} onAdd={() => setTask({ task: newTask(generateId(), "", month), isNew: true })} />}
            {part === "backup" && <Backup connection={connection} draft={draft} set={set} />}
          </div>
        </Details>}
    </Split>
  );
}
const isVerified = (a: CloseAccount, draft: CloseSettings) => !draft.exclude.includes(a.id) && (draft.include.includes(a.id) || (!a.closed && isBankAccount(a.accountClass)));
const Body = ({ children }: { children: ReactNode }) => <div className="space-y-3 border-b border-border px-4 py-3.5 text-[13px]">{children}</div>;

type Part = { draft: CloseSettings; set: (more: Partial<CloseSettings>) => void };
const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"], MONTH_DAYS = Array.from({ length: 31 }, (_, i) => ({ value: String(i + 1), label: String(i + 1) }));
function General({ draft: { closing, planningTags, planningSkipCards }, set, month, today, recorded, onPreviewTags }: Part & Pick<Props, "month" | "today" | "recorded" | "onPreviewTags">) {
  const [preview, setPreview] = useState<{ words: string } | "reading" | null>(null), shown = month < today.slice(0, 7) ? month : addMonths(today.slice(0, 7), -1), target = targetOf(closing, shown), bills = billDays(shown, closing, recorded).through;
  const kinds: { value: ClosingPreference["kind"]; label: string; start: ClosingPreference }[] = [{ value: "manual", label: "Whenever I'm ready", start: { kind: "manual" } }, { value: "day", label: "On a fixed day of the following month", start: { kind: "day", day: 7 } }, { value: "weekday", label: "On a specific day of the week after a date", start: { kind: "weekday", after: 7, weekday: 0 } }];
  const previewRequest = useRef(0);
  const look = async () => {
    const request = ++previewRequest.current;
    setPreview("reading");
    let words: string;
    try {
      const { data, problem } = await onPreviewTags(planningSkipCards);
      words = data ? planningWords({ in: data.in.length, out: data.out.length, conflicts: data.conflicts.length }) : problem ?? "";
    } catch (error) { words = reasonOf(error); }
    if (request === previewRequest.current) setPreview({ words });
  };
  return (
    <>
      <fieldset aria-labelledby="closing-day"><Band id="closing-day" title="When do you want to be done with a month?" /><div className="space-y-2 border-b border-border px-4 py-3 text-[13px]">
        {kinds.map((k) => <div key={k.value} className="flex min-h-7 flex-wrap items-center gap-2"><label className="flex items-center gap-2"><input type="radio" name="closing" className="size-4 accent-primary" checked={closing.kind === k.value} onChange={() => set({ closing: k.start })} />{k.label}</label>
          {k.value === "day" && closing.kind === "day" && <Select size="sm" className="w-20" aria-label="Day of the month after" value={String(closing.day)} options={MONTH_DAYS} onValueChange={(v) => set({ closing: { kind: "day", day: Number(v) } })} />}
          {k.value === "weekday" && closing.kind === "weekday" && <><Select size="sm" className="w-32" aria-label="Weekday" value={String(closing.weekday)} options={WEEKDAYS.map((label, i) => ({ value: String(i), label }))} onValueChange={(v) => set({ closing: { ...closing, weekday: Number(v) } })} /><span className="text-muted-foreground">after day</span><Select size="sm" className="w-20" aria-label="After day" value={String(closing.after)} options={MONTH_DAYS} onValueChange={(v) => set({ closing: { ...closing, after: Number(v) } })} /></>}</div>)}
        </div>
        <div role="status"><Figures items={[{ label: `Target for ${monthName(shown)}`, value: target ? dayInFull(target) : "None" }, { label: "Card bills and loan repayments counted", value: `Up to ${dayInFull(bills)}` }]} /></div>
        <p className="border-b border-border px-4 py-2.5 text-xs text-muted-foreground">A target, not a deadline. Nothing closes by itself, and you can close a month earlier or later. The month still ends on its last day. Card bills and loan repayments due a little after it count for it up to the target, or for 7 days without one. Months that were closed keep their own days.</p>
      </fieldset>
      <section aria-labelledby="month-tags">
        <Band id="month-tags" icon={<Switch checked={planningTags} onCheckedChange={(on) => set({ planningTags: on })} aria-labelledby="month-tags" />} title="Month tags in notes" />
        <Body><p className="text-muted-foreground">An entry of {formatDay(`${addMonths(shown, 1)}-02`)} with <code>#{shown} Electricity</code> in its notes is listed with {monthName(shown)}. Your tasks can look for such entries too. Dates, balances, the budget and card statements do not change.</p>
        <label className="flex items-start gap-2"><Checkbox className="mt-0.5" checked={planningSkipCards} disabled={!planningTags} onCheckedChange={(on) => { previewRequest.current++; set({ planningSkipCards: on }); setPreview(null); }} /><span>Leave out credit card accounts<span className="block text-xs text-muted-foreground">On a card, a month tag names the statement, as the Credit Cards page reads it.</span></span></label>
        <div className="flex flex-wrap items-center gap-2"><Button size="sm" variant="outline" className="font-normal" disabled={preview === "reading"} onClick={() => void look()}>Preview {monthName(month)}</Button><span role="status">{preview === "reading" ? "Reading…" : preview?.words}</span></div></Body>
      </section>
    </>
  );
}

const typeOf = (a: CloseAccount) => (a.accountClass ? accountClassLabel(a.accountClass) : "Unclassified");
type Show = "all" | "chosen" | "bank";
function Accounts({ draft, accounts, used, month, problem, set }: Part & Pick<Props, "accounts" | "used" | "month"> & { problem: string | null }) {
  const [term, setTerm] = useState(""), [show, setShow] = useState<Show>("all"), [closed, setClosed] = useState(false);
  const verified = (a: CloseAccount) => isVerified(a, draft), reconciled = (a: CloseAccount) => draft.reconcile.includes(a.id), chosen = (a: CloseAccount) => verified(a) || reconciled(a);
  // What was chosen when the panel was opened comes first, then what Bench suggests. They stay where they are while boxes are ticked.
  const [at] = useState(() => new Map((accounts ?? []).map((a) => [a.id, draft.include.includes(a.id) || reconciled(a) ? 0 : isBankAccount(a.accountClass) ? 1 : 2])));
  if (!accounts) return <p className="px-4 py-3 text-[13px] text-muted-foreground">{problem ? `The accounts could not be read: ${problem}` : "The accounts are being read…"}</p>;
  const verify = (some: readonly CloseAccount[], on: boolean) => { const rest = (ids: string[]) => ids.filter((id) => !some.some((a) => a.id === id)), ids = (by: (a: CloseAccount) => boolean) => some.filter(by).map((a) => a.id); set({ include: [...rest(draft.include), ...ids((a) => on && (draft.include.includes(a.id) || a.closed || !isBankAccount(a.accountClass)))], exclude: [...rest(draft.exclude), ...ids((a) => !on && isBankAccount(a.accountClass))] }); };
  const reconcile = (some: readonly CloseAccount[], on: boolean) => set({ reconcile: [...draft.reconcile.filter((id) => !some.some((a) => a.id === id)), ...(on ? some.map((a) => a.id) : [])] });
  const wanted = term.trim().toLocaleLowerCase(), names = new Map<string, number>();
  for (const a of accounts) names.set(a.name, (names.get(a.name) ?? 0) + 1);
  const listed = accounts.filter((a) => (closed || !a.closed || chosen(a)) && (show === "all" || (show === "chosen" ? chosen(a) : isBankAccount(a.accountClass))) && (!wanted || `${a.name} ${a.group ?? ""}`.toLocaleLowerCase().includes(wanted))).sort((a, b) => typeOf(a).localeCompare(typeOf(b)) || a.name.localeCompare(b.name));
  const parts = ["Chosen by you", "Suggested by type", "Other accounts"].map((title, i) => ({ title, list: listed.filter((a) => (at.get(a.id) ?? 2) === i) })).filter((p) => p.list.length), toVerify = accounts.filter(verified).length, inMonth = used ? balanceRows(used, draft, []).length : toVerify, untyped = accounts.filter((a) => !a.closed && !a.accountClass).length, banks = accounts.filter((a) => !a.closed && isBankAccount(a.accountClass));
  return (
    <>
      <Body><div className={hint}><p><strong className="font-medium text-foreground">Verify balance</strong> compares the balance at the end of the month with your bank. Checking and Savings accounts are chosen by themselves, and left out in months in which they are empty and unused.</p><p className="mt-1"><strong className="font-medium text-foreground">Fully reconciled</strong> expects every entry up to the end of the month to be reconciled in Actual. The two do not depend on each other.</p></div>
      <div className="flex flex-wrap items-center gap-2">
        <SearchInput size="sm" className="min-w-48 flex-1" aria-label="Search accounts" placeholder="Search accounts" value={term} onValueChange={setTerm} />
        <Select size="sm" className="w-auto" aria-label="Accounts shown" value={show} onValueChange={(v) => setShow(v as Show)} options={[{ value: "all", label: "All accounts" }, { value: "chosen", label: "Chosen" }, { value: "bank", label: "Checking and Savings" }]} />
        <label className="flex items-center gap-1.5 text-[13px]"><Checkbox checked={closed} onCheckedChange={setClosed} />Closed accounts</label>
      </div>
      <div className="flex flex-wrap items-center gap-2"><p role="status" className="text-[13px]">{toVerify} to verify · {accounts.filter(reconciled).length} to be fully reconciled</p>
        <Button size="xs" variant="outline" className="ml-auto font-normal" disabled={banks.every(reconciled)} title="Ticks Fully reconciled for every open Checking and Savings account" onClick={() => reconcile(banks, true)}>Require reconciliation for all bank accounts</Button></div>
      {inMonth < toVerify && <p className={hint}>In {monthName(month)} it is {inMonth}: {count(toVerify - inMonth, "account")} had no balance and no entries, and {toVerify - inMonth === 1 ? "is" : "are"} left out.</p>}
      {untyped > 0 && <p className={hint}>{count(untyped, "account")} {untyped === 1 ? "has" : "have"} no type, so Bench cannot suggest {untyped === 1 ? "it" : "them"}. <Link href="/accounts" className="underline underline-offset-2">Set types in Accounts</Link></p>}
      {listed.length > 0 && <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground"><span>The {count(listed.length, "account")} listed:</span>{([["Verify balance", verify, verified], ["Fully reconciled", reconcile, reconciled]] as const).map(([name, change, is]) => <span key={name} className="flex items-center gap-1">{name}<Button size="xs" variant="outline" className="font-normal" aria-label={`${name}: select all listed`} disabled={listed.every(is)} onClick={() => change(listed, true)}>Select</Button><Button size="xs" variant="outline" className="font-normal" aria-label={`${name}: clear all listed`} disabled={!listed.some(is)} onClick={() => change(listed, false)}>Clear</Button></span>)}</div>}
      </Body>
      {!parts.length && <p className="py-4 text-center text-[13px] text-muted-foreground">No account fits.</p>}
      {parts.map(({ title, list }) => (
        <section key={title} aria-label={title}>
          <div className={`grid min-h-9 items-center gap-x-3 border-b border-border bg-muted/60 px-4 text-xs text-muted-foreground ${COLUMNS}`}><h3 className="text-sm font-semibold text-foreground">{title} <span className="font-normal text-muted-foreground tabular-nums">{list.length}</span></h3><span aria-hidden className="hidden @xl:block">Type</span><span aria-hidden className="hidden text-center @xl:block">Verify balance</span><span aria-hidden className="hidden text-center @xl:block">Fully reconciled</span></div>
          <ul className="divide-y divide-border/60 border-b border-border text-[13px]">{list.map((a) => (
            <li key={a.id} className={`grid items-center gap-x-3 gap-y-1 px-4 py-1.5 ${COLUMNS}`}>
              <span className="min-w-0 break-words">{a.name}{(names.get(a.name) ?? 0) > 1 && a.group && <span className="text-muted-foreground"> · {a.group}</span>}{a.closed && <span className="text-muted-foreground"> (closed)</span>}</span>
              <span className="text-xs text-muted-foreground">{typeOf(a)}</span>
              <label className="flex items-center gap-2 @xl:justify-center"><Checkbox checked={verified(a)} aria-label={`Verify balance: ${a.name}`} onCheckedChange={(on) => verify([a], on)} /><span aria-hidden className="@xl:hidden">Verify balance</span></label>
              <label className="flex items-center gap-2 @xl:justify-center"><Checkbox checked={reconciled(a)} aria-label={`Fully reconciled: ${a.name}`} onCheckedChange={(on) => reconcile([a], on)} /><span aria-hidden className="@xl:hidden">Fully reconciled</span></label>
            </li>
          ))}</ul>
        </section>
      ))}
    </>
  );
}

function Tasks({ draft: { tasks }, set, month, today, onEdit, onAdd }: Part & Pick<Props, "month" | "today"> & { onEdit: (task: CloseTask) => void; onAdd: () => void }) {
  const move = (at: number, by: number) => { const next = [...tasks]; [next[at], next[at + by]] = [next[at + by], next[at]]; set({ tasks: next }); }, [going, setGoing] = useState<string | null>(null);
  const ends = yearEnds(month, today), [lastMonth, setLastMonth] = useState<string | null>(null), missing = yearEndTasks(tasks, lastMonth ?? ends.december, generateId), room = tasks.length + missing.length <= MAX_TASKS;
  const grid = "grid grid-cols-[2rem_minmax(0,1fr)_auto] items-center gap-x-3 gap-y-0.5 @xl:grid-cols-[2.25rem_minmax(0,1fr)_7.5rem_7rem_7rem_4.75rem]";
  return (
    <>
      <div className="flex flex-wrap items-center gap-x-6 gap-y-2 border-b border-border px-4 py-3"><p className={`${hint} min-w-0 flex-1 basis-96`}>To leave a task out of one month, skip it on the page. Turn it off here to leave it out of every month that is not closed, and on again when you need it. Edit it to change what it looks for or when it is due. Closed months keep the tasks they were closed with.</p><div className="flex flex-wrap gap-2"><Button size="sm" variant="outline" className="font-normal" disabled={!missing.length || !room || !!lastMonth} title={!missing.length ? "They are all in the list" : !room ? `There can be ${MAX_TASKS} tasks` : undefined} onClick={() => setLastMonth(ends.december)}>Add year-end tasks</Button><Button size="sm" variant="outline" className="font-normal" disabled={tasks.length >= MAX_TASKS} onClick={onAdd}><Plus />Add task</Button></div></div>
      {lastMonth && missing.length > 0 && <div role="group" aria-label="Year-end tasks" className="space-y-2 border-b border-border bg-muted/40 px-4 py-3 text-[13px]">
        <div className="flex flex-wrap items-center gap-2"><span>My year ends in</span><Select size="sm" className="w-44" aria-label="My year ends in" value={lastMonth} onValueChange={setLastMonth} options={ends.months.map((m) => ({ value: m, label: monthName(m) }))} />
          <span className="ml-auto flex gap-2"><Button size="sm" variant="outline" className="font-normal" onClick={() => setLastMonth(null)}>Cancel</Button><Button size="sm" disabled={!room} onClick={() => { set({ tasks: [...tasks, ...missing] }); setLastMonth(null); }}>Add {count(missing.length, "task")}</Button></span></div>
        <p className={hint}>{missing.map((t) => t.name).join(", ")}. They come back in that month every year, and you can edit or delete them like any other task.</p></div>}
      {!tasks.length && <p className="px-4 py-3 text-[13px] text-muted-foreground">No tasks yet. Add what you do for a month, such as paying a card or checking what others owe you.</p>}
      {tasks.length > 0 && <div><div aria-hidden className={`hidden border-b border-border bg-muted/40 px-4 py-1.5 text-xs font-medium text-muted-foreground @xl:grid ${grid}`}><span>Use</span><span>Name</span><span>Completion</span><span>Frequency</span><span>Due</span><span /></div>
        <ul className="divide-y divide-border/60 border-b border-border text-[13px]">{tasks.map((t, i) => (
          <li key={t.id} className={`px-4 py-1.5 ${grid}`}>
            <Switch checked={t.enabled} onCheckedChange={(enabled) => set({ tasks: tasks.map((x) => (x.id === t.id ? { ...x, enabled } : x)) })} aria-label={`Use ${t.name}`} />
            <button type="button" className="min-w-0 rounded-sm text-left break-words underline-offset-2 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring" aria-label={`Edit ${t.name}`} onClick={() => onEdit(t)}>{t.name}</button>
            <span className="order-last col-span-2 col-start-2 text-xs text-muted-foreground @xl:order-none @xl:col-span-1 @xl:col-start-auto">{KIND_LABEL[t.completion.kind]}<span className="@xl:hidden"> · {scheduleWords(t)}</span></span>
            <span className="hidden text-xs text-muted-foreground @xl:block">{frequencyWords(t)}</span><span className="hidden text-xs text-muted-foreground @xl:block">{dueWords(t)}</span>
            <span className="flex justify-end"><Button size="icon-xs" variant="ghost" aria-label={`Move ${t.name} up`} disabled={!i} onClick={() => move(i, -1)}><ArrowUp /></Button>
              <Button size="icon-xs" variant="ghost" aria-label={`Move ${t.name} down`} disabled={i === tasks.length - 1} onClick={() => move(i, 1)}><ArrowDown /></Button>
              <Button size="icon-xs" variant="ghost" aria-label={`Delete ${t.name}`} onClick={() => setGoing(t.id)}><Trash2 /></Button></span>
            {going === t.id && <div role="alert" className="order-last col-span-full flex flex-wrap items-center gap-2 bg-amber-500/10 px-3 py-1.5"><span className="mr-auto">Delete {t.name}? It leaves every month that is not closed.</span><Button size="xs" variant="outline" onClick={() => setGoing(null)}>Keep it</Button><Button size="xs" variant="destructive" onClick={() => { setGoing(null); set({ tasks: tasks.filter((x) => x.id !== t.id) }); }}>Delete task</Button></div>}
          </li>
        ))}</ul></div>}
    </>
  );
}

function Backup({ connection, draft: { backup }, set }: Part & { connection: ConnectionInstance }) {
  const rules = useBackupRules(connection, true), rule = rules.data?.find((r) => r.id === backup.policyId), gone = !!backup.policyId && !!rules.data && !rule;
  if (rules.isPending) return <p className="px-4 py-3 text-[13px] text-muted-foreground">The backup rules are being read…</p>;
  if (rules.isError) return <p className="px-4 py-3 text-[13px] text-destructive">The backup rules could not be read: {rules.error.message}</p>;
  if (!rules.data.length) return <p className="px-4 py-3 text-[13px] text-muted-foreground">No backup rule covers this budget. <Link href="/backups" className="underline underline-offset-2">Set one up in Backups</Link>, and it can run once a month is closed.</p>;
  return (
    <Body>
      <p className={hint}>A backup is never needed to close a month, and one that fails leaves the month closed. You can still change it each time.</p>
      <label className="flex items-center gap-2"><Checkbox checked={backup.after} onCheckedChange={(after) => set({ backup: { after, policyId: backup.policyId ?? (rules.data.length === 1 ? rules.data[0].id : null) } })} />Create a backup when I close a month</label>
      {gone && backup.after && <p role="alert" className={TONE.look}>The rule you chose is gone or switched off. Choose another one, or no backup is made.</p>}
      <dl className="grid grid-cols-[6rem_minmax(0,1fr)] items-center gap-x-3 gap-y-2"><dt className="text-muted-foreground">Rule</dt><dd><Select size="sm" className="w-72" disabled={!backup.after} aria-label="Backup rule" placeholder={gone ? "The chosen rule is gone" : "Choose a rule"} value={gone ? "" : backup.policyId ?? ""} options={rules.data.map((r) => ({ value: r.id, label: r.name }))} onValueChange={(policyId) => set({ backup: { ...backup, policyId } })} /></dd>
        {rule && <><dt className="text-muted-foreground">It copies</dt><dd className={backup.after ? undefined : "text-muted-foreground"}>{rule.contents === "both" ? "The budget and Bench's own data, with the records of your closes" : "The budget only, without the records of your closes"}</dd></>}</dl>
      <p><Link href="/backups" className="underline underline-offset-2">Change the rules in Backups</Link></p>
    </Body>
  );
}
