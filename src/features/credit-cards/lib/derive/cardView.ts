import { addDays, daysBetween } from "@/lib/financial-models/calendar/dates";
import type { ActivityRow, ActivitySnapshot } from "../activity";
import { closingAfter, cycleDates, hasClosingRule, isOpeningStatement, SAME_CYCLE_DAYS, type StatementDraft } from "../cycles";
import { formatCardDate } from "../displayDates";
import { latestStatement } from "../insights";
import type { Card, Statement, Workspace } from "../models";
import { hasActivity, previewStatements, sumMinor, statementDrafts, statementReview } from "../statements";
import { paymentAssignments, paymentRows, statementPayments, type StatementPayment } from "./payments";
import { planBalanceAt } from "./planAccounts";
import { bankMatch, hasLaterStatement, needsAttention, paymentStatus, type BankMatch, type PaymentStatus, type Tone } from "./status";

/**
 * What is known of one billing cycle that has closed. `missing`: it has no statement, though the bank should have issued one.
 * `carried`: nothing was posted in it, and the card still owes. `no-activity`: nothing was posted and nothing is owed, so there
 * may never have been a statement.
 */
export type CycleState = "recorded" | "missing" | "carried" | "no-activity" | /** The bank issued none, as the user said. */ "not-issued" | /** It has not closed yet. */ "upcoming";

/** Days after a close in which a statement is still on its way rather than missing. */
const ON_ITS_WAY = 10;
/** A cycle without a statement, in words. */
function cycleStatus(cycle: Exclude<CycleState, "recorded">, { closingDate, dueDate }: Statement, today: string): PaymentStatus {
  const due = `Due ${formatCardDate(dueDate)} · estimated`, late = daysBetween(closingDate, today) > ON_ITS_WAY;
  const [label, tone, line]: [string, Tone, string] = {
    missing: [late ? "Statement missing" : "Statement expected", late ? "attention" : "muted", due],
    carried: ["Carried forward", "muted", `Nothing was posted in this cycle · ${due}`],
    "no-activity": ["No activity", "muted", "Nothing was posted and nothing is owed"],
    "not-issued": ["No statement issued", "neutral", "As you marked it"],
    upcoming: ["Open cycle", "info", `Closes ${formatCardDate(closingDate)} · estimated`],
  }[cycle] as [string, Tone, string];
  return { key: "estimate", label, tone, line, date: null, known: false, paid: false, late: false, overdue: false };
}

/** One statement as every screen shows it. */
export type StatementRow = {
  cycle: CycleState;
  statement: Statement;
  payment: StatementPayment | undefined;
  status: PaymentStatus;
  match: BankMatch;
  attention: boolean;
  startingPoint: boolean;
};

/** Everything a card's screens derive from one data state, computed once and shared (§10.2). */
export type CardView = {
  /** Unsaved estimates for cycles with no saved statement. */
  drafts: StatementDraft[];
  /** The workspace plus read-only estimate statements; the workspace itself when there are none. */
  statementWorkspace: Workspace;
  /** This card's saved statements followed by its estimates. */
  statements: Statement[];
  /** Rule P allocation per statement; empty without activity. */
  payments: StatementPayment[];
  /** Per-statement status, in `statements` order. */
  rows: StatementRow[];
  /** Latest saved bank statement. */
  bank: Statement | undefined;
  nextPayment: StatementPayment | undefined;
  /** Oldest estimate still waiting for its bank figures. */
  awaitingStatement: Statement | undefined;
  /** Payment and reversal rows with the statement each one pays first. */
  paymentList: { row: ActivityRow; date: string; statement: Statement | undefined }[];
  attentionCount: number;
  /** Cycles that have no bill: the one that is running, and those the bank issued no statement for. Never counted as statements. */
  otherCycles: StatementRow[];
};

type ViewInput = {
  card: Card;
  workspace: Workspace;
  snapshot: ActivitySnapshot | undefined;
  /** Signed integer minor units: the card's raw Actual balance used to estimate statements. */
  rawSignedBalanceMinor: number | undefined;
  today: string;
};

const NO_SNAPSHOT = {};
const views = new WeakMap<Workspace, WeakMap<Card, WeakMap<object, Map<string, CardView>>>>();

/**
 * Memoised on immutable inputs (workspace, card, snapshot) plus the scalar balance and date.
 * A refresh keeps the last snapshot, so screens never blank while data refetches (UI-2).
 */
export function deriveCardView(input: ViewInput): CardView {
  const { card, workspace, snapshot, rawSignedBalanceMinor, today } = input;
  let byCard = views.get(workspace);
  if (!byCard) {
    byCard = new WeakMap();
    views.set(workspace, byCard);
  }
  let bySnapshot = byCard.get(card);
  if (!bySnapshot) {
    bySnapshot = new WeakMap();
    byCard.set(card, bySnapshot);
  }
  const snapshotKey = snapshot ?? NO_SNAPSHOT;
  let byScalars = bySnapshot.get(snapshotKey);
  if (!byScalars) {
    byScalars = new Map();
    bySnapshot.set(snapshotKey, byScalars);
  }
  const key = `${today}|${rawSignedBalanceMinor ?? "none"}`;
  let view = byScalars.get(key);
  if (!view) {
    view = calculate(input);
    byScalars.set(key, view);
  }
  return view;
}

function overlaps(statement: Statement, draft: StatementDraft) {
  return !(statement.closingDate < draft.periodStart || statement.periodStart > draft.closingDate);
}

/** A zero opening statement with nothing on it is where tracking starts, not a bill. */
function startingPoint(card: Card, statement: Statement, workspace: Workspace, snapshot: ActivitySnapshot | undefined) {
  if (!isOpeningStatement(card, statement, workspace.statements) || statement.balanceMinor !== 0 || statement.minimumDueMinor !== 0) return false;
  if (!snapshot) return false;
  const review = statementReview(statement, workspace, snapshot);
  return review.complete && !review.memberships.some((entry) => entry.decision === "included");
}

/**
 * The cycle after the last close; the one that closes today is among the estimates. It starts where the last saved statement ended, when that closed a few days off the billing days.
 */
function upcomingCycle(card: Card, saved: readonly Statement[], today: string) {
  const last = latestStatement([...saved], card.id)?.closingDate;
  let closingDate = closingAfter(card, today);
  // This cycle's statement is there already.
  if (last && daysBetween(last, closingDate) < SAME_CYCLE_DAYS) closingDate = closingAfter(card, closingDate);
  const dates = cycleDates(card, closingDate);
  return last && Math.abs(daysBetween(last, dates.periodStart)) < SAME_CYCLE_DAYS ? { ...dates, periodStart: addDays(last, 1) } : dates;
}

function calculate({ card, workspace, snapshot, rawSignedBalanceMinor, today }: ViewInput): CardView {
  const saved = workspace.statements.filter((entry) => entry.cardId === card.id);
  const drafts = snapshot && rawSignedBalanceMinor !== undefined
    ? statementDrafts(card, today, undefined, snapshot, rawSignedBalanceMinor, workspace.statements)
      .filter((draft) => !saved.some((entry) => overlaps(entry, draft)))
    : [];
  const previews = previewStatements(card.id, drafts);
  const statementWorkspace = previews.length ? { ...workspace, statements: [...workspace.statements, ...previews] } : workspace;
  const statements = [...saved, ...previews];
  const payments = snapshot ? statementPayments(card, statementWorkspace, snapshot, today) : [];
  // Only the oldest estimate asks to be entered; later ones wait their turn.
  const cycleOf = (statement: Statement): CycleState => {
    if (!statement.estimate) return "recorded";
    if (!snapshot || hasActivity(snapshot, statement.periodStart, statement.closingDate)) return "missing";
    // What is still owed in plan accounts is on the statement too, if the bank counts it in.
    const nothingOwed = statement.balanceMinor === 0 && (!card.statementsIncludePlanBalances || planBalanceAt(card, workspace, snapshot, statement.closingDate) === 0);
    return nothingOwed ? "no-activity" : "carried";
  };
  // One that may never have been issued is not asked for.
  const awaitingStatement = previews.filter((entry) => cycleOf(entry) !== "no-activity").sort((a, b) => a.closingDate.localeCompare(b.closingDate))[0];
  const rows = statements.map((statement): StatementRow => {
    const payment = payments.find((entry) => entry.statementId === statement.id);
    const starting = startingPoint(card, statement, workspace, snapshot);
    const cycle = cycleOf(statement);
    const status = cycle !== "recorded" ? cycleStatus(cycle, statement, today) : paymentStatus(statement, payment, today, starting, hasLaterStatement(statements.filter((entry) => entry.closingDate <= today), statement));
    const match = bankMatch(statement, statementWorkspace, snapshot);
    const attention = statement.estimate ? statement === awaitingStatement : needsAttention(match, status);
    return { cycle, statement, payment, status, match, attention, startingPoint: starting };
  });
  const bank = latestStatement(saved, card.id);
  const other = (cycle: "not-issued" | "upcoming", dates: { periodStart: string; closingDate: string; dueDate: string }, balanceMinor: number): StatementRow => {
    const statement: Statement = { ...previewStatements(card.id, [{ ...dates, balanceMinor, minimumDueMinor: 0, amountDueMinor: null, previousBalanceMinor: null, minimumKnown: false }])[0], id: `${cycle}:${card.id}:${dates.closingDate}` };
    return { cycle, statement, payment: undefined, status: cycleStatus(cycle, statement, today), match: { key: "not-entered", label: "", tone: "muted", line: "", attention: false }, attention: false, startingPoint: false };
  };
  const owedNow = rawSignedBalanceMinor === undefined || !snapshot ? undefined : sumMinor([-rawSignedBalanceMinor, snapshot.futureDeltaMinor ?? 0]);
  const otherCycles = [
    ...(card.status === "active" && hasClosingRule(card) && owedNow !== undefined ? [other("upcoming", upcomingCycle(card, saved, today), owedNow)] : []),
    ...card.noStatementDates.map((closingDate) => other("not-issued", cycleDates(card, closingDate), 0)),
  ];
  const assignments = snapshot ? paymentAssignments(card, statementWorkspace, snapshot, today) : new Map<string, { statementId: string }>();
  const paymentList = snapshot
    ? paymentRows(card, statementWorkspace, snapshot).map(({ row, date }) => ({
      row,
      date,
      statement: statements.find((entry) => entry.id === assignments.get(row.id)?.statementId),
    }))
    : [];
  return {
    drafts,
    statementWorkspace,
    statements,
    payments,
    rows,
    bank,
    nextPayment: bank ? payments.find((entry) => entry.statementId === bank.id) : undefined,
    awaitingStatement,
    paymentList,
    attentionCount: rows.filter((row) => row.attention).length,
    otherCycles,
  };
}
