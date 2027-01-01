import type { SyncSourceTransaction } from "@/lib/actual/transport";
import type { AnchorArrears, LedgerEvent, LoanModelSnapshot } from "@/lib/financial-models/loan/model";
import { createObservedRepaymentAllocator, type AllocatedRepayment, type ObservedRepaymentAllocator } from "@/lib/financial-models/loan/statementAllocation";
import { alignPayments, type AlignPin } from "@/lib/financial-models/matching";
import { ruleMatches, type ConditionSet } from "@/lib/transactions/conditions";
import type { DebtLedgerEntry } from "@/lib/app-db/debtTrackingRepository";
import { isPostingMarker } from "../markers";
import { calculatePeriod } from "../services/snapshot";
import { rateTable } from "@/lib/financial-models/loan/engineCommon";
import { periodInterestAt } from "@/lib/financial-models/loan/rates";
import { paymentCount, paymentsPerYear } from "@/lib/financial-models/loan/recast";
import { anchorBasis, progressiveBasis, progressiveGrowth, progressivePrincipalFor } from "@/lib/financial-models/loan/progressive";
import { chargeDates } from "@/lib/financial-models/loan/charge";
import { dayStepOrder } from "@/lib/financial-models/loan/events";
import { add, dec, fromMinor, round, sub, toMinor, DEC_ZERO, WORKING_SCALE, type Dec } from "@/lib/financial-models/money/kernel";
import { adjustmentMarker, adjustmentProposal, convertProposal, interestProposal, loanSideProblems, splitProposal, type Proposal, type ProposalContext } from "./proposals";

/**
 * Tracking a loan in Actual (loan simplifications, design spec 06 §5). Pure: it reads the loan account, the payments
 * found around it, the user's decisions and the loan's contract, and returns the Loan Ledger, one row per installment
 * with its status, and the writes that would record each one. It never reads or writes anything itself.
 *
 * In short:
 * 1. The contract schedule numbers the installments and gives each one's scheduled payment.
 * 2. Installments before the tracking start are assumed paid as contracted; the opening position is the calculated
 *    principal just before it (or a lender statement).
 * 3. Payments are transfers into the loan account (seen from the paying side), splits already in Actual, and rows a
 *    payment rule finds. They are lined up against the installments by date and amount (`alignPayments`).
 * 4. Interest is allocated from what really happened: each payment on its own date, extra principal on its date.
 *    A payment that is all interest is an ordinary expense: Bench's own `interest-payment` entry says which installment
 *    it pays, because nothing in the loan account points at it. One bank payment split over several loans counts for this
 *    loan with this loan's own transfer lines only.
 * 5. An installment is Recorded when Actual already holds its principal in the loan account and its interest outside it;
 *    Unrecorded when one write records it; Check when a decision is needed; Missing when nothing was paid.
 */

export type EntryType = Exclude<DebtLedgerEntry["entryType"], "not-repayment" | "interest-payment"> | "unclassified";

export type TrackingDebt = {
  id: string;
  budgetSyncId: string;
  liabilityAccountId: string;
  trackingStartDueDate: string;
  representation: "split" | "lender-charged";
  loanPaymentCategoryId: string | null;
  interestCategoryId: string | null;
  feeCategoryId: string | null;
  principalNoteSuffix: string;
  interestNoteSuffix: string;
  toleranceMinor: number;
  missingGraceDays: number;
  /**
   * When the projection assumes a Missing instalment is paid: with the next instalment (the default, as lenders bill
   * arrears) or right away. An instalment still within `missingGraceDays` is always assumed paid today.
   */
  overdueCatchUp?: OverdueCatchUp;
};

export type OverdueCatchUp = "next-installment" | "right-away";

export type TrackingInput = {
  debt: TrackingDebt;
  /** The contract: terms, rates and events dated before the tracking start (what-ifs never reach here). */
  model: LoanModelSnapshot;
  today: string;
  /** A lender statement used instead of the calculated opening position. */
  openingStatement?: { date: string; principalMinor: number } | null;
  /** "Actual is right from here": the calculation continues from Actual's balance on these dates. */
  anchors?: readonly { date: string; principalMinor: number }[];
  accounts: ProposalContext["accounts"];
  transferPayeeByAccount: ProposalContext["transferPayeeByAccount"];
  /** Every row of the loan account. */
  loanRows: readonly SyncSourceTransaction[];
  /** Rows of other accounts: the paying side of the loan account's transfers and the accounts payment rules name. */
  bankRows: readonly SyncSourceTransaction[];
  entries: readonly DebtLedgerEntry[];
  rules: readonly ConditionSet[];
  /** What other accounts are, as far as Bench knows: a transfer to another loan is never this loan's fee. */
  accountKinds?: Readonly<Record<string, "loan" | "other">>;
};

/** `interest`: an expense saved as this loan's interest-only payment. */
export type PaymentKind = "transfer" | "split" | "rule" | "interest";

export type Payment = {
  id: string;
  kind: PaymentKind;
  date: string;
  /** Positive: what was paid. */
  amountMinor: number;
  /** The payment as Actual holds it (the bank row, or the split parent); the loan-side row when the paying side wasn't read. */
  row: SyncSourceTransaction;
  /** The loan account's row(s) for this payment. */
  loanRows: SyncSourceTransaction[];
  /** For a split already in Actual: what it holds. */
  split?: { principalMinor: number; interestMinor: number; feesMinor: number; principalLineId: string; interestLineId: string | null; feeLineIds: string[] };
  /** The paying side is not in what was read (only the loan-side row is known). */
  sideUnknown?: boolean;
  /** Some of this payment's loan-side rows are classified differently (for example one is an Adjustment): it is a Check, never extra principal. */
  mixed?: boolean;
  /**
   * This loan's part of one bank payment that is split over several loans. `amountMinor` is this loan's own transfer
   * lines, `row` its line, and `id` its row in the loan account, so no other loan shares it. Bench never writes to it.
   * `expenseMinor` is what the split's expense lines hold: interest and fees of some of those loans, this one perhaps.
   */
  combined?: { expenseMinor: number };
};

export type InstallmentStatus = "recorded" | "unrecorded" | "check" | "missing" | "upcoming";

export type Installment = {
  no: number;
  dueDate: string;
  scheduledMinor: number;
  status: InstallmentStatus;
  payment: Payment | null;
  /** The payment that settled it where it has none of its own: that of another installment, or the one that paid the loan off. */
  settledBy?: Pick<Payment, "id" | "date" | "amountMinor">;
  /** What Actual holds (Recorded) or what Bench would write (Unrecorded); the calculation otherwise. */
  principalMinor: number;
  interestMinor: number;
  feesMinor: number;
  /** Bench's own figure for this installment's interest, for comparison. */
  calculatedInterestMinor: number;
  balanceAfterMinor: number;
  /** One sentence: why it needs a decision, or something worth knowing. */
  note: string | null;
  checkKind?: "drift" | "competing" | "reconciled" | "short" | "interest-only" | "loan-side-changed" | "side-unknown" | "cannot-split" | "mixed-split" | "shared-split";
  /** Other payments that could be this installment (competing). */
  alternatives?: Payment[];
  proposal: Proposal | null;
};

export type LedgerRow = {
  row: SyncSourceTransaction;
  type: EntryType;
  /** Bench's suggestion, not saved; the calculation still uses it. */
  suggested: boolean;
  installment: number | null;
  /** Interest still inside a whole transfer until it is split. */
  includesInterestMinor: number | null;
  benchMade: boolean;
  /** The account's running balance after this row, as Actual shows it (signed). */
  runningMinor: number;
  entryRevision: number;
};

export type TrackingResult =
  | {
      ok: true;
      opening: { date: string; principalMinor: number; source: "calculated" | "statement"; actualMinor: number; differenceMinor: number };
      before: { count: number; firstDueDate: string | null; lastDueDate: string | null };
      openingAdjustment: Proposal | null;
      /**
       * Where a projection of the rest of the loan starts: the last thing that really happened, and the payment then in
       * force. An installment paid before its due date is already covered, so the engine restarts from that due date
       * (`restartDate`) with the interest accrued since the payment (`accruedInterestMinor`, minor units); otherwise
       * `restartDate` is `date` and nothing is carried.
       */
      anchor: {
        date: string; principalMinor: number; scheduledPaymentMinor: number; restartDate: string; accruedInterestMinor: number;
        /** Per-period loans: what really happened after `restartDate`, replayed on its own dates by the projection. */
        events: LedgerEvent[];
        /** Progressive principal: the series basis in force at the restart, when it began after the opening. */
        progressiveBasis?: { startNo: number; firstPrincipalExact: string };
        /** Interest charged, or left unpaid by a short payment, before the restart that the next repayment owes. */
        unpaidInterestMinor?: number;
        /** Per-period loans: balance corrections after `restartDate` (an accepted balance, an adjustment), signed. */
        corrections?: { date: string; deltaMinor: number }[];
        /** Instalments due by today with no payment, held beside the schedule and paid by the assumed collections. */
        arrears?: AnchorArrears;
      };
      installments: Installment[];
      ledger: LedgerRow[];
      /** Extra principal, draws, fees and adjustments from the tracking start on: the Loan Ledger's events for the calculation. */
      events: { date: string; kind: "extra-principal" | "draw" | "fee" | "interest-charged" | "adjustment"; amountMinor: number; rowId: string }[];
      figures: {
        owedInActualMinor: number;
        calculatedMinor: number;
        differenceMinor: number;
        nextPayment: { dueDate: string; no: number; amountMinor: number } | null;
        /** The day the loan account in Actual was cleared (and stays cleared through today), or null: nothing is due after it. */
        paidOffOn: string | null;
        /**
         * Instalments due by today with no payment (Missing, or still within the grace days), or null. `amountMinor` is
         * what they owe; `assumedPaidOn` is when the projection assumes it is paid, and `with` says why that date.
         * `withNextMinor` is the part paid with the next installment (the rest, still within the grace days, today).
         */
        overdue: {
          count: number; firstNo: number; missing: number; amountMinor: number; interestMinor: number; sinceDate: string; daysOverdue: number;
          assumedPaidOn: string | null; with: "today" | "next-installment" | "right-away"; nextInstallmentNo: number | null; withNextMinor: number;
          /** When the part not paid with the next installment is assumed paid (today, or the day after a later restart). */
          restAssumedPaidOn: string | null;
        } | null;
        counts: Record<InstallmentStatus, number>;
        /** Interest in the recorded and unrecorded installments since the tracking start, in minor units. */
        interestPaidMinor: number;
        /** The part of it paid this calendar year, in minor units. */
        interestThisYearMinor: number;
      };
    }
  | { ok: false; message: string };

const DAY = 86_400_000;
const addDays = (iso: string, days: number) => new Date(Date.parse(`${iso}T00:00:00Z`) + days * DAY).toISOString().slice(0, 10);
const daysBetween = (a: string, b: string) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / DAY);
const UPCOMING_SHOWN = 1;

function fmt(minor: number, digits: number): string {
  return (minor / 10 ** digits).toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits });
}

/**
 * Each time the loan account was cleared: the day its balance went from owing more than the tolerance to owing no more
 * than it, and the day a later draw or charge took it above that again (null while it is still cleared). Only what
 * happened by today counts.
 */
export function clearedSpans(loanRows: readonly SyncSourceTransaction[], today: string, toleranceMinor: number): { clearedOn: string; reopenedOn: string | null }[] {
  const byDate = new Map<string, number>();
  for (const r of loanRows) if (!r.isChild && r.date <= today) byDate.set(r.date, (byDate.get(r.date) ?? 0) + r.amount);
  const spans: { clearedOn: string; reopenedOn: string | null }[] = [];
  let owed = 0;
  for (const [date, amount] of [...byDate].sort(([a], [b]) => a.localeCompare(b))) {
    const before = owed;
    owed -= amount;
    const last = spans.at(-1);
    if (before > toleranceMinor && owed <= toleranceMinor) spans.push({ clearedOn: date, reopenedOn: null });
    else if (before <= toleranceMinor && owed > toleranceMinor && last && last.reopenedOn === null) last.reopenedOn = date;
  }
  return spans;
}

/** The day the loan account was cleared, while it is still cleared today; null while something is owed. */
export function paidOffDate(loanRows: readonly SyncSourceTransaction[], today: string, toleranceMinor: number): string | null {
  const last = clearedSpans(loanRows, today, toleranceMinor).at(-1);
  return last && last.reopenedOn === null ? last.clearedOn : null;
}

/** A transport row as the shared conditions read it. */
function ruleRow(row: SyncSourceTransaction) {
  return { accountId: row.accountId, payeeId: row.payeeId, payeeName: row.payeeName, categoryId: row.categoryId, categoryName: row.categoryName, notes: row.notes, amountMinor: row.amount };
}

export type Due = {
  no: number; date: string; scheduledMinor: number; interestMinor: number; principalMinor: number; feesMinor: number; balanceBeforeMinor: number; balanceAfterMinor: number;
  /** Progressive principal: the contract's scheduled principal (with daily interest charged on its own day, the payment also clears charged interest). */
  scheduledPrincipalMinor?: number;
  /** Inside an interest-only phase. */
  interestOnly?: boolean;
  /** Per-period loans under `carry-full-precision`: the sub-minor remainder the contract carries after this installment. */
  carriedRemainder?: string;
};

/** The contract schedule: every installment, numbered from 1. */
export function contractSchedule(model: LoanModelSnapshot, until: string): { ok: true; dues: Due[] } | { ok: false; message: string } {
  const terms = model.terms;
  const run = calculatePeriod({
    model,
    opening: { date: terms.openingDate, principalMinor: terms.openingPrincipalMinor, accruedInterestMinor: 0, carriedRemainder: null, source: { kind: "contract-opening" } },
    offsets: [],
    from: terms.openingDate,
    to: until,
  });
  if (!run.ok) return { ok: false, message: run.message };
  const dues = run.events
    .filter((e) => e.eventType === "repayment" || e.eventType === "final-payment")
    .map((e, i): Due => ({
      no: i + 1, date: e.date, scheduledMinor: Math.abs(e.cashMovementMinor), interestMinor: Math.abs(e.interestMinor), feesMinor: Math.abs(e.feesMinor),
      principalMinor: Math.abs(e.principalMovementMinor), balanceBeforeMinor: e.balanceBeforeMinor, balanceAfterMinor: e.balanceAfterMinor,
      ...(typeof e.diagnostics.scheduledPrincipalMinor === "number" ? { scheduledPrincipalMinor: e.diagnostics.scheduledPrincipalMinor } : {}),
      ...(e.diagnostics.interestOnly === true ? { interestOnly: true } : {}),
      ...(typeof e.diagnostics.carriedRemainder === "string" ? { carriedRemainder: e.diagnostics.carriedRemainder } : {}),
    }));
  return { ok: true, dues };
}

/**
 * Index every bank row and split line by id, keeping each line's parent. A read can return a split's lines both inside
 * the parent and as rows of their own; a line always resolves to its parent, whatever order they came in.
 */
function indexRows(rows: readonly SyncSourceTransaction[]) {
  const byId = new Map<string, { row: SyncSourceTransaction; parent: SyncSourceTransaction | null }>();
  const parents = new Map(rows.filter((r) => r.isParent).map((r) => [r.id, r]));
  for (const row of rows) {
    if (row.isChild) {
      const parent = row.parentId ? parents.get(row.parentId) ?? null : null;
      if (!byId.has(row.id) || parent) byId.set(row.id, { row, parent });
      continue;
    }
    byId.set(row.id, { row, parent: null });
    for (const line of row.splitLines) {
      if (!line.id) continue;
      byId.set(line.id, {
        row: { ...row, id: line.id, amount: line.amount, payeeId: line.payeeId, payeeName: line.payeeName, categoryId: line.categoryId, categoryName: line.categoryName ?? null, notes: line.notes, transferId: line.transferId ?? null, isParent: false, isChild: true, parentId: row.id, splitLines: [] },
        parent: row,
      });
    }
  }
  return byId;
}

/** A split of one payment into one transfer line to the loan account plus other lines. */
function readSplit(parent: SyncSourceTransaction, loanRowIds: ReadonlySet<string>): Payment["split"] | null {
  const transfers = parent.splitLines.filter((l) => l.transferId && loanRowIds.has(l.transferId));
  if (transfers.length !== 1 || !transfers[0].id) return null;
  const others = parent.splitLines.filter((l) => l !== transfers[0]);
  const interestLine = others.find((l) => !l.transferId) ?? null;
  const interest = interestLine ? Math.abs(interestLine.amount) : 0;
  const feeLines = others.filter((l) => l !== interestLine);
  const fees = feeLines.reduce((sum, l) => sum + Math.abs(l.amount), 0);
  return { principalMinor: Math.abs(transfers[0].amount), interestMinor: interest, feesMinor: fees, principalLineId: transfers[0].id, interestLineId: interestLine?.id ?? null, feeLineIds: feeLines.flatMap((l) => (l.id && !l.transferId ? [l.id] : [])) };
}

/**
 * Whether a split pays other loans too. A line to an account known as a loan says so; with nothing known about the other
 * accounts, a split made of transfers only does (an ordinary loan payment has an interest or fee line instead).
 */
function paysOtherLoans(parent: SyncSourceTransaction, loanRowIds: ReadonlySet<string>, accountOfPayee: ReadonlyMap<string, string>, kinds: TrackingInput["accountKinds"]): boolean {
  const others = parent.splitLines.filter((l) => l.transferId && !loanRowIds.has(l.transferId)).map((l) => kinds?.[accountOfPayee.get(l.payeeId ?? "") ?? ""]);
  return others.includes("loan") || (others.includes(undefined) && parent.splitLines.every((l) => l.transferId));
}

/** Every payment that may be the loan's, from the tracking window on. */
function findPayments(input: TrackingInput, from: string): Payment[] {
  const loanId = input.debt.liabilityAccountId;
  const loanIds = new Set(input.loanRows.map((r) => r.id));
  const bank = indexRows(input.bankRows);
  const excluded = new Set(input.entries.filter((e) => e.entryType === "not-repayment" || (e.entryType !== "principal-repayment" && e.entryType !== "extra-principal" && loanIds.has(e.actualTransactionId))).map((e) => e.actualTransactionId));
  const ignored = new Set(input.entries.filter((e) => e.entryType === "not-repayment").map((e) => e.actualTransactionId));
  const interestOnly = new Set(input.entries.filter((e) => e.entryType === "interest-payment").map((e) => e.actualTransactionId));
  const accountOfPayee = new Map(Object.entries(input.transferPayeeByAccount).map(([account, payee]) => [payee, account]));
  const payments = new Map<string, Payment>();
  // A payment whose loan-side rows are not all counted as repayments (one saved as an Adjustment, say) cannot be taken as the
  // whole parent amount: the part left would be counted again. It is flagged and left for the person to classify.
  const mixedOwners = new Set<string>();
  for (const row of input.loanRows) {
    if (row.amount <= 0 || !row.transferId || row.date <= from || !excluded.has(row.id)) continue;
    const other = bank.get(row.transferId);
    const owner = other?.parent ?? other?.row ?? null;
    if (owner) mixedOwners.add(owner.id);
  }
  for (const row of input.loanRows) {
    // A transfer into the loan account reduces the debt (the loan account is negative while it is owed).
    if (row.amount <= 0 || !row.transferId || row.date <= from || isPostingMarker(row.importedId) || excluded.has(row.id)) continue;
    const other = bank.get(row.transferId);
    const owner = other?.parent ?? other?.row ?? null;
    if (!owner) {
      payments.set(row.id, { id: row.id, kind: "transfer", date: row.date, amountMinor: row.amount, row, loanRows: [row], sideUnknown: true });
      continue;
    }
    if (excluded.has(owner.id)) continue;
    if (other?.parent && paysOtherLoans(other.parent, loanIds, accountOfPayee, input.accountKinds)) {
      const legs = other.parent.splitLines.flatMap((l) => (l.transferId && loanIds.has(l.transferId) ? [l.transferId] : [])).sort();
      if (legs.some((id) => ignored.has(id))) continue;
      const id = legs.find((leg) => !excluded.has(leg)) ?? row.id;
      const amountMinor = (payments.get(id)?.amountMinor ?? 0) + row.amount;
      const line = { ...other.row, date: owner.date, amount: -amountMinor, cleared: owner.cleared, reconciled: owner.reconciled, notes: other.row.notes || owner.notes, isParent: false, isChild: true, parentId: owner.id, splitLines: [] };
      payments.set(id, { id, kind: "transfer", date: owner.date, amountMinor, row: line, loanRows: [...(payments.get(id)?.loanRows ?? []), row], combined: { expenseMinor: Math.max(0, -other.parent.splitLines.reduce((sum, l) => sum + (l.transferId ? 0 : l.amount), 0)) }, ...(mixedOwners.has(owner.id) ? { mixed: true } : {}) });
      continue;
    }
    const existing = payments.get(owner.id);
    if (existing) { existing.loanRows.push(row); continue; }
    if (other?.parent) {
      const split = readSplit(other.parent, loanIds);
      payments.set(owner.id, { id: owner.id, kind: split ? "split" : "transfer", date: owner.date, amountMinor: Math.abs(owner.amount), row: owner, loanRows: [row], ...(split ? { split } : {}), ...(mixedOwners.has(owner.id) ? { mixed: true } : {}) });
    } else {
      payments.set(owner.id, { id: owner.id, kind: "transfer", date: owner.date, amountMinor: Math.abs(owner.amount), row: owner, loanRows: [row], ...(mixedOwners.has(owner.id) ? { mixed: true } : {}) });
    }
  }
  // Saved as interest only: found by Bench's own record, since no row in the loan account leads to it.
  for (const row of input.bankRows) {
    if (!interestOnly.has(row.id) || row.accountId === loanId || row.amount >= 0 || row.transferId || row.isChild || row.date <= from || payments.has(row.id) || excluded.has(row.id)) continue;
    payments.set(row.id, { id: row.id, kind: "interest", date: row.date, amountMinor: Math.abs(row.amount), row, loanRows: [] });
  }
  if (input.rules.length) {
    for (const row of input.bankRows) {
      // A payment already split in Actual belongs to whatever its lines say (another loan, say), never to a rule.
      if (row.accountId === loanId || row.amount >= 0 || row.transferId || row.isChild || row.isParent || row.date <= from || row.date > input.today || payments.has(row.id) || excluded.has(row.id) || isPostingMarker(row.importedId)) continue;
      if (input.rules.some((rule) => ruleMatches(rule, ruleRow(row)))) payments.set(row.id, { id: row.id, kind: "rule", date: row.date, amountMinor: Math.abs(row.amount), row, loanRows: [] });
    }
  }
  return [...payments.values()].sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id));
}

type Allocation = { interestMinor: number; principalMinor: number; balanceAfterMinor: number; unpaidInterestMinor: number };

/**
 * Per-period interest along what really happened (design 06 §1.3): an installment's interest is the rate times the
 * tracked balance at the start of its contractual period. Its principal counts on its contractual due date, extra
 * principal and other balance changes on their own dates, so the order payments arrive in never changes a period's
 * interest. Interest a payment didn't cover is carried to the next installment, as the daily allocator does.
 */
type ChangeKind = "installment" | "extra" | "reset" | "correction";

class PeriodicTracker {
  private changes: { date: string; deltaMinor: number; kind: ChangeKind }[] = [];
  private carriedInterestMinor = 0;
  /** The sub-minor remainder kept under `carry-full-precision`, as the engine keeps it. */
  private remainder: Dec = DEC_ZERO;
  /** Interest left unpaid after each installment, by due date. */
  private readonly unpaidAfter = new Map<string, number>();
  private readonly rates;
  private readonly ppy: number;
  private readonly periodStart: Map<string, string>;
  constructor(private readonly model: LoanModelSnapshot, private readonly opening: { date: string; principalMinor: number }, dues: readonly Due[], remainder: string | null = null) {
    if (remainder && model.profile.rounding.balancePrecision === "carry-full-precision") this.remainder = dec(remainder);
    this.rates = rateTable(model.rates);
    this.ppy = paymentsPerYear(model.profile.repaymentFrequency) ?? 12;
    this.periodStart = new Map(dues.map((d, i) => [d.date, i === 0 ? model.terms.openingDate : dues[i - 1].date]));
  }
  /** The tracked principal at the end of `date` (minor units). */
  balanceAt(date: string): number {
    return this.changes.reduce((sum, c) => (c.date <= date ? sum + c.deltaMinor : sum), this.opening.principalMinor);
  }
  get balanceMinor(): number {
    return this.changes.reduce((sum, c) => sum + c.deltaMinor, this.opening.principalMinor);
  }
  /** Balance changes after `date` that are not installments: what a projection restarting then must replay. */
  changesAfter(date: string): { date: string; deltaMinor: number; kind: ChangeKind }[] {
    return this.changes.filter((c) => c.kind !== "installment" && c.date > date).map(({ date: d, deltaMinor, kind }) => ({ date: d, deltaMinor, kind }));
  }
  /** Interest left unpaid by the installment due on `date` (0 when none was paid then). */
  unpaidAfterDue(date: string): number {
    return this.unpaidAfter.get(date) ?? 0;
  }
  /** The period's interest exactly (with the kept remainder) and as posted. */
  private periodInterest(due: Due): { exact: Dec; posted: number } | null {
    const start = this.periodStart.get(due.date) ?? due.date;
    const rate = this.rates.rateOn(start);
    if (!rate) return null;
    const digits = this.model.currency.minorDigits;
    const exact = add(periodInterestAt(this.model.profile.rateQuote, rate, this.ppy, fromMinor(Math.max(0, this.balanceAt(start)), digits), WORKING_SCALE, "half-even"), this.remainder);
    return { exact, posted: toMinor(round(exact, digits, this.model.profile.rounding.interestPostingRounding), digits, "down") };
  }
  /** The period's own posted interest, without interest carried in (minor units). */
  periodInterestMinor(due: Due): number {
    return this.periodInterest(due)?.posted ?? due.interestMinor;
  }
  /** Interest carried in now travels elsewhere (with overdue installments): the next installment no longer owes it. */
  dropCarried(): void {
    this.carriedInterestMinor = 0;
  }
  /** The installment's interest on the tracked balance at the start of its period, plus interest carried in. */
  interestFor(due: Due): number {
    const interest = this.periodInterest(due);
    return (interest ? interest.posted : due.interestMinor) + this.carriedInterestMinor;
  }
  repayment(due: Due, amountMinor: number, appliedInterestMinor: number | undefined, feesMinor: number): Allocation {
    const period = this.periodInterest(due);
    const owedInterest = appliedInterestMinor ?? this.interestFor(due);
    const available = Math.max(0, amountMinor - feesMinor);
    const interest = Math.min(owedInterest, available);
    const unpaid = owedInterest - interest;
    const principal = Math.max(0, Math.min(this.balanceMinor, available - interest));
    this.carriedInterestMinor = appliedInterestMinor === undefined ? unpaid : 0;
    this.unpaidAfter.set(due.date, this.carriedInterestMinor);
    if (period && this.model.profile.rounding.balancePrecision === "carry-full-precision") this.remainder = sub(period.exact, fromMinor(period.posted, this.model.currency.minorDigits));
    this.changes.push({ date: due.date, deltaMinor: -principal, kind: "installment" });
    return { interestMinor: interest, principalMinor: principal, balanceAfterMinor: this.balanceMinor, unpaidInterestMinor: unpaid };
  }
  extra(date: string, amountMinor: number): void {
    this.changes.push({ date, deltaMinor: -Math.min(amountMinor, this.balanceMinor), kind: "extra" });
  }
  reset(date: string, principalMinor: number, kind: "reset" | "correction"): void {
    this.changes.push({ date, deltaMinor: principalMinor - this.balanceMinor, kind });
  }
}

/** Interest from what really happened: daily loans on actual dates, per-period loans on their contractual periods. */
class Allocator {
  private allocator: ObservedRepaymentAllocator | null;
  private periodic: PeriodicTracker | null;
  private dailyBalanceMinor: number;
  /** Daily loans: the principal after each event, by date, for a progressive basis set at a past date. */
  private readonly dailyHistory: { date: string; balanceMinor: number }[] = [];
  private readonly openingMinor: number;
  /**
   * Daily loans with interest charged on its own day: the charge dates, and how much of the interest accrued since the
   * last repayment was charged by the last charge date settled. The engine has the next repayment pay what was charged.
   */
  private readonly charges: string[] | null;
  private chargedMinor = 0;
  private settledThrough = "";
  private lastRepaymentDate: string;
  /**
   * Whether a charge on a repayment day comes before the repayment, so that repayment pays it (repayments at the end of
   * the day, or counting from the next day), as the engine orders the day. Otherwise the next repayment pays it.
   */
  readonly chargeFirst: boolean;
  /** Whether the charge on `c` is paid by a repayment on `date` rather than by one on `previous`. */
  private paidBy(c: string, previous: string, date: string): boolean {
    return this.chargeFirst ? c > previous && c <= date : c >= previous && c < date;
  }
  /** `remainder`: per-period loans, the contract's sub-minor remainder at a calculated opening. */
  constructor(model: LoanModelSnapshot, opening: { date: string; principalMinor: number; accruedInterestMinor?: number }, dues: readonly Due[], remainder: string | null = null) {
    this.dailyBalanceMinor = opening.principalMinor;
    this.openingMinor = opening.principalMinor;
    this.lastRepaymentDate = opening.date;
    const created = createObservedRepaymentAllocator({ model, opening });
    this.allocator = created.ok ? created.allocator : null;
    this.periodic = this.allocator ? null : new PeriodicTracker(model, opening, dues, remainder);
    this.charges = this.allocator && dues.length ? chargeDates(model, addDays(opening.date, 1), dues.at(-1)!.date) : null;
    const order = dayStepOrder(model.profile.eventOrder);
    this.chargeFirst = model.profile.repaymentEffectiveTiming === "next-calendar-day" || order.indexOf("scheduled-repayment") > order.indexOf("charge");
  }
  get daily() { return this.allocator !== null; }
  /** Daily interest charged on its own day: the engine's repayment pays the interest charged since the last one. */
  get separateCharges() { return this.charges !== null; }
  /** Daily loans: the date of the last repayment applied (the opening date before any). */
  get lastRepaidOn(): string { return this.lastRepaymentDate; }
  get balanceMinor(): number { return this.periodic ? this.periodic.balanceMinor : this.dailyBalanceMinor; }
  /** The calculated principal at the end of `date`. */
  balanceAt(date: string): number {
    if (this.periodic) return this.periodic.balanceAt(date);
    return this.dailyHistory.filter((h) => h.date <= date).at(-1)?.balanceMinor ?? this.openingMinor;
  }
  changesAfter(date: string): { date: string; deltaMinor: number; kind: ChangeKind }[] { return this.periodic ? this.periodic.changesAfter(date) : []; }
  /** Per-period loans: interest the installment due on `date` left unpaid. */
  unpaidAfterDue(date: string): number { return this.periodic ? this.periodic.unpaidAfterDue(date) : 0; }
  /** Per-period loans: the installment's own period interest (0 for daily loans, whose interest runs on dates). */
  periodInterest(due: Due): number { return this.periodic ? this.periodic.periodInterestMinor(due) : 0; }
  /** Per-period loans: forget interest carried into the next installment (it is collected with the arrears). */
  dropCarriedInterest(): void { this.periodic?.dropCarried(); }
  private record(date: string) { this.dailyHistory.push({ date, balanceMinor: this.dailyBalanceMinor }); }
  /** Note the charges a repayment on `date` would pay, before anything happens on that day. */
  private settle(date: string) {
    if (!this.charges) return;
    for (const c of this.charges) {
      if (c <= this.settledThrough) continue;
      if (this.chargeFirst ? c > date : c >= date) break;
      if (!this.paidBy(c, this.lastRepaymentDate, date)) continue;
      this.chargedMinor = this.accruedTo(c);
      this.settledThrough = c;
    }
  }
  /**
   * Whether the lender's rows already hold all the interest the installment due on `due` pays: every charge for it
   * (after the one on `from`) is dated by `today` and Actual holds as many of the lender's interest rows since the last
   * repayment (`postedRows`). Quarterly repayments with monthly charges, say, or a charge row not imported yet.
   */
  chargesPostedFor(from: string, due: string, today: string, postedRows: number): boolean {
    const scheduled = this.charges?.filter((c) => this.paidBy(c, from, due)) ?? [];
    return scheduled.every((c) => c <= today) && postedRows >= scheduled.length;
  }
  /** Of the interest owed since the last repayment, the part charged by the end of `date` (0 unless charged on its own day). */
  chargedBy(date: string): number {
    if (!this.charges) return 0;
    const last = this.charges.filter((c) => c <= date && (this.chargeFirst ? c > this.lastRepaymentDate : c >= this.lastRepaymentDate)).at(-1);
    return last === undefined ? 0 : last > this.settledThrough ? this.accruedTo(last) : this.chargedMinor;
  }
  private take(row: AllocatedRepayment): Allocation {
    this.dailyBalanceMinor = row.balanceAfterMinor;
    return { interestMinor: row.interestMinor, principalMinor: row.principalMinor, balanceAfterMinor: row.balanceAfterMinor, unpaidInterestMinor: row.unpaidInterestMinor ?? 0 };
  }
  preview(due: Due, paidDate: string, amountMinor: number, feesMinor: number): number | null {
    if (this.periodic) return this.periodic.interestFor(due);
    const result = this.allocator!.preview({ dueDate: due.date, paidDate, amountMinor, feesMinor });
    return result.ok ? result.row.interestMinor : null;
  }
  /** All the interest a payment on `paidDate` owes, however much it pays; null when it cannot be worked out. */
  interestOwed(due: Due, paidDate: string): number | null {
    if (this.periodic) return this.periodic.interestFor(due);
    const result = this.allocator!.preview({ dueDate: due.date, paidDate, amountMinor: Math.floor(Number.MAX_SAFE_INTEGER / 4) });
    return result.ok ? result.row.interestMinor : null;
  }
  repayment(due: Due, paidDate: string, amountMinor: number, appliedInterestMinor?: number, appliedFeesMinor?: number): Allocation | null {
    const fees = appliedFeesMinor ?? due.feesMinor;
    if (this.periodic) return this.periodic.repayment(due, amountMinor, appliedInterestMinor, fees);
    this.settle(paidDate);
    const pushed = this.allocator!.push({ dueDate: due.date, paidDate, amountMinor, feesMinor: fees <= amountMinor ? fees : 0, ...(appliedInterestMinor !== undefined ? { appliedInterestMinor } : {}) });
    if (!pushed.ok) return null;
    this.chargedMinor = 0;
    this.lastRepaymentDate = paidDate;
    // A payment beyond what is owed pays the loan off: its principal stops at the balance and the rest is interest.
    const taken = pushed.row.balanceAfterMinor < 0
      ? this.take({ ...pushed.row, principalMinor: pushed.row.principalMinor + pushed.row.balanceAfterMinor, interestMinor: pushed.row.interestMinor - pushed.row.balanceAfterMinor, balanceAfterMinor: 0 })
      : this.take(pushed.row);
    this.record(paidDate);
    return taken;
  }
  extra(date: string, amountMinor: number): void {
    if (this.periodic) { this.periodic.extra(date, amountMinor); return; }
    this.settle(date);
    const pushed = this.allocator!.push({ dueDate: date, paidDate: date, amountMinor: Math.min(amountMinor, this.dailyBalanceMinor), extra: true });
    if (pushed.ok) this.dailyBalanceMinor = pushed.row.balanceAfterMinor;
    this.record(date);
  }
  /** Interest accrued since the last payment up to `date` (as a payment on that day would carry). */
  accruedTo(date: string): number {
    if (!this.allocator) return 0;
    const peek = this.allocator.preview({ dueDate: date, paidDate: date, amountMinor: Math.floor(Number.MAX_SAFE_INTEGER / 4) });
    return peek.ok ? peek.row.interestMinor : 0;
  }
  /**
   * Something that changes the balance without being a repayment: a draw or a capitalized fee (`reset`), or Actual's
   * balance accepted or adjusted (`correction`). Carry on from there.
   */
  reset(date: string, principalMinor: number, kind: "reset" | "correction" = "reset"): Allocator {
    if (this.periodic) { this.periodic.reset(date, principalMinor, kind); return this; }
    this.settle(date);
    if (this.allocator!.setBalance(date, principalMinor).ok) this.dailyBalanceMinor = principalMinor;
    this.record(date);
    return this;
  }
}

const NOTE_OPENING = "Opening adjustment";

/** What building a write needs to know about the loan. */
export function proposalContext(debt: TrackingDebt, accounts: ProposalContext["accounts"], transferPayeeByAccount: ProposalContext["transferPayeeByAccount"]): ProposalContext {
  return {
    budgetSyncId: debt.budgetSyncId, debtId: debt.id, liabilityAccountId: debt.liabilityAccountId, accounts, transferPayeeByAccount,
    loanPaymentCategoryId: debt.loanPaymentCategoryId, interestCategoryId: debt.interestCategoryId, feeCategoryId: debt.feeCategoryId,
    principalNoteSuffix: debt.principalNoteSuffix, interestNoteSuffix: debt.interestNoteSuffix,
  };
}

/**
 * Whether Bench's calculation agrees with what Actual holds: no installment waiting on a drift decision, and the balance
 * Bench expects by today within the loan's own tolerance of the loan account. The Repayments tab and Financial Insights
 * both ask this one question.
 */
export function trackingAgrees(result: Extract<TrackingResult, { ok: true }>, toleranceMinor: number | undefined): boolean {
  const driftNeedsReview = result.installments.some((inst) => inst.checkKind === "drift" && inst.status === "check");
  return !driftNeedsReview && Math.abs(result.figures.differenceMinor) <= (toleranceMinor ?? 100);
}

export function planTracking(input: TrackingInput): TrackingResult {
  const { debt, model, today } = input;
  const digits = model.currency.minorDigits;
  // Actual keeps amounts in hundredths; until Bench converts at that boundary, tracking is for 2-decimal currencies only.
  if (digits !== 2) return { ok: false, message: `Tracking in Actual works with 2-decimal currencies for now; this loan uses ${digits}. The calculation in Terms & Schedule is not affected.` };
  const money = (minor: number) => fmt(minor, digits);
  const schedule = contractSchedule(model, addDays(today, 800));
  if (!schedule.ok) return { ok: false, message: `The loan cannot be calculated: ${schedule.message}` };
  const dues = schedule.dues;
  const start = dues.find((d) => d.date >= debt.trackingStartDueDate);
  if (!start) return { ok: false, message: "The tracking start is after the loan's last installment." };
  const previous = dues[start.no - 2] ?? null;
  const calculatedOpening = { date: previous?.date ?? model.terms.openingDate, principalMinor: previous ? previous.balanceAfterMinor : model.terms.openingPrincipalMinor };
  const statement = input.openingStatement && input.openingStatement.date <= start.date ? input.openingStatement : null;
  const opening = statement ? { date: statement.date, principalMinor: statement.principalMinor } : calculatedOpening;
  const windowFrom = calculatedOpening.date;

  // ── The loan account, classified ──
  const loanRows = [...input.loanRows].filter((r) => !r.isChild).sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id));
  const entries = new Map(input.entries.map((e) => [e.actualTransactionId, e]));

  // What a row that adds to the debt is, when the user hasn't said: the loan arriving (a transfer near the loan's start),
  // an opening balance, or a later draw or charge. The Loan Ledger shows the same suggestions.
  const loanStart = model.terms.openingDate;
  // With the lender's interest rows in the account, a row after the loan arrived by transfer is the lender's charge, not
  // an opening balance.
  const arrivedBy = debt.representation === "lender-charged" ? loanRows.find((r) => r.amount < 0 && r.transferId && Math.abs(daysBetween(loanStart, r.date)) <= 31) ?? null : null;
  const firstNonTransferDebt = loanRows.find((r) => r.amount < 0 && !r.transferId && !isPostingMarker(r.importedId) && !(arrivedBy && r.date >= arrivedBy.date));
  const isStartingBalance = (r: SyncSourceTransaction) => !r.transferId && (r.payeeName ?? "").trim().toLowerCase() === "starting balance";
  const suggestedDebtType = (r: SyncSourceTransaction): EntryType => r.transferId
    ? (Math.abs(daysBetween(loanStart, r.date)) <= 31 ? "loan-received" : "draw")
    : isStartingBalance(r) || (r === firstNonTransferDebt && r.date <= start.date) ? "opening-balance"
      : debt.representation === "lender-charged" ? "interest-charged" : "unclassified";
  // The row that brings the loan into the account, on or before the first tracked installment: part of the opening
  // position, never a draw in the tracked period (else the loan would be counted twice).
  const isOpeningRow = (r: SyncSourceTransaction) => {
    if (r.amount >= 0 || r.date > start.date || isPostingMarker(r.importedId)) return false;
    const type = entries.get(r.id)?.entryType ?? suggestedDebtType(r);
    return type === "loan-received" || type === "opening-balance";
  };

  // ── Payments, lined up against the installments ──
  const payments = findPayments(input, windowFrom);
  const cleared = clearedSpans(loanRows, today, debt.toleranceMinor);
  const paidOffOn = cleared.at(-1)?.reopenedOn === null ? cleared.at(-1)!.clearedOn : null;
  /** Nothing was owed on `date`: it falls after a clearing, up to the draw or charge that reopened the loan. */
  const whileCleared = (date: string) => cleared.some((c) => date > c.clearedOn && (c.reopenedOn === null || date <= c.reopenedOn));
  /** The clearing that paid an installment due on `date` (the first on or after it), even if the loan reopened later. */
  const clearingFor = (date: string) => cleared.find((c) => c.clearedOn >= date)?.clearedOn ?? null;
  const byId = new Map(payments.map((p) => [p.id, p]));
  const interestEntryOf = new Set(input.entries.filter((e) => e.entryType === "interest-payment").map((e) => e.actualTransactionId));
  const paymentOfRow = new Map<string, string>();
  for (const p of payments) { paymentOfRow.set(p.id, p.id); for (const r of p.loanRows) paymentOfRow.set(r.id, p.id); }
  // While the loan is cleared nothing is due, except the first installment after the clearing, which it may have paid early.
  const firstWhileCleared = new Set(cleared.map((c) => dues.find((d) => d.date > c.clearedOn)?.date ?? ""));
  // A payment's match by hand is the one saved on the row choosing a payment writes (its loan-side row, else its own
  // row): one per payment, so a match left on a sibling row by an earlier choice never takes effect too.
  const pinnedPaymentOf = (e: (typeof input.entries)[number]): string | null => {
    const paymentId = e.installmentDueDate ? paymentOfRow.get(e.actualTransactionId) : undefined;
    const payment = paymentId ? byId.get(paymentId) : undefined;
    // An interest-only decision is saved on the payment itself, and says which installment it pays.
    if (payment && interestEntryOf.has(payment.id)) return e.entryType === "interest-payment" && e.actualTransactionId === payment.id ? payment.id : null;
    return payment && (payment.loanRows[0] ?? payment.row).id === e.actualTransactionId ? payment.id : null;
  };
  // An installment a payment is explicitly matched to stays, so its match does too.
  const pinnedDues = new Set(input.entries.flatMap((e) => (pinnedPaymentOf(e) ? [e.installmentDueDate!] : [])));
  let tracked = dues.filter((d) => d.no >= start.no && (!whileCleared(d.date) || firstWhileCleared.has(d.date) || pinnedDues.has(d.date)));
  // One more upcoming installment is lined up than is shown: a payment made early may already cover the next one, and
  // then the one after it is the Upcoming row.
  const upcomingCandidates = tracked.filter((d) => d.date > today).slice(0, UPCOMING_SHOWN + 1).map((d) => d.date);
  // A later installment a payment is matched to by hand is lined up too, however far ahead.
  let aligned = tracked.filter((d) => d.date <= today || upcomingCandidates.includes(d.date) || pinnedDues.has(d.date));
  // A payment the user marked "Extra principal" is extra principal, whatever installment it is near.
  const markedExtra = new Set(payments.filter((p) => !p.mixed && p.loanRows.some((r) => entries.get(r.id)?.entryType === "extra-principal")).map((p) => p.id));
  const pins: AlignPin[] = input.entries.flatMap((e) => {
    const paymentId = pinnedPaymentOf(e);
    return paymentId && !markedExtra.has(paymentId) && aligned.some((d) => d.date === e.installmentDueDate) ? [{ key: e.installmentDueDate!, paymentId }] : [];
  });
  // A shared split's expense lines may hold this loan's interest, so they can complete one installment, never pay a second.
  // Where the lender charges interest into the account, the loan's own lines are the whole payment.
  const matchedMinor = (p: Payment): number => {
    if (!p.combined?.expenseMinor || debt.representation === "lender-charged" || !aligned.length) return p.amountMinor;
    const nearest = aligned.reduce((best, d) => (Math.abs(daysBetween(d.date, p.date)) < Math.abs(daysBetween(best.date, p.date)) ? d : best));
    return p.amountMinor + Math.min(p.combined.expenseMinor, Math.max(0, nearest.scheduledMinor - p.amountMinor));
  };
  const align = (withPins: AlignPin[]) => alignPayments(
    { dues: aligned.map((d) => ({ key: d.date, date: d.date, expectedMinor: d.scheduledMinor, upcoming: d.date > today })), payments: payments.filter((p) => !markedExtra.has(p.id)).map((p) => ({ id: p.id, date: p.date, amountMinor: matchedMinor(p) })), pins: withPins },
    { toleranceMinor: debt.toleranceMinor, formatMinor: money },
  );
  let alignment = align(pins);
  // A payment matched by hand to an upcoming installment while an earlier upcoming one is unpaid would leave that one
  // never scheduled (the projection restarts after the last paid installment): in due-date order, each such payment
  // pays the earliest upcoming installment nothing else has paid, anywhere in the schedule.
  // One pin per installment, the last as alignPayments keeps it (a payment's rows can each carry the same match).
  const futurePins = [...new Map(pins.filter((p) => p.key > today).map((p) => [p.key, p] as const)).values()].sort((a, b) => a.key.localeCompare(b.key));
  const pinnedPayments = new Set(futurePins.map((p) => p.paymentId));
  const paidOtherwise = new Set(alignment.dues.filter((d) => d.key > today && d.payment && !pinnedPayments.has(d.payment.id)).map((d) => d.key));
  const open = tracked.filter((d) => d.date > today && !paidOtherwise.has(d.date)).map((d) => d.date);
  const repinned = futurePins.map((p, i) => (open[i] && open[i] < p.key ? { ...p, key: open[i] } : p));
  if (repinned.some((p, i) => p !== futurePins[i])) {
    const keys = new Set(repinned.map((p) => p.key));
    aligned = tracked.filter((d) => aligned.includes(d) || keys.has(d.date));
    alignment = align([...pins.filter((p) => p.key <= today), ...repinned]);
  }
  const pairOf = new Map(alignment.dues.map((d) => [d.key, d]));
  if (cleared.length) tracked = tracked.filter((d) => !whileCleared(d.date) || !!pairOf.get(d.date)?.payment);
  /** An installment due by a clearing with no payment of its own: the payoff paid it. */
  const paidByPayoff = (d: { date: string }) => !pairOf.get(d.date)?.payment && clearingFor(d.date) !== null;
  // Shown: the covered upcoming installments, the first one nothing has paid, and any later one a payment already paid.
  const firstOpenUpcoming = upcomingCandidates.findIndex((date) => !pairOf.get(date)?.payment);
  const shownUpcoming = new Set([
    ...(firstOpenUpcoming === -1 ? upcomingCandidates : upcomingCandidates.slice(0, firstOpenUpcoming + 1)),
    ...aligned.filter((d) => d.date > today && pairOf.get(d.date)?.payment).map((d) => d.date),
  ]);
  const paidBy = new Map(alignment.dues.flatMap((d) => (d.payment ? [[d.payment.id, d.key] as const] : [])));
  // Only money that reached the loan account is extra principal; a payment a rule found but no installment took is
  // just something the rule matched (it never touched this loan).
  const extraPayments = [...alignment.extras.map((e) => byId.get(e.id)!).filter((p) => p && p.kind !== "rule" && p.kind !== "interest" && !p.mixed), ...payments.filter((p) => markedExtra.has(p.id) && !p.mixed)].sort((x, y) => x.date.localeCompare(y.date) || x.id.localeCompare(y.id));

  // Ledger events in the tracked window that change the balance without being an installment.
  const userType = (r: SyncSourceTransaction) => entries.get(r.id)?.entryType;
  const balanceEvents = loanRows.filter((r) => r.date > windowFrom && r.amount < 0 && r.date <= today && !isOpeningRow(r)).flatMap((r) => {
    const type = userType(r) ?? (r.transferId ? "draw" : debt.representation === "lender-charged" ? "interest-charged" : isPostingMarker(r.importedId) ? "adjustment" : null);
    return type === "draw" || type === "fee" || type === "interest-charged" || type === "adjustment" || type === "loan-received" ? [{ date: r.date, amountMinor: -r.amount, kind: type, row: r }] : [];
  });
  const positiveAdjustments = loanRows.filter((r) => r.date > windowFrom && r.amount > 0 && r.date <= today && (!r.transferId || userType(r) === "adjustment") && (isPostingMarker(r.importedId) || userType(r) === "adjustment") && !paymentOfRow.has(r.id));

  // Actual's balance before the first tracked installment. Each row counts once: in the opening position, or in the
  // tracked period walked below (a payment for a tracked installment made before its due date, a draw, a charge).
  const walked = new Set([...paymentOfRow.keys(), ...balanceEvents.map((b) => b.row.id), ...positiveAdjustments.map((a) => a.id)]);
  const actualAtStart = -loanRows.filter((r) => (r.date < start.date || isOpeningRow(r)) && !walked.has(r.id)).reduce((sum, r) => sum + r.amount, 0);

  // ── Walk the tracked window in date order ──
  const ctx = proposalContext(debt, input.accounts, input.transferPayeeByAccount);
  // Tracking that starts mid-loan from the calculated position also carries the contract's remainder from there.
  const openingRemainder = !statement ? previous?.carriedRemainder ?? null : null;
  let calc = new Allocator(model, opening, dues, openingRemainder);
  // Keep an independent calculation for cumulative drift checks. The working calculation follows recorded splits.
  let comparison = new Allocator(model, opening, dues, openingRemainder);
  // The calculated balance today: upcoming installments are planned after it, without changing it.
  let calculatedToday = opening.principalMinor;
  // Actual's own principal for recorded installments, to tell where Actual and the calculation part ways.
  let actualPrincipal = opening.principalMinor;
  let driftFlagged = false;
  /**
   * The lender charges interest into the loan account (its own rows there): repayments stay whole transfers, and each
   * one pays the interest the lender charged since the previous repayment (`lenderUnpaidMinor`), the rest principal.
   */
  const lenderCharged = debt.representation === "lender-charged";
  let lenderUnpaidMinor = 0;
  /** The lender's interest rows since the last repayment. */
  let lenderRows = 0;
  /**
   * Repayments split in Actual while daily interest is charged on its own dates: what the lender charged isn't in Actual,
   * and interest accrued since the previous payment is not it, so Bench proposes no split and offers no adjustment.
   */
  const chargesUnknown = !lenderCharged && model.profile.accrual !== "per-period" && model.profile.chargeFrequency !== "at-repayment";
  const CHARGES_UNKNOWN_NOTE = "Your lender charges interest on its own dates, and Bench can't see those charges, so it can't tell how much of this payment is interest. Record the split from your lender's statement in Actual. If the lender's interest rows are in the loan account, choose “Lender charges interest into the loan account” in Link to Actual.";
  /**
   * `sortDate` (default `date`) places the step; per-period installments never run before an earlier installment.
   * `unpaid` marks an installment due with no payment: nothing happened on its date, so it is never "the last real event".
   */
  type Step = { date: string; sortDate?: string; order: number; unpaid?: boolean; run: () => void };
  const steps: Step[] = [];
  const installments: Installment[] = [];
  const events: Extract<TrackingResult, { ok: true }>["events"] = [];
  for (const e of extraPayments) {
    if (e.date > today) continue;
    steps.push({ date: e.date, order: 1, run: () => { calc.extra(e.date, e.amountMinor); comparison.extra(e.date, e.amountMinor); actualPrincipal -= e.amountMinor; events.push({ date: e.date, kind: "extra-principal", amountMinor: e.amountMinor, rowId: e.loanRows[0]?.id ?? e.id }); } });
  }
  for (const b of balanceEvents) {
    // A lender's charge on a repayment day is paid by that repayment only when the day charges first (as the engine).
    const order = b.kind === "interest-charged" && !calc.chargeFirst ? 2.5 : 0;
    steps.push({ date: b.date, order, run: () => {
      const increase = b.kind === "interest-charged" ? 0 : b.amountMinor; // charged interest is paid by the repayments, not principal
      if (b.kind === "interest-charged") { lenderUnpaidMinor += b.amountMinor; lenderRows++; }
      const kind = b.kind === "adjustment" ? "correction" : "reset";
      calc = calc.reset(b.date, calc.balanceMinor + increase, kind); actualPrincipal += increase;
      comparison = comparison.reset(b.date, comparison.balanceMinor + increase, kind);
      events.push({ date: b.date, kind: b.kind === "loan-received" ? "draw" : b.kind, amountMinor: b.amountMinor, rowId: b.row.id });
    } });
  }
  for (const a of positiveAdjustments) {
    steps.push({ date: a.date, order: 0, run: () => { calc = calc.reset(a.date, Math.max(0, calc.balanceMinor - a.amount), "correction"); comparison = comparison.reset(a.date, Math.max(0, comparison.balanceMinor - a.amount), "correction"); actualPrincipal -= a.amount; events.push({ date: a.date, kind: "adjustment", amountMinor: -a.amount, rowId: a.id }); } });
  }
  // A restart on the day of a recorded installment settles that installment (Actual accepted from there).
  const anchorOn = new Map<string, number>();
  for (const anchor of input.anchors ?? []) {
    if (anchor.date <= windowFrom || anchor.date > today) continue;
    anchorOn.set(anchor.date, anchor.principalMinor);
    steps.push({ date: anchor.date, order: 3, run: () => { calc = calc.reset(anchor.date, anchor.principalMinor, "correction"); comparison = comparison.reset(anchor.date, anchor.principalMinor, "correction"); actualPrincipal = anchor.principalMinor; driftFlagged = false; } });
  }
  // Recorded and planned splits run in the order the money moved. Per-period interest belongs to contractual periods, so
  // there an installment paid before an earlier one waits for it: each period's interest sees the principal before it.
  let installmentAfter = "";
  for (const due of tracked) {
    if (due.date > today && !shownUpcoming.has(due.date)) continue;
    const pair = pairOf.get(due.date);
    const payment = pair?.payment ? byId.get(pair.payment.id) ?? null : null;
    const date = payment?.date ?? due.date;
    const sortDate = calc.daily || date >= installmentAfter ? date : installmentAfter;
    installmentAfter = sortDate;
    steps.push({ date, sortDate, order: 2, unpaid: !payment, run: () => installments.push(planInstallment(due, payment, pair?.reasons.some((r) => r.code === "another-candidate") ?? false)) });
  }
  // Stable: installments placed on the same day keep their contractual order.
  steps.sort((a, b) => (a.sortDate ?? a.date).localeCompare(b.sortDate ?? b.date) || a.order - b.order);

  /**
   * Missed installments a later payment covers: one that pays about N installments (`covers-missed`) covers the N - 1
   * unpaid ones right before it. Keyed by the missed due date, with the covering installment's due date.
   */
  const coveredBy = new Map<string, string>();
  tracked.forEach((d, i) => {
    const pair = pairOf.get(d.date);
    if (!pair?.payment || !pair.reasons.some((r) => r.code === "covers-missed")) return;
    let left = Math.round(pair.payment.amountMinor / Math.max(1, pair.expectedMinor)) - 1;
    for (let j = i - 1; j >= 0 && left > 0 && !pairOf.get(tracked[j].date)?.payment; j--, left--) coveredBy.set(tracked[j].date, d.date);
  });
  /**
   * Overdue: installments due by today with no payment, unless a later payment covers them (a double payment). They
   * stay owed beside the unchanged schedule; the projection collects them (`AnchorArrears`).
   */
  const overdueDues = tracked.filter((d) => d.date <= today && !pairOf.get(d.date)?.payment && !coveredBy.has(d.date) && !paidByPayoff(d));
  const lastOverdue = overdueDues.at(-1) ?? null;
  const isMissing = (d: Due) => addDays(d.date, debt.missingGraceDays) < today;
  /** Daily loans: the interest accrued up to the last overdue due date that is not already in the charged balance. */
  let overdueInterestMinor = 0;
  /** Daily loans: the overdue interest accrued up to each overdue due date, since the last real payment. */
  const overdueInterestThrough = new Map<string, number>();
  /** The arrears once known (after the last real event), and whether the planned installments have taken them. */
  let arrearsAtRestart: AnchorArrears | null = null;
  let arrearsPlanned = false;
  /** Daily loans: overdue interest the next planned installment must not pay again (it is paid with the arrears). */
  let overdueInterestToSkip = 0;

  /**
   * What an installment is expected to cost after what really happened (design 06 §1.3). A level payment stays the
   * payment in force; a principal-based method pays its scheduled principal plus interest on the tracked balance.
   */
  const principalBased = model.profile.amortization === "constant-principal" || model.profile.amortization === "progressive-principal";
  const previousDueDate = (due: Due) => dues[due.no - 2]?.date ?? model.terms.openingDate;
  function expectedFor(due: Due): number {
    return expectedParts(due).amountMinor;
  }
  /**
   * The expected amount, and the interest in it when it is known as a charge: daily interest charged on its own day is
   * paid by the next repayment, from the lender's own interest row once it is in Actual, else as the contract charges it.
   * Otherwise (`chargedInterestMinor` null) the interest on the tracked balance.
   */
  function expectedParts(due: Due): { amountMinor: number; chargedInterestMinor: number | null } {
    if (!principalBased) return { amountMinor: due.scheduledMinor, chargedInterestMinor: null };
    const charged = calc.separateCharges
      ? lenderCharged && lenderUnpaidMinor > 0 && calc.chargesPostedFor(previousDueDate(due), due.date, today, lenderRows) ? lenderUnpaidMinor : Math.max(due.scheduledMinor - due.feesMinor - (due.scheduledPrincipalMinor ?? due.principalMinor), 0)
      : null;
    // Interest since the last real payment that the overdue installments' collection already pays is not this one's.
    const own = charged === null && overdueInterestToSkip > 0 ? Math.max(calc.accruedTo(due.date) - overdueInterestToSkip, 0) : null;
    const interest = charged ?? own ?? calc.preview(due, due.date, due.scheduledMinor, due.feesMinor) ?? due.interestMinor;
    return { amountMinor: Math.min(scheduledPrincipal(due), calc.balanceMinor) + interest + due.feesMinor, chargedInterestMinor: charged };
  }
  /**
   * The contract's principal for an installment; after a progressive basis change, the tracked series'. None while
   * interest-only, except the final payment, which clears what is left.
   */
  function scheduledPrincipal(due: Due): number {
    if (due.interestOnly) return due.balanceAfterMinor === 0 ? calc.balanceMinor : 0;
    const contract = due.scheduledPrincipalMinor ?? due.principalMinor;
    const growth = progressiveGrowth(model);
    if (!growth) return contract;
    const basis = trackedProgressiveBasis(model, dues, due.date, (date) => calc.balanceAt(date));
    return basis ? progressivePrincipalFor(model, growth, { startNo: basis.startNo, first: dec(basis.firstPrincipalExact), source: "anchor" }, due.no) : contract;
  }

  /**
   * The calculator takes the assumed payment of the overdue installments before planning the next one, so that one's
   * split is its own: daily loans pay the overdue interest then principal on the collection date; per-period loans lower
   * the principal on that date (interest from the next period), the overdue interest being outside their periods.
   */
  function planArrears(arrears: AnchorArrears): void {
    if (!arrears.collect.length) return;
    // Each collection pays the overdue interest first; the principal it pays leaves the balance on its own date.
    let interestLeft = arrears.interestMinor;
    let principalLeft = arrears.principalMinor;
    let feesLeft = arrears.feesMinor ?? 0;
    for (const c of arrears.collect) {
      const interestPaid = Math.min(c.amountMinor, interestLeft);
      interestLeft -= interestPaid;
      // Overdue cash fees come next; they never touch the balance.
      const feesPaid = Math.min(c.amountMinor - interestPaid, feesLeft);
      feesLeft -= feesPaid;
      const principalPaid = Math.min(c.amountMinor - interestPaid - feesPaid, principalLeft);
      principalLeft -= principalPaid;
      if (principalPaid > 0) calc.extra(c.date, principalPaid);
    }
    if (calc.daily) {
      // The next installment's expected amount and split leave out the overdue interest (paid with the arrears).
      overdueInterestToSkip = arrears.interestMinor;
      if (lenderCharged) lenderUnpaidMinor = Math.max(lenderUnpaidMinor - arrears.interestMinor, 0);
    } else if (carriedInArrears) calc.dropCarriedInterest();
  }

  /**
   * Whether a payment is all interest, and what it then pays: the user said so (a saved decision), or it equals the
   * interest owed (inside an interest-only phase, within the loan's tolerance: the lender's own figure rarely matches to
   * the cent). Anything further from it is never assumed to be interest. A payment short by more than the tolerance leaves
   * the rest owed (`appliedMinor` undefined, so the calculation carries it).
   */
  function readInterestOnly(due: Due, payment: Payment): { feesMinor: number; owedMinor: number; appliedMinor: number | undefined; recorded: boolean } | null {
    if (payment.kind === "split") return null;
    const chosen = interestEntryOf.has(payment.id);
    if (!chosen && (chargesUnknown || due.balanceAfterMinor === 0)) return null;
    const lines = payment.kind === "interest" && payment.row.isParent ? payment.row.splitLines : null;
    // An off-budget payment has no categories, and the fee category may have changed since: then the contract's fee tells its line.
    const categorized = lines?.filter((l) => debt.feeCategoryId && l.categoryId === debt.feeCategoryId) ?? [];
    const feeLines = categorized.length ? categorized : lines?.filter((l) => due.feesMinor > 0 && Math.abs(l.amount) === due.feesMinor).slice(0, 1) ?? [];
    const feesMinor = lines ? feeLines.reduce((sum, l) => sum + Math.abs(l.amount), 0)
      : payment.kind === "interest" ? 0 : due.feesMinor;
    const available = payment.amountMinor - feesMinor;
    const owedMinor = calc.interestOwed(due, payment.date);
    if (owedMinor === null || available <= 0) return null;
    const gap = Math.abs(available - owedMinor);
    if (!chosen && (owedMinor <= 0 || gap > (due.interestOnly ? debt.toleranceMinor : 0))) return null;
    // Without the lender's charges Bench's figure proves nothing: the user's choice is what was charged.
    const short = owedMinor - available > debt.toleranceMinor && !chargesUnknown;
    const paying = input.accounts.find((a) => a.id === payment.row.accountId);
    const hasCategory = !!paying && (paying.offBudget || payment.row.categoryId !== null);
    // An expense already in place needs no write: saved as interest, or found by a rule with the interest category.
    const recorded = payment.kind !== "transfer" && (lines !== null || (chosen ? hasCategory : feesMinor === 0 && !!paying && !paying.offBudget && !!debt.interestCategoryId && payment.row.categoryId === debt.interestCategoryId));
    return { feesMinor, owedMinor, appliedMinor: short ? undefined : available, recorded };
  }

  function planInstallment(due: Due, payment: Payment | null, competing: boolean): Installment {
    // Overdue installments are assumed paid first (on or before the next upcoming one), so its expected amount and split
    // are its own: a principal-based amount must not hold the overdue interest again.
    if (!payment && due.date > today && arrearsAtRestart && !arrearsPlanned) { planArrears(arrearsAtRestart); arrearsPlanned = true; }
    const base = { no: due.no, dueDate: due.date, scheduledMinor: expectedFor(due), payment, feesMinor: 0, proposal: null, note: null } as const;
    if (!payment) {
      const upcoming = due.date > today;
      const missing = !upcoming && addDays(due.date, debt.missingGraceDays) < today;
      if (upcoming) {
        // Planned as paid on its due date for the scheduled amount, after everything that really happened.
        // The planned split pays the same interest the expected amount holds.
        const charged = expectedParts(due).chargedInterestMinor;
        // Daily interest since the last real payment still holds the overdue installments' interest, paid with the arrears.
        const ownInterest = overdueInterestToSkip > 0 ? Math.max(calc.accruedTo(due.date) - overdueInterestToSkip, 0) : undefined;
        overdueInterestToSkip = 0;
        // A lender that charges interest with each repayment posts this one's charge on its due date, so the plan pays at
        // least the interest owed by then, not only the lender rows already in Actual (none yet for a future date).
        const lenderOwn = lenderCharged && !calc.separateCharges
          ? ownInterest ?? (calc.daily ? calc.accruedTo(due.date) : calc.preview(due, due.date, base.scheduledMinor, due.feesMinor) ?? due.interestMinor)
          : 0;
        const plannedInterest = charged !== null ? Math.min(charged, Math.max(base.scheduledMinor - due.feesMinor, 0))
          : lenderCharged ? Math.min(Math.max(lenderUnpaidMinor, lenderOwn), Math.max(base.scheduledMinor - due.feesMinor, 0))
          : ownInterest !== undefined ? Math.min(ownInterest, Math.max(base.scheduledMinor - due.feesMinor, 0)) : undefined;
        const planned = calc.repayment(due, due.date, base.scheduledMinor, plannedInterest);
        if (plannedInterest !== undefined && planned && lenderCharged) { lenderUnpaidMinor = Math.max(lenderUnpaidMinor - plannedInterest, 0); lenderRows = 0; }
        return { ...base, status: "upcoming", principalMinor: planned?.principalMinor ?? due.principalMinor, interestMinor: planned?.interestMinor ?? due.interestMinor, calculatedInterestMinor: planned?.interestMinor ?? due.interestMinor, balanceAfterMinor: calc.balanceMinor, note: null };
      }
      const peek = calc.daily ? calc.accruedTo(due.date) : due.interestMinor;
      return { ...base, status: missing ? "missing" : "upcoming", principalMinor: due.principalMinor, interestMinor: peek, calculatedInterestMinor: peek, balanceAfterMinor: calc.balanceMinor, note: missing ? `No payment found by ${addDays(due.date, debt.missingGraceDays)}.` : "Due; waiting for the payment." };
    }
    // A split already in Actual: recorded as it is, unless Actual's balance has drifted from the calculation.
    if (payment.kind === "split" && payment.split) {
      const calculatedInterest = calc.preview(due, payment.date, payment.amountMinor, payment.split.feesMinor) ?? due.interestMinor;
      const recorded = calc.repayment(due, payment.date, payment.amountMinor, payment.split.interestMinor, payment.split.feesMinor);
      if (!recorded) return { ...base, status: "check", checkKind: "cannot-split", principalMinor: payment.split.principalMinor, interestMinor: payment.split.interestMinor, feesMinor: payment.split.feesMinor, calculatedInterestMinor: calculatedInterest, balanceAfterMinor: calc.balanceMinor, note: "Bench could not work out this payment's interest. Check the loan's terms and recorded split." };
      comparison.repayment(due, payment.date, payment.amountMinor);
      actualPrincipal -= payment.split.principalMinor;
      const accepted = anchorOn.get(payment.date);
      if (accepted !== undefined) { calc = calc.reset(payment.date, accepted, "correction"); comparison = comparison.reset(payment.date, accepted, "correction"); actualPrincipal = accepted; driftFlagged = false; }
      const drift = actualPrincipal - comparison.balanceMinor;
      // Without the lender's charges, Bench's own interest is no basis for adjusting a split.
      const drifting = !chargesUnknown && !driftFlagged && Math.abs(drift) > debt.toleranceMinor;
      if (drifting) driftFlagged = true;
      return {
        ...base, status: drifting ? "check" : "recorded", principalMinor: payment.split.principalMinor, interestMinor: payment.split.interestMinor, feesMinor: payment.split.feesMinor,
        calculatedInterestMinor: calculatedInterest, balanceAfterMinor: calc.balanceMinor,
        ...(drifting ? { checkKind: "drift" as const, note: `From here Actual's loan balance differs from the calculation by ${money(Math.abs(drift))}. If your lender works out interest another way (monthly rather than daily, say), set the calculation method in Terms & Schedule. Otherwise accept Actual's balance from here, or adjust this split to the calculation.` } : {}),
      };
    }
    // With the lender's own interest rows, the payment pays what was charged since the previous repayment.
    const lenderInterest = lenderCharged ? Math.min(lenderUnpaidMinor, Math.max(payment.amountMinor - due.feesMinor, 0)) : undefined;
    const lenderShortMinor = lenderCharged ? lenderUnpaidMinor - lenderInterest! : 0;
    const interestOnly = lenderCharged || payment.combined || payment.sideUnknown || payment.mixed ? null : readInterestOnly(due, payment);
    // The interest of a shared split may be in its expense lines: this loan's own line is then all principal.
    // Interest the lender charged is in the loan account already, so there only the loan's own line counts.
    const paidMinor = payment.amountMinor + (lenderCharged ? 0 : 1) * Math.min(payment.combined?.expenseMinor ?? 0, (calc.interestOwed(due, payment.date) ?? 0) + due.feesMinor);
    const allocated = interestOnly
      ? calc.repayment(due, payment.date, payment.amountMinor, interestOnly.appliedMinor, interestOnly.feesMinor)
      : calc.repayment(due, payment.date, paidMinor, lenderInterest);
    if (allocated && lenderInterest !== undefined) { lenderUnpaidMinor -= lenderInterest; lenderRows = 0; }
    if (!allocated) return { ...base, status: "check", checkKind: "cannot-split", principalMinor: 0, interestMinor: 0, calculatedInterestMinor: 0, balanceAfterMinor: calc.balanceMinor, note: "Bench could not work out this payment's interest. Check the loan's terms." };
    if (interestOnly) comparison.repayment(due, payment.date, payment.amountMinor, interestOnly.appliedMinor, interestOnly.feesMinor);
    else comparison.repayment(due, payment.date, paidMinor, allocated.interestMinor);
    // For drift, an installment still to record counts as its planned principal: its own write will set Actual right,
    // so only splits already in Actual can part Actual from the calculation.
    actualPrincipal -= allocated.principalMinor;
    const figures = { principalMinor: allocated.principalMinor, interestMinor: allocated.interestMinor, calculatedInterestMinor: interestOnly?.owedMinor ?? allocated.interestMinor, balanceAfterMinor: allocated.balanceAfterMinor };
    const check = (checkKind: NonNullable<Installment["checkKind"]>, note: string): Installment => ({ ...base, ...figures, status: "check", checkKind, note });
    // The user divides these: the fee the calculation took off stays a line of its own.
    const divide = (checkKind: "interest-only" | "short", note: string): Installment => ({ ...check(checkKind, note), feesMinor: due.feesMinor <= payment.amountMinor ? due.feesMinor : 0 });
    if (payment.mixed) return check("mixed-split", "The loan-side lines of this payment are classified differently (for example one is an Adjustment). Classify them the same way in the Loan Ledger, then refresh.");
    if (competing && !pins.some((p) => p.key === due.date)) {
      const alternatives = extraPayments.filter((e) => Math.abs(daysBetween(e.date, due.date)) <= 20 && Math.abs(e.amountMinor - due.scheduledMinor) <= Math.max(debt.toleranceMinor, due.scheduledMinor / 20));
      if (alternatives.length) return { ...check("competing", `${alternatives.length + 1} payments could be this installment. Choose the one that pays it.`), alternatives };
    }
    if (payment.sideUnknown) return check("side-unknown", "Bench can't see where this transfer was paid from. Refresh, or check the transfer in Actual.");
    if (lenderCharged) {
      // The lender's rows already hold the interest: the whole payment belongs in the loan account, never split.
      if (lenderShortMinor > 0) return check("short", `This payment doesn't cover the interest your lender charged (${money(lenderInterest! + lenderShortMinor)}); the rest is carried to the next installment.`);
      if (payment.kind === "transfer") return { ...base, ...figures, status: "recorded" };
      const converted = convertProposal(ctx, payment.row, due.date);
      return "ok" in converted ? check("cannot-split", converted.reason) : { ...base, ...figures, status: "unrecorded", proposal: converted };
    }
    if (payment.combined) {
      if (allocated.interestMinor === 0 && due.feesMinor === 0 && payment.combined.expenseMinor === 0) return { ...base, ...figures, status: "recorded" };
      return check("shared-split", payment.combined.expenseMinor > 0
        ? "This payment is part of a split shared with other loans, and Bench can't tell which loan its interest or fee lines belong to. Bench doesn't change shared splits."
        : "This payment is part of a split shared with other loans, so Bench doesn't divide it into principal and interest. If the interest is recorded in the loan account, choose “Lender charges interest into the loan account” in Link to Actual.");
    }
    if (interestOnly) {
      const { feesMinor, owedMinor } = interestOnly;
      const difference = allocated.interestMinor - owedMinor;
      const note = allocated.unpaidInterestMinor > 0 ? `Interest only. ${money(allocated.unpaidInterestMinor)} of the interest owed was not paid and is carried to the next installment.`
        : difference !== 0 ? `Interest only. The payment is ${money(Math.abs(difference))} ${difference > 0 ? "more" : "less"} than Bench calculates; the lender's figure is used.` : "Interest only: the loan balance doesn't change.";
      const parts = { ...figures, feesMinor, note };
      if (interestOnly.recorded) return { ...base, ...parts, status: "recorded" };
      if (payment.row.reconciled) return check("reconciled", "The payment is reconciled in Actual. Unlock it there to let Bench record it as interest.");
      const loanSide = payment.loanRows[0] ?? null;
      const problems = payment.kind === "transfer" ? loanSideProblems(ctx, payment.row, loanSide) : [];
      if (problems.length) return check("loan-side-changed", `The loan-side row of this transfer was changed in Actual (${problems.join("; ")}). Recording it as interest would delete it; undo those edits in Actual first.`);
      const proposal = interestProposal(ctx, payment.row, { feesMinor }, { dueDate: due.date, loanSide });
      return "ok" in proposal ? check("cannot-split", proposal.reason) : { ...base, ...parts, status: "unrecorded", proposal };
    }
    if (chargesUnknown) return due.interestOnly
      ? divide("interest-only", "This installment is interest only, and Bench can't see what your lender charged. Enter how much of the payment is principal; leave 0 when it is all interest.")
      : check("cannot-split", CHARGES_UNKNOWN_NOTE);
    if (allocated.unpaidInterestMinor > 0) return divide("short", `This payment doesn't cover the interest owed (${money(allocated.interestMinor + allocated.unpaidInterestMinor)}). Record it as interest; the rest is carried to the next installment.`);
    // Interest-free (or nothing accrued): a whole transfer is already right.
    if (allocated.interestMinor === 0 && due.feesMinor === 0) {
      if (payment.kind === "transfer") return { ...base, ...figures, status: "recorded" };
      const converted = convertProposal(ctx, payment.row, due.date);
      return "ok" in converted ? check("cannot-split", converted.reason) : { ...base, ...figures, status: "unrecorded", proposal: converted };
    }
    if (due.interestOnly && due.balanceAfterMinor !== 0) return divide("interest-only", `This installment is interest only, and the payment is ${money(allocated.principalMinor)} more than the interest Bench calculates. Enter how much of it is principal; 0 when it is all interest.`);
    if (payment.row.reconciled) return check("reconciled", "The payment is reconciled in Actual. Unlock it there to let Bench split it.");
    let loanSide: SyncSourceTransaction | null = null;
    if (payment.kind === "transfer") {
      loanSide = payment.loanRows[0] ?? null;
      const problems = loanSideProblems(ctx, payment.row, loanSide);
      if (problems.length) return check("loan-side-changed", `The loan-side row of this transfer was changed in Actual (${problems.join("; ")}). Splitting would replace it; undo those edits in Actual first.`);
    }
    const proposal = splitProposal(ctx, payment.row, { interestMinor: allocated.interestMinor, feesMinor: due.feesMinor <= payment.amountMinor - allocated.interestMinor ? due.feesMinor : 0 }, { dueDate: due.date, loanSide });
    if ("ok" in proposal) return check("cannot-split", proposal.reason);
    return { ...base, ...figures, feesMinor: due.feesMinor, status: "unrecorded", proposal };
  }

  let anchorDate = opening.date;
  // The engine schedules every contract date after its anchor, so an installment paid before its due date would be
  // scheduled (and paid) again. Restart from the last covered due date and carry the interest accrued since the
  // payment. Read at the last real event, before a later (upcoming) step moves the calculator on.
  const coveredThrough = alignment.dues.filter((d) => d.payment).map((d) => d.key).sort().at(-1) ?? null;
  let restartDate = anchorDate;
  let restartAccruedMinor = 0;
  let restartUnpaidMinor = 0;
  let lenderUnpaidToday = 0;
  let restartPrincipal = calculatedToday;
  let replay: LedgerEvent[] = [];
  let corrections: { date: string; deltaMinor: number }[] = [];
  let settled = false;
  /** Per-period loans: interest a short payment left unpaid before the overdue installments travels with them. */
  let carriedInArrears = false;
  for (const step of steps) {
    // The restart (and any arrears) is known once the last real event is: before a step after today plans an installment.
    if (step.date > today && !settled) settleRestart();
    // Daily loans: the interest not yet in the charged balance just before a real step, to see what it settles.
    const notChargedBefore = calc.daily && step.date <= today && !step.unpaid && overdueInterestThrough.size ? notChargedAt(step.date) : 0;
    const repaidBefore = calc.lastRepaidOn;
    step.run();
    if (step.date <= today) {
      calculatedToday = calc.balanceMinor;
      lenderUnpaidToday = lenderUnpaidMinor;
      if (step.date > anchorDate && !step.unpaid) anchorDate = step.date;
      restartDate = [anchorDate, coveredThrough ?? "", lastOverdue?.date ?? ""].reduce((a, b) => (b > a ? b : a));
      if (calc.daily && (step.unpaid || overdueInterestThrough.size)) {
        const notCharged = notChargedAt(step.date);
        if (step.unpaid) {
          overdueInterestThrough.set(step.date, notCharged);
          if (step.date === lastOverdue?.date) overdueInterestMinor = notCharged;
        } else {
          // A later real payment settles the oldest interest first: each earlier overdue date loses what it settled. What
          // a repayment leaves unpaid was owed by it (even one that paid only fees), so it is overdue too; interest after
          // it is the next installment's. Extra principal or a correction moves it only when it settled some.
          const settledMinor = Math.max(0, notChargedBefore - notCharged);
          if (settledMinor > 0) for (const [date, minor] of overdueInterestThrough) overdueInterestThrough.set(date, Math.max(0, minor - settledMinor));
          if (settledMinor > 0 || calc.lastRepaidOn !== repaidBefore) overdueInterestMinor = notCharged;
        }
      }
      if (calc.daily) {
        // Everything owed since the last repayment carries over: with interest charged on its own day, the part already
        // charged is owed by the next repayment, the rest is still accruing.
        const owed = calc.accruedTo(restartDate);
        const charged = Math.min(calc.chargedBy(restartDate), owed);
        // The lender's own rows say what it charged and no repayment has paid yet; Bench's figure otherwise.
        restartUnpaidMinor = lenderCharged ? lenderUnpaidMinor : charged;
        restartAccruedMinor = owed - charged;
      }
    }
  }
  if (!settled) settleRestart();
  installments.sort((a, b) => a.no - b.no);

  /** Daily loans: the interest accrued since the last payment up to `date` that is not already in the charged balance. */
  function notChargedAt(date: string): number {
    const accrued = calc.accruedTo(date);
    return calc.separateCharges ? Math.max(accrued - Math.min(calc.chargedBy(date), accrued), 0) : accrued;
  }

  /**
   * Where the projection restarts, read once at the last real event (before any installment after today is planned).
   *
   * Per-period interest belongs to contractual periods, so a per-period projection restarts at the due date of the last
   * settled installment, with the balance then, and replays what really happened after it on its own dates (an extra
   * payment, a draw). The settled payment itself is inside that balance and is never replayed. Transaction dates stay
   * as they are; only the calculation's starting point moves. An overdue installment after it moves the restart to its
   * due date, so the projection never schedules it again: it is collected as arrears instead.
   */
  function settleRestart(): void {
    settled = true;
    restartPrincipal = calculatedToday;
    if (!calc.daily) {
      const settledDue = coveredThrough ?? opening.date;
      const carried = calc.unpaidAfterDue(settledDue);
      carriedInArrears = overdueDues.some((d) => d.date > settledDue);
      restartDate = lastOverdue && lastOverdue.date > settledDue ? lastOverdue.date : settledDue;
      restartAccruedMinor = 0;
      restartUnpaidMinor = carriedInArrears ? 0 : carried;
      restartPrincipal = calc.balanceAt(restartDate);
      const later = calc.changesAfter(restartDate).filter((c) => c.date <= today && c.deltaMinor !== 0);
      // Extra principal and draws are replayed as what they are; an accepted or adjusted balance as a correction, which
      // counts from the next period like an extra repayment (a draw between due dates stays refused).
      corrections = later.filter((c) => c.kind === "correction" || (c.kind === "reset" && c.deltaMinor < 0)).map(({ date, deltaMinor }) => ({ date, deltaMinor }));
      replay = later.filter((c) => c.kind === "extra" || (c.kind === "reset" && c.deltaMinor > 0)).map((c, i) => c.deltaMinor < 0
        ? { kind: "extra-repayment" as const, date: c.date, amountMinor: -c.deltaMinor, ref: { source: "actual" as const, id: `tracked-${c.date}-${i}` } }
        : { kind: "draw" as const, date: c.date, amountMinor: c.deltaMinor, ref: { source: "actual" as const, id: `tracked-${c.date}-${i}` } });
      // Each overdue period's own interest, plus what a short payment before them left unpaid.
      overdueInterestMinor = overdueDues.reduce((sum, d) => sum + calc.periodInterest(d), 0) + (carriedInArrears ? carried : 0);
    }
    arrearsAtRestart = overdueDues.length ? arrearsFor() : null;
  }

  /**
   * The overdue installments as arrears: what they owe (their expected amounts), split into the interest not already in
   * the restart's balance and the principal, and when the projection assumes each is paid. An installment still within
   * the grace days is assumed paid today; a Missing one with the next installment, or right away, per the loan's setting.
   */
  function arrearsFor(): AnchorArrears | null {
    const rows = overdueDues.flatMap((d) => installments.find((i) => i.no === d.no) ?? []);
    // A principal-based installment's expected amount holds the interest accrued since the last real payment, so a second
    // overdue one holds the first one's again: their principal is their scheduled principal, their interest counted once.
    const principalOwed = principalBased ? overdueDues.reduce((sum, d) => sum + scheduledPrincipal(d), 0) : null;
    // Their cash fees stay fees: collected after the interest, never taken off the balance.
    const feesMinor = overdueDues.reduce((sum, d) => sum + d.feesMinor, 0);
    const total = principalOwed !== null ? principalOwed + overdueInterestMinor + feesMinor : rows.reduce((sum, r) => sum + r.scheduledMinor, 0);
    if (total <= 0) return null;
    const beforeFees = Math.max(0, total - feesMinor);
    let interestMinor: number;
    if (calc.daily) {
      // The overdue interest leaves what the next repayment owes: from the unpaid (lender-charged) part first, then the accrual.
      const notInDebt = calc.separateCharges ? restartAccruedMinor : restartAccruedMinor + restartUnpaidMinor;
      interestMinor = Math.max(0, Math.min(notInDebt, overdueInterestMinor, beforeFees));
      if (calc.separateCharges) restartAccruedMinor -= interestMinor;
      else {
        const fromUnpaid = Math.min(restartUnpaidMinor, interestMinor);
        restartUnpaidMinor -= fromUnpaid;
        restartAccruedMinor = Math.max(0, restartAccruedMinor - (interestMinor - fromUnpaid));
      }
    } else {
      interestMinor = Math.max(0, Math.min(overdueInterestMinor, beforeFees));
    }
    const principalMinor = Math.max(0, Math.min(principalOwed ?? beforeFees - interestMinor, restartPrincipal));
    const owed = interestMinor + Math.min(feesMinor, total) + principalMinor;
    const now = today > restartDate ? today : addDays(restartDate, 1);
    const next = tracked.find((d) => d.date > today && !pairOf.get(d.date)?.payment) ?? null;
    const mode: OverdueCatchUp = debt.overdueCatchUp ?? "next-installment";
    const missingDate = mode === "next-installment" && next && next.date > restartDate ? next.date : now;
    // With none still within the grace days, everything overdue is the Missing installments'.
    const missingAmount = overdueDues.every(isMissing) ? owed : Math.min(missingOwed(rows, interestMinor), owed);
    const parts = [{ date: now, amountMinor: owed - missingAmount }, { date: missingDate, amountMinor: missingAmount }].filter((c) => c.amountMinor > 0);
    const collect = parts.length === 2 && parts[0].date === parts[1].date ? [{ date: now, amountMinor: owed }] : parts.sort((a, b) => a.date.localeCompare(b.date));
    return { interestMinor, principalMinor, ...(feesMinor > 0 ? { feesMinor: Math.min(feesMinor, total) } : {}), sinceDate: overdueDues[0].date, instalments: overdueDues.length, collect };
  }

  /**
   * What the Missing installments owe, the oldest of the overdue ones. A level payment's expected amount is its own; a
   * principal-based one holds the interest since the last real payment, so the Missing part is their scheduled
   * principal plus the overdue interest up to the last of them, counted once (on per-period loans, all but the later
   * installments' own period interest).
   */
  function missingOwed(rows: Installment[], interestMinor: number): number {
    const missing = overdueDues.filter(isMissing);
    if (!principalBased) return rows.filter((r) => r.status === "missing").reduce((sum, r) => sum + r.scheduledMinor, 0);
    if (!missing.length) return 0;
    const interest = calc.daily
      ? overdueInterestThrough.get(missing[missing.length - 1].date) ?? 0
      : overdueInterestMinor - overdueDues.filter((d) => !isMissing(d)).reduce((sum, d) => sum + calc.periodInterest(d), 0);
    return missing.reduce((sum, d) => sum + scheduledPrincipal(d) + d.feesMinor, 0) + Math.max(0, Math.min(interest, interestMinor));
  }

  const restartBasis = trackedProgressiveBasis(model, dues, restartDate, (date) => calc.balanceAt(date));

  // A missed installment paid together with a later one is covered.
  /** Daily loans: the interest accrued by the previous installment with no payment, since the last repayment. */
  let accruedBefore = 0;
  /** Installments paid by another installment's payment whose interest already holds theirs. */
  const paidInLaterInstallment = new Set<number>();
  /** When an installment with no payment of its own was paid: the covering payment's date, or the payoff's. */
  const settledOn = new Map<number, string>();
  // A payment's interest holds earlier unpaid installments' when it is daily interest since the last repayment, the
  // lender's charges since then, or a split recorded in Actual. Bench's per-period allocation is its own period's only.
  const holdsEarlierInterest = (payer: Installment) => calc.daily || lenderCharged || payer.payment?.kind === "split" || payer.payment?.kind === "interest";
  for (let i = 0; i < installments.length; i++) {
    const current = installments[i];
    // An unpaid installment's daily interest runs from the last repayment, so each one also holds the previous one's.
    const ownInterest = calc.daily && !current.payment ? Math.max(0, current.interestMinor - accruedBefore) : current.interestMinor;
    accruedBefore = calc.daily && !current.payment ? current.interestMinor : 0;
    const by = coveredBy.get(current.dueDate);
    const covering = by ? installments.find((x) => x.dueDate === by && x.payment) : undefined;
    if (current.status === "missing" && covering) {
      installments[i] = { ...current, status: covering.status === "recorded" ? "recorded" : covering.status, note: `Paid with installment ${covering.no}.`, ...(covering.payment ? { settledBy: covering.payment } : {}) };
      if (holdsEarlierInterest(covering)) paidInLaterInstallment.add(current.no);
      if (covering.payment) settledOn.set(current.no, covering.payment.date);
    } else if (!current.payment && paidByPayoff({ date: current.dueDate })) {
      const clearedOn = clearingFor(current.dueDate);
      // The installment whose payment cleared the loan, whatever due date it is matched to.
      const payer = installments.find((x) => x !== current && x.payment?.date === clearedOn);
      if (payer && holdsEarlierInterest(payer)) paidInLaterInstallment.add(current.no);
      if (clearedOn) settledOn.set(current.no, clearedOn);
      // Entries of one day have no order. A payment that is no more than its own installment paid nothing else, and where
      // more than one is left it is not known which of them was the payoff, so none is named.
      const thatDay = new Map(loanRows.filter((r) => r.date === clearedOn && r.amount > 0).map((r) => { const p = byId.get(paymentOfRow.get(r.id) ?? "") ?? { id: r.id, date: r.date, amountMinor: r.amount }; return [p.id, p] as const; }));
      const able = [...thatDay.values()].filter((p) => !installments.some((x) => x.payment?.id === p.id && p.amountMinor <= x.scheduledMinor + debt.toleranceMinor)), settledBy = able.length === 1 ? able[0] : undefined;
      // Its own period's interest, so the installments one payoff paid count each day's interest once.
      installments[i] = { ...current, status: "recorded", interestMinor: ownInterest, calculatedInterestMinor: ownInterest, note: `Paid when the loan was paid off on ${clearedOn}.`, ...(settledBy ? { settledBy } : {}) };
    }
  }

  // ── The opening adjustment ──
  const openingDifference = actualAtStart - opening.principalMinor;
  const adjustmentKey = start.date;
  const alreadyAdjusted = loanRows.some((r) => r.importedId === adjustmentMarker(ctx, adjustmentKey));
  const openingAdjustment = !alreadyAdjusted && Math.abs(openingDifference) > debt.toleranceMinor
    ? adjustmentProposal(ctx, { date: addDays(start.date, -1), ledgerAmountMinor: openingDifference, notes: NOTE_OPENING, key: adjustmentKey })
    : null;

  // ── The ledger ──
  const installmentOfPayment = new Map(installments.flatMap((i) => (i.payment ? [[i.payment.id, i] as const] : [])));
  let running = 0;
  const ledger: LedgerRow[] = loanRows.map((row) => {
    running += row.amount;
    const entry = entries.get(row.id);
    const paymentId = paymentOfRow.get(row.id);
    const installment = paymentId ? installmentOfPayment.get(paymentId) ?? null : null;
    const benchMade = isPostingMarker(row.importedId);
    let suggestion: EntryType;
    if (benchMade) suggestion = "adjustment";
    else if (row.amount < 0) suggestion = suggestedDebtType(row);
    else if (row.amount > 0) {
      if (row.transferId) suggestion = paymentId && paidBy.has(paymentId) ? "principal-repayment" : row.date > windowFrom ? "extra-principal" : "principal-repayment";
      else suggestion = "unclassified";
    } else suggestion = "unclassified";
    const type: EntryType = entry && entry.entryType !== "not-repayment" && entry.entryType !== "interest-payment" ? entry.entryType : suggestion;
    const whole = installment && installment.status === "unrecorded" && installment.payment?.kind === "transfer" ? installment.interestMinor : null;
    return { row, type, suggested: !entry && !benchMade && suggestion !== "unclassified", installment: installment?.no ?? null, includesInterestMinor: whole, benchMade, runningMinor: running, entryRevision: entry?.revision ?? 0 };
  });

  // ── Figures ──
  function overdueFigures(): Extract<TrackingResult, { ok: true }>["figures"]["overdue"] {
    const a = arrearsAtRestart;
    if (!a) return null;
    const missing = overdueDues.filter(isMissing).length;
    const paidOn = a.collect.at(-1)?.date ?? null;
    const mode = debt.overdueCatchUp ?? "next-installment";
    const nextNo = missing > 0 && mode === "next-installment" ? tracked.find((d) => d.date === paidOn)?.no ?? null : null;
    return {
      count: a.instalments, firstNo: overdueDues[0].no, missing, amountMinor: a.interestMinor + (a.feesMinor ?? 0) + a.principalMinor, interestMinor: a.interestMinor, sinceDate: a.sinceDate,
      daysOverdue: Math.max(0, daysBetween(a.sinceDate, today)), assumedPaidOn: paidOn,
      with: missing === 0 ? "today" : nextNo !== null ? "next-installment" : "right-away", nextInstallmentNo: nextNo,
      withNextMinor: nextNo !== null ? a.collect.filter((c) => c.date === paidOn).reduce((sum, c) => sum + c.amountMinor, 0) : 0,
      restAssumedPaidOn: a.collect[0]?.date ?? null,
    };
  }

  const owed = -loanRows.filter((r) => r.date <= today).reduce((sum, r) => sum + r.amount, 0);
  const counts: Record<InstallmentStatus, number> = { recorded: 0, unrecorded: 0, check: 0, missing: 0, upcoming: 0 };
  for (const i of installments) counts[i.status]++;
  const year = today.slice(0, 4);
  // The next installment still to pay: one already covered by an early payment is not "next".
  const next = tracked.find((d) => d.date > today && !pairOf.get(d.date)?.payment) ?? null;
  // The engine adds the recurring costs (escrow, insurance, fees paid with each repayment) to the payment it is given, so it is given the loan's own payment: the installment's cash without them.
  const restartDue = next ?? tracked.at(-1) ?? start;
  const restartPayment = restartDue.scheduledMinor - restartDue.feesMinor;
  return {
    ok: true,
    opening: { ...opening, source: statement ? "statement" : "calculated", actualMinor: actualAtStart, differenceMinor: openingDifference },
    before: { count: start.no - 1, firstDueDate: dues[0]?.date ?? null, lastDueDate: previous?.date ?? null },
    openingAdjustment,
    anchor: { date: anchorDate, principalMinor: restartPrincipal, scheduledPaymentMinor: restartPayment, restartDate, accruedInterestMinor: restartAccruedMinor, events: replay, ...(restartBasis ? { progressiveBasis: restartBasis } : {}), ...(restartUnpaidMinor > 0 ? { unpaidInterestMinor: restartUnpaidMinor } : {}), ...(corrections.length ? { corrections } : {}), ...(arrearsAtRestart ? { arrears: arrearsAtRestart } : {}) },
    installments,
    ledger,
    events,
    figures: {
      owedInActualMinor: owed,
      // With the lender's interest rows, the loan account also holds the interest charged and not yet repaid.
      calculatedMinor: calculatedToday + lenderUnpaidToday,
      differenceMinor: owed - calculatedToday - lenderUnpaidToday,
      paidOffOn,
      nextPayment: next ? { dueDate: next.date, no: next.no, amountMinor: installments.find((i) => i.no === next.no)?.scheduledMinor ?? next.scheduledMinor } : null,
      overdue: overdueFigures(),
      counts,
      // Each payment's interest counted once: an installment a later installment's payment paid is in that payment's.
      interestPaidMinor: installments.filter((i) => (i.status === "recorded" || i.status === "unrecorded") && !paidInLaterInstallment.has(i.no)).reduce((sum, i) => sum + i.interestMinor, 0),
      interestThisYearMinor: installments.filter((i) => (i.status === "recorded" || i.status === "unrecorded") && !paidInLaterInstallment.has(i.no) && (i.payment?.date ?? settledOn.get(i.no) ?? i.dueDate).startsWith(year)).reduce((sum, i) => sum + i.interestMinor, 0),
    },
  };
}

/**
 * The progressive principal basis in force at a restart, when a basis change (a contract recast date or the end of an
 * interest-only phase) came before it: the series then started from the tracked balance at the start of that day, which
 * only tracking knows. Null when the contract's own opening basis still applies.
 */
function trackedProgressiveBasis(model: LoanModelSnapshot, dues: readonly Due[], restartDate: string, balanceAt: (date: string) => number): { startNo: number; firstPrincipalExact: string } | null {
  const growth = progressiveGrowth(model);
  const months = model.terms.amortizationTermMonths ?? model.terms.contractualTermMonths;
  const total = months ? paymentCount(model.profile.repaymentFrequency, months) : null;
  if (!growth || !total) return null;
  const starts = [
    ...model.paymentRecasts.map((r) => ({ startNo: dues.find((d) => d.date >= r.date)?.no ?? null, balance: () => balanceAt(addDays(r.date, -1)), reason: "contract-date" as const, on: r.date })),
    ...model.phases.map((p) => ({ startNo: dues.find((d) => d.date > p.to)?.no ?? null, balance: () => balanceAt(p.to), reason: "interest-only-phase-end" as const, on: addDays(p.to, 1) })),
  ].filter((b) => b.startNo !== null && b.on > model.terms.openingDate && b.on <= restartDate);
  // For the same installment, the later day wins, as both engines apply them.
  const latest = starts.sort((a, b) => a.startNo! - b.startNo! || a.on.localeCompare(b.on)).at(-1);
  return latest ? anchorBasis(progressiveBasis(model, growth, latest.startNo!, latest.balance(), total, latest.reason)) : null;
}
