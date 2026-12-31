import { type AccountClass } from "@/lib/account-class";
import { addDays } from "@/lib/financial-models/calendar/dates";
import { formatDay } from "@/lib/financial-insights/period";
import { formatAmount } from "@/features/assets-debt/lib/money";
import { recordsIn, type AmountRule, type CloseTask, type PeriodCloseState, type TaskCompletion, type TaskState } from "@/lib/period-close/model";
import { ruleMatches } from "@/lib/transactions/conditions";
import type { LedgerEntry } from "@/lib/transactions/ledger";
import { cardPayments } from "./cardPayments";
import { reasonOf } from "./checks";
import { monthName } from "./months";
import { neighbours, occurrencesIn, type Occurrence } from "./occurrences";
import { oneSide, unitsOf, wholeOf, type Meant, type Unit } from "./planning";
import type { CardsRead, EntriesRead, Span, TaggedRead } from "./reads";

/** An entry that may stand for a task. `amountMinor` keeps Actual's sign. */
export type Candidate = { /** One for both sides of a transfer. */ id: string; /** The entries to show for it. */ ids: string[]; date: string; amountMinor: number; cleared: boolean; text: string; /** Why it is not taken by itself. */ doubt: string | null; meant: Meant; /** What it says now: when this changes, it is not what the user chose any more. */ sign: string };
export type TaskResult = Occurrence & { /** Null while it is being read. */ state: TaskState | null; detail: string; evidence: Candidate | null; candidates: Candidate[]; reason: string | null; /** The user said so, and can take it back. */ decided: boolean; /** Other tasks the same entry stands for. */ also: string[] };
export type Said = Pick<PeriodCloseState, "done" | "choices" | "claims">;
/** What the tasks go by. A part is only there when it is needed; an error stays an error. */
export type TaskSources = { entries: Source<EntriesRead>; /** Entries with a month tag. */ tagged: Source<TaggedRead>; cards: Source<CardsRead>; classes: Source<ReadonlyMap<string, AccountClass | null>> };
type Source<T> = { data: T | undefined; error: unknown };

export const isComplete = (state: TaskState | null) => state === "done" || state === "matched" || state === "manual";
export const TASK_LABEL: Record<TaskState, string> = { done: "Done", matched: "Matched", manual: "Done by you", skipped: "Skipped", upcoming: "Upcoming", due: "To do", missing: "Not found", review: "Needs review", unavailable: "Couldn't check" };
export const taskLabel = ({ state, task }: Pick<TaskResult, "state" | "task">) => (state === null ? "Checking…" : state === "missing" && task.completion.kind === "manual" ? "Overdue" : TASK_LABEL[state]);

/** How far outside its dates an entry is still pointed out. */
const NEAR = 31;
const fits = (rule: AmountRule, minor: number) => { const size = Math.abs(minor); return rule.kind === "any" ? size > 0 : rule.kind === "exact" ? size === rule.minor : rule.kind === "minimum" ? size >= rule.minor : size >= rule.minMinor && size <= rule.maxMinor; };
type Rule<K extends TaskCompletion["kind"]> = Extract<TaskCompletion, { kind: K }>;

/** The entries that fit a rule, each transfer and each split once. */
export function matchingEntries(rule: Rule<"transaction">, entries: readonly LedgerEntry[], accountOf: ReadonlyMap<string, { accountId: string; accountName: string }>): Candidate[] {
  const towards = (u: Unit) => (u.transferId ? accountOf.get(u.transferId) : undefined);
  const ok = (u: Unit) => fits(rule.amount, u.amountMinor) && (rule.direction === "any" || (rule.direction === "out") === u.amountMinor < 0) && (!rule.other || towards(u)?.accountId === rule.other) && (!rule.conditions.length || ruleMatches(rule, u));
  // A split stands as one payment when all of it fits, and otherwise by the lines that do.
  const found = entries.flatMap((e) => { if (!e.isParent) return unitsOf([e]).filter(ok); const whole = wholeOf(e); return ok(whole) ? [whole] : unitsOf([e]).filter(ok); });
  return oneSide(found).map((u) => {
    const peer = towards(u), sides = peer && [u.accountName, peer.accountName];
    return { id: u.id, ids: u.transferId ? [u.rowId, u.transferId] : [u.parentId ?? u.rowId], date: u.date, amountMinor: u.amountMinor, cleared: u.cleared, text: sides ? (u.amountMinor < 0 ? sides : sides.reverse()).join(" → ") : [u.payeeName ?? u.categoryName ?? "No payee", u.accountName].join(" · "), doubt: null, meant: u.meant, sign: [u.date, u.amountMinor, u.accountId, peer?.accountId ?? "", u.rowId].join("|") };
  });
}

/** Everything a rule could mean in this month, before what the user said about it. Throws when it cannot be told. */
function candidatesFor(o: Occurrence, sources: TaskSources, span: Span, tags: boolean): { inside: Candidate[]; outside: Candidate[] } | null {
  const rule = o.task.completion;
  if (rule.kind === "manual") return { inside: [], outside: [] };
  if (rule.scope.kind === "planning" && !tags) throw new Error("It goes by month tags, and these are switched off in the settings.");
  const need = <T,>(s: Source<T>): T | null => { if (s.error) throw s.error; return s.data ?? null; };
  let all: Candidate[];
  if (rule.kind === "card") {
    const cards = need(sources.cards), classes = need(sources.classes);
    if (!cards || !classes) return null;
    const entry = cards.entries.find((e) => e.card.accountId === rule.cardAccountId);
    if (!entry) throw new Error("This card is not in Credit Cards any more. Choose another one in the task.");
    const from = o.window?.from ?? span.start;
    all = cardPayments(entry, cards.workspace, classes, rule.funding);
    if (entry.snapshot!.from > from) throw new Error(`${entry.name} is only kept from ${formatDay(entry.snapshot!.from)} on.`);
  } else {
    const read = need(sources.entries), tagged = rule.scope.kind === "planning" ? need(sources.tagged) : { entries: [], accountOf: new Map() };
    if (!read || !tagged) return null;
    const gone = recordsIn(rule).find((r) => !read.known[r.field].has(r.id)) ?? (rule.other && !read.known.account.has(rule.other) ? { field: "account" } : undefined);
    if (gone) throw new Error(`A ${gone.field} in its rule does not exist any more. Change the task.`);
    all = matchingEntries(rule, [...new Map([...read.entries, ...tagged.entries].map((e) => [e.id, e])).values()], new Map([...read.accountOf, ...tagged.accountOf]));
  }
  all = all.filter((c) => c.date <= span.today && (rule.kind !== "card" || fits(rule.amount, c.amountMinor)));
  if (!o.window) return { inside: all.filter((c) => c.meant.month === o.month), outside: [] };
  const { from, to } = o.window, near = neighbours(o), inside: Candidate[] = [], outside: Candidate[] = [];
  for (const c of all) {
    if (c.date < from || c.date > to) { if (c.date >= addDays(from, 0 - NEAR) && c.date <= addDays(to, NEAR)) outside.push(c); continue; }
    const also = near.filter((n) => c.date >= n.window!.from && c.date <= n.window!.to);
    // A month tag settles which of two months it is for; the dates alone do not, and neither does the tag of a third month.
    if (also.length && tags && c.meant.tagged && c.meant.month === o.month) { inside.push(c); continue; }
    if (tags && c.meant.tagged && also.some((n) => n.month === c.meant.month)) continue;
    inside.push(also.length ? { ...c, doubt: c.doubt ?? `It could also be the one for ${monthName(also[0].month)}` } : c);
  }
  return { inside, outside };
}

const money = (minor: number) => formatAmount(Math.abs(minor), 2);
export const candidateLine = (c: Candidate) => `${formatDay(c.date)} · ${c.text} · ${money(c.amountMinor)}`;

export function evaluateTask(o: Occurrence, said: Said, sources: TaskSources, span: Span, tags: boolean): TaskResult {
  const { task, due, window } = o, rule = task.completion, choice = said.choices[task.id], base = { ...o, evidence: null, candidates: [] as Candidate[], reason: null, decided: false, also: [] as string[] };
  const dueText = due ? `Due ${formatDay(due)}` : "";
  if (choice?.kind === "skip") return { ...base, state: "skipped", detail: "Left out this month", reason: choice.reason, decided: true };
  if (rule.kind === "manual") {
    if (said.done.includes(task.id)) return { ...base, state: "done", detail: dueText };
    return { ...base, state: due && due > span.today ? "upcoming" : due && due < span.today ? "missing" : "due", detail: dueText };
  }
  if (choice?.kind === "manual") return { ...base, state: "manual", detail: "Marked as done, without an entry", reason: choice.reason, decided: true };
  let found: ReturnType<typeof candidatesFor>;
  try { found = candidatesFor(o, sources, span, tags); } catch (error) { return { ...base, state: "unavailable", detail: reasonOf(error) }; }
  if (!found) return { ...base, state: null, detail: dueText };
  const taken = new Set(said.claims.filter((c) => c.taskId === task.id).map((c) => c.id)), inside = found.inside.filter((c) => !taken.has(c.id)).sort((a, b) => a.date.localeCompare(b.date));
  const match = (evidence: Candidate, decided: boolean): TaskResult => {
    const what = `${evidence.cleared ? "Cleared" : "Recorded"}, ${money(evidence.amountMinor)} on ${formatDay(evidence.date)}`;
    return rule.evidence === "cleared" && !evidence.cleared
      ? { ...base, state: "review", detail: `${money(evidence.amountMinor)} on ${formatDay(evidence.date)} is not cleared yet`, evidence, candidates: inside, decided }
      : { ...base, state: "matched", detail: `${what}${evidence.cleared ? "" : ", not cleared"}`, evidence, candidates: inside, decided };
  };
  if (choice) {
    const chosen = [...inside, ...found.outside].find((c) => c.id === choice.id);
    if (chosen && chosen.sign === choice.sign) return match(chosen, true);
    return { ...base, state: "review", detail: chosen ? "The entry you chose was changed since" : "The entry you chose is gone, or does not fit any more", candidates: inside, decided: true };
  }
  const sure = inside.filter((c) => !c.doubt);
  if (sure.length === 1) return match(sure[0], false);
  if (inside.length) return { ...base, state: "review", detail: inside.length > 1 ? `${inside.length} entries could be it` : inside[0].doubt!, candidates: inside };
  const near = found.outside.filter((c) => !taken.has(c.id)).sort((a, b) => Math.abs(Date.parse(a.date) - Date.parse(due ?? span.end)) - Math.abs(Date.parse(b.date) - Date.parse(due ?? span.end)))[0], hint = near ? `One on ${formatDay(near.date)} is outside its dates` : "";
  // Without a due day it is due by the end of what it looks at.
  const last = window?.to ?? due ?? span.end, state: TaskState = due && span.today < due ? "upcoming" : span.today <= last ? "due" : "missing";
  return { ...base, state, detail: [dueText, state === "due" ? "nothing found yet" : "", hint].filter(Boolean).join(" · "), candidates: near ? [{ ...near, doubt: near.doubt ?? "Outside its dates" }] : [] };
}
export function evaluateTasks(tasks: readonly CloseTask[], said: Said, sources: TaskSources, span: Span, tags: boolean): TaskResult[] {
  const all = occurrencesIn(tasks, span.month).map((o) => evaluateTask(o, said, sources, span, tags));
  return all.map((t) => ({ ...t, also: t.evidence ? all.filter((x) => x !== t && x.evidence?.id === t.evidence!.id).map((x) => x.task.name) : [] }));
}

/** What has to be read for the tasks of a month: one range of dates for all of them. */
export function needsOf(tasks: readonly CloseTask[], span: Span): { entries: { from: string; to: string } | null; cards: boolean } {
  const all = occurrencesIn(tasks, span.month), windows = all.filter((o) => o.task.completion.kind === "transaction").map((o) => o.window ?? { from: span.start, to: span.end });
  // And a month around them, to say so when one is there and only its date is off.
  const from = windows.map((w) => addDays(w.from, 0 - NEAR)).sort()[0], to = windows.map((w) => addDays(w.to, NEAR)).sort().at(-1);
  return { entries: from && to ? { from, to: to < span.today ? to : span.today } : null, cards: all.some((o) => o.task.completion.kind === "card") };
}

// ─── Words ───────────────────────────────────────────────────────────────────

export const KIND_LABEL: Record<TaskCompletion["kind"], string> = { manual: "Ticked by you", transaction: "Match a transaction", card: "Credit card payment" };
export function scheduleWords({ schedule: { frequency, first, due } }: Pick<CloseTask, "schedule">): string {
  const often = frequency === "once" ? `Only ${monthName(first!)}` : { monthly: "Every month", quarterly: "Every 3 months", yearly: "Every year" }[frequency];
  return due ? `${often}, due on ${due.day === "last" ? "the last day" : `day ${due.day}`}${due.offset ? " of the month after" : ""}` : often;
}
