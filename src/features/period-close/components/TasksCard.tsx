"use client";
import { useState } from "react";
import { CheckCircle2, ChevronDown, CircleAlert, CircleDashed, Clock, HelpCircle, Loader2, MinusCircle, Plus, type LucideIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import type { TaskChoice, TaskState } from "@/lib/period-close/model";
import { formatDay } from "@/lib/financial-insights/period";
import { cn } from "@/lib/utils";
import { candidateLine, isComplete, scheduleWords, taskLabel, type Candidate, type TaskResult } from "../lib/tasks";
import { cardClass, FixButton, TONE, type OnFix } from "./shared";

const LOOK: Record<TaskState, { icon: LucideIcon; tone: string }> = {
  done: { icon: CheckCircle2, tone: TONE.good }, matched: { icon: CheckCircle2, tone: TONE.good }, manual: { icon: CheckCircle2, tone: TONE.quiet }, skipped: { icon: MinusCircle, tone: TONE.quiet }, upcoming: { icon: Clock, tone: TONE.quiet },
  due: { icon: CircleDashed, tone: TONE.quiet }, missing: { icon: CircleAlert, tone: TONE.look }, review: { icon: CircleAlert, tone: TONE.look }, unavailable: { icon: HelpCircle, tone: TONE.bad },
};
export const taskLook = (state: TaskState | null) => (state ? LOOK[state] : { icon: Loader2, tone: TONE.quiet });
/** How many are shown before the rest is asked for. */
const LISTED = 8;

type Props = {
  tasks: readonly TaskResult[]; checking: boolean; onDone: (id: string, done: boolean) => void; onChoice: (id: string, choice: TaskChoice | null) => Promise<unknown>; onAdd: () => void; onEdit: (id: string) => void; onManage: () => void; onRetry: () => void; onFix: OnFix;
};
/** What the user means to do for the month, and how each of it stands. */
export function TasksCard({ tasks, checking, onDone, onChoice, onAdd, onEdit, onManage, onRetry, onFix }: Props) {
  const [all, setAll] = useState(false), done = tasks.filter((t) => isComplete(t.state)).length, skipped = tasks.filter((t) => t.state === "skipped").length, shown = all ? tasks : tasks.slice(0, LISTED);
  return (
    <section aria-labelledby="my-tasks" className={cardClass}>
      <div className="flex min-h-10 items-center gap-2 border-b border-border px-3 py-1.5">
        <h2 id="my-tasks" className="text-[13px] font-semibold">My tasks</h2>
        {tasks.length > 0 && <span className="text-xs text-muted-foreground tabular-nums">{done} of {tasks.length} done{skipped > 0 && ` · ${skipped} skipped`}</span>}
        {checking && <Loader2 className="ml-auto size-3.5 animate-spin text-muted-foreground motion-reduce:animate-none" aria-label="Checking the tasks" />}
      </div>
      {tasks.length ? <ul className="divide-y divide-border/50">{shown.map((t) => <TaskRow key={t.task.id} t={t} onDone={onDone} onChoice={onChoice} onEdit={onEdit} onRetry={onRetry} onFix={onFix} />)}</ul>
        : <p className="px-3 py-3 text-[13px] text-muted-foreground">Add what you do for every month: send money home, pay a card, check what others owe you. Bench can look for the payment by itself.</p>}
      {tasks.length > LISTED && <Button size="xs" variant="ghost" className="mx-1 my-1" onClick={() => setAll(!all)}>{all ? "Show fewer" : `Show all ${tasks.length}`}</Button>}
      <div className="flex gap-2 border-t border-border px-3 py-2"><Button size="sm" variant="outline" className="font-normal" onClick={onAdd}><Plus />Add task</Button><Button size="sm" variant="ghost" className="font-normal" onClick={onManage}>Manage tasks</Button></div>
    </section>
  );
}

function TaskRow({ t, onDone, onChoice, onEdit, onRetry, onFix }: { t: TaskResult } & Pick<Props, "onDone" | "onChoice" | "onEdit" | "onRetry" | "onFix">) {
  const { task, state } = t, [open, setOpen] = useState(false), [asking, setAsking] = useState<"manual" | "skip" | null>(null), [reason, setReason] = useState(""), [busy, setBusy] = useState(false), [problem, setProblem] = useState<string | null>(null);
  const { icon: Icon, tone } = taskLook(state), byHand = task.completion.kind === "manual", ticked = byHand && state === "done", id = `task-${task.id}`, plain = byHand && (state === "due" || state === "done");
  const decide = async (choice: TaskChoice | null) => { setBusy(true); setProblem(null); try { await onChoice(task.id, choice); setAsking(null); setReason(""); } catch (error) { setProblem(error instanceof Error ? error.message : "It could not be saved."); } finally { setBusy(false); } };
  // Those that are in question; the one that was taken is said above them.
  const others = state === "matched" ? [] : t.candidates, view = (c: Candidate) => <FixButton quiet fix={{ label: "View transaction", to: "entries", title: task.name, ids: c.ids }} about={`${task.name} · ${formatDay(c.date)}`} onFix={onFix} className={t.evidence?.id === c.id ? "-ml-2" : undefined} />;
  const line = [t.detail, t.reason].filter(Boolean).join(" · ");
  return (
    <li>
      <div className="relative flex items-start gap-2 px-3 py-2 text-[13px] hover:bg-muted/40">
        {byHand && state !== "skipped" ? <Checkbox className="relative z-10 mt-0.5" checked={ticked} aria-label={task.name} onCheckedChange={(on) => onDone(task.id, on)} /> : <Icon className={cn("mt-0.5 size-4 shrink-0", tone, !state && "animate-spin motion-reduce:animate-none")} aria-hidden />}
        <div className="min-w-0 flex-1">
          <div className="flex items-start gap-2">
            <button type="button" aria-expanded={open} aria-controls={id} onClick={() => setOpen(!open)} className={cn("min-w-0 flex-1 text-left break-words outline-none after:absolute after:inset-0 focus-visible:after:ring-2 focus-visible:after:ring-ring focus-visible:after:ring-inset", ticked && "text-muted-foreground line-through")}>{task.name}</button>
            {!plain && <span className={cn("shrink-0 text-xs font-medium", tone)}>{taskLabel(t)}</span>}
          </div>
          {(line || task.note) && <p className="text-xs break-words text-muted-foreground tabular-nums">{line || task.note}</p>}
        </div>
        <ChevronDown className={cn("mt-0.5 size-3.5 shrink-0 text-muted-foreground transition-transform motion-reduce:transition-none", open && "rotate-180")} aria-hidden />
      </div>
      {open && <div id={id} className="space-y-2 bg-muted/20 px-3 py-2 pl-9 text-[13px]">
        {t.evidence && <div className="space-y-0.5"><p className="break-words tabular-nums">{candidateLine(t.evidence)} · {t.evidence.cleared ? "Cleared" : "Not cleared"}</p><p className="text-xs text-muted-foreground">{t.decided ? "Chosen by you" : "Fits the rule of this task"}{t.also.length > 0 && `. It also stands for ${t.also.join(", ")}`}</p>{view(t.evidence)}</div>}
        {others.filter((c) => c.id !== t.evidence?.id).map((c) => <div key={c.id} className="space-y-0.5"><p className="break-words tabular-nums">{candidateLine(c)}{!c.cleared && " · Not cleared"}</p>{c.doubt && <p className="text-xs text-muted-foreground">{c.doubt}</p>}
          <div className="flex gap-1"><Button size="xs" variant="outline" className="font-normal" disabled={busy} aria-label={`Choose the entry of ${formatDay(c.date)}`} onClick={() => void decide({ kind: "evidence", id: c.id, sign: c.sign })}>Choose</Button>{view(c)}</div></div>)}
        <p className="text-xs text-muted-foreground">{scheduleWords(task)}{t.window && `. Looks from ${formatDay(t.window.from)} to ${formatDay(t.window.to)}`}{line && task.note && `. ${task.note}`}</p>
        {asking ? <form className="space-y-1.5" onSubmit={(e) => { e.preventDefault(); if (asking === "skip" || reason.trim().length >= 3) void decide(asking === "skip" ? { kind: "skip", reason: reason.trim() || null } : { kind: "manual", reason: reason.trim() }); }}>
          <Input autoFocus value={reason} maxLength={500} onChange={(e) => setReason(e.target.value)} aria-label={asking === "skip" ? "Reason for skipping (optional)" : "Why it is done"} placeholder={asking === "skip" ? "Reason (optional)" : "Why it is done, such as: paid in cash"} className="h-7 text-[13px]" />
          <div className="flex gap-1"><Button type="submit" size="xs" disabled={busy || (asking === "manual" && reason.trim().length < 3)}>{asking === "skip" ? "Skip this month" : "Mark as done"}</Button><Button type="button" size="xs" variant="ghost" onClick={() => { setAsking(null); setReason(""); }}>Cancel</Button></div></form>
          : <div className="flex flex-wrap gap-1">
            {state === "unavailable" && <Button size="xs" variant="outline" className="font-normal" onClick={onRetry}>Try again</Button>}
            {t.decided ? <Button size="xs" variant="outline" className="font-normal" disabled={busy} onClick={() => void decide(null)}>{state === "skipped" ? "Do not skip" : "Reset decision"}</Button> : <>
              {!byHand && !isComplete(state) && <Button size="xs" variant="outline" className="font-normal" onClick={() => setAsking("manual")}>Complete manually</Button>}
              {!isComplete(state) && <Button size="xs" variant="outline" className="font-normal" onClick={() => setAsking("skip")}>Skip this month</Button>}</>}
            <Button size="xs" variant="ghost" className={cn("font-normal", state === "done" || state === "matched" ? !t.decided && "-ml-2" : "")} aria-label={`Edit ${task.name}`} onClick={() => onEdit(task.id)}>Edit task</Button></div>}
        {problem && <p role="alert" className="text-xs text-destructive">{problem}</p>}
      </div>}
    </li>
  );
}
