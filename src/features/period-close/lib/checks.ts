import { addDays } from "@/components/transactions/transactionPickerQuery";
import { closingAfter, cycleDates, hasClosingRule, hasNoStatement, trackingStart } from "@/features/credit-cards/lib/cycles";
import { formatAmount } from "@/features/assets-debt/lib/money";
import { computeTrackingMonth } from "@/features/budget-management/lib/semantics/trackingBudgetSemantics";
import { computeEnvelopeFunding } from "@/features/budget-management/lib/semantics/envelopeBudgetSemantics";
import { envelopeInputsFromState, trackingInputsFromState } from "@/features/budget-management/lib/semantics/fromLoadedState";
import { emptyFilter } from "@/features/transactions/lib/startingViews";
import { emptyFilterState } from "@/components/transactions/transactionPickerQuery";
import { isLiability, type AccountClass } from "@/lib/account-class";
import { scheduleDates } from "@/lib/cashflow-planning/scheduleDates";
import { cellOf } from "@/lib/financial-insights/budget";
import { MAX_DUE_DAYS } from "@/lib/credit-cards/schema";
import { formatDay } from "@/lib/financial-insights/period";
import type { BillDays } from "@/lib/period-close/days";
import { isReviewable, type CheckId, type CheckReview, type CheckStatus, type CloseProof, type CloseSettings, type Evidence, type ReviewableId, type Tone } from "@/lib/period-close/model";
import { fnv1aHex } from "@/lib/sync/hash";
import type { LedgerFilter } from "@/lib/transactions/ledger";
import { coverageOf, type CoverageState } from "./coverage";
import type { AccountsRead, BudgetRead, CardsRead, CloseAccount, LoanRead, Pair, QualityRead, ScheduleEntry, SchedulesRead, Span, UnreconciledRead } from "./reads";
import { uncategorizedFilter } from "./reads";

/** Where something is put right. Monthly Close itself changes nothing in Actual. */
export type Fix = { label: string } & ({ to: "filter"; filter: Partial<LedgerFilter> } | { to: "entries"; title: string; ids: string[] } | { to: "review"; keys: string[] } | { to: "page"; href: string } | { to: "settings" });
export type Finding = { key: string; text: string; detail?: string; amountMinor?: number; /** Nothing wrong was found: it could not be looked at. */ unknown?: true; /** Still to come, or past its day; without it, something to look at. */ state?: "awaiting" | "overdue"; fix?: Fix };
export type CheckResult = { status: CheckStatus; summary: string; findings: Finding[]; fixes: Fix[]; /** What it went by, also where all is well. */ evidence?: Evidence; /** It does not apply because nothing was set up for it. */ notSetUp?: true };

export const CHECK_LABEL: Record<CheckId, string> = { balances: "Account balances", unreconciled: "Unreconciled entries", quality: "Transaction quality", schedules: "Schedules", budget: "Budget review", cards: "Credit cards", loans: "Loans" };
export const STATUS_LABEL: Record<CheckStatus, string> = { passed: "Passed", review: "Needs review", unavailable: "Couldn't check", "not-applicable": "Not applicable", awaiting: "Awaiting", overdue: "Overdue", reviewed: "Reviewed" };

const money = (minor: number) => formatAmount(minor, 2);
export const count = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString("en-US")} ${n === 1 ? one : many}`;
const none = (summary: string, fixes: Fix[] = []): CheckResult => ({ status: "not-applicable", summary, findings: [], fixes });
const notSetUp = (summary: string, fix: Fix): CheckResult => ({ ...none(summary, [fix]), notSetUp: true });
/** The most pressing of what was found. Something that could not be looked at, or is still to come, is never a pass. */
const statusOf = (findings: readonly Finding[]): CheckStatus => (findings.some((f) => f.state === "overdue") ? "overdue" : findings.some((f) => !f.unknown && !f.state) ? "review" : findings.some((f) => f.unknown) ? "unavailable" : findings.length ? "awaiting" : "passed");
/** The words of an error; actual-http-api gives plain objects with a message. */
export const reasonOf = (error: unknown): string => { const message = (error as { message?: unknown } | null)?.message; return typeof message === "string" && message ? message.slice(0, 900) : "It could not be read."; };
export const couldNotCheck = (error: unknown): CheckResult => ({ status: "unavailable", summary: reasonOf(error), findings: [], fixes: [] });

// ─── Accounts ────────────────────────────────────────────────────────────────

/** Accounts a bank keeps and gives statements for. Others can be added by the user; an account without a type is never guessed from its name. */
export const isBankAccount = (accountClass: AccountClass | null) => accountClass === "bank" || accountClass === "savings";
export type BalanceRow = { account: CloseAccount; balanceMinor: number; proof: { source: "manual" | "reconciliation"; amountMinor: number; statement: string | null; derived?: boolean } | null; /** The part of the balance that is cleared now. */ clearedMinor: number; differenceMinor: number | null; owed: boolean };

/** Whether an account is checked: as the user chose, else an open bank account that holds money or was used in the month. */
export function isInScope(account: CloseAccount, read: Pick<AccountsRead, "balances" | "active">, settings: Pick<CloseSettings, "include" | "exclude">): boolean {
  if (settings.exclude.includes(account.id)) return false;
  return settings.include.includes(account.id) || (!account.closed && isBankAccount(account.accountClass) && ((read.balances.get(account.id) ?? 0) !== 0 || read.active.has(account.id)));
}
export function balanceRows(read: AccountsRead, settings: CloseSettings, proofs: readonly CloseProof[]): BalanceRow[] {
  return read.accounts.filter((a) => isInScope(a, read, settings)).map((account) => {
    const typed = proofs.find((p) => p.accountId === account.id), statement = read.statements.get(account.id), balanceMinor = read.balances.get(account.id) ?? 0;
    // What the user typed is the later word; it is compared with what Actual has now, not with what it had then.
    const proof = typed ? { source: "manual" as const, amountMinor: typed.amountMinor, statement: null } : statement ? { source: "reconciliation" as const, ...statement } : null;
    return { account, balanceMinor, clearedMinor: read.cleared.get(account.id) ?? 0, proof, differenceMinor: proof && proof.amountMinor - balanceMinor, owed: isLiability(account.accountClass) };
  });
}
export function checkBalances(rows: readonly BalanceRow[]): CheckResult {
  if (!rows.length) return notSetUp("No account is chosen. Set the type of your accounts, or choose them here.", { label: "Choose accounts", to: "settings" });
  const verified = rows.filter((r) => r.differenceMinor === 0).length;
  const findings = rows.filter((r) => r.differenceMinor !== 0).map((r): Finding => (r.differenceMinor === null
    ? { key: `open:${r.account.id}`, text: r.account.name, detail: "No bank balance yet" }
    : { key: `differs:${r.account.id}:${r.differenceMinor}`, text: r.account.name, detail: "The bank's balance less Actual's is", amountMinor: r.differenceMinor }));
  return { status: statusOf(findings), summary: `${verified} of ${count(rows.length, "account")} verified`, findings, fixes: [{ label: "Open Accounts", to: "page", href: "/accounts" }] };
}

// ─── Transactions ────────────────────────────────────────────────────────────

/** Entries of accounts: of the month, of the time before it, or everything up to its end. */
export const entriesIn = (accountIds: string[], part: "month" | "earlier" | "all", span: Pick<Span, "start" | "cutoff">, bank: LedgerFilter["bank"] = "any") => emptyFilter({ base: emptyFilterState({ date: { preset: "custom", ...(part === "month" ? { from: span.start } : {}), to: part === "earlier" ? addDays(span.start, -1) : span.cutoff }, accounts: { ids: accountIds, not: false } }), bank });
const NO_ENTRIES = { count: 0, inMinor: 0, outMinor: 0 };
export function checkUnreconciled(read: UnreconciledRead, accounts: readonly CloseAccount[], settings: Pick<CloseSettings, "reconcile">, span: Span): CheckResult {
  const chosen = accounts.filter((a) => settings.reconcile.includes(a.id));
  if (!chosen.length) return notSetUp("No account is set to be fully reconciled", { label: "Choose accounts", to: "settings" });
  const all = chosen.map((a) => ({ id: a.id, name: a.name.slice(0, 300), ...(read.get(a.id) ?? { month: NO_ENTRIES, earlier: NO_ENTRIES }) })), open = all.map((a) => ({ ...a, count: a.month.count + a.earlier.count, inMinor: a.month.inMinor + a.earlier.inMinor, outMinor: a.month.outMinor + a.earlier.outMinor })).filter((a) => a.count);
  const findings = open.map((o): Finding => ({ key: `${o.id}:${o.month.count}:${o.count}:${o.inMinor}:${o.outMinor}`, text: o.name, detail: `${count(o.count, "entry", "entries")}, ${money(o.inMinor)} in, ${money(0 - o.outMinor)} out, net`, amountMinor: o.inMinor + o.outMinor }));
  const total = open.reduce((n, o) => n + o.count, 0), earlier = open.reduce((n, o) => n + o.earlier.count, 0);
  return { status: statusOf(findings), summary: total ? [total - earlier ? `${count(total - earlier, "entry", "entries")} in the month` : "", earlier ? `${count(earlier, "entry", "entries")} from before it` : ""].filter(Boolean).join(" · ") : `${count(chosen.length, "account")} fully reconciled`, findings, fixes: total && open.length > 1 ? [{ label: "View all", to: "filter", filter: entriesIn(open.map((o) => o.id), "all", span, "unreconciled") }] : [], evidence: { unreconciled: all } };
}

export function checkQuality(read: QualityRead, span: Span): CheckResult {
  const findings: Finding[] = [], of = (pairs: Pair[], title: string): Fix => (read.inReview ? { label: "Review", to: "review", keys: pairs.map((p) => p.key) } : { label: "View transactions", to: "entries", title, ids: [...new Set(pairs.flatMap((p) => p.ids))] }), keys = (pairs: Pair[]) => pairs.map((p) => p.key).sort().join();
  if (read.uncategorized) findings.push({ key: `uncategorized:${read.uncategorized}:${read.sign ?? ""}`, text: count(read.uncategorized, "uncategorized entry", "uncategorized entries"), fix: { label: "View transactions", to: "filter", filter: uncategorizedFilter(span) } });
  if (read.duplicates.length) findings.push({ key: `duplicates:${keys(read.duplicates)}`, text: count(read.duplicates.length, "possible duplicate"), fix: of(read.duplicates, "Possible duplicates") });
  if (read.transfers.length) findings.push({ key: `transfers:${keys(read.transfers)}`, text: count(read.transfers.length, "possible unlinked transfer"), fix: of(read.transfers, "Possible unlinked transfers") });
  return { status: statusOf(findings), summary: findings.map((f) => f.text).join(" · ") || "Everything has a category, and nothing looks doubled or unlinked", findings, fixes: [], evidence: { quality: { uncategorized: read.uncategorized, duplicates: read.duplicates.length, transfers: read.transfers.length } } };
}

// ─── Schedules ───────────────────────────────────────────────────────────────

const daysBetween = (a: string, b: string) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);
/** Actual takes an entry up to 14 days early for an occurrence. */
const EARLY = 14;
/** The entry of each occurrence, or null. An entry stands for one: from halfway after the one before (at most 14 days) until the next one's turn. */
export function recordedBy<T extends { date: string }>(dates: readonly string[], entries: readonly T[]): (T | null)[] {
  const free = [...entries].sort((a, b) => a.date.localeCompare(b.date)), gaps = dates.slice(1).map((d, i) => daysBetween(dates[i], d)), early = Math.min(EARLY, ...gaps.map((g) => Math.floor(g / 2)));
  return dates.map((date, i) => {
    const from = addDays(date, 0 - early), until = i + 1 < dates.length ? addDays(dates[i + 1], -1 - early) : addDays(date, 31);
    const at = free.findIndex((e) => e.date >= from && e.date <= until);
    return at >= 0 ? free.splice(at, 1)[0] : null;
  });
}
export function checkSchedules(read: SchedulesRead, span: Span): CheckResult {
  if (!read.schedules.length) return none("There are no schedules");
  const findings: Finding[] = [], rows: NonNullable<Evidence["schedules"]> = [];
  let due = 0;
  for (const s of read.schedules) {
    const name = s.name?.trim() || (s.payeeId && read.payees.get(s.payeeId)) || "A schedule without a name", fix: Fix = { label: "Open Schedules", to: "page", href: "/schedules" };
    const amountMinor = typeof s.amount === "number" ? s.amount : undefined, range = typeof s.amount === "object" && s.amount ? s.amount : null, about = { name: name.slice(0, 300), expectedMinor: amountMinor ?? range?.num1 ?? null, upToMinor: range?.num2 ?? null }, start = typeof s.date === "string" ? s.date : s.date?.start;
    if (start && start > span.cutoff) continue;
    // From its beginning, as far as its rule says now: Actual keeps no list of what was due when.
    const all = start ? scheduleDates({ completed: false, nextDate: start, date: s.date }, addDays(span.cutoff, EARLY * 3)) : null;
    const known = all?.ok ? all.dates.filter((d) => !s.completed || !s.nextDate || d <= s.nextDate) : [];
    if (!all?.ok || !s.nextDate) { const note = all && !all.ok ? `Its dates are not known: ${all.problem}` : "Actual gives no date for it"; findings.push({ key: `unknown:${s.id}`, text: name, detail: note, unknown: true, fix }); rows.push({ key: s.id, ...about, due: null, entry: null, similar: null, state: "unknown", note: note.slice(0, 600) }); continue; }
    // With the ones around the month, so an entry of the month before or after is not taken for one of this month.
    const near = known.filter((d) => d >= addDays(span.start, -31)), dates = near.filter((d) => d >= span.start && d <= span.cutoff);
    due += dates.length;
    const entries = recordedBy(near, read.linked.filter((e) => e.schedule === s.id));
    for (const date of dates) {
      const row = { key: `${s.id}:${date}`, ...about, due: date }, entry = entries[near.indexOf(date)];
      if (entry) { rows.push({ ...row, entry: { id: entry.id, date: entry.date, amountMinor: entry.amount }, similar: null, state: "recorded", note: null }); continue; }
      const alike = read.loose.find((e: ScheduleEntry) => e.payee === s.payeeId && (!s.accountId || e.account === s.accountId) && Math.abs(daysBetween(date, e.date)) <= EARLY && (amountMinor === undefined || Math.sign(e.amount) === Math.sign(amountMinor)));
      const hint = alike ? ` One of the same payee on ${formatDay(alike.date)} may be it.` : "", look: Fix = alike ? { label: "View transaction", to: "entries", title: name, ids: [alike.id] } : fix;
      const moved = s.completed || s.nextDate > date, similar = alike ? { id: alike.id, date: alike.date } : null;
      rows.push({ ...row, entry: null, similar, state: moved ? "uncertain" : "missing", note: [moved ? `Skipped, or ${s.completed ? "completed without one" : "changed since"}.` : "", hint.trim()].filter(Boolean).join(" ") || null });
      // Actual has moved on from this date, which it does for one that was recorded and for one that was skipped.
      if (moved) findings.push({ key: `past:${s.id}:${date}:${alike?.id ?? ""}`, text: name, detail: `Due on ${formatDay(date)}, no entry linked: skipped, or ${s.completed ? "completed without one" : "changed since"}.${hint}`, amountMinor, unknown: true, fix: look });
      else findings.push({ key: `missed:${s.id}:${date}:${alike?.id ?? ""}`, text: name, detail: `Due on ${formatDay(date)}, not recorded${daysBetween(date, span.today) <= 3 ? " yet" : ""}.${hint}`, amountMinor, fix: look });
    }
  }
  const missed = findings.filter((f) => !f.unknown).length, unknown = findings.length - missed;
  return { status: statusOf(findings), summary: findings.length ? [missed ? `${count(missed, "payment")} not recorded` : "", unknown ? `${unknown} not certain` : ""].filter(Boolean).join(" · ") : due ? `${count(due, "due payment")} accounted for` : "Nothing was due", findings, fixes: [{ label: "Open Schedules", to: "page", href: "/schedules" }], evidence: { schedules: rows.sort((a, b) => (a.due ?? "").localeCompare(b.due ?? "") || a.name.localeCompare(b.name)) } };
}

// ─── Budget ──────────────────────────────────────────────────────────────────

/** The budget's own figures, added up as Budget Cockpit does, and every category that had something planned, spent or left. */
function budgetEvidence({ mode, state }: BudgetRead): NonNullable<Evidence["budget"]> {
  const rows = Object.values(state.categoriesById).flatMap((c) => { const cell = c.isIncome ? null : cellOf(mode, c); return cell ? [{ id: c.id, name: c.name.slice(0, 300), group: c.groupName.slice(0, 300), /* Actual leaves out what is in a hidden group as well. */ hidden: c.hidden || !!state.groupsById[c.groupId]?.hidden, plannedMinor: cell.planMinor, spentMinor: cell.spentMinor, balanceMinor: cell.balanceMinor, state: cell.state }] : []; });
  if (mode === "tracking") {
    const t = computeTrackingMonth(trackingInputsFromState(state));
    return { mode, amounts: [], rows, plan: [{ name: "income", plannedMinor: t.budgetedIncome, actualMinor: t.actualIncome, differenceMinor: t.incomeVariance }, { name: "spending", plannedMinor: t.budgetedExpenseAllocation, actualMinor: 0 - t.signedExpenseActivity, differenceMinor: t.expenseVariance }, { name: "net", plannedMinor: t.projectedSavings, actualMinor: t.actualSavings, differenceMinor: t.actualSavings - t.projectedSavings }] };
  }
  const e = computeEnvelopeFunding(envelopeInputsFromState(state));
  return { mode, plan: [], rows, amounts: [{ name: "income", minor: e.incomeReceived }, { name: "assigned", minor: Math.abs(e.budgetedAllocation) }, { name: "spent", minor: 0 - e.signedSpent }, { name: "available", minor: e.balance }, { name: "to-budget", minor: e.toBudget }] };
}
export function checkBudget({ mode, state }: BudgetRead, span: Span): CheckResult {
  const over = Object.values(state.categoriesById).flatMap((c) => {
    const cell = c.isIncome ? null : cellOf(mode, c);
    if (!cell) return [];
    if (mode === "envelope") return cell.state === "uncovered" ? [{ c, amount: 0 - cell.balanceMinor, detail: "Not covered" }] : [];
    return cell.state === "over" || cell.state === "unplanned" ? [{ c, amount: cell.spentMinor - cell.planMinor, detail: cell.state === "unplanned" ? "Spent without a plan" : "Over its plan" }] : [];
  }).sort((a, b) => b.amount - a.amount);
  const findings = over.map(({ c, amount, detail }): Finding => ({ key: `${c.id}:${amount}`, text: c.name, detail, amountMinor: amount }));
  const total = over.reduce((s, o) => s + o.amount, 0), kind = mode === "envelope" ? "Envelope" : "Tracking";
  return { status: statusOf(findings), summary: over.length ? `${count(over.length, "category", "categories")} ${mode === "envelope" ? "overspent" : "over plan"} · ${money(total)} ${mode === "envelope" ? "not covered" : "in total"} (${kind} budget)` : `No unresolved overspending (${kind} budget)`, findings, fixes: [{ label: "Open Budget Cockpit", to: "page", href: `/budget-management?month=${span.month}` }], evidence: { budget: budgetEvidence({ mode, state }) } };
}
/** What was planned to be spent (Tracking) or assigned to categories (Envelope). */
export const plannedIn = ({ mode, state }: BudgetRead) => (mode === "tracking" ? trackingInputsFromState(state).budgetedExpenseAllocation : Math.abs(computeEnvelopeFunding(envelopeInputsFromState(state)).budgetedAllocation));

// ─── Credit cards and loans ──────────────────────────────────────────────────

/** One card in the check: the statements that account for the month, and the bills that belong to it. The one says nothing about the other. */
export type CardResult = NonNullable<Evidence["cards"]>[number];
type CardLine = CardResult["statements"][number];
type BillLine = CardResult["bills"][number];
/** The page of a card, at one of its statements when there is one. */
export const cardFix = (cardId: string, statement: string | null = null): Fix => ({ label: statement ? "View statement" : "Open card", to: "page", href: `/credit-cards?card=${encodeURIComponent(cardId)}&tab=statements${statement ? `&statement=${encodeURIComponent(statement)}` : ""}` });
const PRESSING: readonly Tone[] = ["late", "bad", "look", "quiet", "good"];
/** The most pressing thing about a card. */
export const toneOf = (card: CardResult): Tone => PRESSING.find((t) => [...card.statements, ...card.bills].some((l) => l.tone === t)) ?? "quiet";
const COVERED: Record<CoverageState, Tone> = { matches: "good", review: "look", needed: "look", awaiting: "quiet", unknown: "bad", none: "good" };

/** Cycles that closed and were not entered, whose bill would fall due in these days, as far as the card's billing days tell. */
function unentered({ card, view, today }: CardsRead["entries"][number], days: BillDays): string[] {
  const saved = view.statements.filter((s) => !s.estimate), begun = trackingStart(card, saved), found: string[] = [];
  if (!card.dueRule || !hasClosingRule(card) || !begun) return found;
  for (let close = closingAfter(card, addDays(days.from, -1 - MAX_DUE_DAYS)); close < today && close <= days.through; close = closingAfter(card, close)) {
    const { dueDate } = cycleDates(card, close);
    if (close >= begun && dueDate >= days.from && dueDate <= days.through && !hasNoStatement(card, close) && !saved.some((s) => Math.abs(daysBetween(s.closingDate, close)) < 15)) found.push(close);
  }
  return found;
}
export function checkCards({ workspace, entries, unsupported }: CardsRead, span: Span, days: BillDays): CheckResult {
  const findings: Finding[] = [], cards: CardResult[] = [];
  let looked = 0, waiting = 0, needed = 0, toPay = 0, overdue = 0, unsure = 0;
  for (const entry of entries) {
    const { card, name, view, snapshot } = entry, saved = view.statements.filter((s) => !s.estimate && s.closingDate <= span.cutoff);
    const link = (statement?: string | null) => cardFix(card.id, statement);
    const { days: followed, lines, since, stopped } = coverageOf(entry, span), statements: CardLine[] = [], bills: BillLine[] = [], issued = view.rows.filter((r) => !r.statement.estimate).sort((a, b) => a.statement.dueDate.localeCompare(b.statement.dueDate));
    if (followed || saved.length) {
      if (!snapshot) findings.push({ key: `unread:${card.id}`, text: name, detail: "The transactions of this card could not be read", unknown: true, fix: link() });
      for (const l of lines) {
        // What an earlier review said is not a look at the month now.
        const state = snapshot || !l.statementId ? l.state : "unknown", when = `${formatDay(l.from)} to ${formatDay(l.to)}`, text = state === "awaiting" && l.text === "Awaiting statement" ? `${l.text}, expected on ${formatDay(l.to)}` : snapshot || !l.statementId ? l.text : "It could not be compared with Actual";
        statements.push({ key: `${l.from}:${l.to}`, text: when, detail: text, tone: COVERED[state], statement: l.statementId });
        if (state === "awaiting") waiting += 1; else if (state === "needed") needed += 1;
        if (state !== "matches" && state !== "none" && (snapshot || !l.statementId)) findings.push({ key: `${state}:${card.id}:${l.statementId ?? l.from}:${l.to}:${l.statementId ? l.text : ""}`, text: name, detail: `${when}: ${text}`, ...(state === "unknown" ? { unknown: true as const } : state === "awaiting" ? { state } : {}), fix: link(l.statementId) });
      }
    }
    for (const { statement: s, payment, status, startingPoint } of issued) {
      const carried = s.dueDate < days.from;
      if (startingPoint || s.dueDate > days.through) continue;
      // An older one shows only while it is open, and not where a later bill of this month has taken its debt over.
      if (carried && ((snapshot && status.paid) || issued.some((r) => r.statement.closingDate > s.closingDate && r.statement.dueDate <= days.through))) continue;
      const fix = link(s.id), when = `Bill due on ${formatDay(s.dueDate)}`, late = status.overdue || status.key === "not-paid", left = payment?.leftToPayMinor ?? null, known = !!snapshot && status.key !== "unknown", open = known && !status.paid && status.key !== "minimum-paid";
      bills.push({ key: s.id, dueDate: s.dueDate, dueMinor: known ? payment?.amountDueMinor ?? null : null, paidMinor: known ? payment?.paidMinor ?? null : null, leftMinor: known ? left : null, label: status.label, detail: known ? status.line : "Its payments could not be read completely", tone: !known ? "bad" : late ? "late" : status.key === "minimum-paid" ? "look" : status.paid ? "good" : "quiet", carried, statement: s.id });
      // Where nothing of the card could be read, that is said once.
      if (!known) { if (snapshot || !(followed || saved.length)) findings.push({ key: `bill-unknown:${s.id}`, text: name, detail: `${when}: its payments could not be read completely`, unknown: true, fix }); }
      // The days that are left change by themselves, and say nothing new.
      else if (open) { findings.push({ key: `bill:${s.id}:${left}:${status.key === "pending" ? "pending" : ""}`, text: name, detail: `${when}, ${late ? "not paid" : status.key === "pending" ? "paid and not cleared yet" : "to be paid"}: left to pay`, amountMinor: left ?? undefined, state: late ? "overdue" : "awaiting", fix }); if (late) overdue += 1; else toPay += 1; }
    }
    // A cycle without a statement can have a bill in these days. It is not "nothing due", and its amount is not known.
    for (const close of followed ? unentered(entry, days) : []) {
      const { periodStart, dueDate } = cycleDates(card, close);
      bills.push({ key: `unknown:${close}`, dueDate, dueMinor: null, paidMinor: null, leftMinor: null, label: "Payment status unknown", detail: `The statement of ${formatDay(periodStart)} to ${formatDay(close)} is not entered`, tone: "look", carried: false, statement: null });
      // The others are asked for as statements of the month already.
      if (close < span.start) { unsure += 1; findings.push({ key: `bill-unentered:${card.id}:${close}`, text: name, detail: `Bill due about ${formatDay(dueDate)}: payment status unknown, as its statement is not entered`, fix: link() }); }
    }
    bills.sort((a, b) => a.dueDate.localeCompare(b.dueDate));
    // A statement from before the card is followed says nothing about the month.
    if (followed || bills.length) looked += 1;
    cards.push({ id: card.id, name: name.slice(0, 300), note: !followed ? "No statement is saved for this month or before it" : since ? `Followed from ${formatDay(since)} on. The days before that are not known.` : stopped ? `The last statement before this month closed on ${formatDay(stopped)}.` : null, statements, bills });
  }
  if (unsupported) findings.push({ key: "unsupported", text: "Credit Cards", detail: `${count(unsupported, "saved record")} cannot be read by this version`, unknown: true, fix: { label: "Open Credit Cards", to: "page", href: "/credit-cards" } });
  if (!workspace.cards.length && !unsupported) return notSetUp("No credit card is set up", { label: "Open Credit Cards", to: "page", href: "/credit-cards" });
  if (!looked && !findings.length && !cards.some((c) => c.statements.length)) return none("No statement is saved up to this month");
  const found = findings.filter((f) => !f.unknown).length, other = found - waiting - needed - toPay - overdue - unsure, unread = findings.length - found;
  const summary = [overdue ? `${count(overdue, "bill")} overdue` : "", needed ? `${count(needed, "statement")} needed` : "", toPay ? `${count(toPay, "bill")} to be paid` : "", waiting ? `Awaiting ${count(waiting, "statement")}` : "", unsure ? `${count(unsure, "bill")} with unknown payment status` : "", other ? `${count(other, "item")} to look at` : "", unread ? `${count(unread, "item")} could not be checked` : ""].filter(Boolean).join(" · ");
  return { status: statusOf(findings), summary: summary || "Statements account for the month and match, and no bill is overdue", findings, fixes: [{ label: "Open Credit Cards", to: "page", href: "/credit-cards" }], evidence: { cards: cards.sort((a, b) => PRESSING.indexOf(toneOf(a)) - PRESSING.indexOf(toneOf(b))) } };
}

/** The repayments due in the same days as the card bills, and older ones that are still open. */
export function checkLoans(loans: readonly LoanRead[], days: BillDays): CheckResult {
  if (!loans.length) return notSetUp("No loan is tracked in Actual", { label: "Open Loans", to: "page", href: "/loans" });
  const findings: Finding[] = [], rows: NonNullable<Evidence["loans"]> = [];
  for (const loan of loans) {
    const fix: Fix = { label: "Open loan", to: "page", href: `/loans/${encodeURIComponent(loan.id)}` };
    const of = { loan: loan.id, name: loan.name.slice(0, 300) };
    if ("problem" in loan) { findings.push({ key: `unknown:${loan.id}`, text: loan.name, detail: loan.problem, unknown: true, fix }); rows.push({ key: loan.id, ...of, no: null, due: null, expectedMinor: null, payment: null, leftMinor: null, state: "unknown", earlier: false, note: loan.problem.slice(0, 1_000) }); continue; }
    for (const i of loan.installments) {
      const payment = i.payment ?? i.settledBy ?? null, note = i.note?.replace(/\d{4}-\d{2}-\d{2}/g, formatDay) ?? null;
      const open = i.status === "missing" || i.status === "upcoming", short = i.status === "check" && i.checkKind === "short", earlier = i.dueDate < days.from;
      // Of the months before only what is still open, not years of repayments that were made.
      if (!earlier || open || short) rows.push({ key: `${loan.id}:${i.no}`, ...of, no: i.no, due: i.dueDate, expectedMinor: i.scheduledMinor, payment: payment && { id: payment.id, date: payment.date, amountMinor: payment.amountMinor }, leftMinor: open ? i.scheduledMinor : i.status === "check" ? null : 0, state: open ? (i.status as "missing" | "upcoming") : short ? "short" : i.status === "check" ? "check" : "paid", earlier, note: note?.slice(0, 1_000) ?? null });
      const what = `Installment ${i.no}, due on ${formatDay(i.dueDate)}`;
      if (i.status === "missing" || i.status === "upcoming") findings.push({ key: `missing:${loan.id}:${i.no}`, text: loan.name, detail: `${what}: ${i.status === "missing" ? "missed" : "not paid yet"}`, amountMinor: i.scheduledMinor, state: i.status === "missing" ? "overdue" : "awaiting", fix });
      // A payment that is there and needs a decision belongs to its own month; one that is short stays open until it is made up.
      else if (i.status === "check" && (i.checkKind === "short" || i.dueDate >= days.from)) findings.push({ key: `check:${loan.id}:${i.no}:${i.note}`, text: loan.name, detail: `${what}: ${note ?? "needs a decision"}`, fix });
    }
  }
  const missed = findings.filter((f) => f.state === "overdue").length, toPay = findings.filter((f) => f.state === "awaiting").length, other = findings.filter((f) => !f.state && !f.unknown).length, said = [missed ? `${count(missed, "installment")} missed` : "", toPay ? `${count(toPay, "installment")} to be paid` : "", other ? `${count(other, "installment")} to look at` : ""].filter(Boolean).join(" · "), fixes: Fix[] = [{ label: "Open Loans", to: "page", href: "/loans" }];
  if (!rows.length) return none("No repayment was due in these days", fixes);
  return { status: statusOf(findings), summary: said || (findings.length ? `${count(findings.length, "loan")} could not be checked` : `${count(rows.length, "repayment")} due, all recorded`), findings, fixes, evidence: { loans: rows.sort((a, b) => (a.due ?? "").localeCompare(b.due ?? "") || a.name.localeCompare(b.name)) } };
}

/** What could not be read at all, which the lines a check went by say nothing about. */
export const unreadIn = (findings: readonly Finding[]) => findings.filter((f) => f.key === "unsupported" || f.key.startsWith("unread:"));
/** How a check stands in two or three words, for the list. */
export function factOf(id: CheckId, { status, findings, evidence, notSetUp }: CheckResult): string {
  if (notSetUp) return "Not set up";
  const n = findings.filter((f) => (status === "overdue" || status === "awaiting" ? f.state === status : !f.unknown && !f.state)).length;
  if (status === "overdue" || status === "awaiting") return `${n} ${status}`;
  if (status !== "review") return STATUS_LABEL[status];
  if (id === "balances") return `${n} left`;
  if (id === "unreconciled") return `${(evidence?.unreconciled ?? []).reduce((t, a) => t + a.month.count + a.earlier.count, 0)} open`;
  if (id === "budget") return `${n} ${evidence?.budget?.mode === "envelope" ? "not covered" : "over"}`;
  return `${id === "quality" && evidence?.quality ? evidence.quality.uncategorized + evidence.quality.duplicates + evidence.quality.transfers : n} to review`;
}

/** What a check says, in short: kept with "Mark as reviewed", so that anything new in it is asked about again. */
export const reviewSign = (result: CheckResult) => { const said = JSON.stringify([result.summary, result.findings.map((f) => JSON.stringify([f.key, f.text, f.detail, f.amountMinor])).sort()]); return `${fnv1aHex(said)}${fnv1aHex(`${said.length}:${said}`)}-${said.length}`; };
/** Whether there is something here the user can be content with. A read that failed shows nothing to look at. */
export const canReview = (id: CheckId, result: CheckResult): id is ReviewableId => isReviewable(id) && result.findings.length > 0 && result.status !== "passed";
/** The result with what the user said about it. It only holds while the check says the same. */
export const withReview = (id: CheckId, result: CheckResult, reviews: Partial<Record<ReviewableId, CheckReview>>): CheckResult => (canReview(id, result) && reviews[id]?.sign === reviewSign(result) ? { ...result, status: "reviewed" } : result);

/** What a result says, without when it was made: when this changes, the user has not seen it yet. */
export const fingerprintOf = (results: Partial<Record<CheckId, CheckResult>>) => JSON.stringify(Object.entries(results).sort(([a], [b]) => a.localeCompare(b)).map(([id, r]) => [id, r?.status, r?.status === "passed" || r?.status === "not-applicable" ? "" : [r?.summary, r?.findings.map((f) => JSON.stringify([f.key, f.text, f.detail, f.amountMinor])).sort()]]));
