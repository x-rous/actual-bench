import { useQuery, useQueryClient } from "@tanstack/react-query";
import { addMonths } from "@/lib/financial-insights/period";
import { budgetMonthDataQueryOptions } from "@/features/budget-management/lib/monthDataQuery";
import { findingsKey } from "@/features/transactions/lib/write";
import type { BillDays } from "@/lib/period-close/days";
import { markOf, type CheckId, type CloseSettings, type CloseTask } from "@/lib/period-close/model";
import type { ConnectionInstance } from "@/store/connection";
import { balanceRows, checkBalances, checkBudget, checkCards, checkLoans, checkQuality, checkSchedules, checkUnreconciled, couldNotCheck, reasonOf, withReview, type CheckResult } from "../lib/checks";
import { occurrenceOf } from "../lib/occurrences";
import { callPeriodClose, stateKey } from "./usePeriodClose";
import { planningOf } from "../lib/planning";
import { readAccountBalances, readBudget, readCreditCards, readFigures, readKeptEntries, readLoans, readQuality, readSchedules, readTagged, readTaskEntries, readUnreconciled, spanOf, type Span } from "../lib/reads";
import type { Kept, Look, PlanningLook } from "../lib/snapshot";
import { summaryOf } from "../lib/summary";
import { evaluateTask, evaluateTasks, needsOf, type TaskResult, type TaskSources } from "../lib/tasks";

/** What a read came to. A failed refresh is a failure, whatever an earlier read left. */
type Got<T> = { data: T | undefined; error: unknown };
const taken = <T,>(q: Got<T>) => (q.error ? undefined : q.data);
const judge = <T,>(q: Got<T>, by: (data: T) => CheckResult): CheckResult | null => {
  if (q.error) return couldNotCheck(q.error);
  if (q.data === undefined) return null;
  try { return by(q.data); } catch (error) { return couldNotCheck(error); }
};
export type CheckView = { result: CheckResult | null; checking: boolean; checkedAt: number };

/** The checks of a month, each read by itself. They are read again whenever the page is opened, such as on coming back from putting something right. */
export function useChecks(connection: ConnectionInstance, span: Span, kept: Kept, enabled: boolean, /** What Bench keeps now, once everything that is being saved is in it. */ latest: () => Promise<Kept>, /** The accounts are needed also where nothing is checked. */ choosing: boolean) {
  const client = useQueryClient(), { settings, proofs } = kept, needs = needsOf(settings.tasks, span);
  const options = <T,>(id: string, queryFn: () => Promise<T>) => ({ queryKey: ["periodClose", "check", connection.id, connection.budgetSyncId, span.month, span.today, id], queryFn, enabled, retry: false, staleTime: 0, refetchOnMount: "always" as const, refetchOnWindowFocus: false });
  const accounts = useQuery({ ...options("accounts", () => readAccountBalances(connection, span)), enabled: enabled || choosing }), unreconciled = useQuery(options("unreconciled", () => readUnreconciled(connection, span)));
  const quality = useQuery(options("quality", () => readQuality(connection, client, span))), schedules = useQuery(options("schedules", () => readSchedules(connection, span)));
  const budget = useQuery(options("budget", () => readBudget(connection, client, span))), cards = useQuery(options("cards", () => readCreditCards(connection))), loansOf = (days: BillDays) => ({ ...options("loans", () => readLoans(connection, span, days)), queryKey: ["periodClose", "check", connection.id, connection.budgetSyncId, span.month, span.today, "loans", days] }), loans = useQuery(loansOf(kept.bills));
  // One read for all tasks, and only where a task looks for an entry.
  const entriesOf = (at: Span, range: { from: string; to: string } | null, skipCards: boolean) => ({ ...options("entries", () => readTaskEntries(connection, range!, at.today, skipCards)), queryKey: ["periodClose", "check", connection.id, connection.budgetSyncId, at.month, at.today, "entries", range, skipCards] }), taggedOf = (at: Span, skipCards: boolean) => ({ ...options("tagged", () => readTagged(connection, at, skipCards)), queryKey: ["periodClose", "check", connection.id, connection.budgetSyncId, at.month, at.today, "tagged", skipCards] });
  const entries = useQuery({ ...entriesOf(span, needs, settings.planningTags && settings.planningSkipCards), enabled: enabled && !!needs }), tagged = useQuery({ ...taggedOf(span, settings.planningSkipCards), enabled: enabled && settings.planningTags });

  const all = { accounts, unreconciled, quality, schedules, budget, cards, loans };
  type Reads = { [K in keyof typeof all]: Got<NonNullable<(typeof all)[K]["data"]>> };
  const evaluate = (r: Reads, { settings, proofs, reviews, bills }: Kept): Record<CheckId, CheckResult | null> => {
    const balances = taken(r.accounts), list = balances?.accounts;
    const found: Record<CheckId, CheckResult | null> = {
      balances: judge(r.accounts, (data) => checkBalances(balanceRows(data, settings, proofs))),
      unreconciled: r.accounts.error ? couldNotCheck(r.accounts.error) : list ? judge(r.unreconciled, (data) => checkUnreconciled(data, list, settings, span)) : null,
      quality: judge(r.quality, (data) => checkQuality(data, span)), schedules: judge(r.schedules, (data) => checkSchedules(data, span)), budget: judge(r.budget, (data) => checkBudget(data, span)),
      cards: judge(r.cards, (data) => checkCards(data, span, bills)), loans: judge(r.loans, (data) => checkLoans(data, bills)),
    };
    return Object.fromEntries(Object.entries(found).map(([id, result]) => [id, result && withReview(id as CheckId, result, reviews)])) as typeof found;
  };
  const now = evaluate(all, kept), view = (id: CheckId, ...from: { isFetching: boolean; dataUpdatedAt: number; errorUpdatedAt: number }[]): CheckView => ({ result: now[id], checking: from.some((q) => q.isFetching), checkedAt: Math.min(...from.map((q) => Math.max(q.dataUpdatedAt, q.errorUpdatedAt))) });
  const checks: Record<CheckId, CheckView> = {
    balances: view("balances", accounts), unreconciled: view("unreconciled", accounts, unreconciled), quality: view("quality", quality), schedules: view("schedules", schedules),
    budget: view("budget", budget), cards: view("cards", cards), loans: view("loans", loans),
  };

  // The month before, for the summary. It comes last, as nothing waits for it, and is no check: where it cannot be read, nothing is compared.
  const last = spanOf(addMonths(span.month, -1), span.today), before = useQuery({ ...options("before", async () => {
    const figures = await readFigures(connection, span), was = await readFigures(connection, last), budget = await readBudget(connection, client, last).then((data) => checkBudget(data, last).evidence?.budget?.rows ?? null, () => null);
    return { figures, was: was.receivedMinor || was.spentMinor ? was : null, rows: budget };
  }), enabled: enabled && Object.values(all).every((q) => !q.isFetching) });
  const summaryFrom = (data: typeof before.data, budget: CheckResult | null | undefined, due: typeof schedules.data) => (data ? summaryOf({ month: span.month, today: span.today, before: data.was, rows: budget?.evidence?.budget?.rows ?? null, rowsBefore: data.rows, schedules: due?.schedules }) : null);

  const planningFrom = (r: TaskSources["tagged"], { planningTags, planningSkipCards }: CloseSettings, at: Span): PlanningLook | null => (!planningTags ? null : r.error ? { data: null, problem: reasonOf(r.error).slice(0, 1_000) } : { data: r.data ? planningOf(r.data.entries, at, planningSkipCards ? r.data.cards : undefined) : null, problem: null });
  const tasks = evaluateTasks(settings.tasks, kept, { entries, tagged }, span, settings.planningTags, settings.planningSkipCards);
  /** Reads something for the tasks once more; a failure is a result like any other. */
  const fresh = async <T,>(query: { queryKey: unknown[]; queryFn: () => Promise<T> }): Promise<Got<T>> => { try { return { data: await client.fetchQuery({ ...query, staleTime: 0, retry: false }), error: null }; } catch (error) { return { data: undefined, error }; } };

  /** Reads everything again, past every cache. */
  const readAgain = async (days: BillDays): Promise<Reads> => {
    await Promise.all([client.invalidateQueries({ queryKey: findingsKey(connection), refetchType: "none" }), client.invalidateQueries({ queryKey: budgetMonthDataQueryOptions(connection, span.month).queryKey, refetchType: "none" })]);
    const [a, u, q, s, b, c, l] = await Promise.all([accounts.refetch(), unreconciled.refetch(), quality.refetch(), schedules.refetch(), budget.refetch(), cards.refetch(), /* Another target gives other days, which are another read. */ days.from === kept.bills.from && days.through === kept.bills.through ? loans.refetch() : fresh(loansOf(days))]);
    return { accounts: a, unreconciled: u, quality: q, schedules: s, budget: b, cards: c, loans: l };
  };
  /** One look at everything a close records. */
  const look = async (again = true): Promise<Look> => {
    // The entries are read before and after the rest, and kept only if they stayed the same: the balances beside them are then of the same moment.
    const holding = () => readKeptEntries(connection, span.month).catch(() => null), held = await holding(), kept = await latest(), wanted = needsOf(kept.settings.tasks, span), nothing = { data: undefined, error: null };
    const [reads, entries, tagged, figures, was] = await Promise.all([readAgain(kept.bills), wanted ? fresh(entriesOf(span, wanted, kept.settings.planningTags && kept.settings.planningSkipCards)) : nothing, kept.settings.planningTags ? fresh(taggedOf(span, kept.settings.planningSkipCards)) : nothing, readFigures(connection, span).then((data) => ({ data, error: null }), (error: unknown) => ({ data: null, error })), /* Read again like the rest: what is kept must not be older than the close. */ before.refetch().then((q) => (q.error ? undefined : q.data))]);
    const after = held && await holding(), steady = !!held && !!after && markOf(held) === markOf(after);
    if (held && after && !steady && again) return look(false);
    const read = taken(reads.accounts), results = evaluate(reads, kept), missing = couldNotCheck(null);
    return {
      results: Object.fromEntries(Object.entries(results).map(([id, r]) => [id, r ?? missing])) as Look["results"], at: new Date().toISOString(), kept, balances: read ? { read, rows: balanceRows(read, kept.settings, kept.proofs) } : null,
      figures: figures.data, figuresError: figures.error ? couldNotCheck(figures.error).summary : null, budget: taken(reads.budget) ?? null,
      tasks: evaluateTasks(kept.settings.tasks, kept, { entries, tagged }, span, kept.settings.planningTags, kept.settings.planningSkipCards).map((t) => (t.state ? t : { ...t, state: "unavailable" as const, detail: missing.summary })),
      planning: planningFrom(tagged, kept.settings, span), /* Not needed to close. */ entries: steady ? held : null, summary: summaryFrom(was, results.budget, taken(reads.schedules)),
    };
  };
  /** What a rule finds in a month, with the same reading and judging as the page. Nothing is kept. */
  const test = async (task: CloseTask, month: string, tags: boolean, skipCards: boolean): Promise<TaskResult> => {
    const at = spanOf(month, span.today), wanted = needsOf([{ ...task, enabled: true, schedule: { ...task.schedule, frequency: "once", first: month } }], at), nothing = { data: undefined, error: null };
    // What the same task took in other months, as that month sees it.
    const claims = month === span.month ? kept.claims : (await client.fetchQuery({ queryKey: stateKey(connection.budgetSyncId, month), queryFn: () => callPeriodClose(connection.budgetSyncId, month), staleTime: 0, retry: false })).claims;
    const [entries, tagged] = await Promise.all([wanted ? fresh(entriesOf(at, wanted, tags && skipCards)) : nothing, tags && task.completion.kind !== "manual" && task.completion.scope.kind === "planning" ? fresh(taggedOf(at, skipCards)) : nothing]);
    return evaluateTask(occurrenceOf(task, month), { done: [], choices: {}, claims }, { entries, tagged }, at, tags, skipCards);
  };
  /** How the month tags would move entries, before they are switched on. */
  const previewTags = async (skipCards: boolean) => planningFrom(await fresh(taggedOf(span, skipCards)), { ...settings, planningTags: true, planningSkipCards: skipCards }, span)!;
  const retryTasks = () => { if (needs) void entries.refetch(); if (settings.planningTags) void tagged.refetch(); };
  /** Reads one check again, such as one that could not be read. */
  const retry = (id: CheckId) => {
    const from = { balances: [accounts], unreconciled: [accounts, unreconciled], quality: [quality], schedules: [schedules], budget: [budget], cards: [cards], loans: [loans] }[id];
    for (const q of from) void q.refetch();
  };
  return { /** The month beside the one before it. Null until that was read, or where it cannot be. */ compared: before.data && !before.error ? { now: before.data.figures, summary: summaryFrom(before.data, now.budget, taken(schedules))! } : null, /** No entry is as old as the month, so there is nothing to look at. */ empty: !!taken(accounts) && !taken(accounts)!.balances.size, checks, retry, accounts: taken(accounts), rows: accounts.data && !accounts.error ? balanceRows(accounts.data, settings, proofs) : [], checking: [...Object.values(all), entries, tagged].some((q) => q.isFetching), refresh: () => { void readAgain(kept.bills); if (needs) void entries.refetch(); if (settings.planningTags) void tagged.refetch(); }, look,
    tasks, retryTasks, tasksChecking: entries.isFetching || tagged.isFetching, planning: planningFrom(tagged, settings, span), planningChecking: tagged.isFetching, test, previewTags };
}
