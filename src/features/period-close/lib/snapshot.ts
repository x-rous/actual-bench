import { formatAmount } from "@/features/assets-debt/lib/money";
import { formatDay } from "@/lib/financial-insights/period";
import { targetOf } from "@/lib/period-close/days";
import { CHECK_IDS, isCheckOpen, isTaskOpen, KEPT_FINDINGS, KEPT_OF_CARD, KEPT_ROWS, type Evidence, type CheckId, type CloseSnapshot, type KeptEntry, type MonthSummary, type PeriodCloseState } from "@/lib/period-close/model";
import { fingerprintOf, isBankAccount, plannedIn, unreadIn, type BalanceRow, type CheckResult, type Finding } from "./checks";
import { monthName } from "./months";
import { wordsOf, type Planning, type Unit } from "./planning";
import { isComplete, type TaskResult } from "./tasks";
import { planningRows } from "./planning";
import type { AccountsRead, BudgetRead, Figures, Span } from "./reads";

export type Results = Record<CheckId, CheckResult>;
export type PlanningLook = { data: Planning | null; /** Why it could not be read. */ problem: string | null };
/** Everything one look at the month came to. `balances` is null when they could not be read: there is no honest record without them. */
export type Look = { results: Results; at: string; balances: { read: AccountsRead; rows: BalanceRow[] } | null; figures: Figures | null; figuresError: string | null; budget: BudgetRead | null; tasks: TaskResult[]; /** Null where month tags are not used. */ planning: PlanningLook | null; /** The entries of the month, to be compared with later. Null where they could not be kept; the month can be closed without. */ entries: KeptEntry[] | null; summary: MonthSummary | null; /** What Bench kept at that moment: a balance typed or a task ticked just before is in it. */ kept: Kept };
export type Kept = Pick<PeriodCloseState, "settings" | "done" | "proofs" | "choices" | "claims" | "reviews" | "bills">;

export const isTaskLeft = (t: TaskResult) => isTaskOpen({ done: isComplete(t.state), state: t.state ?? undefined });
/** What the user has in front of them, to notice when it is not that any more. */
export const signOf = (results: Partial<Results>, tasks: readonly TaskResult[], planning: PlanningLook | null, rows: readonly BalanceRow[]) => JSON.stringify([fingerprintOf(results), rows.map((r) => [r.account.id, r.balanceMinor, r.proof?.source, r.proof?.amountMinor, r.proof?.statement]), tasks.map((t) => [t.task.id, t.task.name, t.state, t.evidence?.id, t.evidence?.sign, t.reason, t.detail]), planning && [planning.problem, planning.data && [planning.data.in, planning.data.out, planning.data.conflicts].map((l) => l.map((u) => [u.id, u.amountMinor, u.date, u.meant.month, wordsOf(u), u.accountName, u.payeeName, u.categoryName, u.notes]))]]);

export const lineOf = (f: Finding) => [f.text, [f.detail, f.amountMinor === undefined ? "" : formatAmount(f.amountMinor, 2)].filter(Boolean).join(" ")].filter(Boolean).join(": ");
export const isOpen = (r: CheckResult) => isCheckOpen(r.status);

/** What the checks went by, as far as there is room for it, and where there was more. */
function evidenceOf(look: Look): Evidence {
  const all: Evidence = { ...Object.assign({}, ...CHECK_IDS.map((id) => look.results[id].evidence)), ...(look.planning?.data ? { planning: planningRows(look.planning.data) } : {}) };
  const cut = new Set<NonNullable<Evidence["cut"]>[number]>(), first = <T>(key: NonNullable<Evidence["cut"]>[number], list: readonly T[], most = KEPT_ROWS) => { if (list.length > most) cut.add(key); return list.slice(0, most); };
  if (all.budget) all.budget = { ...all.budget, rows: first("budget", all.budget.rows) };
  if (all.cards) all.cards = first("cards", all.cards).map((c) => ({ ...c, statements: first("cards", c.statements, KEPT_OF_CARD), bills: first("cards", c.bills, KEPT_OF_CARD) }));
  if (all.schedules) all.schedules = first("schedules", all.schedules);
  if (all.loans) all.loans = first("loans", all.loans);
  if (all.unreconciled) all.unreconciled = first("unreconciled", all.unreconciled);
  if (all.planning) all.planning = first("planning", all.planning);
  return cut.size ? { ...all, cut: [...cut] } : all;
}

/** The record of a close: figures and results in short, what the checks went by, and no other transactions. */
export function buildSnapshot({ span, look, reason }: { span: Span; look: Look; reason: string }): CloseSnapshot {
  if (!look.balances || !look.figures) throw new Error("The balances and the figures of the month are needed to close it.");
  const { settings } = look.kept, { read, rows } = look.balances, checks = CHECK_IDS.map((id) => ({ id, ...look.results[id] }));
  const kept = look.tasks.map((t): CloseSnapshot["tasks"][number] => ({ id: t.task.id, name: t.task.name, done: isComplete(t.state), state: t.state ?? "unavailable", kind: t.task.completion.kind, due: t.due, detail: t.detail.slice(0, 600), evidence: t.evidence && { id: t.evidence.id, date: t.evidence.date, amountMinor: t.evidence.amountMinor, text: t.evidence.text.slice(0, 400) }, reason: t.reason }));
  const units = look.planning?.data, moved = (u: Unit) => `${formatDay(u.date)} · ${wordsOf(u)} · ${formatAmount(u.amountMinor, 2)}`, about = (u: Unit) => (u.meant.conflict ? "more than one month tag" : `for ${monthName(u.meant.month)}`);
  const open = { checks: checks.filter(isOpen).map((c) => c.id), tasks: kept.filter(isTaskOpen).map((t) => t.id) };
  return {
    version: 1, month: span.month, periodEnd: span.end, budgetMode: look.budget?.mode ?? null,
    accounts: rows.map((r) => ({ id: r.account.id, name: r.account.name.slice(0, 300), balanceMinor: r.balanceMinor, clearedMinor: r.clearedMinor, proof: r.proof && { ...r.proof, statement: r.proof.statement?.slice(0, 300) ?? null } })),
    excluded: read.accounts.filter((a) => !a.closed && isBankAccount(a.accountClass) && settings.exclude.includes(a.id)).map((a) => a.name.slice(0, 300)),
    ...look.figures, plannedMinor: look.budget && plannedIn(look.budget),
    checks: checks.map((c) => ({ id: c.id, status: c.status, summary: c.summary.slice(0, 1_000), checkedAt: look.at, findings: c.findings.length, details: c.findings.slice(0, KEPT_FINDINGS).map((f) => lineOf(f).slice(0, 600)), unread: unreadIn(c.findings).slice(0, KEPT_FINDINGS).map((f) => lineOf(f).slice(0, 600)) })),
    target: targetOf(settings.closing, span.month), evidenceAt: look.at, bills: look.kept.bills,
    planning: look.planning && { in: units?.in.length ?? 0, out: units?.out.length ?? 0, conflicts: units?.conflicts.length ?? 0, details: units ? [...units.in, ...units.out, ...units.conflicts].slice(0, KEPT_FINDINGS).map((u) => `${moved(u)}, ${about(u)}`.slice(0, 600)) : [], problem: look.planning.problem },
    evidence: evidenceOf(look), ...(look.entries ? { entries: look.entries } : {}), ...(look.summary ? { summary: look.summary } : {}), tasks: kept, accepted: open.checks.length || open.tasks.length ? { reason, ...open } : null,
  };
}
