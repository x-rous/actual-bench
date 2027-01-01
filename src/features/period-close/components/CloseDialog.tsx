"use client";
import { Fragment, useEffect, useId, useRef, useState } from "react";
import Link from "next/link";
import { useQueryClient } from "@tanstack/react-query";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";
import { typedRows } from "@/features/transactions/components/AddRows";
import { CHECK_IDS, type CloseCommand, type CloseSettings } from "@/lib/period-close/model";
import { generateId } from "@/lib/uuid";
import { useBudgetEditsStore } from "@/store/budgetEdits";
import type { ConnectionInstance } from "@/store/connection";
import { selectHasChanges, useStagedStore } from "@/store/staged";
import { useBackupRules } from "../hooks/useCloseBackup";
import { CHECK_LABEL, count, reasonOf } from "../lib/checks";
import { formatDay } from "@/lib/financial-insights/period";
import { moment, monthName } from "../lib/months";
import type { Span } from "../lib/reads";
import { targetWords } from "../lib/occurrences";
import { buildSnapshot, isOpen, isTaskLeft, signOf, type Look } from "../lib/snapshot";
import { isComplete, taskLabel, type TaskResult } from "../lib/tasks";
import type { ItemId } from "./Checklist";
import { money, StatusBadge } from "./shared";
import { CheckCounts } from "./SummaryLine";
import { taskTone } from "./CustomTasks";
import { Band, Figures, State } from "./parts";

/** Older than this, the month is looked at once more before it is closed. */
const FRESH_MS = 2 * 60_000;
type Props = {
  connection: ConnectionInstance; span: Span; settings: CloseSettings; today: string; /** What the page showed when Close month was pressed, as `signOf` says it. */ seen: string; /** Accounts whose typed balance is not kept yet. */ drafts: number;
  look: () => Promise<Look>; /** Leaves the dialog for one of the lines of the page. */ onShow: (id: ItemId, /** Of the user's own. */ task?: string) => void; onConfirm: (command: Extract<CloseCommand, { action: "close" }>) => Promise<unknown>; onSettings: () => void; onClose: () => void;
};

/** The one question before a month is closed. Everything is read again first, and what changed since the user looked is asked about again. */
export function CloseDialog({ connection, span, settings, today, seen, drafts, look, onShow, onConfirm, onSettings, onClose }: Props) {
  const client = useQueryClient(), rules = useBackupRules(connection, true), staged = useStagedStore(selectHasChanges), budgetEdits = useBudgetEditsStore((s) => Object.keys(s.edits).length > 0 || Object.keys(s.holds).length > 0), [typed] = useState(() => (typedRows(connection.id)?.length ?? 0) > 0);
  const [found, setFound] = useState<Look | null>(null), [changed, setChanged] = useState(false), [problem, setProblem] = useState<string | null>(null), [working, setWorking] = useState<"reading" | "saving" | null>("reading");
  const [accepted, setAccepted] = useState(false), [reason, setReason] = useState(""), [backup, setBackup] = useState(settings.backup.after), [chosen, setChosen] = useState(settings.backup.policyId);
  // One id for this dialog: a confirmation that is sent twice is still one close.
  const [id] = useState(generateId), shown = useRef({ sign: seen, /** Not on the page, so known from the first look on. */ figures: null as string | null }), begun = useRef(false), reasonId = useId();

  /** What was found when it says the same as what the user has in front of them, otherwise null. */
  const check = async (): Promise<Look | null> => {
    setWorking("reading"); setProblem(null);
    try {
      const next = await look(), now = { sign: signOf(next.results, next.tasks, next.planning, next.balances?.rows ?? []), figures: JSON.stringify(next.figures) }, before = shown.current, same = now.sign === before.sign && (before.figures === null || before.figures === now.figures);
      setFound(next); setChanged(!same); shown.current = now;
      if (!same) setAccepted(false);
      return same ? next : null;
    } catch (error) { setProblem(reasonOf(error)); return null; } finally { setWorking(null); }
  };
  useEffect(() => { if (!begun.current) { begun.current = true; void check(); } });

  const checks = found ? CHECK_IDS.map((c) => ({ id: c, ...found.results[c] })) : [], open = checks.filter(isOpen), left = found?.tasks.filter(isTaskLeft) ?? [], finished = found?.tasks.filter((t) => isComplete(t.state)).length ?? 0, ahead = left.filter((t) => t.state === "upcoming").length, needsReason = open.length + left.length > 0;
  const essential = found && (!found.balances ? `The account balances could not be read: ${found.results.balances.summary}` : !found.figures ? `Income and spending could not be read: ${found.figuresError}` : null);
  const blocked = staged || budgetEdits ? "You have changes that are not saved to Actual yet. Save or discard them first." : typed ? "You typed new entries on the Transactions page that are not added yet. Add or remove them first." : drafts ? "A balance you typed is not saved yet. Correct it, or clear it, first." : null;
  const rule = rules.data?.find((r) => r.id === chosen) ?? (rules.data?.length === 1 ? rules.data[0] : undefined), noRule = rules.isError || rules.data?.length === 0, wantsBackup = backup && !noRule;
  const explained = !needsReason || (accepted && reason.trim().length >= 3), ready = !!found && !working && !essential && !blocked && explained && (!wantsBackup || !!rule);
  const confirm = async () => {
    if (!ready) return;
    if (client.isMutating() > 0) { setProblem("Something is still being saved. Try again in a moment."); return; }
    const last = found && Date.now() - Date.parse(found.at) > FRESH_MS ? await check() : found;
    if (!last) return;
    setWorking("saving"); setProblem(null);
    try {
      await onConfirm({ action: "close", month: span.month, id, snapshot: buildSnapshot({ span, look: last, reason: reason.trim() }), backup: wantsBackup && rule ? { policyId: rule.id, policyName: rule.name, holdsBench: rule.contents === "both" } : null });
      onClose();
    } catch (error) { setProblem(reasonOf(error)); setWorking(null); }
  };
  // With nothing left open there is nothing to ask, so Close month is the one click. Only the first look counts: what the user changes here later is confirmed here.
  const settled = useRef(false);
  useEffect(() => {
    if (settled.current || !found || working || (backup && rules.isPending)) return;
    settled.current = true;
    if (ready && !changed && !needsReason && wantsBackup === backup) queueMicrotask(() => void confirm());
  });
  const figures = found?.figures, line = "grid grid-cols-[8.5rem_minmax(0,1fr)_auto] items-baseline gap-x-3 px-3 py-1";
  // What nobody can do anything about yet is no failure, so it is listed apart.
  const isAhead = (t: TaskResult) => t.state === "upcoming", outstanding = { checks: open.filter((c) => c.status !== "awaiting"), tasks: left.filter((t) => !isAhead(t)) }, awaited = { checks: open.filter((c) => c.status === "awaiting"), tasks: left.filter(isAhead) };
  const named = (status: "passed" | "reviewed") => checks.filter((c) => c.status === status).map((c) => CHECK_LABEL[c.id]).join(", "), passed = named("passed"), reviewed = named("reviewed");
  return (
    <Dialog open onOpenChange={(o) => { if (!o && working !== "saving") onClose(); }}>
      <DialogContent className="flex max-h-[calc(100dvh-2rem)] flex-col sm:max-w-2xl">
        <DialogHeader><DialogTitle>Close {monthName(span.month)}?</DialogTitle><DialogDescription>This saves a record of your review of the month in Bench. It does not lock or change Actual.</DialogDescription></DialogHeader>
        <div className="min-h-0 min-w-0 flex-1 space-y-4 overflow-y-auto text-[13px]">
          <p className="flex flex-wrap gap-x-4 gap-y-1 text-muted-foreground"><span>{formatDay(span.start)} to {formatDay(span.end)}</span>{settings.closing.kind !== "manual" && <span>{targetWords(settings.closing, span.month, today)}</span>}{found && <span>Everything read {moment(found.at)}</span>}</p>
          <div aria-live="polite" className="space-y-4">
            {working && <p className="flex items-center gap-2 text-muted-foreground"><Loader2 className="size-3.5 animate-spin motion-reduce:animate-none" aria-hidden />{working === "saving" ? "Closing the month…" : "Checking everything once more…"}</p>}
            {found && changed && <p role="alert" className="rounded-md bg-amber-500/10 px-3 py-2">The results changed since you looked at them. Review the list below and confirm again.</p>}
            {found && <p className="flex flex-wrap gap-x-4 gap-y-1 font-medium"><CheckCounts statuses={checks.map((c) => c.status)} />{found.tasks.length > 0 && <span>{finished} of {count(found.tasks.length, "task")} done{ahead > 0 && `, ${ahead} not due yet`}</span>}</p>}
            {figures && <div className="@container border border-b-0 border-border"><Figures items={[{ label: "Income", value: money(figures.receivedMinor) }, { label: "Spending", value: money(figures.spentMinor) }, { label: "Net", value: figures.netMinor === null ? "-" : money(figures.netMinor), note: "As in Financial Insights" }]} /></div>}
          </div>
          {found && ([["Outstanding", outstanding], ["Awaiting", awaited]] as const).map(([title, part]) => part.checks.length + part.tasks.length > 0 && <section key={title} aria-label={title} className="border border-border"><Band title={title} />
            <ul className="divide-y divide-border/60">
              {part.checks.map((c) => <li key={c.id} className={line}><StatusBadge status={c.status} /><span className="min-w-0 break-words"><span className="font-medium">{CHECK_LABEL[c.id]}</span> <span className="text-muted-foreground">{c.summary}</span></span><Button size="xs" variant="ghost" className="-mr-1.5 font-normal" disabled={working === "saving"} aria-label={`Review ${CHECK_LABEL[c.id]}`} onClick={() => onShow(c.id)}>Review</Button></li>)}
              {part.tasks.map((t) => { return <li key={t.task.id} className={line}><State tone={t.state ? taskTone[t.state] : "quiet"}>{taskLabel(t)}</State><span className="min-w-0 break-words"><span className="font-medium">{t.task.name}</span> <span className="text-muted-foreground">{t.detail}</span></span><Button size="xs" variant="ghost" className="-mr-1.5 font-normal" disabled={working === "saving"} aria-label={`Review ${t.task.name}`} onClick={() => onShow("tasks", t.task.id)}>Review</Button></li>; })}
            </ul></section>)}
          {found && (passed || reviewed) && <dl className="grid grid-cols-[8.5rem_minmax(0,1fr)] gap-x-3 gap-y-1">{([["Reviewed by you", reviewed], ["Passed", passed]] as const).map(([title, names]) => names && <Fragment key={title}><dt className="font-semibold">{title}</dt><dd className="text-muted-foreground">{names}</dd></Fragment>)}</dl>}
          {essential && <p role="alert" className="text-destructive">{essential} A close needs them. <Button size="xs" variant="outline" disabled={!!working} onClick={() => void check()}>Try again</Button></p>}
          {blocked && <p role="alert" className="text-destructive">{blocked}</p>}
          {found && needsReason && <div className="space-y-2">
            <label className="flex items-center gap-2"><Checkbox checked={accepted} onCheckedChange={setAccepted} />Accept what is still open</label>
            {accepted && <div className="space-y-1"><Label htmlFor={reasonId}>Reason for closing with exceptions</Label><Input id={reasonId} autoFocus value={reason} maxLength={500} onChange={(e) => setReason(e.target.value)} aria-describedby={`${reasonId}-hint`} className="text-[13px]" /><p id={`${reasonId}-hint`} className="text-xs text-muted-foreground">{explained ? "They stay recorded as exceptions, with this reason." : "A few words are needed."}</p></div>}
          </div>}
          <div className="space-y-1.5 border-t border-border pt-3">
            <label className="flex items-center gap-2"><Checkbox checked={wantsBackup} disabled={noRule || rules.isPending} onCheckedChange={(on) => { settled.current = true; setBackup(on); }} />Create a backup after closing</label>
            {rules.isError ? <p className="text-xs text-muted-foreground">The backup rules could not be read. You can close without one.</p> : noRule ? <p className="text-xs text-muted-foreground">No backup rule covers this budget. You can close without one, or <Link href="/backups" className="underline underline-offset-2">set one up in Backups</Link>.</p> : wantsBackup && <>
              {(rules.data?.length ?? 0) > 1 && <Select size="sm" className="w-72" aria-label="Backup rule" placeholder="Choose a rule" value={rule?.id ?? ""} options={(rules.data ?? []).map((r) => ({ value: r.id, label: r.name }))} onValueChange={setChosen} />}
              {rule ? <p className="text-xs text-muted-foreground">Rule: {rule.name} · {rule.contents === "both" ? "budget and Bench data, with this record" : "budget only, without this record"} · <button type="button" className="underline underline-offset-2" onClick={onSettings}>Change in settings</button></p> : <p className="text-xs text-muted-foreground">Choose the rule to use.</p>}
            </>}
          </div>
        </div>
        {problem && <p role="alert" className="text-[13px] text-destructive">{problem} {!found && <Button size="xs" variant="outline" disabled={!!working} onClick={() => void check()}>Try again</Button>}</p>}
        <DialogFooter><Button variant="outline" disabled={working === "saving"} onClick={onClose}>Keep reviewing</Button><Button disabled={!ready} onClick={() => void confirm()}>Confirm close</Button></DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
