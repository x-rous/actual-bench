"use client";
import { useState, type ReactNode } from "react";
import { Archive, CalendarRange, ListChecks } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { formatDay } from "@/lib/financial-insights/period";
import { isTaskOpen, type CloseRecord, type CloseSnapshot, type TaskState } from "@/lib/period-close/model";
import type { BackupLost } from "../hooks/useCloseBackup";
import { CHECK_LABEL, count, STATUS_LABEL } from "../lib/checks";
import { closedAgainst, dayOfMoment, moment, monthName } from "../lib/months";
import { isComplete, TASK_LABEL } from "../lib/tasks";
import { sourceOf } from "./AccountBalances";
import { BackupStatus } from "./BackupStatus";
import { QUESTIONS, type Group, type Item, type ItemId } from "./Checklist";
import { Details } from "./Details";
import { MonthSummaryParts } from "./MonthSummary";
import { EvidenceOf, hasEvidence, PlanningRows } from "./Evidence";
import { Band, DayLine, Figures, Note, number, State, Table, when, type Figure } from "./parts";
import { planningWords } from "../lib/planningWords";
import { money, StatusBadge, statusLook, TONE } from "./shared";
import { taskTone } from "./CustomTasks";

type Recorded = CloseSnapshot["tasks"][number];
/** A record from before tasks had states knows only what was ticked. */
const stateOf = (t: Recorded): TaskState => t.state ?? (t.done ? "done" : "due"), wordOf = (t: Recorded) => (isTaskOpen(t) && stateOf(t) === "due" ? "Not done" : TASK_LABEL[stateOf(t)]);

/** The list of a month that is done: the same questions, with what was recorded. */
export function closedGroups({ snapshot: s }: CloseRecord, /** Something in it changed in Actual since. */ changed: boolean): Group[] {
  const line = (id: CloseSnapshot["checks"][number]["id"]): Item[] => s.checks.filter((c) => c.id === id && c.status !== "not-applicable").map((c) => ({ id, title: CHECK_LABEL[id], look: statusLook(c.status), word: c.status === "review" ? "To review" : STATUS_LABEL[c.status] }));
  return [
    { id: "record", title: "Closed month", items: [{ id: "close" as const, title: "Closing record", look: { icon: Archive, tone: changed ? TONE.look : TONE.quiet }, word: changed ? "Changed" : "" }] },
    ...QUESTIONS.map((q) => ({ id: q.id, title: q.title, items: q.checks.flatMap(line) })),
    { id: "before", title: "Monthly review", items: [...line("budget"), ...(s.planning ? [{ id: "planning" as const, title: "Planning review", look: { icon: CalendarRange, tone: TONE.quiet }, word: "" }] : []), ...(s.tasks.length ? [{ id: "tasks" as const, title: "Custom tasks", look: s.tasks.some(isTaskOpen) ? { icon: ListChecks, tone: TONE.quiet } : statusLook("passed"), word: `${s.tasks.filter((t) => isComplete(stateOf(t))).length} of ${s.tasks.length}` }] : [])] },
  ].filter((g) => g.items.length);
}

/** Where the record does not hold every line. */
const Cut = () => <Note>There were more lines than a record keeps, so the numbers above are not the whole. The result of the check is.</Note>;
/** What was recorded about one line. None of it is read again, and the page says so. */
export function ClosedDetails({ close, item, changes, lost, onBackup }: { close: CloseRecord; item: ItemId; /** What is different in Actual now. */ changes: ReactNode; lost: BackupLost | null; onBackup: () => void }) {
  const s = close.snapshot, check = s.checks.find((c) => c.id === item);
  if (check) return (
    <Details title={CHECK_LABEL[check.id]} summary={check.summary} badge={<StatusBadge status={check.status} label={s.accepted?.checks.includes(check.id) ? `Accepted · ${STATUS_LABEL[check.status]}` : undefined} />}>
      {check.id === "balances" && s.accounts.length > 0 ? <RecordedBalances snapshot={s} /> : hasEvidence(check.id, s.evidence) ? <><EvidenceOf id={check.id} evidence={s.evidence} month={s.month} days={s.bills} live={null} />{!!check.unread?.length && <Lines lines={check.unread} all={check.unread.length} />}{s.evidence?.cut?.includes(check.id) && <Cut />}</>
        : <>{check.id === "cards" && s.bills && <Note>Bills due from {formatDay(s.bills.from)} to {formatDay(s.bills.through)}</Note>}<Lines lines={check.details} all={check.findings} /></>}
      <Recorded />
    </Details>);
  if (item === "tasks") return (
    <Details title="Custom tasks" summary={`${s.tasks.filter((t) => isComplete(stateOf(t))).length} of ${count(s.tasks.length, "task")} done`}>
      <Table caption="Custom tasks" heads={[{ label: "Task" }, { label: "Due" }, { label: "How it stood" }, { label: "Status" }]}>
        {s.tasks.map((t) => <tr key={t.id}><td className="min-w-40">{t.name}</td><td className={when}>{t.due ? formatDay(t.due) : "-"}</td><td className="text-muted-foreground">{[t.evidence ? `${t.evidence.text}, ${money(t.evidence.amountMinor)} on ${formatDay(t.evidence.date)}` : t.detail, t.reason].filter(Boolean).join(" · ") || "-"}</td><td><State tone={taskTone[stateOf(t)]}>{isTaskOpen(t) ? `Accepted · ${wordOf(t)}` : wordOf(t)}</State></td></tr>)}
      </Table><Recorded /></Details>);
  if (item === "planning" && s.planning) return <Details title="Planning review" summary={s.planning.problem ? `Couldn't check: ${s.planning.problem}` : planningWords(s.planning)}>{s.evidence?.planning ? <PlanningRows rows={s.evidence.planning} month={s.month} live={null} /> : <Lines lines={s.planning.details} all={s.planning.in + s.planning.out + s.planning.conflicts} />}{s.evidence?.cut?.includes("planning") && <Cut />}<Recorded /></Details>;
  const figure = (label: string, value: number | null): Figure => ({ label, value: value === null ? "-" : money(value) });
  const accepted = s.accepted && [...s.checks.filter((c) => s.accepted!.checks.includes(c.id)).map((c) => `${CHECK_LABEL[c.id]} (${STATUS_LABEL[c.status].toLowerCase()})`), ...s.tasks.filter((t) => s.accepted!.tasks.includes(t.id)).map((t) => `${t.name} (${wordOf(t).toLowerCase()})`)];
  return (
    <Details title={`${monthName(s.month)} closed`} badge={<State tone={accepted ? "look" : "good"}>{accepted ? "With exceptions" : "Nothing left open"}</State>}
      summary={[`Month ended ${formatDay(s.periodEnd)}`, s.evidenceAt ? `Evidence read ${moment(s.evidenceAt)}` : null].filter(Boolean).join(" · ")}>
      <DayLine label="Closed" day={moment(close.closedAt)} note={s.target ? `${closedAgainst(dayOfMoment(close.closedAt), s.target)}, ${formatDay(s.target)}` : undefined} />
      {changes}
      <Figures items={[figure("Income", s.receivedMinor), figure("Spending", s.spentMinor), figure("Net", s.netMinor), ...(s.plannedMinor === null ? [] : [figure(s.budgetMode === "envelope" ? "Assigned" : "Planned spending", s.plannedMinor)])]} />
      {s.netNote && <p className="border-b border-border px-4 py-2 text-xs text-muted-foreground">{s.netNote}</p>}
      {accepted && <section aria-label="Exceptions"><Band title="Exceptions" /><div className="space-y-1 border-b border-border px-4 py-2.5 text-[13px] break-words"><p><span className="font-semibold">Accepted while open:</span> {accepted.join(", ")}</p><p><span className="font-semibold">Reason for closing with exceptions:</span> {s.accepted!.reason}</p></div></section>}
      {s.summary && <MonthSummaryParts month={s.month} now={s} summary={s.summary} open={[...s.checks.filter((c) => s.accepted?.checks.includes(c.id)).map((c) => CHECK_LABEL[c.id]), ...s.tasks.filter((t) => s.accepted?.tasks.includes(t.id)).map((t) => t.name)]} />}
      <BackupStatus close={close} lost={lost} onBackup={onBackup} />
      <Recorded />
    </Details>
  );
}
const Recorded = () => <Note>Everything here is <strong className="font-semibold text-foreground">as recorded at close</strong>, not as it is now, except what changed since. Actual was not locked.</Note>;
const Lines = ({ lines, all }: { lines: readonly string[]; /** How many there were. */ all: number }) => (lines.length ? <div className="border-b border-border"><ul className="divide-y divide-border/60 text-[13px]">{lines.map((d, i) => <li key={i} className="px-4 py-1.5 break-words tabular-nums">{d}</li>)}</ul>{all > lines.length && <p className="px-4 py-1.5 text-xs text-muted-foreground">{lines.length} of {all} were recorded.</p>}</div> : null);

function RecordedBalances({ snapshot: s }: { snapshot: CloseSnapshot }) {
  return (
    <div>
      <Table caption={`Balances on ${formatDay(s.periodEnd)}`} heads={[{ label: "Account" }, { label: `Actual, ${formatDay(s.periodEnd)}`, right: true }, { label: "Cleared", right: true }, { label: "Bank", right: true }, { label: "Difference", right: true }, { label: "Where the bank's balance is from" }]}>
        {s.accounts.map((a) => <tr key={a.id}><td className="min-w-40">{a.name}</td><td className={number}>{money(a.balanceMinor)}</td><td className={number}>{a.clearedMinor === undefined ? "-" : money(a.clearedMinor)}</td><td className={number}>{a.proof ? money(a.proof.amountMinor) : "-"}</td><td className={number}>{a.proof ? money(a.proof.amountMinor - a.balanceMinor) : "-"}</td><td className="text-muted-foreground">{a.proof ? sourceOf(a.proof) : "No bank balance"}</td></tr>)}
      </Table>
      {s.excluded.length > 0 && <p className="border-b border-border px-4 py-2 text-xs text-muted-foreground">Left out by you: {s.excluded.join(", ")}</p>}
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
        <form id="reopen" className="space-y-1.5" onSubmit={(e) => { e.preventDefault(); if (!busy) void reopen(); }}><Label htmlFor="reopen-reason">Reason (optional)</Label><Input id="reopen-reason" autoFocus value={reason} maxLength={500} onChange={(e) => setReason(e.target.value)} />{problem && <p role="alert" className="text-[13px] text-destructive">{problem}</p>}</form>
        <DialogFooter><Button variant="outline" onClick={onClose}>Cancel</Button><Button type="submit" form="reopen" disabled={busy}>Reopen month</Button></DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
