import { addDays } from "@/components/transactions/transactionPickerQuery";
import { formatAmount } from "@/features/assets-debt/lib/money";
import { computeEnvelopeFunding } from "@/features/budget-management/lib/semantics/envelopeBudgetSemantics";
import { envelopeInputsFromState, trackingInputsFromState } from "@/features/budget-management/lib/semantics/fromLoadedState";
import { emptyFilter } from "@/features/transactions/lib/startingViews";
import { emptyFilterState } from "@/components/transactions/transactionPickerQuery";
import { isLiability, type AccountClass } from "@/lib/account-class";
import { scheduleDates } from "@/lib/cashflow-planning/scheduleDates";
import { cellOf } from "@/lib/financial-insights/budget";
import { formatDay } from "@/lib/financial-insights/period";
import type { BillDays } from "@/lib/period-close/days";
import { isReviewable, type CheckId, type CheckReview, type CheckStatus, type CloseProof, type CloseSettings, type ReviewableId } from "@/lib/period-close/model";
import { fnv1aHex } from "@/lib/sync/hash";
import type { LedgerFilter } from "@/lib/transactions/ledger";
import { coverageOf, type CoverageState } from "./coverage";
import type { AccountsRead, BudgetRead, CardsRead, CloseAccount, LoanRead, Pair, QualityRead, ScheduleEntry, SchedulesRead, Span, UnreconciledRead } from "./reads";
import { uncategorizedFilter } from "./reads";

/** Where something is put right. Period Close itself changes nothing in Actual. */
export type Fix = { label: string } & ({ to: "filter"; filter: Partial<LedgerFilter> } | { to: "entries"; title: string; ids: string[] } | { to: "review"; keys: string[] } | { to: "page"; href: string } | { to: "settings" });
export type Finding = { key: string; text: string; detail?: string; amountMinor?: number; /** Nothing wrong was found: it could not be looked at. */ unknown?: true; /** Still to come, or past its day; without it, something to look at. */ state?: "awaiting" | "overdue"; fix?: Fix };
export type CheckResult = { status: CheckStatus; summary: string; findings: Finding[]; fixes: Fix[]; /** Credit cards only. */ cards?: CardResult[]; /** It does not apply because nothing was set up for it. */ notSetUp?: true };

export const CHECK_LABEL: Record<CheckId, string> = { balances: "Account balances", unreconciled: "Unreconciled entries", quality: "Transaction quality", schedules: "Schedules", budget: "Budget", cards: "Credit cards", loans: "Loans" };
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
export type BalanceRow = { account: CloseAccount; balanceMinor: number; proof: { source: "manual" | "reconciliation"; amountMinor: number; statement: string | null } | null; differenceMinor: number | null; owed: boolean };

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
    return { account, balanceMinor, proof, differenceMinor: proof && proof.amountMinor - balanceMinor, owed: isLiability(account.accountClass) };
  });
}
export function checkBalances(rows: readonly BalanceRow[], span: Span): CheckResult {
  if (!rows.length) return notSetUp("No account is chosen. Set the type of your accounts, or choose them here.", { label: "Choose accounts", to: "settings" });
  const verified = rows.filter((r) => r.differenceMinor === 0).length;
  const findings = rows.filter((r) => r.differenceMinor !== 0).map((r): Finding => (r.differenceMinor === null
    ? { key: `open:${r.account.id}`, text: r.account.name, detail: "No bank balance yet" }
    : { key: `differs:${r.account.id}:${r.differenceMinor}`, text: r.account.name, detail: "The bank's balance less Actual's is", amountMinor: r.differenceMinor, fix: { label: "View transactions", to: "filter", filter: emptyFilter({ base: emptyFilterState({ date: { preset: "custom", from: span.start, to: span.cutoff }, accounts: { ids: [r.account.id], not: false } }) }) } }));
  return { status: statusOf(findings), summary: `${verified} of ${count(rows.length, "account")} verified`, findings, fixes: [] };
}

// ─── Transactions ────────────────────────────────────────────────────────────

const unreconciledFilter = (ids: string[], span: Span) => emptyFilter({ base: emptyFilterState({ date: { preset: "custom", to: span.cutoff }, accounts: { ids, not: false } }), bank: "unreconciled" });
export function checkUnreconciled(read: UnreconciledRead, accounts: readonly CloseAccount[], settings: Pick<CloseSettings, "reconcile">, span: Span): CheckResult {
  const chosen = accounts.filter((a) => settings.reconcile.includes(a.id));
  if (!chosen.length) return notSetUp("No account is set to be fully reconciled", { label: "Choose accounts", to: "settings" });
  const open = chosen.flatMap((account) => { const found = read.get(account.id); return found?.count ? [{ account, ...found }] : []; });
  const findings = open.map((o): Finding => ({ key: `${o.account.id}:${o.count}:${o.inMinor}:${o.outMinor}`, text: o.account.name, detail: `${count(o.count, "entry", "entries")}, ${money(o.inMinor)} in, ${money(0 - o.outMinor)} out, net`, amountMinor: o.inMinor + o.outMinor, fix: { label: "View transactions", to: "filter", filter: unreconciledFilter([o.account.id], span) } }));
  const total = open.reduce((n, o) => n + o.count, 0);
  return { status: statusOf(findings), summary: total ? `${count(total, "entry", "entries")} through ${formatDay(span.cutoff)}, earlier months included` : `${count(chosen.length, "account")} fully reconciled`, findings, fixes: total && open.length > 1 ? [{ label: "View all", to: "filter", filter: unreconciledFilter(open.map((o) => o.account.id), span) }] : [] };
}

export function checkQuality(read: QualityRead, span: Span): CheckResult {
  const findings: Finding[] = [], of = (pairs: Pair[], title: string): Fix => (read.inReview ? { label: "Review", to: "review", keys: pairs.map((p) => p.key) } : { label: "View transactions", to: "entries", title, ids: [...new Set(pairs.flatMap((p) => p.ids))] }), keys = (pairs: Pair[]) => pairs.map((p) => p.key).sort().join();
  if (read.uncategorized) findings.push({ key: `uncategorized:${read.uncategorized}:${read.sign ?? ""}`, text: count(read.uncategorized, "uncategorized entry", "uncategorized entries"), fix: { label: "View transactions", to: "filter", filter: uncategorizedFilter(span) } });
  if (read.duplicates.length) findings.push({ key: `duplicates:${keys(read.duplicates)}`, text: count(read.duplicates.length, "possible duplicate"), fix: of(read.duplicates, "Possible duplicates") });
  if (read.transfers.length) findings.push({ key: `transfers:${keys(read.transfers)}`, text: count(read.transfers.length, "possible unlinked transfer"), fix: of(read.transfers, "Possible unlinked transfers") });
  return { status: statusOf(findings), summary: findings.map((f) => f.text).join(" · ") || "Everything has a category, and nothing looks doubled or unlinked", findings, fixes: [] };
}

// ─── Schedules ───────────────────────────────────────────────────────────────

const daysBetween = (a: string, b: string) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);
/** Actual takes an entry up to 14 days early for an occurrence. */
const EARLY = 14;
/** Which occurrences have an entry. An entry stands for one: from halfway after the one before (at most 14 days) until the next one's turn. */
export function unrecorded(dates: readonly string[], entries: readonly string[]): string[] {
  const free = [...entries].sort(), gaps = dates.slice(1).map((d, i) => daysBetween(dates[i], d)), early = Math.min(EARLY, ...gaps.map((g) => Math.floor(g / 2)));
  return dates.filter((date, i) => {
    const from = addDays(date, 0 - early), until = i + 1 < dates.length ? addDays(dates[i + 1], -1 - early) : addDays(date, 31);
    const at = free.findIndex((d) => d >= from && d <= until);
    if (at >= 0) free.splice(at, 1);
    return at < 0;
  });
}
export function checkSchedules(read: SchedulesRead, span: Span): CheckResult {
  if (!read.schedules.length) return none("There are no schedules");
  const findings: Finding[] = [];
  let due = 0;
  for (const s of read.schedules) {
    const name = s.name?.trim() || (s.payeeId && read.payees.get(s.payeeId)) || "A schedule without a name", fix: Fix = { label: "Open Schedules", to: "page", href: "/schedules" };
    const amountMinor = typeof s.amount === "number" ? s.amount : undefined, start = typeof s.date === "string" ? s.date : s.date?.start;
    if (start && start > span.cutoff) continue;
    // From its beginning, as far as its rule says now: Actual keeps no list of what was due when.
    const all = start ? scheduleDates({ completed: false, nextDate: start, date: s.date }, addDays(span.cutoff, EARLY * 3)) : null;
    const known = all?.ok ? all.dates.filter((d) => !s.completed || !s.nextDate || d <= s.nextDate) : [];
    if (!all?.ok || !s.nextDate) { findings.push({ key: `unknown:${s.id}`, text: name, detail: all && !all.ok ? `Its dates are not known: ${all.problem}` : "Actual gives no date for it", unknown: true, fix }); continue; }
    // With the ones around the month, so an entry of the month before or after is not taken for one of this month.
    const near = known.filter((d) => d >= addDays(span.start, -31)), dates = near.filter((d) => d >= span.start && d <= span.cutoff);
    due += dates.length;
    const linked = read.linked.filter((e) => e.schedule === s.id).map((e) => e.date), open = unrecorded(near, linked);
    for (const date of dates.filter((d) => open.includes(d))) {
      const alike = read.loose.find((e: ScheduleEntry) => e.payee === s.payeeId && (!s.accountId || e.account === s.accountId) && Math.abs(daysBetween(date, e.date)) <= EARLY && (amountMinor === undefined || Math.sign(e.amount) === Math.sign(amountMinor)));
      const hint = alike ? ` One of the same payee on ${formatDay(alike.date)} may be it.` : "", look: Fix = alike ? { label: "View transaction", to: "entries", title: name, ids: [alike.id] } : fix;
      // Actual has moved on from this date, which it does for one that was recorded and for one that was skipped.
      if (s.completed || s.nextDate > date) findings.push({ key: `past:${s.id}:${date}:${alike?.id ?? ""}`, text: name, detail: `Due on ${formatDay(date)}, no entry linked: skipped, or ${s.completed ? "completed without one" : "changed since"}.${hint}`, amountMinor, unknown: true, fix: look });
      else findings.push({ key: `missed:${s.id}:${date}:${alike?.id ?? ""}`, text: name, detail: `Due on ${formatDay(date)}, not recorded${daysBetween(date, span.today) <= 3 ? " yet" : ""}.${hint}`, amountMinor, fix: look });
    }
  }
  const missed = findings.filter((f) => !f.unknown).length, unknown = findings.length - missed;
  return { status: statusOf(findings), summary: findings.length ? [missed ? `${count(missed, "payment")} not recorded` : "", unknown ? `${unknown} not certain` : ""].filter(Boolean).join(" · ") : due ? `${count(due, "due payment")} accounted for` : "Nothing was due", findings, fixes: findings.length ? [{ label: "Open Schedules", to: "page", href: "/schedules" }] : [] };
}

// ─── Budget ──────────────────────────────────────────────────────────────────

export function checkBudget({ mode, state }: BudgetRead, span: Span): CheckResult {
  const over = Object.values(state.categoriesById).flatMap((c) => {
    const cell = c.isIncome ? null : cellOf(mode, c);
    if (!cell) return [];
    if (mode === "envelope") return cell.state === "uncovered" ? [{ c, amount: 0 - cell.balanceMinor, detail: "Not covered" }] : [];
    return cell.state === "over" || cell.state === "unplanned" ? [{ c, amount: cell.spentMinor - cell.planMinor, detail: cell.state === "unplanned" ? "Spent without a plan" : "Over its plan" }] : [];
  }).sort((a, b) => b.amount - a.amount);
  const findings = over.map(({ c, amount, detail }): Finding => ({ key: `${c.id}:${amount}`, text: c.name, detail, amountMinor: amount }));
  const total = over.reduce((s, o) => s + o.amount, 0), kind = mode === "envelope" ? "Envelope" : "Tracking";
  return { status: statusOf(findings), summary: over.length ? `${count(over.length, "category", "categories")} ${mode === "envelope" ? "overspent" : "over plan"} · ${money(total)} ${mode === "envelope" ? "not covered" : "in total"} (${kind} budget)` : `No unresolved overspending (${kind} budget)`, findings, fixes: [{ label: "Open Budget Cockpit", to: "page", href: `/budget-management?month=${span.month}` }] };
}
/** What was planned to be spent (Tracking) or assigned to categories (Envelope). */
export const plannedIn = ({ mode, state }: BudgetRead) => (mode === "tracking" ? trackingInputsFromState(state).budgetedExpenseAllocation : Math.abs(computeEnvelopeFunding(envelopeInputsFromState(state)).budgetedAllocation));

// ─── Credit cards and loans ──────────────────────────────────────────────────

export type CardLine = { key: string; text: string; detail: string; tone: "good" | "look" | "bad" | "quiet"; fix?: Fix };
/** A bill with the figures and the words of the Credit Cards page; null where that page has none. */
export type BillLine = { key: string; dueDate: string; dueMinor: number | null; paidMinor: number | null; leftMinor: number | null; label: string; detail: string; tone: CardLine["tone"] | "late"; /** Due in an earlier month, and still not paid. */ carried: boolean; fix: Fix };
/** One card in the check: the statements that account for the month, and the bills that belong to it. The one says nothing about the other. */
export type CardResult = { id: string; name: string; note: string | null; statements: CardLine[]; bills: BillLine[] };
const COVERED: Record<CoverageState, CardLine["tone"]> = { matches: "good", review: "look", needed: "look", awaiting: "quiet", unknown: "bad" };

export function checkCards({ workspace, entries, unsupported }: CardsRead, span: Span, days: BillDays): CheckResult {
  const findings: Finding[] = [], cards: CardResult[] = [];
  let looked = 0, waiting = 0, needed = 0, toPay = 0, overdue = 0;
  for (const entry of entries) {
    const { card, name, view, snapshot } = entry, saved = view.statements.filter((s) => !s.estimate && s.closingDate <= span.cutoff);
    const link = (statement?: string | null): Fix => ({ label: statement ? "View statement" : "Open card", to: "page", href: `/credit-cards?card=${encodeURIComponent(card.id)}&tab=statements${statement ? `&statement=${encodeURIComponent(statement)}` : ""}` });
    const { days: followed, lines, since, stopped } = coverageOf(entry, span), statements: CardLine[] = [], bills: BillLine[] = [], issued = view.rows.filter((r) => !r.statement.estimate).sort((a, b) => a.statement.dueDate.localeCompare(b.statement.dueDate));
    if (followed || saved.length) {
      if (!snapshot) findings.push({ key: `unread:${card.id}`, text: name, detail: "The transactions of this card could not be read", unknown: true, fix: link() });
      for (const l of lines) {
        // What an earlier review said is not a look at the month now.
        const state = snapshot || !l.statementId ? l.state : "unknown", when = `${formatDay(l.from)} to ${formatDay(l.to)}`, text = state === "awaiting" && l.text === "Awaiting statement" ? `${l.text}, expected on ${formatDay(l.to)}` : snapshot || !l.statementId ? l.text : "It could not be compared with Actual";
        statements.push({ key: `${l.from}:${l.to}`, text: when, detail: text, tone: COVERED[state], fix: link(l.statementId) });
        if (state === "awaiting") waiting += 1; else if (state === "needed") needed += 1;
        if (state !== "matches" && (snapshot || !l.statementId)) findings.push({ key: `${state}:${card.id}:${l.statementId ?? l.from}:${l.to}:${l.statementId ? l.text : ""}`, text: name, detail: `${when}: ${text}`, ...(state === "unknown" ? { unknown: true as const } : state === "awaiting" ? { state } : {}), fix: link(l.statementId) });
      }
    }
    for (const { statement: s, payment, status, startingPoint } of issued) {
      const carried = s.dueDate < days.from;
      if (startingPoint || s.dueDate > days.through) continue;
      // An older one shows only while it is open, and not where a later bill of this month has taken its debt over.
      if (carried && ((snapshot && status.paid) || issued.some((r) => r.statement.closingDate > s.closingDate && r.statement.dueDate <= days.through))) continue;
      const fix = link(s.id), when = `Bill due on ${formatDay(s.dueDate)}`, late = status.overdue || status.key === "not-paid", left = payment?.leftToPayMinor ?? null, known = !!snapshot && status.key !== "unknown", open = known && !status.paid && status.key !== "minimum-paid";
      bills.push({ key: s.id, dueDate: s.dueDate, dueMinor: known ? payment?.amountDueMinor ?? null : null, paidMinor: known ? payment?.paidMinor ?? null : null, leftMinor: known ? left : null, label: status.label, detail: known ? status.line : "Its payments could not be read completely", tone: !known ? "bad" : late ? "late" : status.key === "minimum-paid" ? "look" : status.paid ? "good" : "quiet", carried, fix });
      // Where nothing of the card could be read, that is said once.
      if (!known) { if (snapshot || !(followed || saved.length)) findings.push({ key: `bill-unknown:${s.id}`, text: name, detail: `${when}: its payments could not be read completely`, unknown: true, fix }); }
      // The days that are left change by themselves, and say nothing new.
      else if (open) { findings.push({ key: `bill:${s.id}:${left}:${status.key === "pending" ? "pending" : ""}`, text: name, detail: `${when}, ${late ? "not paid" : status.key === "pending" ? "paid and not cleared yet" : "to be paid"}: left to pay`, amountMinor: left ?? undefined, state: late ? "overdue" : "awaiting", fix }); if (late) overdue += 1; else toPay += 1; }
    }
    // A statement from before the card is followed says nothing about the month.
    if (followed || bills.length) looked += 1;
    cards.push({ id: card.id, name, note: !followed ? "No statement is saved for this month or before it" : since ? `Followed from ${formatDay(since)} on. The days before that are not known.` : stopped ? `The last statement before this month closed on ${formatDay(stopped)}.` : null, statements, bills });
  }
  if (unsupported) findings.push({ key: "unsupported", text: "Credit Cards", detail: `${count(unsupported, "saved record")} cannot be read by this version`, unknown: true, fix: { label: "Open Credit Cards", to: "page", href: "/credit-cards" } });
  if (!workspace.cards.length && !unsupported) return notSetUp("No credit card is set up", { label: "Open Credit Cards", to: "page", href: "/credit-cards" });
  if (!looked && !findings.length && !cards.some((c) => c.statements.length)) return none("No statement is saved up to this month");
  const found = findings.filter((f) => !f.unknown).length, other = found - waiting - needed - toPay - overdue, unread = findings.length - found;
  const summary = [overdue ? `${count(overdue, "bill")} overdue` : "", needed ? `${count(needed, "statement")} needed` : "", toPay ? `${count(toPay, "bill")} to be paid` : "", waiting ? `Awaiting ${count(waiting, "statement")}` : "", other ? `${count(other, "item")} to look at` : "", unread ? `${count(unread, "item")} could not be checked` : ""].filter(Boolean).join(" · ");
  return { status: statusOf(findings), summary: summary || "Statements account for the month and match, and no bill is overdue", findings, fixes: findings.length ? [{ label: "Open Credit Cards", to: "page", href: "/credit-cards" }] : [], cards };
}

export function checkLoans(loans: readonly LoanRead[], span: Span): CheckResult {
  if (!loans.length) return notSetUp("No loan is tracked in Actual", { label: "Open Loans", to: "page", href: "/loans" });
  const findings: Finding[] = [];
  for (const loan of loans) {
    const fix: Fix = { label: "Open loan", to: "page", href: `/loans/${encodeURIComponent(loan.id)}` };
    if ("problem" in loan) { findings.push({ key: `unknown:${loan.id}`, text: loan.name, detail: loan.problem, unknown: true, fix }); continue; }
    for (const i of loan.installments) {
      const what = `Installment ${i.no}, due on ${formatDay(i.dueDate)}`;
      if (i.status === "missing" || i.status === "upcoming") findings.push({ key: `missing:${loan.id}:${i.no}`, text: loan.name, detail: `${what}: ${i.status === "missing" ? "missed" : "not paid yet"}`, amountMinor: i.scheduledMinor, state: i.status === "missing" ? "overdue" : "awaiting", fix });
      // A payment that is there and needs a decision belongs to its own month; one that is short stays open until it is made up.
      else if (i.status === "check" && (i.checkKind === "short" || i.dueDate >= span.start)) findings.push({ key: `check:${loan.id}:${i.no}:${i.note}`, text: loan.name, detail: `${what}: ${i.note ?? "needs a decision"}`, fix });
    }
  }
  const missed = findings.filter((f) => f.state === "overdue").length, toPay = findings.filter((f) => f.state === "awaiting").length, other = findings.filter((f) => !f.state && !f.unknown).length, said = [missed ? `${count(missed, "installment")} missed` : "", toPay ? `${count(toPay, "installment")} to be paid` : "", other ? `${count(other, "installment")} to look at` : ""].filter(Boolean).join(" · ");
  return { status: statusOf(findings), summary: said || (findings.length ? `${count(findings.length, "loan")} could not be checked` : "All due repayments accounted for"), findings, fixes: findings.length ? [{ label: "Open Loans", to: "page", href: "/loans" }] : [] };
}

/** What a check says, in short: kept with "Mark as reviewed", so that anything new in it is asked about again. */
export const reviewSign = (result: CheckResult) => { const said = JSON.stringify([result.summary, result.findings.map((f) => JSON.stringify([f.key, f.text, f.detail, f.amountMinor])).sort()]); return `${fnv1aHex(said)}${fnv1aHex(`${said.length}:${said}`)}-${said.length}`; };
/** Whether there is something here the user can be content with. A read that failed shows nothing to look at. */
export const canReview = (id: CheckId, result: CheckResult): id is ReviewableId => isReviewable(id) && result.findings.length > 0 && result.status !== "passed";
/** The result with what the user said about it. It only holds while the check says the same. */
export const withReview = (id: CheckId, result: CheckResult, reviews: Partial<Record<ReviewableId, CheckReview>>): CheckResult => (canReview(id, result) && reviews[id]?.sign === reviewSign(result) ? { ...result, status: "reviewed" } : result);

/** What a result says, without when it was made: when this changes, the user has not seen it yet. */
export const fingerprintOf = (results: Partial<Record<CheckId, CheckResult>>) => JSON.stringify(Object.entries(results).sort(([a], [b]) => a.localeCompare(b)).map(([id, r]) => [id, r?.status, r?.status === "passed" || r?.status === "not-applicable" ? "" : [r?.summary, r?.findings.map((f) => JSON.stringify([f.key, f.text, f.detail, f.amountMinor])).sort()]]));
