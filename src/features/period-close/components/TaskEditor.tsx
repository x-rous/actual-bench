"use client";
import { useId, useState, type ReactNode } from "react";
import { Loader2 } from "lucide-react";
import { ConditionsEditor, newCondition } from "@/components/transactions/ConditionsEditor";
import { useTransactionReference } from "@/components/transactions/useTransactionReference";
import { Button } from "@/components/ui/button";
import { ChoiceCards } from "@/components/ui/choice-cards";
import { MultiSearchableCombobox, SearchableCombobox } from "@/components/ui/combobox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";
import { Sheet, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { formatAmount, parseMajorToMinor } from "@/features/assets-debt/lib/money";
import { addMonths, formatDay } from "@/lib/financial-insights/period";
import { taskSchema, type AmountRule, type CloseTask, type TaskCompletion, type TaskSchedule } from "@/lib/period-close/model";
import { cn } from "@/lib/utils";
import { reasonOf } from "../lib/checks";
import { monthName } from "../lib/months";
import { appliesTo, occurrenceOf } from "../lib/occurrences";
import { candidateLine, taskLabel, type TaskResult } from "../lib/tasks";
import { TONE } from "./shared";

export type CardChoice = { accountId: string; name: string };
export type TaskEditorProps = {
  task: CloseTask; isNew: boolean; /** The month on the page. */ month: string; /** Whether month tags are in use. */ tags: boolean; /** Undefined while they are not known. */ cards: readonly CardChoice[] | undefined;
  onTest: (task: CloseTask, month: string) => Promise<TaskResult>; saveLabel: string; /** What saving here does, where it is not the whole of it. */ saveNote?: string; onSave: (task: CloseTask) => Promise<unknown> | void; onCancel: () => void; onDirty?: (dirty: boolean) => void;
};

const hint = "text-xs text-muted-foreground", row = "flex flex-wrap items-center gap-2";
const DAYS = [{ value: "", label: "Any time" }, ...Array.from({ length: 31 }, (_, i) => ({ value: String(i + 1), label: `Day ${i + 1}` })), { value: "last", label: "The last day" }];
const AROUND = [0, 1, 3, 5, 7, 10, 14, 21];
const word = (minor: number) => formatAmount(minor, 2).replaceAll(",", "");
type Kind = TaskCompletion["kind"];
type Fields = {
  name: string; note: string; frequency: TaskSchedule["frequency"]; first: string | null; day: string; offset: "0" | "1"; kind: Kind;
  rule: { match: "all" | "any"; conditions: Extract<TaskCompletion, { kind: "transaction" }>["conditions"] }; other: string; direction: "any" | "in" | "out"; card: string; funding: string[];
  amount: AmountRule["kind"]; a: string; b: string; evidence: "recorded" | "cleared"; scope: "month" | "due" | "planning"; around: { before: number; after: number };
};
function fieldsOf({ name, note, schedule, completion: c }: CloseTask): Fields {
  const looks = c.kind === "manual" ? null : c, amount = looks?.amount ?? { kind: "any" as const };
  return {
    name, note, frequency: schedule.frequency, first: schedule.first, day: schedule.due ? String(schedule.due.day) : "", offset: schedule.due?.offset ? "1" : "0", kind: c.kind,
    rule: c.kind === "transaction" ? { match: c.match, conditions: c.conditions } : { match: "all", conditions: [newCondition()] }, other: c.kind === "transaction" ? c.other ?? "" : "", direction: c.kind === "transaction" ? c.direction : "out",
    card: c.kind === "card" ? c.cardAccountId : "", funding: c.kind === "card" ? c.funding : [], amount: amount.kind, a: amount.kind === "range" ? word(amount.minMinor) : amount.kind === "any" ? "" : word(amount.minor), b: amount.kind === "range" ? word(amount.maxMinor) : "",
    evidence: looks?.evidence ?? "recorded", scope: looks?.scope.kind ?? "month", around: looks?.scope.kind === "due" ? { before: looks.scope.before, after: looks.scope.after } : { before: 7, after: 7 },
  };
}
const minorOf = (text: string) => { const parsed = parseMajorToMinor(text.trim(), 2); return parsed.ok ? parsed.value ?? NaN : NaN; };
/** What the fields say, still to be tested. */
function draftOf(f: Fields, task: CloseTask) {
  const amount = f.amount === "any" ? { kind: "any" } : f.amount === "range" ? { kind: "range", minMinor: minorOf(f.a), maxMinor: minorOf(f.b) } : { kind: f.amount, minor: minorOf(f.a) };
  const scope = f.scope === "due" ? { kind: "due", ...f.around } : { kind: f.scope }, looks = { amount, evidence: f.evidence, scope };
  return {
    id: task.id, enabled: task.enabled, name: f.name, note: f.note, schedule: { frequency: f.frequency, first: f.first, due: f.day ? { offset: Number(f.offset), day: f.day === "last" ? "last" : Number(f.day) } : null },
    completion: f.kind === "manual" ? { kind: "manual" } : f.kind === "card" ? { kind: "card", cardAccountId: f.card, funding: f.funding, ...looks } : { kind: "transaction", ...f.rule, conditions: f.rule.conditions.filter((c) => c.value.trim()), other: f.other || null, direction: f.direction, ...looks },
  };
}

const Field = ({ label, children }: { label: string; children: ReactNode }) => <div className="grid gap-1.5 sm:grid-cols-[7.5rem_minmax(0,1fr)] sm:items-start"><span aria-hidden className="pt-1 text-[13px] text-muted-foreground">{label}</span><div className="min-w-0 space-y-1.5">{children}</div></div>;

/** One task: how it is done, and when it comes back. The same editor on the page and in the settings; nothing is kept before it is saved. */
export function TaskEditor({ task, isNew, month, tags, cards, onTest, saveLabel, saveNote, onSave, onCancel, onDirty }: TaskEditorProps) {
  const [f, setF] = useState(() => fieldsOf(task)), [busy, setBusy] = useState<"test" | "save" | null>(null), [problem, setProblem] = useState<string | null>(null), [tested, setTested] = useState<{ of: Fields; result: TaskResult } | null>(null), [tried, setTried] = useState(false), nameId = useId(), noteId = useId();
  const reference = useTransactionReference(), /** Of the rule as it is now: a test of what it was before a change says nothing any more. */ found = tested?.of === f ? tested.result : null;
  const set = (more: Partial<Fields>) => { setF((was) => ({ ...was, ...more })); setProblem(null); onDirty?.(true); };
  const choose = (kind: Kind) => set({ kind, ...(kind === "card" ? { evidence: "cleared" as const } : kind === "transaction" ? { evidence: "recorded" as const } : {}) });
  const parsed = taskSchema.safeParse(draftOf(f, task)), wrong = parsed.success ? null : f.kind === "card" && !f.card ? "Choose a credit card" : parsed.error.issues[0].message;
  // The page's month, or the first one after it that the task is for.
  const at = parsed.success ? Array.from({ length: 13 }, (_, i) => addMonths(month, i)).find((m) => appliesTo(parsed.data.schedule, m)) ?? null : null, occurrence = parsed.success && at ? occurrenceOf(parsed.data, at) : null;
  const starts = [...new Set([...Array.from({ length: 25 }, (_, i) => addMonths(month, i - 12)), ...(f.first ? [f.first] : [])])].sort();
  const test = async () => { if (!parsed.success || !at) { setTried(true); return; } setBusy("test"); setProblem(null); try { setTested({ of: f, result: await onTest(parsed.data, at) }); } catch (error) { setProblem(reasonOf(error)); } finally { setBusy(null); } };
  const save = async () => { if (!parsed.success) { setTried(true); return; } setBusy("save"); setProblem(null); try { await onSave(parsed.data); } catch (error) { setProblem(`Not saved: ${reasonOf(error)}`); setBusy(null); } };
  const looks = f.kind !== "manual", window = occurrence?.window;
  return (
    <form className="flex min-h-0 flex-1 flex-col" onSubmit={(e) => { e.preventDefault(); if (!busy) void save(); }}>
      {/* What is changed while it is being saved would be lost when the editor closes. */}
      <div inert={busy === "save"} className="min-h-0 flex-1 space-y-5 overflow-auto p-4 text-[13px]">
        <div className="space-y-1"><Label htmlFor={nameId}>Task</Label><Input id={nameId} autoFocus value={f.name} maxLength={120} placeholder="Such as: Send money to my parents" onChange={(e) => set({ name: e.target.value })} className="text-[13px]" /></div>
        <ChoiceCards legend="How it is done" name="completion" columns={3} value={f.kind} onChange={choose} options={[{ value: "manual", title: "I tick it", detail: "Something only you can tell, such as reviewing investments" }, { value: "transaction", title: "Match a transaction", detail: "Done once a fitting entry is in Actual" }, { value: "card", title: "Credit card payment", detail: "Done once a real payment to the card is in Actual" }]} />

        <section aria-label="When" className="space-y-2">
          <Field label="Repeats"><div className={row}>
            <Select size="sm" className="w-44" aria-label="Repeats" value={f.frequency} onValueChange={(v) => set({ frequency: v as Fields["frequency"], first: f.first ?? month })} options={[{ value: "once", label: "Only one month" }, { value: "monthly", label: "Every month" }, { value: "quarterly", label: "Every 3 months" }, { value: "yearly", label: "Every year" }]} />
            <span className="text-muted-foreground">{f.frequency === "once" ? "in" : "from"}</span>
            <Select size="sm" className="w-44" aria-label={f.frequency === "once" ? "Month" : "Starts in"} value={f.first ?? ""} onValueChange={(v) => set({ first: v || null })} options={[...(!task.schedule.first && !isNew && f.frequency === "monthly" ? [{ value: "", label: "The beginning" }] : []), ...starts.map((m) => ({ value: m, label: monthName(m) }))]} /></div></Field>
          <Field label="Due"><div className={row}>
            <Select size="sm" className="w-36" aria-label="Due day" value={f.day} onValueChange={(day) => set({ day, ...(day && !f.day && looks ? { scope: "due" as const } : !day && f.scope === "due" ? { scope: "month" as const } : {}) })} options={DAYS} />
            {f.day && <Select size="sm" className="w-44" aria-label="Month it is due in" value={f.offset} onValueChange={(v) => set({ offset: v as "0" | "1" })} options={[{ value: "0", label: "of the month itself" }, { value: "1", label: "of the month after" }]} />}
          </div>{occurrence?.due && <p className={hint}>For {monthName(occurrence.month)}: due on {formatDay(occurrence.due)}</p>}</Field>
        </section>

        {looks && <section aria-label="What to look for" className="space-y-2 border-t border-border pt-4">
          {f.kind === "transaction" ? <>
            <ConditionsEditor value={f.rule} onChange={(rule) => set({ rule })} fields={["payee", "category", "account", "notes"]} />
            <Field label="Direction"><div className={row}><Select size="sm" className="w-44" aria-label="Direction" value={f.direction} onValueChange={(v) => set({ direction: v as Fields["direction"] })} options={[{ value: "out", label: "Money out" }, { value: "in", label: "Money in" }, { value: "any", label: "In or out" }]} /></div></Field>
            <Field label="Transfer with"><div className="max-w-80"><SearchableCombobox ariaLabel="Account at the other end of a transfer" value={f.other} options={reference.accountOptions} onChange={(other) => set({ other })} noneLabel="Any account, or no transfer" placeholder="Any account, or no transfer" /></div></Field>
          </> : <>
            <Field label="Credit card">{cards?.length ? <Select size="sm" className="w-80 max-w-full" aria-label="Credit card" placeholder="Choose a credit card" value={f.card} options={cards.map((c) => ({ value: c.accountId, label: c.name }))} onValueChange={(card) => { const was = cards.find((c) => c.accountId === f.card)?.name; set({ card, ...(!f.name.trim() || f.name === `Pay ${was}` ? { name: `Pay ${cards.find((c) => c.accountId === card)!.name}` } : {}) }); }} /> : <p className="pt-1 text-muted-foreground">{cards ? "No credit card is set up. Add it on the Credit Cards page first." : "The credit cards are being read…"}</p>}</Field>
            <Field label="Paid from"><div className="max-w-80"><MultiSearchableCombobox ariaLabel="Paid from" values={f.funding} options={reference.accountOptions} onChange={(funding) => set({ funding })} placeholder="Any account that can pay it" /></div></Field>
          </>}
          <Field label="Amount"><div className={row}>
            <Select size="sm" className="w-44" aria-label="Amount" value={f.amount} onValueChange={(v) => set({ amount: v as Fields["amount"] })} options={[{ value: "any", label: "Any amount" }, { value: "exact", label: "Exactly" }, { value: "minimum", label: "At least" }, { value: "range", label: "Between" }]} />
            {f.amount !== "any" && <Input className="h-7 w-28 text-right text-[13px] tabular-nums" inputMode="decimal" aria-label={f.amount === "range" ? "Lowest amount" : "How much"} value={f.a} placeholder="0.00" onChange={(e) => set({ a: e.target.value })} />}
            {f.amount === "range" && <><span className="text-muted-foreground">and</span><Input className="h-7 w-28 text-right text-[13px] tabular-nums" inputMode="decimal" aria-label="Highest amount" value={f.b} placeholder="0.00" onChange={(e) => set({ b: e.target.value })} /></>}</div></Field>
          <Field label="Counts when"><div className={row}><Select size="sm" className="w-64" aria-label="Counts when" value={f.evidence} onValueChange={(v) => set({ evidence: v as Fields["evidence"] })} options={[{ value: "recorded", label: "It is recorded in Actual" }, { value: "cleared", label: "It is cleared in Actual" }]} /></div></Field>
          <Field label="Look in"><div className={row}>
            <Select size="sm" className="w-64" aria-label="Look in" value={f.scope} onValueChange={(v) => set({ scope: v as Fields["scope"] })} options={[{ value: "month", label: "The calendar month" }, { value: "due", label: "The days around the due day", disabled: !f.day }, ...(tags || f.scope === "planning" ? [{ value: "planning", label: "Entries meant for the month, by tag" }] : [])]} />
            {f.scope === "due" && (["before", "after"] as const).map((side) => <Select key={side} size="sm" className="w-32" aria-label={`Days ${side} the due day`} value={String(f.around[side])} onValueChange={(v) => set({ around: { ...f.around, [side]: Number(v) } })} options={[...new Set([...AROUND, f.around[side]])].sort((a, b) => a - b).map((n) => ({ value: String(n), label: `${n} ${n === 1 ? "day" : "days"} ${side}` }))} />)}
          </div>
            {occurrence && <p className={hint}>For {monthName(occurrence.month)}: {window ? `${formatDay(window.from)} to ${formatDay(window.to)}` : `entries dated in the month or tagged #${occurrence.month}`}</p>}</Field>
          <div className="space-y-2 rounded-md border border-border bg-muted/20 px-3 py-2">
            <div className={row}><Button type="button" size="sm" variant="outline" disabled={!!busy || !at} onClick={() => void test()}>{busy === "test" && <Loader2 className="animate-spin motion-reduce:animate-none" />}Test rule</Button><span className={hint}>{at ? `Shows what it finds for ${monthName(at)}. Nothing is saved or changed.` : "Fill in the rule to test it."}</span></div>
            <div aria-live="polite">{found && <TestResult found={found} />}</div>
          </div>
          {f.kind === "card" && <p className={hint}>This tells you that a payment was made. It does not say that the whole statement is paid; the Credit cards check looks at that.</p>}
        </section>}

        <div className="space-y-1"><Label htmlFor={noteId}>Note (optional)</Label><Input id={noteId} value={f.note} maxLength={300} onChange={(e) => set({ note: e.target.value })} className="text-[13px]" /></div>
        {!isNew && <p className={hint}>A change counts for every month that is not closed. Closed months keep what was recorded.</p>}
      </div>
      <SheetFooter className="flex-col gap-2 border-t border-border">
        {(problem || (tried && wrong)) && <p role="alert" className="text-[13px] text-destructive">{problem ?? wrong}</p>}
        <div className="flex flex-wrap items-center justify-end gap-2"><p className={cn(hint, "mr-auto")}>{saveNote}</p><Button type="button" variant="outline" disabled={busy === "save"} onClick={onCancel}>Cancel</Button><Button type="submit" disabled={!!busy}>{saveLabel}</Button></div>
      </SheetFooter>
    </form>
  );
}

function TestResult({ found }: { found: TaskResult }) {
  const list = found.evidence ? [found.evidence] : found.candidates;
  return <div className="space-y-1"><p className={cn("font-medium", found.state === "matched" ? TONE.good : found.state === "unavailable" ? TONE.bad : TONE.look)}>{found.state === "matched" ? "Match found" : found.state === "review" ? taskLabel(found) : found.state === "unavailable" ? "Couldn't check" : "No match"}{found.detail && <span className="font-normal text-foreground">: {found.detail}</span>}</p>
    <ul className="space-y-0.5">{list.slice(0, 10).map((c) => <li key={c.id} className="break-words tabular-nums">{candidateLine(c)}{c.cleared ? " · cleared" : " · not cleared"}{c.doubt && <span className="text-muted-foreground"> · {c.doubt}</span>}</li>)}</ul>
    {list.length > 10 && <p className={hint}>And {list.length - 10} more.</p>}</div>;
}

/** The editor in a panel of its own, from the page. */
export function TaskSheet({ onClose, ...props }: Omit<TaskEditorProps, "onCancel" | "onDirty" | "saveLabel"> & { onClose: () => void }) {
  const [dirty, setDirty] = useState(false), [leaving, setLeaving] = useState(false), leave = () => (dirty ? setLeaving(true) : onClose());
  return (
    <Sheet open onOpenChange={(open) => { if (!open) leave(); }}>
      <SheetContent className="gap-0 data-[side=right]:w-full data-[side=right]:sm:max-w-2xl">
        <SheetHeader className="border-b border-border"><SheetTitle>{props.isNew ? "Add task" : "Edit task"}</SheetTitle><SheetDescription>Your own list for the month. It only reads Actual.</SheetDescription></SheetHeader>
        {leaving && <div role="alert" className="flex flex-wrap items-center gap-2 border-b border-border bg-amber-500/10 px-4 py-2 text-[13px]"><span className="mr-auto">Leave without saving this task?</span><Button size="sm" variant="outline" onClick={() => setLeaving(false)}>Keep editing</Button><Button size="sm" variant="destructive" onClick={onClose}>Discard</Button></div>}
        <TaskEditor {...props} saveLabel="Save task" onCancel={leave} onDirty={(on) => { setDirty(on); setLeaving(false); }} />
      </SheetContent>
    </Sheet>
  );
}
