"use client";
import { useEffect, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { ChevronLeft, ChevronRight, RefreshCw, Settings2 } from "lucide-react";
import { PageLayout } from "@/components/layout/PageLayout";
import { Button } from "@/components/ui/button";
import { localToday } from "@/features/assets-debt/lib/calendarDate";
import { useSettled } from "@/features/transactions/hooks/useLedger";
import { addMonths, formatDay } from "@/lib/financial-insights/period";
import { CHECK_IDS, DEFAULT_SETTINGS, newTask, type CheckId, type CloseTask } from "@/lib/period-close/model";
import { cn } from "@/lib/utils";
import { generateId } from "@/lib/uuid";
import { selectActiveInstance, useConnectionStore, type ConnectionInstance } from "@/store/connection";
import { useChecks } from "../hooks/useChecks";
import { useCloseBackup } from "../hooks/useCloseBackup";
import { usePeriodClose } from "../hooks/usePeriodClose";
import { CHECK_LABEL } from "../lib/checks";
import { moment, monthFrom, monthName } from "../lib/months";
import { spanOf } from "../lib/reads";
import { targetWords } from "../lib/occurrences";
import { isTaskLeft, signOf, type Kept, type Results } from "../lib/snapshot";
import { AccountBalances } from "./AccountBalances";
import { CardDetails } from "./CardDetails";
import { CheckSection, Findings } from "./CheckSection";
import { CloseDialog } from "./CloseDialog";
import { ClosedSummary, ReopenDialog } from "./ClosedSummary";
import { MonthsCard } from "./MonthsCard";
import { PeriodSummary } from "./PeriodSummary";
import { PlanningReview } from "./PlanningReview";
import { SettingsSheet, type SettingsPart } from "./SettingsSheet";
import { cardClass, FixButton, monthLook, StatusBadge, useFix } from "./shared";
import { TaskSheet } from "./TaskEditor";
import { TasksCard } from "./TasksCard";

/** One page to finish a month: what the checks found, the user's own tasks, and Close month. It only reads Actual. */
export function PeriodCloseView() {
  const connection = useConnectionStore(selectActiveInstance);
  return connection ? <Workspace key={`${connection.id}:${connection.budgetSyncId}`} connection={connection} /> : null;
}

/** Always there, so that they can be set up. The others show only where the budget has something for them. */
const ALWAYS: readonly CheckId[] = ["balances", "unreconciled"];
/** Many budgets do not use these, so they are not shown before it is known. */
const MODULES: readonly CheckId[] = ["cards", "loans"];
/** What is open in each month, so that coming back from putting something right finds the page as it was left. */
let openedBefore: Readonly<Record<string, readonly Opened[]>> = {};
type Opened = CheckId | "planning";
const NOTHING_KEPT: Kept = { settings: DEFAULT_SETTINGS, done: [], proofs: [], choices: {}, claims: [] };

function Workspace({ connection }: { connection: ConnectionInstance }) {
  const router = useRouter(), params = useSearchParams(), today = localToday(), running = today.slice(0, 7), month = monthFrom(params?.get("month"), today), span = spanOf(month, today);
  // Going through the months does not read each one on the way.
  const settled = useSettled(month) === month;
  const { state, change, latest } = usePeriodClose(connection.budgetSyncId, month), kept = state.data, settings = kept?.settings ?? DEFAULT_SETTINGS, close = kept?.close ?? null;
  const [dialog, setDialog] = useState<SettingsPart | "close" | "reopen" | null>(null), [editing, setEditing] = useState<{ task: CloseTask; isNew: boolean } | null>(null), inSettings = dialog !== null && dialog !== "close" && dialog !== "reopen", fix = useFix(connection.budgetSyncId, month, () => setDialog("accounts"));
  const checks = useChecks(connection, span, kept ?? NOTHING_KEPT, settled && !!kept && !close, latest, inSettings), backup = useCloseBackup(connection, close);
  const [drafts, setDrafts] = useState<readonly string[]>([]), here = `${connection.id}:${connection.budgetSyncId}:${month}${close ? ":closed" : ""}`, [openedIn, setOpenedIn] = useState(openedBefore), opened = openedIn[here] ?? [];
  useEffect(() => { openedBefore = openedIn; }, [openedIn]);
  const toggle = (id: Opened) => setOpenedIn((all) => { const was = all[here] ?? []; return { ...all, [here]: was.includes(id) ? was.filter((x) => x !== id) : [...was, id] }; });
  const go = (to: string) => { setDrafts([]); router.replace(`/period-close?month=${to}`, { scroll: false }); }, shut = () => setDialog(null);
  const saveSettings = (next: typeof settings, revision: number) => change.mutateAsync({ action: "settings", month, settings: next, revision });

  const results = CHECK_IDS.map((id) => ({ id, view: checks.checks[id] })), read = (id: CheckId) => checks.checks[id].result, waiting = results.some((r) => !r.view.result), tasks = checks.tasks, tasksLeft = tasks.filter(isTaskLeft).length;
  // Only this task changes, so it goes into the settings as they are now: after another tab saved something, saving once more works.
  const saveTask = async (task: CloseTask, isNew: boolean, /** As it was when the editor was opened. */ was: CloseTask, revision: number) => { const now = settings.tasks.find((t) => t.id === task.id); if (!isNew && !now) throw new Error("This task was deleted in another tab."); if (now && JSON.stringify(now) !== JSON.stringify(was)) throw new Error("This task was changed in another tab. Close it and open it again to see how it is now."); await saveSettings({ ...settings, tasks: isNew ? [...settings.tasks, task] : settings.tasks.map((t) => (t.id === task.id ? task : t)) }, revision); setEditing(null); }, edit = (id: string) => { const task = settings.tasks.find((t) => t.id === id); if (task && kept) setEditing({ task, isNew: false }); };
  const shown = results.filter((r) => ALWAYS.includes(r.id) || (r.view.result ? r.view.result.status !== "not-applicable" : !MODULES.includes(r.id))), reading = MODULES.filter((id) => !read(id)), unused = results.filter((r) => !ALWAYS.includes(r.id) && r.view.result?.status === "not-applicable").map((r) => CHECK_LABEL[r.id]);
  const look = monthLook(kept?.months[month]), checkedAt = Math.min(...results.map((r) => r.view.checkedAt)), over = span.end < today;
  const why = !over ? "A month can be closed once it has ended" : checks.empty ? "There is nothing to close in this month" : waiting || checks.checking ? "The month is still being checked" : undefined;
  const header = (
    <div className="flex shrink-0 flex-wrap items-center gap-x-2 gap-y-1.5 border-b border-border px-4 py-2">
      <h1 className="text-sm font-semibold">Period Close</h1>
      <div className="flex items-center gap-1 sm:ml-4">
        <Button size="icon-sm" variant="ghost" aria-label="Previous month" onClick={() => go(addMonths(month, -1))}><ChevronLeft /></Button>
        <span className="min-w-32 text-center text-sm font-semibold" aria-live="polite">{monthName(month)}</span>
        <Button size="icon-sm" variant="ghost" aria-label="Next month" disabled={month >= running} onClick={() => go(addMonths(month, 1))}><ChevronRight /></Button>
        {kept && <span className={cn("ml-2 inline-flex items-center gap-1.5 text-xs font-medium", look.tone)}>{look.icon && <look.icon className="size-3.5" aria-hidden />}{look.full}</span>}
      </div>
      <div className="ml-auto flex items-center gap-2">
        {kept && !close && <Button size="sm" variant="outline" disabled={checks.checking} onClick={checks.refresh}><RefreshCw className={cn(checks.checking && "animate-spin motion-reduce:animate-none")} />Check again</Button>}
        <Button size="sm" variant="outline" disabled={!kept} onClick={() => setDialog("general")}><Settings2 />Settings</Button>
        {close ? <Button size="sm" variant="outline" onClick={() => setDialog("reopen")}>Reopen month</Button>
          : <Button size="sm" disabled={!kept || !!why} title={why} onClick={() => setDialog("close")}>Close month</Button>}
      </div>
    </div>
  );
  return (
    <PageLayout header={header} isLoading={state.isPending} isError={state.isError} error={state.error} onRetry={() => void state.refetch()}>
      {kept && <div className="grid items-start gap-5 p-4 xl:grid-cols-[minmax(0,1fr)_21rem]">
        <div className="min-w-0 space-y-5">
          {close ? <ClosedSummary close={close} lost={backup.lost} opened={opened} onToggle={toggle} onBackup={() => void backup.start(close)} /> : checks.empty ? (
            <section aria-label="Nothing to check" className={cn(cardClass, "px-4 py-10 text-center text-[13px]")}><p className="font-medium">Nothing to check in {monthName(month)}</p><p className="text-muted-foreground">Actual has no transactions up to {formatDay(span.cutoff)}.</p></section>
          ) : <>
            <PeriodSummary name={monthName(month)} statuses={results.map((r) => r.view.result?.status ?? null)} checking={checks.checking} checkedAt={checkedAt > 0 ? moment(checkedAt) : null} running={!over} tasksLeft={tasksLeft} target={targetWords(settings.closing, month, today)} reopened={kept.reopened ? `Reopened on ${moment(kept.reopened.at)}: ${kept.reopened.reason}` : null} />
            <section aria-labelledby="monthly-checks">
              <h2 id="monthly-checks" className="pb-2 text-[13px] font-semibold">Monthly checks</h2>
              <div className={cardClass}>{shown.map(({ id, view }) => {
                const { result } = view, status = result?.status ?? null, open = status === "review" || status === "unavailable", first = result?.fixes[0] ?? (result?.findings.length === 1 ? result.findings[0].fix : undefined);
                // A balance is entered under the line, so nothing beside it leads elsewhere.
                const action = !result || (status === "passed") || (id === "balances" && checks.rows.length) ? null : !first && open && !result.findings.length ? <Button size="xs" variant="outline" className="font-normal" disabled={view.checking} aria-label={`Try again: ${CHECK_LABEL[id]}`} onClick={() => checks.retry(id)}>Try again</Button> : first ? <FixButton fix={first} about={[CHECK_LABEL[id], ...(id === "unreconciled" && result.findings.length === 1 ? [result.findings[0].text] : [])].join(" · ")} onFix={fix} /> : null;
                return (
                  <CheckSection key={`${month}:${id}`} id={id} summary={result?.summary} action={action} open={opened.includes(id)} onToggle={() => toggle(id)} checking={view.checking && !!result} badge={<StatusBadge status={status} label={status === "not-applicable" ? "Not set up" : undefined} />}>
                    {id === "balances" ? (checks.rows.length > 0 ? <AccountBalances rows={checks.rows} findings={result?.findings ?? []} day={span.cutoff} onFix={fix} onDraft={(account, typing) => setDrafts((d) => (d.includes(account) === typing ? d : typing ? [...d, account] : d.filter((x) => x !== account)))}
                      onSave={(accountId, amountMinor, actualMinor) => change.mutateAsync({ action: "proof", month, accountId, proof: amountMinor === null ? null : { amountMinor, actualMinor } })} /> : null)
                      : id === "cards" && result?.cards?.some((c) => c.statements.length || c.payments.length) ? <><CardDetails cards={result.cards} month={monthName(month)} until={formatDay(span.cutoff)} onFix={fix} />{result.findings.some((f) => f.key === "unsupported" || f.key.startsWith("unread:")) && <Findings id={id} findings={result.findings.filter((f) => f.key === "unsupported" || f.key.startsWith("unread:"))} onFix={fix} />}</>
                      : result?.findings.length ? <Findings id={id} findings={result.findings} onFix={fix} /> : null}
                  </CheckSection>
                );
              })}</div>
              {(reading.length > 0 || unused.length > 0) && <p className="pt-2 text-xs text-muted-foreground">{reading.length > 0 ? `Still looking for: ${reading.map((id) => CHECK_LABEL[id]).join(", ")}` : `Nothing to check: ${unused.join(", ")}`}</p>}
            </section>
            {checks.planning && <PlanningReview month={month} look={checks.planning} checking={checks.planningChecking} open={opened.includes("planning")} onToggle={() => toggle("planning")} onFix={fix} />}
          </>}
        </div>
        <aside className="grid min-w-0 items-start gap-5">
          {!close && <TasksCard key={month} tasks={tasks} checking={checks.tasksChecking} onDone={(taskId, done) => change.mutate({ action: "task", month, taskId, done })} onChoice={(taskId, choice) => change.mutateAsync({ action: "choice", month, taskId, choice })} onRetry={checks.retryTasks} onFix={fix}
            onAdd={() => setEditing({ task: newTask(generateId(), "", month), isNew: true })} onEdit={edit} onManage={() => setDialog("tasks")} />}
          <MonthsCard month={month} last={running} months={kept.months} onMonth={go} />
        </aside>
      </div>}
      {editing && kept && <TaskSheet task={editing.task} isNew={editing.isNew} month={month} tags={settings.planningTags} cards={checks.cards} onTest={(task, at) => checks.test(task, at, settings.planningTags)} onSave={(task) => saveTask(task, editing.isNew, editing.task, kept.revision)} onClose={() => setEditing(null)} />}
      {inSettings && kept && <SettingsSheet at={dialog} month={month} today={today} cards={checks.cards} onTest={checks.test} onPreviewTags={checks.previewTags} connection={connection} settings={settings} revision={kept.revision} accounts={checks.accounts?.accounts} accountsProblem={read("balances")?.status === "unavailable" ? read("balances")!.summary : null} onSave={saveSettings} onClose={shut} />}
      {dialog === "close" && kept && !close && <CloseDialog connection={connection} span={span} settings={settings} today={today} drafts={drafts.filter((id) => checks.rows.some((r) => r.account.id === id)).length} seen={signOf(Object.fromEntries(results.flatMap((r) => (r.view.result ? [[r.id, r.view.result]] : []))) as Partial<Results>, tasks, checks.planning, checks.rows)} look={checks.look} onSettings={() => setDialog("backup")} onClose={shut}
        onConfirm={async (command) => { const record = (await change.mutateAsync(command)).close; if (record?.backup) void backup.start(record); }} />}
      {dialog === "reopen" && close && <ReopenDialog month={month} onClose={shut} onReopen={(reason) => change.mutateAsync({ action: "reopen", month, id: close.id, reason })} />}
    </PageLayout>
  );
}
