"use client";
import { useEffect, useRef, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { CalendarRange, Plus, RefreshCw, Settings2 } from "lucide-react";
import { PageLayout } from "@/components/layout/PageLayout";
import { Button } from "@/components/ui/button";
import { localToday } from "@/features/assets-debt/lib/calendarDate";
import { useSettled } from "@/features/transactions/hooks/useLedger";
import { formatDay } from "@/lib/financial-insights/period";
import { CHECK_IDS, DEFAULT_SETTINGS, isCheckOpen, newTask, type CheckId, type CloseTask, type ReviewableId } from "@/lib/period-close/model";
import { cn } from "@/lib/utils";
import { generateId } from "@/lib/uuid";
import { selectActiveInstance, useConnectionStore, type ConnectionInstance } from "@/store/connection";
import { useChecks, type CheckView } from "../hooks/useChecks";
import { useCloseBackup } from "../hooks/useCloseBackup";
import { usePeriodClose } from "../hooks/usePeriodClose";
import { canReview, CHECK_LABEL, count, reviewSign, STATUS_LABEL, type CheckResult } from "../lib/checks";
import { planningRows } from "../lib/planning";
import { moment, monthFrom, monthName } from "../lib/months";
import { targetWords } from "../lib/occurrences";
import { spanOf } from "../lib/reads";
import { isTaskLeft, signOf, type Kept, type Results } from "../lib/snapshot";
import { isComplete, taskLabel } from "../lib/tasks";
import { AccountBalances } from "./AccountBalances";
import { Checklist, QUESTIONS, type Group, type Item, type ItemId } from "./Checklist";
import { CloseDialog } from "./CloseDialog";
import { ClosedDetails, closedGroups, ReopenDialog } from "./ClosedMonth";
import { Details, Findings } from "./Details";
import { EvidenceOf, hasEvidence, PlanningRows } from "./Evidence";
import { MonthStrip } from "./MonthStrip";
import { planningUnits, planningWords } from "../lib/planningWords";
import { SettingsSheet, type SettingsPart } from "./SettingsSheet";
import { FixButton, monthLook, StatusBadge, statusLook, TONE, useFix } from "./shared";
import { SummaryLine } from "./SummaryLine";
import { TaskDetails, taskLook } from "./TaskDetails";
import { TaskSheet } from "./TaskEditor";

/** One page to finish a month: what the checks found, the user's own tasks, and Close month. It only reads Actual. */
export function PeriodCloseView() {
  const connection = useConnectionStore(selectActiveInstance);
  return connection ? <Workspace key={`${connection.id}:${connection.budgetSyncId}`} connection={connection} /> : null;
}

/** What was read a while ago can have changed in Actual since. */
const STALE_MINUTES = 15;
function LastCheck({ at, checking }: { at: number; checking: boolean }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => { const timer = setInterval(() => setNow(Date.now()), 60_000); return () => clearInterval(timer); }, []);
  const stale = !checking && now - at > STALE_MINUTES * 60_000;
  return <span className={cn("text-xs", stale ? TONE.look : "text-muted-foreground")}>{checking ? "Checking again…" : `Checked ${moment(at)}${stale ? ", may be out of date" : ""}`}</span>;
}

/** What was chosen in each month, so that coming back from putting something right finds the page as it was left. */
let chosenBefore: Readonly<Record<string, ItemId>> = {};
const NOTHING_KEPT: Kept = { settings: DEFAULT_SETTINGS, done: [], proofs: [], choices: {}, claims: [], reviews: {}, bills: { from: "", through: "" } };
/** A check nobody has set up is not the same as one the budget has nothing for. */
const labelOf = (result: CheckResult | null) => (!result ? "Checking…" : result.notSetUp ? "Not set up" : STATUS_LABEL[result.status]);
const ABOUT: Partial<Record<CheckId, string>> = {
  unreconciled: "Entries that are not reconciled in Actual, in the accounts you chose, whatever their age.", quality: "Entries of the month without a category, and what looks like a duplicate or a transfer that is not linked.",
  schedules: "What your schedules had due in the month, and whether an entry is there for it.", cards: "Whether your statements account for the month, and whether the bills that belong to it are paid. A matching statement does not mean its bill is paid.",
  loans: "The repayments that were due in the month, and older ones that are still open, as the loan stood when their days were over.", budget: "The figures are Budget Cockpit's own. Income and spending in the closing record are counted as in Financial Insights, and can differ.",
};
const ABOUT_PLANNING = <p className="text-xs text-muted-foreground">Only a way of looking at the month: dates, balances, the budget and the figures stay as Actual has them.</p>;

function Workspace({ connection }: { connection: ConnectionInstance }) {
  const router = useRouter(), params = useSearchParams(), today = localToday(), running = today.slice(0, 7), month = monthFrom(params?.get("month"), today), span = spanOf(month, today);
  // Going through the months does not read each one on the way.
  const settled = useSettled(month) === month;
  const { state, change, latest } = usePeriodClose(connection.budgetSyncId, month), kept = state.data, settings = kept?.settings ?? DEFAULT_SETTINGS, close = kept?.close ?? null;
  const [dialog, setDialog] = useState<SettingsPart | "close" | "reopen" | null>(null), [editing, setEditing] = useState<{ task: CloseTask; isNew: boolean } | null>(null), inSettings = dialog !== null && dialog !== "close" && dialog !== "reopen", fix = useFix(connection.budgetSyncId, month, () => setDialog("accounts"));
  const checks = useChecks(connection, span, kept ?? NOTHING_KEPT, settled && !!kept && !close, latest, inSettings), backup = useCloseBackup(connection, /* One that could not be read again can be older than what Bench has, so nothing is followed by it. */ state.isError ? null : close);
  const [drafts, setDrafts] = useState<readonly string[]>([]), here = `${connection.id}:${connection.budgetSyncId}:${month}${close ? ":closed" : ""}`, [chosen, setChosen] = useState(chosenBefore), pane = useRef<HTMLDivElement>(null);
  useEffect(() => { chosenBefore = chosen; }, [chosen]);
  const go = (to: string) => { setDrafts([]); router.replace(`/period-close?month=${to}`, { scroll: false }); }, shut = () => setDialog(null);
  const saveSettings = (next: typeof settings, revision: number) => change.mutateAsync({ action: "settings", month, settings: next, revision });

  const results = CHECK_IDS.map((id) => ({ id, view: checks.checks[id] })), read = (id: CheckId) => checks.checks[id].result, waiting = results.some((r) => !r.view.result), tasks = checks.tasks, tasksLeft = tasks.filter(isTaskLeft).length;
  // Only this task changes, so it goes into the settings as they are now: after another tab saved something, saving once more works.
  const saveTask = async (task: CloseTask, isNew: boolean, /** As it was when the editor was opened. */ was: CloseTask, revision: number) => { const now = settings.tasks.find((t) => t.id === task.id); if (!isNew && !now) throw new Error("This task was deleted in another tab."); if (now && JSON.stringify(now) !== JSON.stringify(was)) throw new Error("This task was changed in another tab. Close it and open it again to see how it is now."); await saveSettings({ ...settings, tasks: isNew ? [...settings.tasks, task] : settings.tasks.map((t) => (t.id === task.id ? task : t)) }, revision); setEditing(null); }, edit = (id: string) => { const task = settings.tasks.find((t) => t.id === id); if (task && kept) setEditing({ task, isNew: false }); };
  const tick = (taskId: string, done: boolean) => change.mutate({ action: "task", month, taskId, done });

  const checkItem = (id: CheckId): Item => { const result = read(id); return { id, title: CHECK_LABEL[id], look: statusLook(result?.status ?? null), word: labelOf(result) }; }, moved = checks.planning ? planningUnits(checks.planning).length : 0;
  const groups: readonly Group[] = close ? closedGroups(close) : [
    ...QUESTIONS.map((q) => ({ id: q.id, title: q.title, items: q.checks.map(checkItem) })),
    { id: "tasks", title: "My tasks", note: tasks.length ? `${tasks.filter((t) => isComplete(t.state)).length} of ${tasks.length} done` : undefined, empty: "Add what you do for every month: send money home, pay a card, check what others owe you. Bench can look for the payment by itself.",
      items: tasks.map((t): Item => ({ id: `task:${t.task.id}`, title: t.task.name, look: taskLook(t.state), word: taskLabel(t), tick: t.task.completion.kind === "manual" && t.state !== "skipped" ? { done: t.state === "done", onDone: (done) => tick(t.task.id, done) } : undefined })),
      actions: <><Button size="xs" variant="ghost" className="font-normal" onClick={() => setEditing({ task: newTask(generateId(), "", month), isNew: true })}><Plus />Add task</Button><Button size="xs" variant="ghost" className="-mr-2 font-normal" onClick={() => setDialog("tasks")}>Manage</Button></> },
    { id: "before", title: "Monthly review", items: [checkItem("budget"), ...(checks.planning ? [{ id: "planning" as const, title: "Planning review", look: { icon: CalendarRange, tone: checks.planning.problem ? TONE.bad : TONE.quiet }, word: checks.planning.problem ? "Couldn't check" : checks.planning.data ? (moved ? count(moved, "entry", "entries") : "Nothing") : "Checking…" }] : [])] },
  ];
  // The first that needs the user: what is wrong before what is only still to come.
  const order = groups.flatMap((g) => g.items.map((i) => i.id)), rank = (id: ItemId) => {
    const check = CHECK_IDS.find((c) => c === id), status = check && read(check)?.status, task = tasks.find((t) => `task:${t.task.id}` === id);
    return status ? (status === "awaiting" ? 1 : isCheckOpen(status) ? 2 : 0) : task && isTaskLeft(task) ? (task.state === "upcoming" ? 1 : 2) : 0;
  };
  const first = close ? "close" : order.find((id) => rank(id) === 2) ?? order.find((id) => rank(id) === 1) ?? "balances", known = !!close || (!waiting && tasks.every((t) => t.state)), mine = chosen[here], selected: ItemId = mine && order.includes(mine) ? mine : known ? first : "balances";
  const select = (id: ItemId) => setChosen((all) => (all[here] === id ? all : { ...all, [here]: id }));
  // Once everything is read the page stays where it is: putting something right must not move the user on.
  if (kept && known && !checks.empty && selected !== mine) select(selected);
  const choose = (id: ItemId) => { select(id); requestAnimationFrame(() => pane.current?.scrollIntoView?.({ block: "nearest" })); };

  const look = monthLook(kept?.months[month]), checkedAt = Math.min(...results.map((r) => r.view.checkedAt)), over = span.end < today;
  const why = !over ? "A month can be closed once it has ended" : checks.empty ? "There is nothing to close in this month" : waiting || checks.checking ? "The month is still being checked" : undefined;
  const target = close ? close.snapshot.target && `Target was ${formatDay(close.snapshot.target)}` : targetWords(settings.closing, month, today);
  const header = (
    <div className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1.5 border-b border-border px-4 py-2">
      <h1 className="text-sm font-semibold">Period Close</h1>
      <p className="text-sm font-semibold" aria-live="polite">{monthName(month)}</p>
      {kept && <span className={cn("inline-flex items-center gap-1.5 text-xs font-medium", look.tone)}><look.icon className="size-3.5" aria-hidden />{look.full}</span>}
      {target && <span className="text-xs text-muted-foreground">{target}</span>}
      <div className="ml-auto flex flex-wrap items-center gap-2">
        {kept && !close && !waiting && checkedAt > 0 && <LastCheck at={checkedAt} checking={checks.checking} />}
        {kept && !close && <Button size="sm" variant="outline" disabled={checks.checking} onClick={checks.refresh}><RefreshCw className={cn(checks.checking && "animate-spin motion-reduce:animate-none")} />Check again</Button>}
        <Button size="sm" variant="outline" disabled={!kept} onClick={() => setDialog("general")}><Settings2 />Settings</Button>
        {close ? <Button size="sm" variant="outline" onClick={() => setDialog("reopen")}>Reopen month</Button>
          : <Button size="sm" disabled={!kept || !!why} title={why} onClick={() => setDialog("close")}>Close month</Button>}
      </div>
    </div>
  );

  const checkDetails = (id: CheckId, view: CheckView) => {
    const { result } = view, status = result?.status ?? null, failed = !!result && status === "unavailable" && !result.findings.length, review = result && canReview(id, result) ? { id: id as ReviewableId, sign: reviewSign(result), kept: kept?.reviews[id as ReviewableId] } : null;
    const say = (sign: string | null) => change.mutate({ action: "review", month, check: review!.id, sign }), unread = result?.findings.filter((f) => f.key === "unsupported" || f.key.startsWith("unread:")) ?? [];
    return (
      <Details title={CHECK_LABEL[id]} checking={view.checking && !!result} badge={<StatusBadge status={status} label={labelOf(result)} />} summary={<>{result?.summary}{review && status === "reviewed" && <span className="text-muted-foreground"> · Reviewed by you{review.kept && ` on ${moment(review.kept.at)}`}. It is asked about again when something here changes.</span>}</>}
        actions={<>
          {failed && <Button size="sm" variant="outline" className="font-normal" disabled={view.checking} aria-label={`Try again: ${CHECK_LABEL[id]}`} onClick={() => checks.retry(id)}>Try again</Button>}
          {result?.fixes.map((f) => <FixButton key={f.label} big fix={f} about={CHECK_LABEL[id]} onFix={fix} />)}
          {review && (status === "reviewed" ? <Button size="sm" variant="outline" className="font-normal" disabled={change.isPending} onClick={() => say(null)}>Not reviewed yet</Button> : <Button size="sm" variant="outline" className="font-normal" disabled={change.isPending || view.checking} onClick={() => say(review.sign)}>Mark as reviewed</Button>)}</>}>
        {id === "balances" ? checks.rows.length > 0 && <AccountBalances rows={checks.rows} span={span} onFix={fix} onDraft={(account, typing) => setDrafts((d) => (d.includes(account) === typing ? d : typing ? [...d, account] : d.filter((x) => x !== account)))}
          onSave={(accountId, amountMinor, actualMinor) => change.mutateAsync({ action: "proof", month, accountId, proof: amountMinor === null ? null : { amountMinor, actualMinor } })} />
          : result && hasEvidence(id, result.evidence) ? <><EvidenceOf id={id} evidence={result.evidence} findings={result.findings} month={month} days={kept!.bills} live={{ span, onFix: fix }} />{unread.length > 0 && <Findings id={id} findings={unread} onFix={fix} />}</>
          : result?.findings.length ? <Findings id={id} findings={result.findings} onFix={fix} /> : null}
        {ABOUT[id] && <p className="text-xs text-muted-foreground">{ABOUT[id]}</p>}
      </Details>
    );
  };
  const check = CHECK_IDS.find((id) => id === selected), task = tasks.find((t) => `task:${t.task.id}` === selected), units = checks.planning ? planningUnits(checks.planning) : [];
  const closedTasks = close?.snapshot.tasks ?? [], counted = close ? { done: closedTasks.filter((t) => t.done).length, skipped: closedTasks.filter((t) => t.state === "skipped").length, all: closedTasks.length, left: 0 } : { done: tasks.filter((t) => isComplete(t.state)).length, skipped: tasks.filter((t) => t.state === "skipped").length, all: tasks.length, left: tasksLeft };
  const accepted = close?.snapshot.accepted, exceptions = accepted ? accepted.checks.length + accepted.tasks.length : 0;
  const unsaved = drafts.filter((id) => checks.rows.some((r) => r.account.id === id)).length;
  const notes = close ? [`Closed on ${moment(close.closedAt)}`, exceptions ? `with ${count(exceptions, "exception")}` : null]
    : [kept?.reopened ? `Reopened on ${moment(kept.reopened.at)}: ${kept.reopened.reason}` : null];
  return (
    <PageLayout header={header} scrollManaged isLoading={state.isPending} isError={state.isError} error={state.error} onRetry={() => void state.refetch()}>
      {kept && <div className="@container/page min-h-0 flex-1">
        {/* Side by side each part scrolls by itself; on a narrow screen the details are under the list, and the page scrolls. */}
        <div className="flex h-full flex-col overflow-auto @4xl/page:overflow-hidden">
          <MonthStrip month={month} last={running} months={kept.months} onMonth={go} />
          {!close && checks.empty ? (
            <section aria-label="Nothing to check" className="px-4 py-12 text-center text-[13px]"><p className="font-medium">Nothing to check in {monthName(month)}</p><p className="text-muted-foreground">Actual has no transactions up to {formatDay(span.cutoff)}.</p></section>
          ) : <>
            <SummaryLine statuses={close ? close.snapshot.checks.map((c) => c.status) : results.map((r) => r.view.result?.status ?? null)} checking={!close && checks.checking} tasks={counted} running={!close && !over} unsaved={unsaved > 0} closed={!!close} notes={notes} />
            <div className="@4xl/page:flex @4xl/page:min-h-0 @4xl/page:flex-1">
              <div className="border-b border-border @4xl/page:w-[21.25rem] @4xl/page:shrink-0 @4xl/page:overflow-auto @4xl/page:border-r @4xl/page:border-b-0 @min-[90rem]/page:w-[25rem]"><Checklist groups={groups} selected={selected} onSelect={choose} /></div>
              {/* Whoever works in the details stays there, also while the rest is still being read. */}
              <div ref={pane} onFocusCapture={() => select(selected)} className="min-w-0 p-4 @4xl/page:flex-1 @4xl/page:overflow-auto">
                {close ? <ClosedDetails close={close} item={selected} lost={backup.lost} onBackup={() => void backup.start(close)} /> : <>
                  {/* Only hidden, so that a balance that is typed and not saved stays. */}
                  <div key={month} hidden={selected !== "balances"}>{checkDetails("balances", checks.checks.balances)}</div>
                  {check && check !== "balances" && <div key={`${month}:${check}`}>{checkDetails(check, checks.checks[check])}</div>}
                  {task && <TaskDetails key={`${month}:${task.task.id}`} t={task} checking={checks.tasksChecking} onDone={tick} onChoice={(taskId, choice) => change.mutateAsync({ action: "choice", month, taskId, choice })} onEdit={edit} onRetry={checks.retryTasks} onFix={fix} />}
                  {selected === "planning" && checks.planning && <Details title="Planning review" checking={checks.planningChecking && !!checks.planning.data} summary={checks.planning.problem ? <span className={TONE.bad}>Couldn&apos;t check: {checks.planning.problem}</span> : checks.planning.data ? planningWords({ in: checks.planning.data.in.length, out: checks.planning.data.out.length, conflicts: checks.planning.data.conflicts.length }) : "Reading the month tags…"}
                    actions={units.length > 0 && <FixButton big fix={{ label: "View transactions", to: "entries", title: `Planning review of ${monthName(month)}`, ids: [...new Set(units.map((u) => u.parentId ?? u.rowId))] }} about="Planning review" onFix={fix} />}>{units.length > 0 && <PlanningRows rows={planningRows(checks.planning.data!)} month={month} live={{ span, onFix: fix }} />}{ABOUT_PLANNING}</Details>}
                </>}
              </div>
            </div>
          </>}
        </div>
      </div>}
      {editing && kept && <TaskSheet task={editing.task} isNew={editing.isNew} month={month} tags={settings.planningTags} onTest={(task, at) => checks.test(task, at, settings.planningTags)} onSave={(task) => saveTask(task, editing.isNew, editing.task, kept.revision)} onClose={() => setEditing(null)} />}
      {inSettings && kept && <SettingsSheet at={dialog} month={month} today={today} onTest={checks.test} onPreviewTags={checks.previewTags} connection={connection} settings={settings} revision={kept.revision} accounts={checks.accounts?.accounts} used={checks.accounts} accountsProblem={read("balances")?.status === "unavailable" ? read("balances")!.summary : null} onSave={saveSettings} onClose={shut} />}
      {dialog === "close" && kept && !close && <CloseDialog connection={connection} span={span} settings={settings} today={today} drafts={unsaved} seen={signOf(Object.fromEntries(results.flatMap((r) => (r.view.result ? [[r.id, r.view.result]] : []))) as Partial<Results>, tasks, checks.planning, checks.rows)} look={checks.look} onShow={(id) => { shut(); choose(id); }} onSettings={() => setDialog("backup")} onClose={shut}
        onConfirm={async (command) => { const record = (await change.mutateAsync(command)).close; if (record?.backup) void backup.start(record); }} />}
      {dialog === "reopen" && close && <ReopenDialog month={month} onClose={shut} onReopen={(reason) => change.mutateAsync({ action: "reopen", month, id: close.id, reason })} />}
    </PageLayout>
  );
}
