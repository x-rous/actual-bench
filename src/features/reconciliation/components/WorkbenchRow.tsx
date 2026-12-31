"use client";

import {
  ArrowRight,
  Ban,
  Check,
  Circle,
  CircleCheck,
  Link2,
  Pencil,
  Plus,
  Split,
  Trash2,
  TriangleAlert,
} from "lucide-react";
import { ClearedStatus } from "@/components/ui/cleared-status";
import { cn } from "@/lib/utils";
import type {
  ActualTransactionSnapshot,
  ReconciliationItem,
  StatementRow,
} from "@/lib/reconciliation/types";
import { REASON } from "@/lib/reconciliation/session/build";
import { statementText } from "@/lib/reconciliation/statement/text";
import { confidenceLabelText, describeReason, formatMinorUnits, formatShortDate } from "../lib/format";
import { Checkbox } from "@/components/ui/checkbox";

/**
 * One reconciliation relationship as a single table row.
 *
 * Laid out horizontally — date, description and amount are their own columns on
 * each side — so a row occupies one line and a day's transactions can be
 * scanned down the page. Stacking the three facts vertically tripled the row
 * height and made it hard to compare the two sides at a glance.
 *
 * It remains one synchronized table rather than two independently scrolling
 * lists: the moment one side is missing a transaction, independent scrolling
 * breaks the visual correspondence (UX §8).
 */

type MiddleState = {
  label: string;
  detail: string | null;
  tone: string;
  icon: typeof ArrowRight | null;
};

/**
 * A decision the user has taken outranks the reason the row was flagged.
 *
 * Once someone has said "create this", the row's job is to say what will
 * happen, not to keep restating the problem that prompted it. Leaving the
 * original reason on screen makes decided work look outstanding.
 */
function decidedState(item: ReconciliationItem): MiddleState | null {
  switch (item.disposition) {
    case "create":
      return {
        label: "Will create",
        detail: null,
        tone: "text-sky-600 dark:text-sky-400",
        icon: Plus,
      };
    case "delete":
      return {
        label: "Will delete",
        detail: null,
        tone: "text-destructive",
        icon: Trash2,
      };
    case "keep":
      return { label: "Keep", detail: null, tone: "text-muted-foreground", icon: Check };
    case "correct-amount":
      return {
        label: "Will fix amount",
        detail: null,
        tone: "text-sky-600 dark:text-sky-400",
        icon: Pencil,
      };
    case "ignored":
      return { label: "Ignored", detail: null, tone: "text-muted-foreground", icon: Ban };
    default:
      return null;
  }
}

function middleState(
  item: ReconciliationItem,
  candidateCount: number,
  amountsAgree: boolean
): MiddleState {
  /*
   * A row outside the statement's period is kept from the start, and saying
   * "Keep" about it would replace the one label explaining why it is on screen
   * at all with a decision nobody took. What it *is* outranks what is going to
   * happen to it here, because nothing is going to happen to it.
   *
   * This holds whether the keep was defaulted or pressed, because nothing on
   * the item distinguishes them - and nothing needs to. Keep is already where
   * the row started, so pressing it changes neither the outcome nor what is
   * worth saying about the row. Any *other* decision - delete, ignore - does
   * reach `decidedState` and reads normally.
   */
  const keptAsOutsidePeriod =
    item.disposition === "keep" && item.reasonCode === REASON.outsideStatementPeriod;

  const decided = keptAsOutsidePeriod ? null : decidedState(item);
  if (decided) return decided;

  /*
   * An item offering several candidates is a choice, and the Match column is
   * where the choice belongs. It used to read "Amount differs" with no detail
   * however many candidates it held - the wording for a group existed but was
   * unreachable, because the amount-mismatch pass claimed the rows before the
   * cluster pass could see them (F-151f). The count itself sat in the Actual
   * payee cell as a muted "+4", where it read as something about that payee.
   *
   * A cluster row holding *one* candidate is still a choice, just not this
   * row's: several statement rows are competing for the same transaction, and
   * saying nothing let three CAREEM rows each display the same -9.74 as though
   * all three had matched it.
   */
  const several =
    candidateCount > 1
      ? `${candidateCount} possible matches`
      : // A cluster row with nothing resolved has no transaction to be
        // contested over, so saying one is shared would assert a candidate that
        // is not on screen.
        candidateCount === 1 && item.reasonCode === REASON.merchantCluster
        ? "Shared with other rows"
        : null;

  if (item.disposition === "matched") {
    const confidence = item.match?.confidence;
    const label = item.match ? confidenceLabelText(item.match.label) : "Matched";
    return {
      label: confidence != null && item.match?.label !== "exact" ? `${confidence}% ${label}` : label,
      detail: null,
      tone: "text-emerald-600 dark:text-emerald-400",
      icon: ArrowRight,
    };
  }

  switch (item.reasonCode) {
    case REASON.ambiguousMatch:
      return {
        label: "Needs review",
        detail: several ?? "Several equally likely matches",
        tone: "text-amber-600 dark:text-amber-400",
        icon: TriangleAlert,
      };
    case REASON.belowConfidenceFloor:
      return {
        label: "Needs review",
        detail: "No candidate confident enough",
        tone: "text-amber-600 dark:text-amber-400",
        icon: TriangleAlert,
      };
    case REASON.noActualCandidate:
      return {
        label: "Not in Actual",
        detail: null,
        tone: "text-sky-600 dark:text-sky-400",
        icon: Plus,
      };
    case REASON.outsideStatementPeriod:
      return {
        label: "Outside period",
        detail: null,
        tone: "text-muted-foreground",
        icon: null,
      };
    case REASON.notOnStatement:
      return {
        label: "Actual only",
        detail: null,
        tone: "text-muted-foreground",
        icon: null,
      };
    case REASON.amountMismatch:
      return {
        label: several ? "Needs pairing" : "Amount differs",
        detail: several,
        tone: "text-amber-600 dark:text-amber-400",
        icon: TriangleAlert,
      };
    case REASON.sameMerchantDate:
      return {
        // "Amount looks wrong" is a claim about the figures, so it may only be
        // made when they actually differ. A leftover pair can agree on the
        // amount and still have failed to match for some other reason, and
        // reporting -4.98 against -4.98 as a wrong amount is simply false.
        label: several ? "Needs pairing" : amountsAgree ? "Needs review" : "Amount looks wrong",
        detail: several ?? (amountsAgree ? "Same merchant, date and amount" : "Same merchant and date"),
        tone: "text-amber-600 dark:text-amber-400",
        icon: TriangleAlert,
      };
    case REASON.merchantCluster:
      return {
        label: "Needs pairing",
        detail: several ?? "Same merchant and date, amounts unclear",
        tone: "text-amber-600 dark:text-amber-400",
        icon: TriangleAlert,
      };
    case REASON.newInActual:
      return {
        label: "Needs review",
        detail: several ?? "Appeared in Actual since this was matched",
        tone: "text-amber-600 dark:text-amber-400",
        icon: TriangleAlert,
      };
    case REASON.likelyDuplicate:
      return {
        label: "Likely duplicate",
        detail: "Another transaction matches too",
        tone: "text-amber-600 dark:text-amber-400",
        icon: TriangleAlert,
      };
    default:
      return { label: "Unresolved", detail: null, tone: "text-muted-foreground", icon: null };
  }
}

/**
 * Whether this row is still the user's to deal with — the only question the
 * status column answers.
 *
 * Deliberately binary, and deliberately not a second Result column. Result says
 * *what will happen* and carries fourteen labels across three tones, which has
 * to be read rather than scanned; worse, an undecided "Not in Actual" and a
 * decided "Will create" render with the same tone and the same icon, so the one
 * distinction that governs the workflow is the one Result cannot show at a
 * glance.
 *
 * The split is exactly the meter's `pending` versus everything else
 * (`summarizeCoverage`), read from the same field, so the toolbar's "34 of 200"
 * and this column can never disagree about a row. An automatic match and a
 * decision the user took both read as done: how a row got settled is Result's
 * business, and the answer to "is this mine?" is no either way.
 *
 * The two glyphs differ in shape, not only colour, and each carries its own
 * accessible name — the column is otherwise unlabelled.
 */
function doneState(item: ReconciliationItem) {
  if (item.disposition === "unresolved") {
    return (
      <>
        <Circle
          className="mx-auto h-3.5 w-3.5 text-amber-600 dark:text-amber-400"
          aria-hidden="true"
        />
        <span className="sr-only">Needs a decision</span>
      </>
    );
  }

  return (
    <>
      <CircleCheck
        className="mx-auto h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400"
        aria-hidden="true"
      />
      <span className="sr-only">Done</span>
    </>
  );
}

const EMPTY = (
  <span className="text-muted-foreground/60" aria-hidden="true">
    -
  </span>
);

export type WorkbenchRowProps = {
  item: ReconciliationItem;
  statementRow: StatementRow | undefined;
  transactions: ActualTransactionSnapshot[];
  /**
   * This row has a likely partner that matching would not relate.
   *
   * Shown on the row because the count in the toolbar is the only other way to
   * learn it: scroll past a row and there was no sign at all. Marked on both
   * halves, since either is where someone might be looking.
   */
  /**
   * Show the year alongside each date.
   *
   * Decided by the table rather than the row, so the column stays one format -
   * see `datesSpanYears`.
   */
  showYear?: boolean;
  hasPossiblePair?: boolean;
  /**
   * How many rows are competing for this row's single candidate.
   *
   * The marker used to read `shared`, which had to be explained — that is the
   * evidence it did not work. The count says how big the knot is, which is what
   * decides whether to settle it now or come back to it.
   */
  contestedBy?: number;
  selected: boolean;
  checked?: boolean;
  /** Omit selection controls when displaying already-paired rows. */
  onToggleChecked?: (checked: boolean) => void;
  onSelect: () => void;
};

export function WorkbenchRow({
  item,
  statementRow,
  transactions,
  showYear = false,
  hasPossiblePair = false,
  contestedBy,
  selected,
  checked,
  onToggleChecked,
  onSelect,
}: WorkbenchRowProps) {
  // The leading candidate, and only that. On a multi-candidate row it is a
  // ranking, not a conclusion - see the Actual columns below.
  const primary = transactions[0];
  const several = transactions.length > 1;
  /**
   * Another statement row is competing for this transaction.
   *
   * A cluster item can hold a single candidate and still not own it - three
   * rows each offered the same -9.74. The row may show which transaction it
   * could be, but must not render it as settled.
   */
  const shared = transactions.length === 1 && item.reasonCode === REASON.merchantCluster;
  const amountsAgree =
    primary != null && statementRow != null && primary.amount === statementRow.amount;
  /**
   * The pair is related but posted on different days.
   *
   * Worth marking because it is the one difference the row shows twice without
   * saying anything about: two dates sit in the same line, a column apart, and
   * a day's gap between them is easy to read straight past. The amount already
   * announces itself this way; the date did not.
   *
   * Only where the pair is settled — on a contested row the Actual date is not
   * shown at all, because it would be a candidate's rather than the match's.
   */
  const datesDiffer =
    primary != null && statementRow != null && !several && primary.date !== statementRow.postedDate;
  const state = middleState(item, transactions.length, amountsAgree);
  const Icon = state.icon;

  // The single strongest reason keeps the row to one line; the inspector shows
  // the full evidence list.
  const topReason = (item.match?.reasons ?? [])
    .filter(
      (reason) =>
        reason.kind === "text" ||
        reason.kind === "reference" ||
        reason.kind === "original-amount" ||
        reason.kind === "amount-mismatch"
    )
    .map(describeReason)
    .filter(Boolean)[0];

  return (
    <tr
      // Addressable so keyboard movement can bring the selected row into view;
      // moving the selection to a row nobody can see is worse than not moving.
      data-item-id={item.id}
      aria-selected={selected}
      onClick={onSelect}
      className={cn(
        "cursor-pointer text-xs transition-colors [&>td]:border-b [&>td]:border-b-border/30",
        selected ? "bg-accent" : "hover:bg-accent/40"
      )}
    >
      {onToggleChecked && <td className="px-2 py-1.5" onClick={(event) => event.stopPropagation()}>
        <Checkbox
          checked={checked}
          onCheckedChange={(checked) => onToggleChecked(checked)}
          aria-label={
            statementRow
              ? `Select ${statementText(statementRow)}`
              : `Select ${primary?.payeeName ?? "transaction"}`
          }
        />
      </td>}
      <td className="px-2 py-1.5 text-center">{doneState(item)}</td>

      {/* Bank statement */}
      <td className="whitespace-nowrap px-2 py-1.5 tabular-nums text-muted-foreground">
        {statementRow ? formatShortDate(statementRow.postedDate, showYear) : EMPTY}
      </td>
      <td
        className="max-w-0 truncate px-2 py-1.5"
        title={
          statementRow
            ? [statementRow.importedPayee, statementRow.bankNotes].filter(Boolean).join(" · ")
            : undefined
        }
      >
        {statementRow ? statementText(statementRow) || EMPTY : EMPTY}
      </td>
      <td className="whitespace-nowrap px-2 py-1.5 text-right tabular-nums">
        {statementRow ? formatMinorUnits(statementRow.amount) : EMPTY}
      </td>

      {/* Match */}
      <td className="border-x border-border/40 px-2 py-1.5">
        <div className={cn("flex items-center gap-1 font-medium", state.tone)}>
          {Icon && <Icon className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />}
          <span className="truncate">{state.label}</span>
        </div>
        {(state.detail || topReason) && (
          <p className="truncate text-[11px] text-muted-foreground" title={topReason ?? undefined}>
            {state.detail ?? topReason}
          </p>
        )}
        {/*
          A marker, not a control. Selecting the row already opens the panel
          that shows the partner and offers to confirm it, and a button nested
          inside a clickable row would duplicate that while making the row
          harder to operate by keyboard.
        */}
        {hasPossiblePair && (
          <p className="flex items-center gap-1 text-[11px] text-sky-600 dark:text-sky-400">
            <Link2 className="h-3 w-3 shrink-0" aria-hidden="true" />
            Possible pair
          </p>
        )}
      </td>

      {/*
        Actual.

        A row with several candidates has no Actual side yet - that is the whole
        point of it. It used to render the leading candidate's date, payee, notes
        and amount as though they were the match, with the rest reduced to a
        muted "+4" beside the payee, so a statement row of -14.55 sat opposite an
        unrelated -15.35 and read as a comparison (F-151f). The count now lives
        in the Match column with the decision, and the columns that would state a
        conclusion stay empty until there is one. The inspector lists every
        candidate in full.
      */}
      <td
        className={cn(
          "whitespace-nowrap px-2 py-1.5 tabular-nums",
          datesDiffer ? "text-amber-600 dark:text-amber-400" : "text-muted-foreground"
        )}
        title={
          datesDiffer && statementRow
            ? `The statement says ${formatShortDate(statementRow.postedDate, showYear)}`
            : undefined
        }
      >
        {primary && !several ? formatShortDate(primary.date, showYear) : EMPTY}
      </td>
      <td className="max-w-0 px-2 py-1.5">
        {several ? (
          <span className="text-muted-foreground">
            {transactions.length} candidates - choose one
          </span>
        ) : primary ? (
          <div className="flex items-center gap-1.5">
            <span className="truncate" title={primary.payeeName ?? undefined}>
              {primary.payeeName ?? (
                <span className="text-muted-foreground/70">No payee</span>
              )}
            </span>
            {item.guards.protectedReconciled && (
              <ClearedStatus cleared reconciled className="shrink-0" />
            )}
            {item.guards.splitParent && (
              <Split
                className="h-3 w-3 shrink-0 text-muted-foreground"
                aria-label={`${primary.splitLines.length} splits`}
              />
            )}
            {item.guards.transfer === "yes" && (
              <span className="shrink-0 text-[11px] text-muted-foreground">Transfer</span>
            )}
            {shared && (
              <span
                className="shrink-0 rounded border border-amber-500/40 px-1 text-[11px] text-amber-600 dark:text-amber-400"
                title="Other statement rows could also be this transaction. Deciding one of them settles it."
              >
                {contestedBy != null ? `${contestedBy} rows want this` : "also wanted"}
              </span>
            )}
            {item.stagedChanges && Object.keys(item.stagedChanges).length > 0 && (
              <span className="shrink-0 text-[11px] text-amber-600 dark:text-amber-400">
                edited
              </span>
            )}
          </div>
        ) : (
          EMPTY
        )}
      </td>
      <td
        className="max-w-0 truncate px-2 py-1.5 text-muted-foreground"
        title={several ? undefined : (primary?.notes ?? undefined)}
      >
        {(!several && primary?.notes) || EMPTY}
      </td>
      <td className={cn("whitespace-nowrap px-2 py-1.5 text-right tabular-nums",
        (item.disposition === "matched" || item.disposition === "correct-amount") &&
          item.stagedChanges?.amount && item.stagedChanges.amount.staged !== primary?.amount &&
          "text-amber-600 dark:text-amber-400")}>
        {primary && !several ? formatMinorUnits(primary.amount) : EMPTY}
      </td>
    </tr>
  );
}
