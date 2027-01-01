"use client";
import { useId, useState } from "react";
import { CheckCircle2, ChevronDown, ChevronRight, CircleAlert, CircleDashed, Clock, HelpCircle, Loader2, MinusCircle, Pencil, Plus, type LucideIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import type { TaskChoice, TaskState, Tone } from "@/lib/period-close/model";
import { formatDay } from "@/lib/financial-insights/period";
import { count } from "../lib/checks";
import { isComplete, KIND_LABEL, scheduleWords, taskLabel, type Candidate, type TaskResult } from "../lib/tasks";
import { Details } from "./Details";
import { Note, number, OPEN, Progress, State, Table, when } from "./parts";
import { FixButton, money, TONE, type OnFix } from "./shared";

const LOOK: Record<TaskState, { icon: LucideIcon; tone: string }> = {
  done: { icon: CheckCircle2, tone: TONE.good }, matched: { icon: CheckCircle2, tone: TONE.good }, manual: { icon: CheckCircle2, tone: TONE.quiet }, skipped: { icon: MinusCircle, tone: TONE.quiet }, upcoming: { icon: Clock, tone: TONE.quiet },
  due: { icon: CircleDashed, tone: TONE.quiet }, missing: { icon: CircleAlert, tone: TONE.look }, review: { icon: CircleAlert, tone: TONE.look }, unavailable: { icon: HelpCircle, tone: TONE.bad },
};
export const taskLook = (state: TaskState | null) => (state ? LOOK[state] : { icon: Loader2, tone: TONE.quiet, spin: true });

export const taskTone: Record<TaskState, Tone> = { done: "good", matched: "good", manual: "good", skipped: "quiet", upcoming: "quiet", due: "quiet", missing: "look", review: "look", unavailable: "bad" };

type Act = { onDone: (id: string, done: boolean) => void; onChoice: (id: string, choice: TaskChoice | null) => Promise<unknown>; onEdit: (id: string) => void; onRetry: () => void; onFix: OnFix };
type Props = Act & { tasks: readonly TaskResult[]; done: number; checking: boolean; /** The one the user came for. */ asked: string | null; onAdd: () => void; onManage: () => void };
/** The user's own list for the month. What only the user can tell is ticked here; the others are ticked by their entry. */
export function CustomTasks({ tasks, done, checking, asked, onAdd, onManage, ...act }: Props) {
  // One that waits for the user's word is open from the beginning. What the user opened or closed stays as it is.
  const [turned, setTurned] = useState<Readonly<Record<string, boolean>>>({}), isOpen = (t: TaskResult) => turned[t.task.id] ?? (t.task.id === asked || t.state === "review" || t.state === "unavailable"), turn = (id: string, open: boolean) => setTurned((all) => ({ ...all, [id]: open })), skipped = tasks.filter((t) => t.state === "skipped").length;
  return (
    <Details title="Custom tasks" checking={checking} summary={tasks.length ? `${done} of ${count(tasks.length, "task")} done${skipped ? `, ${skipped} skipped` : ""}` : "Nothing to do in this month"} actions={<><Button size="sm" variant="outline" className="font-normal" onClick={onManage}>Manage</Button><Button size="sm" variant="outline" className="font-normal" onClick={onAdd}><Plus />Add task</Button></>}>
      {tasks.length > 0 && <div className="border-b border-border px-4 py-2.5"><Progress part={(done + skipped) / tasks.length} tone="good" /></div>}
      <ul aria-label="Custom tasks" className="divide-y divide-border border-b border-border empty:hidden">{tasks.map((t) => <Task key={t.task.id} t={t} open={isOpen(t)} onTurn={(open) => turn(t.task.id, open)} {...act} />)}</ul>
      <Note>{tasks.length ? "A task that looks for a payment ticks itself when the payment is there. You tick the others." : "Add what you do for every month: send money home, pay a card, check what others owe you. Bench can look for the payment by itself."}</Note>
    </Details>
  );
}

/** One of them: how it stands, and below it by which entry and what the user can say about it. */
function Task({ t, open: shown, onTurn, onDone, onChoice, onEdit, onRetry, onFix }: Act & { t: TaskResult; open: boolean; onTurn: (open: boolean) => void }) {
  const { task, state } = t, [asking, setAsking] = useState<"manual" | "skip" | null>(null), [reason, setReason] = useState(""), [busy, setBusy] = useState(false), [problem, setProblem] = useState<string | null>(null), id = useId();
  const byHand = task.completion.kind === "manual", open = !isComplete(state), said = [t.detail, t.reason].filter(Boolean).join(" · ") || (byHand ? "You tick it yourself" : "");
  // What the user decided changes how the task stands, and it stays open to be taken back.
  const decide = async (choice: TaskChoice | null) => { onTurn(true); setBusy(true); setProblem(null); try { await onChoice(task.id, choice); setAsking(null); setReason(""); } catch (error) { setProblem(error instanceof Error ? error.message : "It could not be saved."); } finally { setBusy(false); } };
  // The one that stands for it, and those that are in question.
  const listed: Candidate[] = [...(t.evidence ? [t.evidence] : []), ...(state === "matched" ? [] : t.candidates.filter((c) => c.id !== t.evidence?.id))], Chevron = shown ? ChevronDown : ChevronRight;
  return (
    <li className="text-[13px]">
      <div className="relative grid grid-cols-[1rem_minmax(0,1fr)_auto_auto] items-center gap-x-3 gap-y-0.5 px-4 py-2 hover:bg-muted/40 @3xl:grid-cols-[1rem_minmax(0,1fr)_minmax(0,1.3fr)_8rem_7.5rem_auto]">
        <Checkbox className="relative z-10" checked={!open} disabled={!byHand || state === "skipped" || state === "manual"} aria-label={byHand ? `Done: ${task.name}` : `Done by its entry: ${task.name}`} title={byHand ? undefined : "Ticked by its entry"} onCheckedChange={(on) => onDone(task.id, on)} />
        {/* The whole line opens it; only the box and the pencil lie above. */}
        <button type="button" aria-expanded={shown} aria-controls={id} onClick={() => onTurn(!shown)} className="min-w-0 text-left font-medium break-words outline-none after:absolute after:inset-0 focus-visible:after:ring-2 focus-visible:after:ring-ring focus-visible:after:ring-inset">{task.name}</button>
        <span className="order-last col-span-3 col-start-2 min-w-0 text-muted-foreground @3xl:order-none @3xl:col-span-1 @3xl:col-start-auto">{said}</span>
        <span className="hidden text-xs whitespace-nowrap text-muted-foreground tabular-nums @3xl:block">{t.due ? `Due ${formatDay(t.due)}` : "Any time"}</span>
        <span>{state ? <State tone={taskTone[state]}>{taskLabel(t)}</State> : <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground"><Loader2 className="size-3.5 animate-spin motion-reduce:animate-none" aria-hidden />{taskLabel(t)}</span>}</span>
        <span className="flex items-center gap-1"><Button size="icon-xs" variant="ghost" className="relative z-10" title="Edit task" aria-label={`Edit ${task.name}`} onClick={() => onEdit(task.id)}><Pencil /></Button><Chevron className="size-4 text-muted-foreground" aria-hidden /></span>
      </div>
      {shown && <section id={id} aria-label={task.name} className="space-y-2 pr-4 pb-3 pl-11">
        <p className="text-xs text-muted-foreground">{KIND_LABEL[task.completion.kind]} · {scheduleWords(task)}{t.window && ` · Looks from ${formatDay(t.window.from)} to ${formatDay(t.window.to)}`}</p>
        {task.note && <p className="break-words">{task.note}</p>}
        {listed.length > 0 && <div className="border-x border-t border-border"><Table caption={`Entries for ${task.name}`} heads={[{ label: "Date" }, { label: "Entry" }, { label: "Amount", right: true }, { label: "Cleared" }, { label: "Why" }, OPEN]}>
          {listed.map((c) => { const taken = c.id === t.evidence?.id; return (
            <tr key={c.id}><td className={when}>{formatDay(c.date)}</td><td className="min-w-40">{c.text}</td><td className={number}>{money(c.amountMinor)}</td><td className="whitespace-nowrap">{c.cleared ? "Cleared" : "Not cleared"}</td>
              <td className="text-muted-foreground">{taken ? `${t.decided ? "Chosen by you" : "Fits the rule of this task"}${t.also.length ? `. It also stands for ${t.also.join(", ")}` : ""}` : c.doubt}</td>
              <td><span className="flex justify-end gap-1">{!taken && <Button size="xs" variant="outline" className="font-normal" disabled={busy} aria-label={`Choose the entry of ${formatDay(c.date)}`} onClick={() => void decide({ kind: "evidence", id: c.id, sign: c.sign })}>Choose</Button>}<FixButton quiet fix={{ label: "View transaction", to: "entries", title: task.name, ids: c.ids }} about={`${task.name} · ${formatDay(c.date)}`} onFix={onFix} /></span></td></tr>); })}</Table></div>}
        {asking ? <form className="flex flex-wrap items-center gap-2" onSubmit={(e) => { e.preventDefault(); if (asking === "skip" || reason.trim().length >= 3) void decide(asking === "skip" ? { kind: "skip", reason: reason.trim() || null } : { kind: "manual", reason: reason.trim() }); }}>
          <Input autoFocus readOnly={busy} value={reason} maxLength={500} onChange={(e) => setReason(e.target.value)} aria-label={asking === "skip" ? "Reason for skipping (optional)" : "Why it is done"} placeholder={asking === "skip" ? "Reason (optional)" : "Why it is done, such as: paid in cash"} className="h-7 min-w-48 flex-1 text-[13px]" />
          <Button type="submit" size="sm" disabled={busy || (asking === "manual" && reason.trim().length < 3)}>{asking === "skip" ? "Skip it" : "Complete it"}</Button><Button type="button" size="sm" variant="ghost" onClick={() => { setAsking(null); setReason(""); }}>Cancel</Button></form>
          : <div className="flex flex-wrap items-center gap-2">
            {state === "unavailable" && <Button size="xs" variant="outline" className="font-normal" onClick={onRetry}>Try again</Button>}
            {t.decided ? <Button size="xs" variant="outline" className="font-normal" disabled={busy} onClick={() => void decide(null)}>{state === "skipped" ? "Do not skip" : "Reset decision"}</Button> : <>
              {!byHand && open && <Button size="xs" variant="outline" className="font-normal" onClick={() => setAsking("manual")}>Complete manually</Button>}
              {open && <Button size="xs" variant="outline" className="font-normal" onClick={() => setAsking("skip")}>Skip this month</Button>}</>}
            <Button size="xs" variant="outline" className="font-normal" onClick={() => onEdit(task.id)}>Edit task</Button></div>}
        {problem && <p role="alert" className="text-destructive">{problem}</p>}
      </section>}
    </li>
  );
}
