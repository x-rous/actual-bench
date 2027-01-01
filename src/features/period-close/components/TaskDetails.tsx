"use client";
import { useState } from "react";
import { CheckCircle2, CircleAlert, CircleDashed, Clock, HelpCircle, Loader2, MinusCircle, type LucideIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import type { TaskChoice, TaskState } from "@/lib/period-close/model";
import { formatDay } from "@/lib/financial-insights/period";
import { cn } from "@/lib/utils";
import { isComplete, KIND_LABEL, scheduleWords, taskLabel, type Candidate, type TaskResult } from "../lib/tasks";
import { Details } from "./Details";
import { FixButton, money, TONE, type OnFix } from "./shared";

const LOOK: Record<TaskState, { icon: LucideIcon; tone: string }> = {
  done: { icon: CheckCircle2, tone: TONE.good }, matched: { icon: CheckCircle2, tone: TONE.good }, manual: { icon: CheckCircle2, tone: TONE.quiet }, skipped: { icon: MinusCircle, tone: TONE.quiet }, upcoming: { icon: Clock, tone: TONE.quiet },
  due: { icon: CircleDashed, tone: TONE.quiet }, missing: { icon: CircleAlert, tone: TONE.look }, review: { icon: CircleAlert, tone: TONE.look }, unavailable: { icon: HelpCircle, tone: TONE.bad },
};
export const taskLook = (state: TaskState | null) => (state ? LOOK[state] : { icon: Loader2, tone: TONE.quiet, spin: true });

type Props = { t: TaskResult; checking: boolean; onDone: (id: string, done: boolean) => void; onChoice: (id: string, choice: TaskChoice | null) => Promise<unknown>; onEdit: (id: string) => void; onRetry: () => void; onFix: OnFix };
/** One of the user's tasks in this month: how it stands, by which entry, and what the user can say about it. */
export function TaskDetails({ t, checking, onDone, onChoice, onEdit, onRetry, onFix }: Props) {
  const { task, state } = t, [asking, setAsking] = useState<"manual" | "skip" | null>(null), [reason, setReason] = useState(""), [busy, setBusy] = useState(false), [problem, setProblem] = useState<string | null>(null);
  const { icon: Icon, tone } = taskLook(state), byHand = task.completion.kind === "manual", open = !isComplete(state);
  const decide = async (choice: TaskChoice | null) => { setBusy(true); setProblem(null); try { await onChoice(task.id, choice); setAsking(null); setReason(""); } catch (error) { setProblem(error instanceof Error ? error.message : "It could not be saved."); } finally { setBusy(false); } };
  // The one that stands for it, and those that are in question.
  const listed: Candidate[] = [...(t.evidence ? [t.evidence] : []), ...(state === "matched" ? [] : t.candidates.filter((c) => c.id !== t.evidence?.id))];
  return (
    <Details title={task.name} checking={checking && !byHand} badge={<span className={cn("inline-flex items-center gap-1.5 text-[13px] font-medium", tone)}><Icon className={cn("size-4", !state && "animate-spin motion-reduce:animate-none")} aria-hidden />{taskLabel(t)}</span>}
      summary={[t.detail, t.reason].filter(Boolean).join(" · ")} actions={<>
        {state === "unavailable" && <Button size="sm" variant="outline" className="font-normal" onClick={onRetry}>Try again</Button>}
        {byHand && state !== "skipped" && <Button size="sm" variant={open ? "default" : "outline"} onClick={() => onDone(task.id, open)}>{open ? "Mark as done" : "Not done yet"}</Button>}
        {t.decided ? <Button size="sm" variant="outline" className="font-normal" disabled={busy} onClick={() => void decide(null)}>{state === "skipped" ? "Do not skip" : "Reset decision"}</Button> : <>
          {!byHand && open && <Button size="sm" variant="outline" className="font-normal" onClick={() => setAsking("manual")}>Complete manually</Button>}
          {open && <Button size="sm" variant="outline" className="font-normal" onClick={() => setAsking("skip")}>Skip this month</Button>}</>}
        <Button size="sm" variant="outline" className="font-normal" aria-label={`Edit ${task.name}`} onClick={() => onEdit(task.id)}>Edit task</Button></>}>
      {asking && <form className="flex flex-wrap items-center gap-2 rounded-md border border-border bg-muted/20 px-3 py-2" onSubmit={(e) => { e.preventDefault(); if (asking === "skip" || reason.trim().length >= 3) void decide(asking === "skip" ? { kind: "skip", reason: reason.trim() || null } : { kind: "manual", reason: reason.trim() }); }}>
        <Input autoFocus readOnly={busy} value={reason} maxLength={500} onChange={(e) => setReason(e.target.value)} aria-label={asking === "skip" ? "Reason for skipping (optional)" : "Why it is done"} placeholder={asking === "skip" ? "Reason (optional)" : "Why it is done, such as: paid in cash"} className="h-7 min-w-48 flex-1 text-[13px]" />
        <Button type="submit" size="sm" disabled={busy || (asking === "manual" && reason.trim().length < 3)}>{asking === "skip" ? "Skip it" : "Complete it"}</Button><Button type="button" size="sm" variant="ghost" onClick={() => { setAsking(null); setReason(""); }}>Cancel</Button></form>}
      {problem && <p role="alert" className="text-[13px] text-destructive">{problem}</p>}
      {listed.length > 0 && <div className="overflow-x-auto border-b border-border"><table className="w-full text-[13px]"><caption className="sr-only">Entries for {task.name}</caption>
        <thead className="text-left text-xs text-muted-foreground"><tr className="[&>th]:py-1 [&>th]:pr-4 [&>th]:font-medium [&>th]:whitespace-nowrap"><th scope="col">Date</th><th scope="col">Entry</th><th scope="col" className="text-right">Amount</th><th scope="col">Cleared</th><th scope="col" className="w-full">Why</th><th scope="col"><span className="sr-only">Choose or open</span></th></tr></thead>
        <tbody>{listed.map((c) => { const taken = c.id === t.evidence?.id; return (
          <tr key={c.id} className="border-t border-border/50 [&>td]:py-1 [&>td]:pr-4"><td className="whitespace-nowrap tabular-nums">{formatDay(c.date)}</td><td className="min-w-40 @3xl:whitespace-nowrap">{c.text}</td><td className="text-right whitespace-nowrap tabular-nums">{money(c.amountMinor)}</td><td className="whitespace-nowrap">{c.cleared ? "Cleared" : "Not cleared"}</td>
            <td className="text-muted-foreground">{taken ? `${t.decided ? "Chosen by you" : "Fits the rule of this task"}${t.also.length ? `. It also stands for ${t.also.join(", ")}` : ""}` : c.doubt}</td>
            <td><span className="flex justify-end gap-1">{!taken && <Button size="xs" variant="outline" className="font-normal" disabled={busy} aria-label={`Choose the entry of ${formatDay(c.date)}`} onClick={() => void decide({ kind: "evidence", id: c.id, sign: c.sign })}>Choose</Button>}<FixButton quiet fix={{ label: "View transaction", to: "entries", title: task.name, ids: c.ids }} about={`${task.name} · ${formatDay(c.date)}`} onFix={onFix} /></span></td></tr>); })}</tbody></table></div>}
      <p className="text-xs text-muted-foreground">{KIND_LABEL[task.completion.kind]} · {scheduleWords(task)}{t.window && ` · Looks from ${formatDay(t.window.from)} to ${formatDay(t.window.to)}`}</p>
      {task.note && <p className="text-[13px] break-words">{task.note}</p>}
    </Details>
  );
}
