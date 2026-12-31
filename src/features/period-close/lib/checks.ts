import { addDays } from "@/components/transactions/transactionPickerQuery";
import { formatAmount } from "@/features/assets-debt/lib/money";
import { statementPayments } from "@/features/credit-cards/lib/derive/payments";
import { hasLaterStatement, paymentStatus } from "@/features/credit-cards/lib/derive/status";
import { computeEnvelopeFunding } from "@/features/budget-management/lib/semantics/envelopeBudgetSemantics";
import { envelopeInputsFromState, trackingInputsFromState } from "@/features/budget-management/lib/semantics/fromLoadedState";
import { emptyFilter } from "@/features/transactions/lib/startingViews";
import { emptyFilterState } from "@/components/transactions/transactionPickerQuery";
import { isLiability, type AccountClass } from "@/lib/account-class";
import { scheduleDates } from "@/lib/cashflow-planning/scheduleDates";
import { cellOf } from "@/lib/financial-insights/budget";
import { formatDay } from "@/lib/financial-insights/period";
import type { CheckId, CheckStatus, CloseProof, CloseSettings } from "@/lib/period-close/model";
import type { LedgerFilter } from "@/lib/transactions/ledger";
import { coverageOf, type CoverageState } from "./coverage";
import type { AccountsRead, BudgetRead, CardsRead, CloseAccount, LoanRead, Pair, QualityRead, ScheduleEntry, SchedulesRead, Span, UnreconciledRead } from "./reads";
import { uncategorizedFilter } from "./reads";

/** Where something is put right. Period Close itself changes nothing in Actual. */
export type Fix = { label: string } & ({ to: "filter"; filter: Partial<LedgerFilter> } | { to: "entries"; title: string; ids: string[] } | { to: "review"; keys: string[] } | { to: "page"; href: string } | { to: "settings" });
export type Finding = { key: string; text: string; detail?: string; amountMinor?: number; /** Nothing wrong was found: it could not be looked at. */ unknown?: true; fix?: Fix };
export type CheckResult = { status: CheckStatus; summary: string; findings: Finding[]; fixes: Fix[]; /** Credit cards only. */ cards?: CardResult[] };

export const CHECK_LABEL: Record<CheckId, string> = { balances: "Account balances", unreconciled: "Unreconciled transactions", quality: "Transaction quality", schedules: "Schedules", budget: "Budget", cards: "Credit cards", loans: "Loans" };
export const STATUS_LABEL: Record<CheckStatus, string> = { passed: "Passed", review: "Needs review", unavailable: "Couldn't check", "not-applicable": "Not applicable" };

const money = (minor: number) => formatAmount(minor, 2);
export const count = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString("en-US")} ${n === 1 ? one : many}`;
const none = (summary: string, fixes: Fix[] = []): CheckResult => ({ status: "not-applicable", summary, findings: [], fixes });
/** Something found needs a look; something that could not be looked at is never a pass. */
const statusOf = (findings: readonly Finding[]): CheckStatus => (findings.some((f) => !f.unknown) ? "review" : findings.length ? "unavailable" : "passed");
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
  if (!rows.length) return none("No account is chosen. Set the type of your accounts, or choose them here.", [{ label: "Choose accounts", to: "settings" }]);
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
  if (!chosen.length) return none("No account is set to be fully reconciled", [{ label: "Choose accounts", to: "settings" }]);
  const open = chosen.flatMap((account) => { const found = read.get(account.id); return found?.count ? [{ account, ...found }] : []; });
  const findings = open.map((o): Finding => ({ key: `${o.account.id}:${o.count}:${o.inMinor}:${o.outMinor}`, text: o.account.name, detail: `${count(o.count, "entry", "entries")}, ${money(o.inMinor)} in, ${money(0 - o.outMinor)} out, net`, amountMinor: o.inMinor + o.outMinor, fix: { label: "View transactions", to: "filter", filter: unreconciledFilter([o.account.id], span) } }));
  const total = open.reduce((n, o) => n + o.count, 0);
  return { status: statusOf(findings), summary: total ? `${count(total, "entry", "entries")} through ${formatDay(span.cutoff)}, earlier months included` : `${count(chosen.length, "account")} fully reconciled`, findings, fixes: total && open.length > 1 ? [{ label: "View all", to: "filter", filter: unreconciledFilter(open.map((o) => o.account.id), span) }] : [] };
}

export function checkQuality(read: QualityRead, span: Span): CheckResult {
  const findings: Finding[] = [], of = (pairs: Pair[], title: string): Fix => (read.inReview ? { label: "Review", to: "review", keys: pairs.map((p) => p.key) } : { label: "View transactions", to: "entries", title, ids: [...new Set(pairs.flatMap((p) => p.ids))] }), keys = (pairs: Pair[]) => pairs.map((p) => p.key).sort().join();
  if (read.uncategorized) findings.push({ key: `uncategorized:${read.uncategorized}`, text: count(read.uncategorized, "uncategorized entry", "uncategorized entries"), fix: { label: "View transactions", to: "filter", filter: uncategorizedFilter(span) } });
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
      const hint = alike ? ` An entry of the same payee on ${formatDay(alike.date)}, linked to no schedule, may be it.` : "", look: Fix = alike ? { label: "View transaction", to: "entries", title: name, ids: [alike.id] } : fix;
      // Actual has moved on from this date, which it does for one that was recorded and for one that was skipped.
      if (s.completed || s.nextDate > date) findings.push({ key: `past:${s.id}:${date}:${alike?.id ?? ""}`, text: name, detail: `Due on ${formatDay(date)}. No entry is linked, and it may have been skipped or ${s.completed ? "completed without one" : "changed since"}.${hint}`, amountMinor, unknown: true, fix: look });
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

export type CardLine = { key: string; text: string; detail: string; tone: "good" | "look" | "bad" | "quiet"; amountMinor?: number; fix?: Fix };
/** One card in the check: the statements that account for the month, and the bills that were due in it. The one says nothing about the other. */
export type CardResult = { id: string; name: string; note: string | null; statements: CardLine[]; payments: CardLine[] };
const COVERED: Record<CoverageState, CardLine["tone"]> = { matches: "good", review: "look", needed: "look", awaiting: "quiet", unknown: "bad" };

export function checkCards({ workspace, entries, unsupported }: CardsRead, span: Span): CheckResult {
  const findings: Finding[] = [], cards: CardResult[] = [];
  let looked = 0, waiting = 0, needed = 0;
  for (const entry of entries) {
    const { card, name, view, snapshot, today } = entry, saved = view.statements.filter((s) => !s.estimate && s.closingDate <= span.cutoff);
    const link = (statement?: string | null): Fix => ({ label: statement ? "View statement" : "Open card", to: "page", href: `/credit-cards?card=${encodeURIComponent(card.id)}&tab=statements${statement ? `&statement=${encodeURIComponent(statement)}` : ""}` });
    const { days, lines, since } = coverageOf(entry, span), statements: CardLine[] = [], payments: CardLine[] = [];
    if (days || saved.length) {
      if (!snapshot) findings.push({ key: `unread:${card.id}`, text: name, detail: "The transactions of this card could not be read", unknown: true, fix: link() });
      for (const l of lines) {
        // What an earlier review said is not a look at the month now.
        const state = snapshot || !l.statementId ? l.state : "unknown", when = `${formatDay(l.from)} to ${formatDay(l.to)}`, text = state === "awaiting" && l.text === "Awaiting statement" ? `${l.text}, expected on ${formatDay(l.to)}` : snapshot || !l.statementId ? l.text : "It could not be compared with Actual";
        statements.push({ key: `${l.from}:${l.to}`, text: when, detail: text, tone: COVERED[state], fix: link(l.statementId) });
        if (state === "awaiting") waiting += 1; else if (state === "needed") needed += 1;
        if (state !== "matches" && (snapshot || !l.statementId)) findings.push({ key: `${state}:${card.id}:${l.statementId ?? l.from}:${l.to}:${l.statementId ? l.text : ""}`, text: name, detail: `${when}: ${text}`, ...(state === "unknown" ? { unknown: true as const } : {}), fix: link(l.statementId) });
      }
      // Bills as they stood at the end of the month: one that is due later is not late yet, and what was paid since was not paid by then.
      const billsAt = (day: string) => (snapshot ? statementPayments(card, view.statementWorkspace, snapshot, day) : []), then = billsAt(span.cutoff), now = today > span.cutoff ? billsAt(today) : then;
      // A bill due on the last day is still to come on that day, and late once it is over.
      const judgedOn = span.today > span.cutoff ? addDays(span.cutoff, 1) : span.cutoff;
      for (const s of snapshot ? saved.filter((x) => x.dueDate <= span.cutoff) : []) {
        const superseded = hasLaterStatement(saved, s);
        if (superseded && s.dueDate < span.start) continue;
        const row = view.rows.find((r) => r.statement.id === s.id), of = (all: typeof then) => all.find((p) => p.statementId === s.id), payment = of(then), status = paymentStatus(s, payment, judgedOn, row?.startingPoint, superseded), when = `Bill due on ${formatDay(s.dueDate)}`, fix = link(s.id);
        if (status.key === "starting-point") continue;
        if (status.key === "unknown") {
          findings.push({ key: `bill-unknown:${s.id}`, text: name, detail: `${when}: its payments could not be read completely`, unknown: true, fix });
          payments.push({ key: s.id, text: when, detail: "Its payments could not be read completely", tone: "bad", fix });
        } else if (status.overdue || status.key === "not-paid") {
          const left = payment?.leftToPayMinor ?? undefined, since = of(now), paid = since?.leftToPayMinor === 0 ? `. Paid since${since.paidDate ? `, on ${formatDay(since.paidDate)}` : ""}` : "";
          findings.push({ key: `bill:${s.id}:${left}:${paid}`, text: name, detail: `${when}: left to pay on ${formatDay(span.cutoff)}${paid}`, amountMinor: left, fix });
          payments.push({ key: s.id, text: when, detail: `Left to pay on ${formatDay(span.cutoff)}${paid}`, tone: "look", amountMinor: left, fix });
        } else payments.push({ key: s.id, text: when, detail: [status.label, status.line].filter(Boolean).join(", "), tone: status.paid ? "good" : "quiet", fix });
      }
    }
    // A statement from before the card is followed says nothing about the month.
    if (days || payments.length) looked += 1;
    cards.push({ id: card.id, name, note: !days ? "No statement is saved for this month or before it" : since ? `Followed from ${formatDay(since)} on. The days before that are not known.` : null, statements, payments });
  }
  if (unsupported) findings.push({ key: "unsupported", text: "Credit Cards", detail: `${count(unsupported, "saved record")} cannot be read by this version`, unknown: true, fix: { label: "Open Credit Cards", to: "page", href: "/credit-cards" } });
  if (!workspace.cards.length && !unsupported) return none("No credit card is set up");
  if (!looked && !findings.length && !cards.some((c) => c.statements.length)) return none("No statement is saved up to this month");
  const found = findings.filter((f) => !f.unknown).length, other = found - waiting - needed, unread = findings.length - found;
  const summary = [needed ? `${count(needed, "statement")} needed` : "", waiting ? `Awaiting ${count(waiting, "statement")}` : "", other ? `${count(other, "item")} to look at` : "", unread ? `${count(unread, "item")} could not be checked` : ""].filter(Boolean).join(" · ");
  return { status: statusOf(findings), summary: summary || "Statements account for the month and match, and no bill is overdue", findings, fixes: findings.length ? [{ label: "Open Credit Cards", to: "page", href: "/credit-cards" }] : [], cards };
}

export function checkLoans(loans: readonly LoanRead[], span: Span): CheckResult {
  if (!loans.length) return none("No loan is tracked in Actual");
  const findings: Finding[] = [];
  for (const loan of loans) {
    const fix: Fix = { label: "Open loan", to: "page", href: `/loans/${encodeURIComponent(loan.id)}` };
    if ("problem" in loan) { findings.push({ key: `unknown:${loan.id}`, text: loan.name, detail: loan.problem, unknown: true, fix }); continue; }
    for (const i of loan.installments) {
      const what = `Installment ${i.no}, due on ${formatDay(i.dueDate)}`;
      if (i.status === "missing" || i.status === "upcoming") findings.push({ key: `missing:${loan.id}:${i.no}`, text: loan.name, detail: `${what}: ${i.status === "missing" ? "missed" : "not paid yet"}`, amountMinor: i.scheduledMinor, fix });
      // A payment that is there and needs a decision belongs to its own month; one that is short stays open until it is made up.
      else if (i.status === "check" && (i.checkKind === "short" || i.dueDate >= span.start)) findings.push({ key: `check:${loan.id}:${i.no}:${i.note}`, text: loan.name, detail: `${what}: ${i.note ?? "needs a decision"}`, fix });
    }
  }
  const found = findings.filter((f) => !f.unknown).length;
  return { status: statusOf(findings), summary: found ? `${count(found, "installment")} to look at` : findings.length ? `${count(findings.length, "loan")} could not be checked` : "All due repayments accounted for", findings, fixes: findings.length ? [{ label: "Open Loans", to: "page", href: "/loans" }] : [] };
}

/** What a result says, without when it was made: when this changes, the user has not seen it yet. */
export const fingerprintOf = (results: Partial<Record<CheckId, CheckResult>>) => JSON.stringify(Object.entries(results).sort(([a], [b]) => a.localeCompare(b)).map(([id, r]) => [id, r?.status, r?.status === "passed" || r?.status === "not-applicable" ? "" : [r?.summary, r?.findings.map((f) => JSON.stringify([f.key, f.text, f.detail, f.amountMinor])).sort()]]));
