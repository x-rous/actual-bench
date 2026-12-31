import { useQuery, useQueryClient } from "@tanstack/react-query";
import { budgetMonthDataQueryOptions } from "@/features/budget-management/lib/monthDataQuery";
import { findingsKey } from "@/features/transactions/lib/write";
import type { CheckId, CloseSettings, CloseTask } from "@/lib/period-close/model";
import type { ConnectionInstance } from "@/store/connection";
import { balanceRows, checkBalances, checkBudget, checkCards, checkLoans, checkQuality, checkSchedules, checkUnreconciled, couldNotCheck, reasonOf, type CheckResult } from "../lib/checks";
import { occurrenceOf } from "../lib/occurrences";
import { planningOf } from "../lib/planning";
import { readAccountBalances, readBudget, readCreditCards, readFigures, readLoans, readQuality, readSchedules, readTagged, readTaskEntries, readUnreconciled, spanOf, type Span } from "../lib/reads";
import type { Kept, Look, PlanningLook } from "../lib/snapshot";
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
  const budget = useQuery(options("budget", () => readBudget(connection, client, span))), cards = useQuery(options("cards", () => readCreditCards(connection))), loans = useQuery(options("loans", () => readLoans(connection, span)));
  // One read for all tasks, and only where a task looks for an entry.
  const entriesOf = (at: Span, range: { from: string; to: string } | null) => ({ ...options("entries", () => readTaskEntries(connection, range!, at.today)), queryKey: ["periodClose", "check", connection.id, connection.budgetSyncId, at.month, at.today, "entries", range] }), taggedOf = (at: Span) => ({ ...options("tagged", () => readTagged(connection, at)), queryKey: ["periodClose", "check", connection.id, connection.budgetSyncId, at.month, at.today, "tagged"] });
  const entries = useQuery({ ...entriesOf(span, needs.entries), enabled: enabled && !!needs.entries }), tagged = useQuery({ ...taggedOf(span), enabled: enabled && settings.planningTags });

  const all = { accounts, unreconciled, quality, schedules, budget, cards, loans };
  type Reads = { [K in keyof typeof all]: Got<NonNullable<(typeof all)[K]["data"]>> };
  const evaluate = (r: Reads, { settings, proofs }: Pick<Kept, "settings" | "proofs">): Record<CheckId, CheckResult | null> => {
    const balances = taken(r.accounts), list = balances?.accounts;
    return {
      balances: judge(r.accounts, (data) => checkBalances(balanceRows(data, settings, proofs), span)),
      unreconciled: r.accounts.error ? couldNotCheck(r.accounts.error) : list ? judge(r.unreconciled, (data) => checkUnreconciled(data, list, settings, span)) : null,
      quality: judge(r.quality, (data) => checkQuality(data, span)), schedules: judge(r.schedules, (data) => checkSchedules(data, span)), budget: judge(r.budget, (data) => checkBudget(data, span)),
      cards: judge(r.cards, (data) => checkCards(data, span)), loans: judge(r.loans, (data) => checkLoans(data, span)),
    };
  };
  const now = evaluate(all, { settings, proofs }), view = (id: CheckId, ...from: { isFetching: boolean; dataUpdatedAt: number; errorUpdatedAt: number }[]): CheckView => ({ result: now[id], checking: from.some((q) => q.isFetching), checkedAt: Math.min(...from.map((q) => Math.max(q.dataUpdatedAt, q.errorUpdatedAt))) });
  const checks: Record<CheckId, CheckView> = {
    balances: view("balances", accounts), unreconciled: view("unreconciled", accounts, unreconciled), quality: view("quality", quality), schedules: view("schedules", schedules),
    budget: view("budget", budget), cards: view("cards", cards), loans: view("loans", loans),
  };

  const classesFrom = (r: Got<NonNullable<typeof accounts.data>>): TaskSources["classes"] => ({ data: r.data && new Map(r.data.accounts.map((a) => [a.id, a.accountClass])), error: r.error });
  const planningFrom = (r: TaskSources["tagged"], { planningTags }: CloseSettings, at: Span): PlanningLook | null => (!planningTags ? null : r.error ? { data: null, problem: reasonOf(r.error).slice(0, 1_000) } : { data: r.data ? planningOf(r.data.entries, at) : null, problem: null });
  const tasks = evaluateTasks(settings.tasks, kept, { entries, tagged, cards, classes: classesFrom(accounts) }, span, settings.planningTags);
  /** Reads something for the tasks once more; a failure is a result like any other. */
  const fresh = async <T,>(query: { queryKey: unknown[]; queryFn: () => Promise<T> }): Promise<Got<T>> => { try { return { data: await client.fetchQuery({ ...query, staleTime: 0, retry: false }), error: null }; } catch (error) { return { data: undefined, error }; } };

  /** Reads everything again, past every cache. */
  const readAgain = async (): Promise<Reads> => {
    await Promise.all([client.invalidateQueries({ queryKey: findingsKey(connection), refetchType: "none" }), client.invalidateQueries({ queryKey: budgetMonthDataQueryOptions(connection, span.month).queryKey, refetchType: "none" })]);
    const [a, u, q, s, b, c, l] = await Promise.all([accounts.refetch(), unreconciled.refetch(), quality.refetch(), schedules.refetch(), budget.refetch(), cards.refetch(), loans.refetch()]);
    return { accounts: a, unreconciled: u, quality: q, schedules: s, budget: b, cards: c, loans: l };
  };
  /** One look at everything a close records. */
  const look = async (): Promise<Look> => {
    const kept = await latest(), wanted = needsOf(kept.settings.tasks, span), nothing = { data: undefined, error: null };
    const [reads, entries, tagged, figures] = await Promise.all([readAgain(), wanted.entries ? fresh(entriesOf(span, wanted.entries)) : nothing, kept.settings.planningTags ? fresh(taggedOf(span)) : nothing, readFigures(connection, span).then((data) => ({ data, error: null }), (error: unknown) => ({ data: null, error }))]);
    const read = taken(reads.accounts), results = evaluate(reads, kept), missing = couldNotCheck(null);
    return {
      results: Object.fromEntries(Object.entries(results).map(([id, r]) => [id, r ?? missing])) as Look["results"], at: new Date().toISOString(), kept, balances: read ? { read, rows: balanceRows(read, kept.settings, kept.proofs) } : null,
      figures: figures.data, figuresError: figures.error ? couldNotCheck(figures.error).summary : null, budget: taken(reads.budget) ?? null,
      tasks: evaluateTasks(kept.settings.tasks, kept, { entries, tagged, cards: reads.cards, classes: classesFrom(reads.accounts) }, span, kept.settings.planningTags).map((t) => (t.state ? t : { ...t, state: "unavailable" as const, detail: missing.summary })),
      planning: planningFrom(tagged, kept.settings, span),
    };
  };
  /** What a rule finds in a month, with the same reading and judging as the page. Nothing is kept. */
  const test = async (task: CloseTask, month: string, tags: boolean): Promise<TaskResult> => {
    const at = spanOf(month, span.today), wanted = needsOf([{ ...task, enabled: true, schedule: { ...task.schedule, frequency: "once", first: month } }], at), nothing = { data: undefined, error: null };
    const [entries, tagged, cardsNow, accountsNow] = await Promise.all([wanted.entries ? fresh(entriesOf(at, wanted.entries)) : nothing, tags && task.completion.kind !== "manual" && task.completion.scope.kind === "planning" ? fresh(taggedOf(at)) : nothing, wanted.cards ? cards.refetch() : nothing, accounts.refetch()]);
    return evaluateTask(occurrenceOf(task, month), { done: [], choices: {}, claims: month === span.month ? kept.claims : [] }, { entries, tagged, cards: cardsNow, classes: classesFrom(accountsNow) }, at, tags);
  };
  /** How the month tags would move entries, before they are switched on. */
  const previewTags = async () => planningFrom(await fresh(taggedOf(span)), { ...settings, planningTags: true }, span)!;
  const retryTasks = () => { if (needs.entries) void entries.refetch(); if (settings.planningTags) void tagged.refetch(); if (needs.cards) { void cards.refetch(); void accounts.refetch(); } };
  /** Reads one check again, such as one that could not be read. */
  const retry = (id: CheckId) => {
    const from = { balances: [accounts], unreconciled: [accounts, unreconciled], quality: [quality], schedules: [schedules], budget: [budget], cards: [cards], loans: [loans] }[id];
    for (const q of from) void q.refetch();
  };
  return { /** No entry is as old as the month, so there is nothing to look at. */ empty: !!taken(accounts) && !taken(accounts)!.balances.size, checks, retry, accounts: taken(accounts), rows: accounts.data && !accounts.error ? balanceRows(accounts.data, settings, proofs) : [], checking: [...Object.values(all), entries, tagged].some((q) => q.isFetching), refresh: () => { void readAgain(); if (needs.entries) void entries.refetch(); if (settings.planningTags) void tagged.refetch(); }, look,
    tasks, retryTasks, tasksChecking: entries.isFetching || tagged.isFetching || (needs.cards && cards.isFetching), planning: planningFrom(tagged, settings, span), planningChecking: tagged.isFetching, test, previewTags, cards: taken(cards)?.entries.map((e) => ({ accountId: e.card.accountId, name: e.name })) };
}
