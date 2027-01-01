"use client";
import { useState } from "react";
import Link from "next/link";
import { ArrowDown, ArrowUp, Plus, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { SearchInput } from "@/components/ui/search-input";
import { Select } from "@/components/ui/select";
import { Sheet, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Switch } from "@/components/ui/switch";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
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
import { TONE } from "./shared";
import { TaskEditor } from "./TaskEditor";

export type SettingsPart = "general" | "accounts" | "tasks" | "backup";
type Props = { connection: ConnectionInstance; settings: CloseSettings; revision: number; accounts: readonly CloseAccount[] | undefined; /** What they held in the month, to say which are left out of it. */ used: AccountsRead | undefined; /** Why the accounts could not be read. */ accountsProblem: string | null; /** The part to begin at. */ at: SettingsPart; /** The month on the page. */ month: string; today: string; /** The days of the card bills each month was closed with. They do not move with the target. */ recorded: PeriodCloseState["recorded"]; onTest: (task: CloseTask, month: string, tags: boolean) => Promise<TaskResult>; onPreviewTags: () => Promise<PlanningLook>; onSave: (settings: CloseSettings, revision: number) => Promise<unknown>; onClose: () => void };
const COLUMNS = "@xl:grid-cols-[minmax(0,1fr)_9rem_7rem_7rem]", hint = "text-xs text-muted-foreground";
/** The same settings, however they were reached. */
const same = (a: CloseSettings, b: CloseSettings) => { const of = (s: CloseSettings) => JSON.stringify([[...s.include].sort(), [...s.exclude].sort(), [...s.reconcile].sort(), s.tasks, s.backup.after, s.backup.policyId, s.closing, s.planningTags]); return of(a) === of(b); };

/** Which accounts are checked, the user's tasks, and what the closing dialog starts with. Nothing is kept until Save. */
export function SettingsSheet({ connection, settings, revision, accounts, used, accountsProblem, at, month, today, recorded, onTest, onPreviewTags, onSave, onClose }: Props) {
  // As it was when the panel was opened: what another tab saved meanwhile is not written over.
  const [from] = useState({ settings, revision }), [draft, setDraft] = useState(settings), [part, setPart] = useState(at), [leaving, setLeaving] = useState(false), [saving, setSaving] = useState(false), [problem, setProblem] = useState<string | null>(null);
  const set = (more: Partial<CloseSettings>) => { setDraft((d) => ({ ...d, ...more })); setLeaving(false); }, dirty = !same(draft, from.settings), [task, setTask] = useState<{ task: CloseTask; isNew: boolean } | null>(null), [typing, setTyping] = useState(false);
  const back = () => { setTask(null); setTyping(false); setLeaving(false); }, keep = (next: CloseTask, isNew: boolean) => { set({ tasks: isNew ? [...draft.tasks, next] : draft.tasks.map((t) => (t.id === next.id ? next : t)) }); back(); };
  const leave = () => { if ((dirty || typing) && !saving) setLeaving(true); else if (!saving) onClose(); };
  const save = async () => {
    setSaving(true); setProblem(null);
    try { await onSave(draft, from.revision); onClose(); } catch (error) { setProblem(error instanceof Error ? error.message : "The settings could not be saved."); setSaving(false); }
  };
  return (
    <Sheet open onOpenChange={(open) => { if (!open) leave(); }}>
      <SheetContent className="gap-0 data-[side=right]:w-full data-[side=right]:sm:max-w-3xl">
        <SheetHeader className="border-b border-border"><SheetTitle>Period Close settings</SheetTitle><SheetDescription>For this budget, in every month that is not closed.</SheetDescription></SheetHeader>
        {task ? <><div className="border-b border-border px-4 py-2 text-[13px] font-semibold">{task.isNew ? "Add task" : "Edit task"}</div>
          {leaving && <Leaving onStay={() => setLeaving(false)} onLeave={onClose} />}
          <TaskEditor key={task.task.id} task={task.task} isNew={task.isNew} month={month} tags={draft.planningTags} onTest={(t, m) => onTest(t, m, draft.planningTags)} saveLabel="Keep task" saveNote="Kept in this panel. Press Save settings afterwards to save it." onSave={(next) => keep(next, task.isNew)} onCancel={back} onDirty={(on) => { setTyping(on); setLeaving(false); }} /></> : <>
        {/* What is changed while it is being saved would be lost when the panel closes. */}
        <Tabs inert={saving} value={part} onValueChange={(v) => setPart(v as SettingsPart)} className="min-h-0 flex-1">
          <TabsList className="px-2"><TabsTrigger value="general">General</TabsTrigger><TabsTrigger value="accounts">Accounts</TabsTrigger><TabsTrigger value="tasks">My tasks</TabsTrigger><TabsTrigger value="backup">Backup</TabsTrigger></TabsList>
          <TabsContent value="general" className="overflow-auto p-4"><General draft={draft} set={set} month={month} today={today} recorded={recorded} onPreviewTags={onPreviewTags} /></TabsContent>
          <TabsContent value="accounts" className="overflow-auto p-4"><Accounts draft={draft} accounts={accounts} used={used} month={month} problem={accountsProblem} set={set} /></TabsContent>
          <TabsContent value="tasks" className="overflow-auto p-4"><Tasks draft={draft} set={set} onEdit={(t) => setTask({ task: t, isNew: false })} onAdd={() => setTask({ task: newTask(generateId(), "", month), isNew: true })} /></TabsContent>
          <TabsContent value="backup" className="overflow-auto p-4"><Backup connection={connection} draft={draft} set={set} /></TabsContent>
        </Tabs>
        <SheetFooter className="flex-col gap-2 border-t border-border">
          {problem && <p role="alert" className="text-[13px] text-destructive">Not saved: {problem}</p>}
          <div className="flex flex-wrap items-center justify-end gap-2">
            {leaving ? <><p role="alert" className="mr-auto text-[13px]">Leave without saving your changes?</p><Button variant="outline" onClick={() => setLeaving(false)}>Keep editing</Button><Button variant="destructive" onClick={onClose}>Discard changes</Button></> : <>
              <p className="mr-auto text-xs text-muted-foreground">{dirty ? "Unsaved changes" : ""}</p>
              <Button variant="outline" disabled={saving} onClick={() => (dirty ? leave() : onClose())}>Cancel</Button><Button disabled={saving || !dirty} onClick={() => void save()}>Save settings</Button></>}
          </div>
        </SheetFooter></>}
      </SheetContent>
    </Sheet>
  );
}

const Leaving = ({ onStay, onLeave }: { onStay: () => void; onLeave: () => void }) => <div role="alert" className="flex flex-wrap items-center gap-2 border-b border-border bg-amber-500/10 px-4 py-2 text-[13px]"><span className="mr-auto">Leave without saving your changes?</span><Button size="sm" variant="outline" onClick={onStay}>Keep editing</Button><Button size="sm" variant="destructive" onClick={onLeave}>Discard changes</Button></div>;

type Part = { draft: CloseSettings; set: (more: Partial<CloseSettings>) => void };
const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"], MONTH_DAYS = Array.from({ length: 31 }, (_, i) => ({ value: String(i + 1), label: String(i + 1) }));
function General({ draft: { closing, planningTags }, set, month, today, recorded, onPreviewTags }: Part & Pick<Props, "month" | "today" | "recorded" | "onPreviewTags">) {
  const [preview, setPreview] = useState<{ words: string } | "reading" | null>(null), shown = month < today.slice(0, 7) ? month : addMonths(today.slice(0, 7), -1), target = targetOf(closing, shown), bills = billDays(shown, closing, recorded).through;
  const kinds: { value: ClosingPreference["kind"]; label: string; start: ClosingPreference }[] = [{ value: "manual", label: "Whenever I'm ready", start: { kind: "manual" } }, { value: "day", label: "On a fixed day of the following month", start: { kind: "day", day: 7 } }, { value: "weekday", label: "On a specific day of the week after a date", start: { kind: "weekday", after: 7, weekday: 0 } }];
  const look = async () => { setPreview("reading"); try { const { data, problem } = await onPreviewTags(); setPreview({ words: data ? planningWords({ in: data.in.length, out: data.out.length, conflicts: data.conflicts.length }) : problem ?? "" }); } catch (error) { setPreview({ words: reasonOf(error) }); } };
  return (
    <div className="space-y-6 text-[13px]">
      <fieldset className="space-y-2"><legend className="font-semibold">When do you want to be done with a month?</legend>
        {kinds.map((k) => <div key={k.value} className="flex min-h-7 flex-wrap items-center gap-2"><label className="flex items-center gap-2"><input type="radio" name="closing" className="size-4 accent-primary" checked={closing.kind === k.value} onChange={() => set({ closing: k.start })} />{k.label}</label>
          {k.value === "day" && closing.kind === "day" && <Select size="sm" className="w-20" aria-label="Day of the month after" value={String(closing.day)} options={MONTH_DAYS} onValueChange={(v) => set({ closing: { kind: "day", day: Number(v) } })} />}
          {k.value === "weekday" && closing.kind === "weekday" && <><Select size="sm" className="w-32" aria-label="Weekday" value={String(closing.weekday)} options={WEEKDAYS.map((label, i) => ({ value: String(i), label }))} onValueChange={(v) => set({ closing: { ...closing, weekday: Number(v) } })} /><span className="text-muted-foreground">after day</span><Select size="sm" className="w-20" aria-label="After day" value={String(closing.after)} options={MONTH_DAYS} onValueChange={(v) => set({ closing: { ...closing, after: Number(v) } })} /></>}</div>)}
        <dl role="status" className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-0.5"><dt className="text-muted-foreground">Target for {monthName(shown)}</dt><dd className="font-medium">{target ? dayInFull(target) : "None"}</dd><dt className="text-muted-foreground">Card bills counted</dt><dd>Due up to {dayInFull(bills)}</dd></dl>
        <p className={hint}>A target, not a deadline. Nothing closes by itself, and you can close a month earlier or later. The month still ends on its last day. Card bills due a little after it count for it up to the target, or for 7 days without one. Months that were closed keep their own days.</p>
      </fieldset>
      <section aria-labelledby="month-tags" className="space-y-2 border-t border-border pt-4">
        <div className="flex items-center gap-2"><Switch checked={planningTags} onCheckedChange={(on) => set({ planningTags: on })} aria-labelledby="month-tags" /><h3 id="month-tags" className="font-semibold">Month tags in notes</h3></div>
        <p className={hint}>An entry of {formatDay(`${addMonths(shown, 1)}-02`)} with <code>#{shown} Electricity</code> in its notes is listed with {monthName(shown)}. Your tasks can look for such entries too. Dates, balances, the budget and card statements do not change.</p>
        <div className="flex flex-wrap items-center gap-2"><Button size="sm" variant="outline" className="font-normal" disabled={preview === "reading"} onClick={() => void look()}>Preview {monthName(month)}</Button><span role="status">{preview === "reading" ? "Reading…" : preview?.words}</span></div>
      </section>
    </div>
  );
}

const typeOf = (a: CloseAccount) => (a.accountClass ? accountClassLabel(a.accountClass) : "Unclassified");
type Show = "all" | "chosen" | "bank";
function Accounts({ draft, accounts, used, month, problem, set }: Part & Pick<Props, "accounts" | "used" | "month"> & { problem: string | null }) {
  const [term, setTerm] = useState(""), [show, setShow] = useState<Show>("all"), [closed, setClosed] = useState(false);
  const verified = (a: CloseAccount) => !draft.exclude.includes(a.id) && (draft.include.includes(a.id) || (!a.closed && isBankAccount(a.accountClass))), reconciled = (a: CloseAccount) => draft.reconcile.includes(a.id), chosen = (a: CloseAccount) => verified(a) || reconciled(a);
  // What was chosen when the panel was opened comes first, then what Bench suggests. They stay where they are while boxes are ticked.
  const [at] = useState(() => new Map((accounts ?? []).map((a) => [a.id, draft.include.includes(a.id) || reconciled(a) ? 0 : isBankAccount(a.accountClass) ? 1 : 2])));
  if (!accounts) return <p className="text-[13px] text-muted-foreground">{problem ? `The accounts could not be read: ${problem}` : "The accounts are being read…"}</p>;
  const verify = (some: readonly CloseAccount[], on: boolean) => { const rest = (ids: string[]) => ids.filter((id) => !some.some((a) => a.id === id)), ids = (by: (a: CloseAccount) => boolean) => some.filter(by).map((a) => a.id); set({ include: [...rest(draft.include), ...ids((a) => on && (draft.include.includes(a.id) || a.closed || !isBankAccount(a.accountClass)))], exclude: [...rest(draft.exclude), ...ids((a) => !on && isBankAccount(a.accountClass))] }); };
  const reconcile = (some: readonly CloseAccount[], on: boolean) => set({ reconcile: [...draft.reconcile.filter((id) => !some.some((a) => a.id === id)), ...(on ? some.map((a) => a.id) : [])] });
  const wanted = term.trim().toLocaleLowerCase(), names = new Map<string, number>();
  for (const a of accounts) names.set(a.name, (names.get(a.name) ?? 0) + 1);
  const listed = accounts.filter((a) => (closed || !a.closed || chosen(a)) && (show === "all" || (show === "chosen" ? chosen(a) : isBankAccount(a.accountClass))) && (!wanted || `${a.name} ${a.group ?? ""}`.toLocaleLowerCase().includes(wanted))).sort((a, b) => typeOf(a).localeCompare(typeOf(b)) || a.name.localeCompare(b.name));
  const parts = ["Chosen by you", "Suggested by type", "Other accounts"].map((title, i) => ({ title, list: listed.filter((a) => (at.get(a.id) ?? 2) === i) })).filter((p) => p.list.length), toVerify = accounts.filter(verified).length, inMonth = used ? balanceRows(used, draft, []).length : toVerify, untyped = accounts.filter((a) => !a.closed && !a.accountClass).length, banks = accounts.filter((a) => !a.closed && isBankAccount(a.accountClass));
  return (
    <div className="@container space-y-3">
      <div className={hint}><p><strong className="font-medium text-foreground">Verify balance</strong> compares the balance at the end of the month with your bank. Checking and Savings accounts are chosen by themselves, and left out in months in which they are empty and unused.</p><p className="mt-1"><strong className="font-medium text-foreground">Fully reconciled</strong> expects every entry up to the end of the month to be reconciled in Actual. The two do not depend on each other.</p></div>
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
      {!parts.length && <p className="py-4 text-center text-[13px] text-muted-foreground">No account fits.</p>}
      {parts.map(({ title, list }) => (
        <section key={title} aria-label={title}>
          <div className={`grid items-end gap-x-3 border-b border-border pb-1 text-xs font-medium text-muted-foreground ${COLUMNS}`}><h3>{title} ({list.length})</h3><span aria-hidden className="hidden @xl:block">Type</span><span aria-hidden className="hidden text-center @xl:block">Verify balance</span><span aria-hidden className="hidden text-center @xl:block">Fully reconciled</span></div>
          <ul className="divide-y divide-border/50 text-[13px]">{list.map((a) => (
            <li key={a.id} className={`grid items-center gap-x-3 gap-y-1 py-1.5 ${COLUMNS}`}>
              <span className="min-w-0 break-words">{a.name}{(names.get(a.name) ?? 0) > 1 && a.group && <span className="text-muted-foreground"> · {a.group}</span>}{a.closed && <span className="text-muted-foreground"> (closed)</span>}</span>
              <span className="text-xs text-muted-foreground">{typeOf(a)}</span>
              <label className="flex items-center gap-2 @xl:justify-center"><Checkbox checked={verified(a)} aria-label={`Verify balance: ${a.name}`} onCheckedChange={(on) => verify([a], on)} /><span aria-hidden className="@xl:hidden">Verify balance</span></label>
              <label className="flex items-center gap-2 @xl:justify-center"><Checkbox checked={reconciled(a)} aria-label={`Fully reconciled: ${a.name}`} onCheckedChange={(on) => reconcile([a], on)} /><span aria-hidden className="@xl:hidden">Fully reconciled</span></label>
            </li>
          ))}</ul>
        </section>
      ))}
    </div>
  );
}

function Tasks({ draft: { tasks }, set, onEdit, onAdd }: Part & { onEdit: (task: CloseTask) => void; onAdd: () => void }) {
  const move = (at: number, by: number) => { const next = [...tasks]; [next[at], next[at + by]] = [next[at + by], next[at]]; set({ tasks: next }); }, [going, setGoing] = useState<string | null>(null);
  const grid = "grid grid-cols-[2rem_minmax(0,1fr)_auto] items-center gap-x-3 gap-y-0.5 @xl:grid-cols-[2.25rem_minmax(0,1fr)_7.5rem_7rem_7rem_4.75rem]";
  return (
    <div className="@container space-y-3">
      <p className={hint}>To leave a task out of one month, skip it on the page. Turn it off here to leave it out of every month that is not closed, and on again when you need it. Edit it to change what it looks for or when it is due. Closed months keep the tasks they were closed with.</p>
      {!tasks.length && <p className="text-[13px] text-muted-foreground">No tasks yet. Add what you do for a month, such as paying a card or checking what others owe you.</p>}
      {tasks.length > 0 && <div><div aria-hidden className={`hidden border-b border-border pb-1 text-xs font-medium text-muted-foreground @xl:grid ${grid}`}><span>Use</span><span>Name</span><span>Completion</span><span>Frequency</span><span>Due</span><span /></div>
        <ul className="divide-y divide-border/50 text-[13px]">{tasks.map((t, i) => (
          <li key={t.id} className={`py-1.5 ${grid}`}>
            <Switch checked={t.enabled} onCheckedChange={(enabled) => set({ tasks: tasks.map((x) => (x.id === t.id ? { ...x, enabled } : x)) })} aria-label={`Use ${t.name}`} />
            <button type="button" className="min-w-0 rounded-sm text-left break-words underline-offset-2 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring" aria-label={`Edit ${t.name}`} onClick={() => onEdit(t)}>{t.name}</button>
            <span className="order-last col-span-2 col-start-2 text-xs text-muted-foreground @xl:order-none @xl:col-span-1 @xl:col-start-auto">{KIND_LABEL[t.completion.kind]}<span className="@xl:hidden"> · {scheduleWords(t)}</span></span>
            <span className="hidden text-xs text-muted-foreground @xl:block">{frequencyWords(t)}</span><span className="hidden text-xs text-muted-foreground @xl:block">{dueWords(t)}</span>
            <span className="flex justify-end"><Button size="icon-xs" variant="ghost" aria-label={`Move ${t.name} up`} disabled={!i} onClick={() => move(i, -1)}><ArrowUp /></Button>
              <Button size="icon-xs" variant="ghost" aria-label={`Move ${t.name} down`} disabled={i === tasks.length - 1} onClick={() => move(i, 1)}><ArrowDown /></Button>
              <Button size="icon-xs" variant="ghost" aria-label={`Delete ${t.name}`} onClick={() => setGoing(t.id)}><Trash2 /></Button></span>
            {going === t.id && <div role="alert" className="order-last col-span-full flex flex-wrap items-center gap-2 rounded-md bg-amber-500/10 px-3 py-1.5"><span className="mr-auto">Delete {t.name}? It leaves every month that is not closed.</span><Button size="xs" variant="outline" onClick={() => setGoing(null)}>Keep it</Button><Button size="xs" variant="destructive" onClick={() => { setGoing(null); set({ tasks: tasks.filter((x) => x.id !== t.id) }); }}>Delete task</Button></div>}
          </li>
        ))}</ul></div>}
      <Button size="sm" variant="outline" className="font-normal" disabled={tasks.length >= MAX_TASKS} onClick={onAdd}><Plus />Add task</Button>
    </div>
  );
}

function Backup({ connection, draft: { backup }, set }: Part & { connection: ConnectionInstance }) {
  const rules = useBackupRules(connection, true), rule = rules.data?.find((r) => r.id === backup.policyId), gone = !!backup.policyId && !!rules.data && !rule;
  if (rules.isPending) return <p className="text-[13px] text-muted-foreground">The backup rules are being read…</p>;
  if (rules.isError) return <p className="text-[13px] text-destructive">The backup rules could not be read: {rules.error.message}</p>;
  if (!rules.data.length) return <p className="text-[13px] text-muted-foreground">No backup rule covers this budget. <Link href="/backups" className="underline underline-offset-2">Set one up in Backups</Link>, and it can run once a month is closed.</p>;
  return (
    <div className="space-y-3 text-[13px]">
      <p className={hint}>A backup is never needed to close a month, and one that fails leaves the month closed. You can still change it each time.</p>
      <label className="flex items-center gap-2"><Checkbox checked={backup.after} onCheckedChange={(after) => set({ backup: { after, policyId: backup.policyId ?? (rules.data.length === 1 ? rules.data[0].id : null) } })} />Create a backup when I close a month</label>
      {gone && backup.after && <p role="alert" className={TONE.look}>The rule you chose is gone or switched off. Choose another one, or no backup is made.</p>}
      <dl className="grid grid-cols-[6rem_minmax(0,1fr)] items-center gap-x-3 gap-y-2"><dt className="text-muted-foreground">Rule</dt><dd><Select size="sm" className="w-72" disabled={!backup.after} aria-label="Backup rule" placeholder={gone ? "The chosen rule is gone" : "Choose a rule"} value={gone ? "" : backup.policyId ?? ""} options={rules.data.map((r) => ({ value: r.id, label: r.name }))} onValueChange={(policyId) => set({ backup: { ...backup, policyId } })} /></dd>
        {rule && <><dt className="text-muted-foreground">It copies</dt><dd className={backup.after ? undefined : "text-muted-foreground"}>{rule.contents === "both" ? "The budget and Bench's own data, with the records of your closes" : "The budget only, without the records of your closes"}</dd></>}</dl>
      <p><Link href="/backups" className="underline underline-offset-2">Change the rules in Backups</Link></p>
    </div>
  );
}
