"use client";
import { useState } from "react";
import { CheckCircle2, CircleAlert } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { formatDay } from "@/lib/financial-insights/period";
import { isTaskOpen, type CheckId, type CloseRecord, type CloseSnapshot } from "@/lib/period-close/model";
import { cn } from "@/lib/utils";
import { count, STATUS_LABEL } from "../lib/checks";
import { moment, monthName } from "../lib/months";
import type { BackupLost } from "../hooks/useCloseBackup";
import { BackupStatus } from "./BackupStatus";
import { TASK_LABEL } from "../lib/tasks";
import { CheckSection } from "./CheckSection";
import { RecordedPlanning } from "./PlanningReview";
import { cardClass, money, StatusBadge, TONE } from "./shared";
import { taskLook } from "./TasksCard";

const head = "pb-2 text-[13px] font-semibold";
/** A month that is done: what was recorded when it was closed. None of it is read again, and it says so. */
export function ClosedSummary({ close, lost, opened, onToggle, onBackup }: { close: CloseRecord; lost: BackupLost | null; opened: readonly (CheckId | "planning")[]; onToggle: (id: CheckId | "planning") => void; onBackup: () => void }) {
  const { snapshot: s } = close, checks = s.checks.filter((c) => c.status !== "not-applicable"), passed = checks.filter((c) => c.status === "passed").length, exceptions = s.accepted ? s.accepted.checks.length + s.accepted.tasks.length : 0, done = s.tasks.filter((t) => t.done).length, skipped = s.tasks.filter((t) => t.state === "skipped").length, clean = !s.accepted;
  const figures: [string, number | null][] = [["Income", s.receivedMinor], ["Spending", s.spentMinor], ["Net", s.netMinor], ...(s.plannedMinor === null ? [] : [[s.budgetMode === "envelope" ? "Assigned" : "Planned spending", s.plannedMinor] as [string, number]])];
  const Icon = clean ? CheckCircle2 : CircleAlert;
  return (
    <div className="space-y-5">
      <section aria-label="Closed month" className={cn(cardClass, "space-y-3 px-4 py-4", clean ? "border-emerald-500/40" : "border-amber-500/40")}>
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1"><Icon className={cn("size-5", clean ? TONE.good : TONE.look)} aria-hidden /><h2 className="text-base font-semibold">{monthName(s.month)} closed</h2><span className="ml-auto text-xs text-muted-foreground">{moment(close.closedAt)}</span></div>
        <p className="text-[13px]">{[exceptions ? `Closed with ${count(exceptions, "exception")}` : null, `${passed} of ${count(checks.length, "check")} passed`, s.tasks.length ? `${done} of ${count(s.tasks.length, "task")} done${skipped ? `, ${skipped} skipped` : ""}` : null].filter(Boolean).join(" · ")}</p>
        <p className="text-xs text-muted-foreground">{[`Period ended ${formatDay(s.periodEnd)}`, s.target ? `Target was ${formatDay(s.target)}` : null, s.evidenceAt ? `Evidence read ${moment(s.evidenceAt)}` : null].filter(Boolean).join(" · ")}</p>
        <dl className="grid grid-cols-2 gap-x-8 gap-y-3 sm:flex sm:flex-wrap sm:gap-x-12">{figures.map(([label, value]) => <div key={label}><dt className="text-xs text-muted-foreground">{label}</dt><dd className="text-xl leading-7 font-semibold tabular-nums">{value === null ? "-" : money(value)}</dd></div>)}</dl>
        {s.netNote && <p className="text-xs text-muted-foreground">{s.netNote}</p>}
        <p className="text-xs text-muted-foreground">Everything here is <strong className="font-semibold text-foreground">as recorded at close</strong>, not as it is now. Actual was not locked.</p>
        <div className="border-t border-border pt-3"><BackupStatus close={close} lost={lost} onBackup={onBackup} /></div>
      </section>
      {s.accepted && <p className="text-[13px] break-words"><span className="font-semibold">Reason for closing with exceptions:</span> {s.accepted.reason}</p>}
      <section aria-labelledby="recorded-checks"><h2 id="recorded-checks" className={head}>Recorded checks</h2>
        <div className={cardClass}>{checks.map((c) => {
          const accepted = s.accepted?.checks.includes(c.id), balances = c.id === "balances" && s.accounts.length > 0;
          return (
            <CheckSection wide key={c.id} id={c.id} summary={c.summary} open={opened.includes(c.id)} onToggle={() => onToggle(c.id)} badge={<StatusBadge status={c.status} label={accepted ? `Accepted · ${STATUS_LABEL[c.status]}` : undefined} />}>
              {balances ? <RecordedBalances snapshot={s} /> : c.details.length > 0 && <>
                <ul className="divide-y divide-border/50 text-[13px]">{c.details.map((d, i) => <li key={i} className="py-1 break-words">{d}</li>)}</ul>
                {c.findings > c.details.length && <p className="pt-1.5 text-xs text-muted-foreground">{c.details.length} of {c.findings} findings were recorded.</p>}
              </>}
            </CheckSection>
          );
        })}</div>
      </section>
      {s.tasks.length > 0 && <section aria-labelledby="recorded-tasks"><h2 id="recorded-tasks" className={head}>Recorded tasks</h2>
        <ul className={cn(cardClass, "divide-y divide-border/50 px-4 text-[13px]")}>{s.tasks.map((t) => {
          // A record from before tasks had states knows only what was ticked.
          const state = t.state ?? (t.done ? "done" : "due"), { icon: Icon, tone } = taskLook(state), open = isTaskOpen(t), more = [t.evidence ? `${t.evidence.text}, ${money(Math.abs(t.evidence.amountMinor))} on ${formatDay(t.evidence.date)}` : t.detail, t.reason].filter(Boolean).join(" · ");
          return <li key={t.id} className="flex items-start gap-2 py-1.5"><Icon className={cn("mt-0.5 size-4 shrink-0", tone)} aria-hidden /><span className="min-w-0 flex-1 break-words">{t.name}{more && <span className="block text-xs text-muted-foreground tabular-nums">{more}</span>}</span><span className={cn("shrink-0 text-xs font-medium", tone)}>{open ? `Accepted · ${state === "due" ? "Not done" : TASK_LABEL[state]}` : TASK_LABEL[state]}</span></li>;
        })}</ul>
      </section>}
      {s.planning && <RecordedPlanning planning={s.planning} open={opened.includes("planning")} onToggle={() => onToggle("planning")} />}
    </div>
  );
}

function RecordedBalances({ snapshot: s }: { snapshot: CloseSnapshot }) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-[13px]"><caption className="sr-only">Balances on {formatDay(s.periodEnd)}</caption><thead className="text-xs text-muted-foreground"><tr className="[&>th]:py-1 [&>th]:pr-4 [&>th]:font-medium"><th scope="col" className="text-left">Account</th><th scope="col" className="text-right">Actual, {formatDay(s.periodEnd)}</th><th scope="col" className="text-right">Bank</th><th scope="col" className="text-right">Difference</th><th scope="col" className="text-left">Proof</th></tr></thead>
        <tbody>{s.accounts.map((a) => <tr key={a.id} className="border-t border-border/50 [&>td]:py-1 [&>td]:pr-4"><td>{a.name}</td><td className="text-right tabular-nums">{money(a.balanceMinor)}</td><td className="text-right tabular-nums">{a.proof ? money(a.proof.amountMinor) : "-"}</td><td className="text-right tabular-nums">{a.proof ? money(a.proof.amountMinor - a.balanceMinor) : "-"}</td><td className="text-muted-foreground">{!a.proof ? "None" : a.proof.source === "manual" ? "Entered by you" : `From the reconciliation${a.proof.statement ? ` of ${a.proof.statement}` : ""}`}</td></tr>)}</tbody></table>
      {s.excluded.length > 0 && <p className="border-t border-border/50 pt-1.5 text-xs text-muted-foreground">Left out by you: {s.excluded.join(", ")}</p>}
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
