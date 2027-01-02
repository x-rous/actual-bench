"use client";
import { Fragment, useEffect, useRef, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { toast } from "sonner";
import { CalendarRange, LayoutList, ListChecks, RefreshCw, Settings2 } from "lucide-react";
import { PageLayout } from "@/components/layout/PageLayout";
import { Button } from "@/components/ui/button";
import { localToday } from "@/features/assets-debt/lib/calendarDate";
import { useDiscardChanges } from "@/features/credit-cards/hooks/useDiscardChanges";
import { useSettled } from "@/features/transactions/hooks/useLedger";
import { addMonths, formatDay } from "@/lib/financial-insights/period";
import { CHECK_IDS, DEFAULT_SETTINGS, isCheckOpen, newTask, type CheckId, type CloseTask, type ReviewableId } from "@/lib/period-close/model";
import { targetOf } from "@/lib/period-close/days";
import { cn } from "@/lib/utils";
import { generateId } from "@/lib/uuid";
import { selectActiveInstance, useConnectionStore, type ConnectionInstance } from "@/store/connection";
import { useChecks, type CheckView } from "../hooks/useChecks";
import { useCloseBackup } from "../hooks/useCloseBackup";
import { usePeriodClose } from "../hooks/usePeriodClose";
import { useWatch } from "../hooks/useWatch";
import { canReview, CHECK_LABEL, count, factOf, isBankAccount, reviewSign, STATUS_LABEL, unreadIn, type CheckResult } from "../lib/checks";
import { keepLook } from "../lib/lastLook";
import { planningRows } from "../lib/planning";
import { moment, monthFrom, monthName } from "../lib/months";
import { targetWords } from "../lib/occurrences";
import { spanOf } from "../lib/reads";
import { isTaskLeft, signOf, type Kept, type Results } from "../lib/snapshot";
import { isComplete } from "../lib/tasks";
import { AccountBalances } from "./AccountBalances";
import { Checklist, IN_ORDER, QUESTIONS, type Group, type Item, type ItemId } from "./Checklist";
import { CloseDialog } from "./CloseDialog";
import { ClosedChanges } from "./ClosedChanges";
import { ClosedDetails, closedGroups, ReopenDialog } from "./ClosedMonth";
import { CustomTasks } from "./CustomTasks";
import { Details, Findings } from "./Details";
import { EvidenceOf, hasEvidence, PlanningRows } from "./Evidence";
import { MonthStrip } from "./MonthStrip";
import { Overview } from "./Overview";
import { Note, Split, State } from "./parts";
import { planningUnits, planningWords } from "../lib/planningWords";
import { SettingsPage, type SettingsPart } from "./SettingsPage";
import { CHANGED, FixButton, monthLook, StatusBadge, statusLook, TONE, useFix } from "./shared";
import { SummaryLine, type Stand } from "./SummaryLine";
import { TaskEditor } from "./TaskEditor";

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
  return <span className={cn(stale && TONE.look)}>{checking ? "Checking again…" : `Checked ${moment(at)}${stale ? ", may be out of date" : ""}`}</span>;
}

/** What was chosen in each month, so that coming back from putting something right finds the page as it was left. */
let chosenBefore: Readonly<Record<string, ItemId>> = {};
const NOTHING_KEPT: Kept = { settings: DEFAULT_SETTINGS, done: [], proofs: [], choices: {}, claims: [], reviews: {}, bills: { from: "", through: "" } };
/** A check nobody has set up is not the same as one the budget has nothing for. */
const labelOf = (result: CheckResult | null) => (!result ? "Checking…" : result.notSetUp ? "Not set up" : STATUS_LABEL[result.status]);
const ABOUT: Partial<Record<CheckId, string>> = {
  unreconciled: "Entries that are not reconciled in Actual, in the accounts you chose, whatever their age.", quality: "Entries of the month without a category, and what looks like a duplicate or a transfer that is not linked.",
  schedules: "What your schedules had due in the month, and whether an entry is there for it.", cards: "Whether your statements account for the month, and whether the bills that belong to it are paid. A matching statement does not mean its bill is paid.",
  loans: "The repayments due in the same days as the card bills: after the target of the month before, up to the target of this one. Older ones that are still open are listed too. Each is shown as the loan stood when its days were over.", budget: "The figures are Budget Cockpit's own. Income and spending in the closing record are counted as in Financial Insights, and can differ.",
};
const ABOUT_PLANNING = <Note>Only a way of looking at the month: dates, balances, the budget and the figures stay as Actual has them.</Note>;

function Workspace({ connection }: { connection: ConnectionInstance }) {
  const router = useRouter(), params = useSearchParams(), today = localToday(), running = today.slice(0, 7), month = monthFrom(params?.get("month"), today), span = spanOf(month, today);
  // Going through the months does not read each one on the way.
  const settled = useSettled(month) === month;
  const { state, change, latest } = usePeriodClose(connection.budgetSyncId, month), kept = state.data, settings = kept?.settings ?? DEFAULT_SETTINGS, close = kept?.close ?? null;
  const [dialog, setDialog] = useState<"close" | "reopen" | null>(null), [settingsAt, setSettingsAt] = useState<SettingsPart | null>(null), [editing, setEditing] = useState<{ task: CloseTask; isNew: boolean } | null>(null), [dirty, setDirty] = useState(false), [saving, setSaving] = useState(false), inSettings = settingsAt !== null, fix = useFix(connection.budgetSyncId, month, () => setSettingsAt("accounts"));
  const { confirmThen, discardDialog } = useDiscardChanges(dirty, () => {});
  /** Leaves the settings or the editor, and asks first where something would be lost. What is being saved has to settle before. */
  const leave = (then: () => void) => { if (!saving) confirmThen(() => { setDirty(false); setSettingsAt(null); setEditing(null); then(); }); };
  const checks = useChecks(connection, span, kept ?? NOTHING_KEPT, settled && !!kept && !close, latest, inSettings), backup = useCloseBackup(connection, /* One that could not be read again can be older than what Bench has, so nothing is followed by it. */ state.isError ? null : close);
  const watch = useWatch(connection), changedMonths = watch.data?.changed ?? [], changed = !!close && changedMonths.includes(month);
  const [drafts, setDrafts] = useState<readonly string[]>([]), here = `${connection.id}:${connection.budgetSyncId}:${month}${close ? ":closed" : ""}`, [chosen, setChosen] = useState(chosenBefore), pane = useRef<HTMLDivElement>(null);
  useEffect(() => { chosenBefore = chosen; }, [chosen]);
  const go = (to: string) => leave(() => { setDrafts([]); router.replace(`/monthly-close?month=${to}`, { scroll: false }); }), shut = () => setDialog(null), openSettings = (at: SettingsPart) => leave(() => setSettingsAt(at));
  const saveSettings = async (next: typeof settings, revision: number) => { setSaving(true); try { await change.mutateAsync({ action: "settings", month, settings: next, revision }); } finally { setSaving(false); } };

  const results = IN_ORDER.map((id) => ({ id, view: checks.checks[id] })), read = (id: CheckId) => checks.checks[id].result, waiting = results.some((r) => !r.view.result), tasks = checks.tasks, tasksLeft = tasks.filter(isTaskLeft).length;
  // Only this task changes, so it goes into the settings as they are now: after another tab saved something, saving once more works.
  const saveTask = async (task: CloseTask, isNew: boolean, /** As it was when the editor was opened. */ was: CloseTask, revision: number) => { const now = settings.tasks.find((t) => t.id === task.id); if (!isNew && !now) throw new Error("This task was deleted in another tab."); if (now && JSON.stringify(now) !== JSON.stringify(was)) throw new Error("This task was changed in another tab. Close it and open it again to see how it is now."); await saveSettings({ ...settings, tasks: isNew ? [...settings.tasks, task] : settings.tasks.map((t) => (t.id === task.id ? task : t)) }, revision); setDirty(false); setEditing(null); }, edit = (id: string) => { const task = settings.tasks.find((t) => t.id === id); if (task && kept) setEditing({ task, isNew: false }); };
  const tick = (taskId: string, done: boolean) => change.mutate({ action: "task", month, taskId, done });

  const checkItem = (id: CheckId): Item => { const result = read(id); return { id, title: CHECK_LABEL[id], look: statusLook(result?.status ?? null), word: result ? factOf(id, result) : "Checking…" }; }, moved = checks.planning ? planningUnits(checks.planning).length : 0;
  const taskWord = tasks.length ? `${tasks.filter((t) => isComplete(t.state)).length} of ${tasks.length}` : "", attention = tasks.some((t) => t.state === "review" || t.state === "missing" || t.state === "unavailable");
  const groups: readonly Group[] = close ? closedGroups(close, changed) : [
    { id: "overview", items: [{ id: "overview", title: "Overview", look: { icon: LayoutList, tone: TONE.quiet }, word: "" }] },
    ...QUESTIONS.map((q) => ({ id: q.id, title: q.title, items: q.checks.map(checkItem) })),
    { id: "before", title: "Monthly review", items: [checkItem("budget"), ...(checks.planning ? [{ id: "planning" as const, title: "Planning review", look: { icon: CalendarRange, tone: checks.planning.problem ? TONE.bad : TONE.quiet }, word: checks.planning.problem ? "Couldn't check" : checks.planning.data ? (moved ? count(moved, "entry", "entries") : "Nothing") : "Checking…" }] : []),
      { id: "tasks", title: "Custom tasks", look: tasks.length && !tasksLeft ? statusLook("passed") : { icon: ListChecks, tone: attention ? TONE.look : TONE.quiet }, word: taskWord }] },
  ];
  const order = groups.flatMap((g) => g.items.map((i) => i.id)), mine = chosen[here], selected: ItemId = mine && order.includes(mine) ? mine : close ? "close" : "overview";
  const [askedTask, setAskedTask] = useState<string | null>(null);
  const choose = (id: ItemId, task?: string) => leave(() => { setChosen((all) => ({ ...all, [here]: id })); setAskedTask(task ?? null); requestAnimationFrame(() => pane.current?.scrollIntoView?.({ block: "nearest" })); });

  const look = monthLook(kept?.months[month]), checkedAt = Math.min(...results.map((r) => r.view.checkedAt)), over = span.end < today;
  // Only the month the home page asks about.
  const leftNow = results.filter((r) => r.view.result && isCheckOpen(r.view.result.status)).length + tasksLeft, known = !!kept && !close && month === addMonths(running, -1) && !waiting && !checks.checking && !checks.tasksChecking;
  // A month without entries cannot be closed, so it is not said to be ready.
  useEffect(() => { if (known) keepLook(connection.budgetSyncId, checks.empty ? null : { month, left: leftNow, at: Date.now() }); }, [known, checks.empty, leftNow, month, connection.budgetSyncId]);
  const why = !over ? "A month can be closed once it has ended" : checks.empty ? "There is nothing to close in this month" : waiting || checks.checking ? "The month is still being checked" : undefined;
  const target = close ? close.snapshot.target && `Target was ${formatDay(close.snapshot.target)}` : targetWords(settings.closing, month, today);
  const header = (
    <div className="flex min-h-12 shrink-0 flex-wrap items-center gap-x-3 gap-y-1.5 border-b border-border px-4 py-2">
      <h1 className="text-base font-semibold">Monthly Close</h1>
      <div className="ml-auto flex flex-wrap items-center gap-2">
        {kept && !close && !inSettings && <Button size="sm" variant="outline" disabled={checks.checking} onClick={checks.refresh}><RefreshCw className={cn(checks.checking && "animate-spin motion-reduce:animate-none")} />Check again</Button>}
        <Button size="sm" variant="outline" disabled={!kept} aria-pressed={inSettings} onClick={() => { if (!inSettings) openSettings("general"); }}><Settings2 />Settings</Button>
        {/* What acts on a month is not offered beside the settings of the budget. */}
        {inSettings ? null : close ? <Button size="sm" variant="outline" onClick={() => leave(() => setDialog("reopen"))}>Reopen month</Button>
          : <Button size="sm" disabled={!kept || !!why} title={why} onClick={() => leave(() => setDialog("close"))}>Close month</Button>}
      </div>
    </div>
  );

  const checkDetails = (id: CheckId, view: CheckView) => {
    const { result } = view, status = result?.status ?? null, failed = !!result && status === "unavailable" && !result.findings.length, review = result && canReview(id, result) ? { id: id as ReviewableId, sign: reviewSign(result), kept: kept?.reviews[id as ReviewableId] } : null;
    const say = (sign: string | null) => change.mutate({ action: "review", month, check: review!.id, sign }), unread = unreadIn(result?.findings ?? []);
    return (
      <Details title={CHECK_LABEL[id]} checking={view.checking && !!result} badge={<StatusBadge status={status} label={labelOf(result)} />} summary={<>{result?.summary}{review && status === "reviewed" && <span> · Reviewed by you{review.kept && ` on ${moment(review.kept.at)}`}. It is asked about again when something here changes.</span>}</>}
        actions={<>
          {failed && <Button size="sm" variant="outline" className="font-normal" disabled={view.checking} aria-label={`Try again: ${CHECK_LABEL[id]}`} onClick={() => checks.retry(id)}>Try again</Button>}
          {result?.fixes.map((f) => <FixButton key={f.label} big fix={f} about={CHECK_LABEL[id]} onFix={fix} />)}
          {review && (status === "reviewed" ? <Button size="sm" variant="outline" className="font-normal" disabled={change.isPending} onClick={() => say(null)}>Not reviewed yet</Button> : <Button size="sm" variant="outline" className="font-normal" disabled={change.isPending || view.checking} onClick={() => say(review.sign)}>Mark as reviewed</Button>)}</>}>
        {id === "balances" ? checks.rows.length > 0 && <AccountBalances rows={checks.rows} span={span} excluded={excluded} onFix={fix} onDraft={(account, typing) => setDrafts((d) => (d.includes(account) === typing ? d : typing ? [...d, account] : d.filter((x) => x !== account)))}
          onSave={(accountId, amountMinor, actualMinor) => change.mutateAsync({ action: "proof", month, accountId, proof: amountMinor === null ? null : { amountMinor, actualMinor } })} />
          : result && hasEvidence(id, result.evidence) ? <><EvidenceOf id={id} evidence={result.evidence} findings={result.findings} month={month} days={kept!.bills} live={{ span, onFix: fix }} />{unread.length > 0 && <Findings id={id} findings={unread} onFix={fix} />}</>
          : result?.findings.length ? <Findings id={id} findings={result.findings} onFix={fix} /> : null}
        {ABOUT[id] && <Note>{ABOUT[id]}</Note>}
      </Details>
    );
  };
  const check = CHECK_IDS.find((id) => id === selected), units = checks.planning ? planningUnits(checks.planning) : [], excluded = (checks.accounts?.accounts ?? []).filter((a) => !a.closed && isBankAccount(a.accountClass) && settings.exclude.includes(a.id)).map((a) => a.name);
  const closedTasks = close?.snapshot.tasks ?? [], counted = close ? { done: closedTasks.filter((t) => t.done).length, skipped: closedTasks.filter((t) => t.state === "skipped").length, all: closedTasks.length, left: 0 } : { done: tasks.filter((t) => isComplete(t.state)).length, skipped: tasks.filter((t) => t.state === "skipped").length, all: tasks.length, left: tasksLeft };
  const accepted = close?.snapshot.accepted, exceptions = accepted ? accepted.checks.length + accepted.tasks.length : 0;
  const unsaved = drafts.filter((id) => checks.rows.some((r) => r.account.id === id)).length;
  const recorded = close ? close.snapshot.checks : null, stands: Stand[] = recorded ? IN_ORDER.flatMap((id) => recorded.filter((c) => c.id === id)).map((c) => ({ name: CHECK_LABEL[c.id], status: c.status })) : results.map((r) => ({ name: CHECK_LABEL[r.id], status: r.view.result?.status ?? null, part: r.id === "balances" && checks.rows.length ? checks.rows.filter((x) => x.differenceMinor === 0).length / checks.rows.length : undefined }));
  const about = [`${formatDay(span.start)} to ${formatDay(span.end)}`, target, !close && !over ? "The month is still running" : null, close ? `Closed on ${moment(close.closedAt)}${exceptions ? ` with ${count(exceptions, "exception")}` : ""}` : null, !close && kept?.reopened ? `Reopened on ${moment(kept.reopened.at)}${kept.reopened.reason && `: ${kept.reopened.reason}`}` : null].filter(Boolean);
  return (
    <PageLayout header={header} scrollManaged isLoading={state.isPending} isError={state.isError} error={state.error} onRetry={() => void state.refetch()}>
      {kept && <div className="@container/page min-h-0 flex-1">
        {/* Side by side each part scrolls by itself; on a narrow screen the details are under the list, and the page scrolls. */}
        <div className="flex h-full flex-col overflow-auto @4xl/page:overflow-hidden">
          {/* The settings are for the budget, not for one month. */}
          {!settingsAt && <MonthStrip month={month} last={running} months={kept.months} changed={changedMonths} closedAt={kept.closedAt} closing={settings.closing} onMonth={go} />}
          {settingsAt && <SettingsPage key={settingsAt} at={settingsAt} month={month} today={today} recorded={kept.recorded} onTest={checks.test} onPreviewTags={checks.previewTags} connection={connection} settings={settings} revision={kept.revision} accounts={checks.accounts?.accounts} used={checks.accounts} accountsProblem={read("balances")?.status === "unavailable" ? read("balances")!.summary : null} onSave={saveSettings} onDirty={setDirty} ask={confirmThen} onClose={() => { setDirty(false); setSettingsAt(null); }} />}
          {!close && checks.empty ? !settingsAt && (
            <section aria-label="Nothing to check" className="px-4 py-12 text-center text-[13px]"><p className="font-medium">Nothing to check in {monthName(month)}</p><p className="text-muted-foreground">Actual has no transactions up to {formatDay(span.cutoff)}.</p></section>
          ) : /* Only hidden behind the settings, so that a balance that is typed and not saved stays. */ <div hidden={inSettings} className={cn(!inSettings && "contents")}>
            <SummaryLine checks={stands} checking={!close && checks.checking} tasks={counted} running={!close && !over} unsaved={unsaved > 0} closed={!!close}>
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1"><p className="text-xl font-semibold" aria-live="polite">{monthName(month)}</p><State tone={look.at}>{look.full}</State>{changed && <State tone="look">{CHANGED.full}</State>}</div>
              <p className="flex flex-wrap gap-x-1.5 pt-0.5 text-xs text-muted-foreground tabular-nums">{about.map((words, i) => <Fragment key={i}>{i > 0 && <span aria-hidden>·</span>}<span>{words}</span></Fragment>)}{!close && !waiting && checkedAt > 0 && <><span aria-hidden>·</span><LastCheck at={checkedAt} checking={checks.checking} /></>}</p>
            </SummaryLine>
            <Split paneRef={pane} list={<Checklist label="Monthly checklist" groups={groups} selected={selected} onSelect={choose} />}>
                {close ? <ClosedDetails close={close} item={selected} changes={<ClosedChanges key={close.id} connection={connection} close={close} onAccept={(command) => change.mutateAsync(command)} onFix={fix} />} lost={backup.lost} onBackup={() => void backup.start(close)} /> : <>
                  {/* Only hidden, so that a balance that is typed and not saved stays. */}
                  <div key={month} hidden={selected !== "balances"}>{checkDetails("balances", checks.checks.balances)}</div>
                  {selected === "overview" && <Overview month={month} compared={checks.compared} unsaved={unsaved} checks={results.map((r) => ({ id: r.id, result: r.view.result }))} tasks={counted} budget={read("budget")?.evidence?.budget} running={!over} target={targetOf(settings.closing, month)} today={today} onSettings={() => openSettings("general")} onShow={choose} onFix={fix} />}
                  {check && check !== "balances" && <div key={`${month}:${check}`}>{checkDetails(check, checks.checks[check])}</div>}
                  {selected === "tasks" && (editing ? <TaskEditor key={editing.task.id} task={editing.task} isNew={editing.isNew} month={month} tags={settings.planningTags} onTest={(task, at) => checks.test(task, at, settings.planningTags)} saveLabel="Save task" onSave={(task) => saveTask(task, editing.isNew, editing.task, kept.revision)} onCancel={() => leave(() => {})} onDirty={setDirty} />
                    : <CustomTasks key={`${month}:${askedTask}`} tasks={tasks} done={counted.done} checking={checks.tasksChecking && tasks.some((t) => t.task.completion.kind !== "manual")} asked={askedTask} onDone={tick} onChoice={(taskId, choice) => change.mutateAsync({ action: "choice", month, taskId, choice })} onEdit={edit} onRetry={checks.retryTasks} onFix={fix} onAdd={() => setEditing({ task: newTask(generateId(), "", month), isNew: true })} onManage={() => openSettings("tasks")} />)}
                  {selected === "planning" && checks.planning && <Details title="Planning review" checking={checks.planningChecking && !!checks.planning.data} summary={checks.planning.problem ? <span className={TONE.bad}>Couldn&apos;t check: {checks.planning.problem}</span> : checks.planning.data ? planningWords({ in: checks.planning.data.in.length, out: checks.planning.data.out.length, conflicts: checks.planning.data.conflicts.length }) : "Reading the month tags…"}
                    actions={units.length > 0 && <FixButton big fix={{ label: "View transactions", to: "entries", title: `Planning review of ${monthName(month)}`, ids: [...new Set(units.map((u) => u.parentId ?? u.rowId))] }} about="Planning review" onFix={fix} />}>{units.length > 0 && <PlanningRows rows={planningRows(checks.planning.data!)} month={month} live={{ span, onFix: fix }} />}{ABOUT_PLANNING}</Details>}
                </>}
            </Split>
          </div>}
        </div>
      </div>}
      {discardDialog}
      {dialog === "close" && kept && !close && <CloseDialog connection={connection} span={span} settings={settings} today={today} drafts={unsaved} seen={signOf(Object.fromEntries(results.flatMap((r) => (r.view.result ? [[r.id, r.view.result]] : []))) as Partial<Results>, tasks, checks.planning, checks.rows)} look={checks.look} onShow={(id, task) => { shut(); choose(id, task); }} onSettings={() => { shut(); setSettingsAt("backup"); }} onClose={shut}
        onConfirm={async (command) => { const record = (await change.mutateAsync(command)).close; toast.success(`${monthName(month)} is closed`, { action: { label: "Undo", onClick: () => change.mutate({ action: "reopen", month, id: command.id, reason: "" }) } }); if (record?.backup) void backup.start(record); }} />}
      {dialog === "reopen" && close && <ReopenDialog month={month} onClose={shut} onReopen={(reason) => change.mutateAsync({ action: "reopen", month, id: close.id, reason })} />}
    </PageLayout>
  );
}
