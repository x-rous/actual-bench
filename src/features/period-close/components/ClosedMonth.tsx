"use client";
import { useState } from "react";
import { Archive, CalendarRange, CheckCircle2, CircleAlert } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { formatDay } from "@/lib/financial-insights/period";
import { isTaskOpen, type CloseRecord, type CloseSnapshot, type TaskState } from "@/lib/period-close/model";
import { cn } from "@/lib/utils";
import type { BackupLost } from "../hooks/useCloseBackup";
import { CHECK_LABEL, STATUS_LABEL } from "../lib/checks";
import { moment, monthName } from "../lib/months";
import { TASK_LABEL } from "../lib/tasks";
import { sourceOf } from "./AccountBalances";
import { BackupStatus } from "./BackupStatus";
import { QUESTIONS, type Group, type Item, type ItemId } from "./Checklist";
import { Details } from "./Details";
import { EvidenceOf, hasEvidence, number, PlanningRows, Table } from "./Evidence";
import { planningWords } from "../lib/planningWords";
import { money, StatusBadge, statusLook, TONE } from "./shared";
import { taskLook } from "./TaskDetails";

type Recorded = CloseSnapshot["tasks"][number];
/** A record from before tasks had states knows only what was ticked. */
const stateOf = (t: Recorded): TaskState => t.state ?? (t.done ? "done" : "due"), wordOf = (t: Recorded) => (isTaskOpen(t) && stateOf(t) === "due" ? "Not done" : TASK_LABEL[stateOf(t)]);

/** The list of a month that is done: the same questions, with what was recorded. */
export function closedGroups({ snapshot: s }: CloseRecord): Group[] {
  const line = (id: CloseSnapshot["checks"][number]["id"]): Item[] => s.checks.filter((c) => c.id === id && c.status !== "not-applicable").map((c) => ({ id, title: CHECK_LABEL[id], look: statusLook(c.status), word: STATUS_LABEL[c.status] }));
  return [
    { id: "record", title: "Closed month", items: [{ id: "close" as const, title: "Closing record", look: { icon: Archive, tone: TONE.quiet }, word: "" }] },
    ...QUESTIONS.map((q) => ({ id: q.id, title: q.title, items: q.checks.flatMap(line) })),
    { id: "tasks", title: "My tasks", items: s.tasks.map((t): Item => ({ id: `task:${t.id}`, title: t.name, look: taskLook(stateOf(t)), word: wordOf(t) })) },
    { id: "before", title: "Monthly review", items: [...line("budget"), ...(s.planning ? [{ id: "planning" as const, title: "Planning review", look: { icon: CalendarRange, tone: TONE.quiet }, word: "" }] : [])] },
  ].filter((g) => g.items.length);
}

/** Where the record does not hold every line. */
const Cut = () => <p className="text-[13px] text-muted-foreground">There were more lines than a record keeps, so the numbers above are not the whole. The result of the check is.</p>;
/** What was recorded about one line. None of it is read again, and the page says so. */
export function ClosedDetails({ close, item, lost, onBackup }: { close: CloseRecord; item: ItemId; lost: BackupLost | null; onBackup: () => void }) {
  const s = close.snapshot, check = s.checks.find((c) => c.id === item), task = s.tasks.find((t) => `task:${t.id}` === item);
  if (check) return (
    <Details title={CHECK_LABEL[check.id]} summary={check.summary} badge={<StatusBadge status={check.status} label={s.accepted?.checks.includes(check.id) ? `Accepted · ${STATUS_LABEL[check.status]}` : undefined} />}>
      {check.id === "balances" && s.accounts.length > 0 ? <RecordedBalances snapshot={s} /> : hasEvidence(check.id, s.evidence) ? <><EvidenceOf id={check.id} evidence={s.evidence} month={s.month} days={s.bills} live={null} />{!!check.unread?.length && <Lines lines={check.unread} all={check.unread.length} />}{s.evidence?.cut?.includes(check.id) && <Cut />}</>
        : <>{check.id === "cards" && s.bills && <p className="text-[13px] text-muted-foreground">Bills due from {formatDay(s.bills.from)} to {formatDay(s.bills.through)}</p>}<Lines lines={check.details} all={check.findings} /></>}
      <Recorded />
    </Details>);
  if (task) {
    const { icon: Icon, tone } = taskLook(stateOf(task)), more = [task.evidence ? `${task.evidence.text}, ${money(task.evidence.amountMinor)} on ${formatDay(task.evidence.date)}` : task.detail, task.reason].filter(Boolean).join(" · ");
    return <Details title={task.name} summary={more} badge={<span className={cn("inline-flex items-center gap-1.5 text-[13px] font-medium", tone)}><Icon className="size-4" aria-hidden />{isTaskOpen(task) ? `Accepted · ${wordOf(task)}` : wordOf(task)}</span>}><Recorded /></Details>;
  }
  if (item === "planning" && s.planning) return <Details title="Planning review" summary={s.planning.problem ? `Couldn't check: ${s.planning.problem}` : planningWords(s.planning)}>{s.evidence?.planning ? <PlanningRows rows={s.evidence.planning} month={s.month} live={null} /> : <Lines lines={s.planning.details} all={s.planning.in + s.planning.out + s.planning.conflicts} />}{s.evidence?.cut?.includes("planning") && <Cut />}<Recorded /></Details>;
  const figures: [string, number | null][] = [["Income", s.receivedMinor], ["Spending", s.spentMinor], ["Net", s.netMinor], ...(s.plannedMinor === null ? [] : [[s.budgetMode === "envelope" ? "Assigned" : "Planned spending", s.plannedMinor] as [string, number]])];
  const accepted = s.accepted && [...s.checks.filter((c) => s.accepted!.checks.includes(c.id)).map((c) => `${CHECK_LABEL[c.id]} (${STATUS_LABEL[c.status].toLowerCase()})`), ...s.tasks.filter((t) => s.accepted!.tasks.includes(t.id)).map((t) => `${t.name} (${wordOf(t).toLowerCase()})`)], Icon = accepted ? CircleAlert : CheckCircle2;
  return (
    <Details title={`${monthName(s.month)} closed`} badge={<span className={cn("inline-flex items-center gap-1.5 text-[13px] font-medium", accepted ? TONE.look : TONE.good)}><Icon className="size-4" aria-hidden />{accepted ? "With exceptions" : "Nothing left open"}</span>}
      summary={[moment(close.closedAt), `Period ended ${formatDay(s.periodEnd)}`, s.evidenceAt ? `Evidence read ${moment(s.evidenceAt)}` : null].filter(Boolean).join(" · ")}>
      <dl className="grid grid-cols-2 gap-x-8 gap-y-3 border-y border-border py-3 sm:flex sm:flex-wrap sm:gap-x-12">{figures.map(([label, value]) => <div key={label}><dt className="text-xs text-muted-foreground">{label}</dt><dd className="text-xl leading-7 font-semibold tabular-nums">{value === null ? "-" : money(value)}</dd></div>)}</dl>
      {s.netNote && <p className="text-xs text-muted-foreground">{s.netNote}</p>}
      {accepted && <div className="space-y-1 text-[13px] break-words"><p><span className="font-semibold">Accepted while open:</span> {accepted.join(", ")}</p><p><span className="font-semibold">Reason for closing with exceptions:</span> {s.accepted!.reason}</p></div>}
      <BackupStatus close={close} lost={lost} onBackup={onBackup} />
      <Recorded />
    </Details>
  );
}
const Recorded = () => <p className="text-xs text-muted-foreground">Everything here is <strong className="font-semibold text-foreground">as recorded at close</strong>, not as it is now. Actual was not locked.</p>;
const Lines = ({ lines, all }: { lines: readonly string[]; /** How many there were. */ all: number }) => (lines.length ? <div><ul className="divide-y divide-border/50 border-y border-border text-[13px]">{lines.map((d, i) => <li key={i} className="py-1.5 break-words tabular-nums">{d}</li>)}</ul>{all > lines.length && <p className="pt-1.5 text-xs text-muted-foreground">{lines.length} of {all} were recorded.</p>}</div> : null);

function RecordedBalances({ snapshot: s }: { snapshot: CloseSnapshot }) {
  return (
    <div>
      <Table caption={`Balances on ${formatDay(s.periodEnd)}`} heads={[{ label: "Account" }, { label: `Actual, ${formatDay(s.periodEnd)}`, right: true }, { label: "Cleared", right: true }, { label: "Bank", right: true }, { label: "Difference", right: true }, { label: "Where the bank's balance is from", wide: true }]}>
        {s.accounts.map((a) => <tr key={a.id}><td className="min-w-40">{a.name}</td><td className={number}>{money(a.balanceMinor)}</td><td className={number}>{a.clearedMinor === undefined ? "-" : money(a.clearedMinor)}</td><td className={number}>{a.proof ? money(a.proof.amountMinor) : "-"}</td><td className={number}>{a.proof ? money(a.proof.amountMinor - a.balanceMinor) : "-"}</td><td className="text-muted-foreground">{a.proof ? sourceOf(a.proof) : "No bank balance"}</td></tr>)}
      </Table>
      {s.excluded.length > 0 && <p className="border-t border-border/50 py-1.5 text-xs text-muted-foreground">Left out by you: {s.excluded.join(", ")}</p>}
    </div>
  );
}

export function ReopenDialog({ month, onReopen, onClose }: { month: string; onReopen: (reason: string) => Promise<unknown>; onClose: () => void }) {
  const [reason, setReason] = useState(""), [busy, setBusy] = useState(false), [problem, setProblem] = useState<string | null>(null);
  const reopen = async () => { setBusy(true); setProblem(null); try { await onReopen(reason.trim()); onClose(); } catch (error) { setProblem(error instanceof Error ? error.message : "It could not be reopened."); setBusy(false); } };
  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader><DialogTitle>Reopen {monthName(month)}?</DialogTitle><DialogDescription>The checks run again, and you can close the month once more. The record of this close is kept.</DialogDescription></DialogHeader>
        <form id="reopen" className="space-y-1.5" onSubmit={(e) => { e.preventDefault(); if (!busy && reason.trim().length >= 3) void reopen(); }}><Label htmlFor="reopen-reason">Reason for reopening</Label><Input id="reopen-reason" autoFocus value={reason} maxLength={500} onChange={(e) => setReason(e.target.value)} />{problem && <p role="alert" className="text-[13px] text-destructive">{problem}</p>}</form>
        <DialogFooter><Button variant="outline" onClick={onClose}>Cancel</Button><Button type="submit" form="reopen" disabled={busy || reason.trim().length < 3}>Reopen month</Button></DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
