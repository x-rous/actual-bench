# Assets & Debt: loan tracking

Loan tracking keeps a saved loan in step with the payments in Actual. It replaces the earlier Sync Repayments
workflow (matching rules, backtests, postings and reconciliation), which was removed in schema v60. Reading
and planning never write; Actual changes only when the person presses Apply, Undo split, Edit split or Save
Notes.

## Boundary and data flow

One read per refresh (`features/assets-debt/lib/trackingReads.ts`, `useLoanTracking.ts`) takes a sync, the whole
loan account, the paying side of its transfers and the payment rules' accounts in one grouped query, and the
payees once per connection. Direct and HTTP transports therefore use the same normalized transaction contract
through `getTransport(connection)`. The plan runs in the browser, so a refresh writes nothing to Bench's database.

`planTracking` (`lib/assets-debt/tracking/plan.ts`) is pure. From the loan account, the payments around it, the
person's Loan Ledger classifications and the payment rules it produces:

- the **Loan Ledger**: every loan-account row with its type, suggested or saved;
- **installments**, one per due date from the tracking start, each Recorded, Unrecorded, Check, Missing or
  Upcoming, with the proposal that would record it;
- the **events** that reach Terms & Schedule from Actual (extra principal, draws, fees, adjustments);
- the **figures** shown above Repayments (owed in Actual, what the calculation expects, the next payment);
- the **anchor**: where a projection of the rest of the loan starts.

Installments before the tracking start count as paid as contracted. A payment is a transfer into the loan account,
an existing split with one principal transfer line, or a payment-rule match; `alignPayments`
(`lib/financial-models/matching/align.ts`, the only part of the old matching code that remains) pairs payments
with due dates by date and amount, and pins from saved classifications win. Interest is allocated from what
really happened, with the same day count as the engine.

When the lender charges interest into the loan account (its own interest rows there), repayments stay whole
transfers and Bench writes nothing for them: each repayment pays the interest those rows charged since the previous
repayment, and the rest is principal. When daily interest is charged on its own dates but repayments are split in
Actual, the lender's charges aren't in Actual and interest accrued since the previous payment is not what the lender
charged, so Bench proposes no split: such an installment is a Check, and a recorded split is kept as it is, with
no adjustment to Bench's figure.

### The anchor and early payments

The engine schedules every contract date strictly after its anchor. A payment made before its installment's due date
covers that installment, so restarting from the payment date would schedule it a second time. The plan therefore
reports `anchor.restartDate` (the due date of the last covered installment, otherwise the date of the last real
event) and `anchor.accruedInterestMinor` (on a daily loan, interest accrued since the last repayment up to that
date, minor units). `inputFor` in `useLiveProjection.ts` starts the projection from `restartDate` with that interest;
what-ifs dated in the gap move to the following day.

The anchor also carries what is still owed at the restart. `unpaidInterestMinor` is interest the next repayment
owes: on a per-period loan, what a short payment left unpaid; on a daily loan whose interest is charged on its own
day, the part of the interest since the last repayment already charged, from the lender's interest rows when they
are in the loan account (the rest stays in `accruedInterestMinor`). On per-period loans, `events` replays extra principal and draws after `restartDate`, and
`corrections` replays an accepted or adjusted balance: the balance changes on its date, with the interest from
the next period. Per-period installments are allocated in due-date order, so one paid before an earlier one still
gets its own period's interest. "Next payment" is the first installment after today that no
payment covers.

### Overdue installments

An installment due by today with no payment (Missing, or still within `missingGraceDays`), unless the next
installment's payment covers it, is overdue. A due date with no payment is not a real event: `anchor.date` stays at
the last thing that happened, and `restartDate` moves to the last overdue due date so the engine never schedules it
again. The plan reports it as `anchor.arrears` (`AnchorArrears`, `lib/financial-models/loan/model.ts`):

- `interestMinor`: the overdue installments' interest not already in the restart's balance. On a daily loan it is
  the interest accrued to the last overdue due date, taken out of what the next repayment owes; on a per-period
  loan, each overdue period's own interest plus what a short payment before them left unpaid.
- `feesMinor`: their cash fees (a cost component paid with each installment), when there are any. Fees are never part
  of a balance, so they earn no interest.
- `principalMinor`: the rest of their expected amounts. It stays in `principalMinor`, so interest keeps running on
  it. An event that takes the balance below it (an extra repayment or a correction) lowers it on that day.
- `collect`: when the projection assumes it is paid. Installments within the grace days: today, or the day after the
  restart when the restart is on or after today. Missing ones: the next installment's due date
  (`overdueCatchUp: "next-installment"`, the default) or that same grace-day date (`"right-away"`), set per loan in
  Link to Actual (`debts.overdue_catch_up`, schema v71). With no unpaid installment after the restart, both use the
  grace-day date.

The engines (`loan-daily@10`, `loan-periodic@4`, `arrears.ts`) pay each collection overdue interest first, then
overdue fees, then overdue principal (never more than is still overdue), as a `repayment` with `assumed` certainty
and `diagnostics.overdueCollection`. Before planning
the next installment, the plan takes the collection too, so that installment's split on Repayments is its own.
`figures.overdue` feeds the note on Repayments and Terms & Schedule (`lib/overdueNote.ts`). The Loans list counts
an assumed collection dated today as still to come, not as made.

### Paid off in Actual

`clearedSpans` reads the loan account: each day its balance went from owing more than the tolerance to owing no more
than it, and the day a later draw or charge took it above that again. While the loan is cleared nothing is due:
installments in that time are left out, except the first, which the payoff may have paid early. One due by a clearing
with no payment of its own is paid by the payoff, not overdue, and stays paid if the loan reopens later; it carries its
own period's interest (on a daily loan, not the earlier unpaid installments' too), counted in the payoff's year. When the payoff
is itself an installment's payment (whatever due date it is matched to) and its interest already holds theirs (daily
interest, the lender's charges, or a split recorded in Actual), the interest totals count it there only; the same for
an installment paid with a later one. Bench's per-period allocation holds only its own period's interest, so there the
earlier installment's interest still counts, in the year of the payment that covered it. An installment a payment is matched to by hand stays in, even while the loan is cleared, and however far ahead it is due;
a match that would skip an unpaid upcoming installment (anywhere in the schedule) pays the earliest such one instead,
so it is never left unscheduled. When the last clearing still holds today (`figures.paidOffOn`), the Loans list and Terms &
Schedule project nothing after it (the offset line ends there too, even on a later overpayment's chart point), and Repayments says when the loan was paid off.

## Offset accounts

Each offset of a tracked loan is linked to its own Actual account; any of them can also be tracked
from Actual, in any mix with simulated offsets. A tracked offset's Actual history is authoritative
through the cutoff date, and its future simulated deposits and withdrawals apply after it. The
loans list and the tracked projection read the saved links (`trackedLoan.ts`, `DebtList.tsx`);
Terms & Schedule reads the links being edited (`useOffsetHistory`). Reading offset balances never
writes to Actual, and an account whose history cannot be read blocks the projection instead of
being left out. The tracked projection gets the whole history, so each offset starts at the restart with the balance
it held then; Terms & Schedule's offset line up to the restart comes from the same history. A simulated offset keeps
its deposits and withdrawals on their own dates (tracking never replaces them), so the engine starts it at the restart
from those. One that funds the scheduled repayments starts with its balance then in the calculation over the whole
loan, which takes off the repayments it paid (`offsetSeed.ts`, worked out where the projection runs); if that
calculation is blocked, so is the projection.

## Payment rules

A payment rule finds repayments recorded as an expense in a bank account instead of a transfer. Rules use the shared
transaction conditions (`lib/transactions/conditions`) through `tracking/paymentRules.ts`, and are stored per loan
(`debt_payment_rules`, at most 10 per loan in the UI). A payment already split in Actual belongs to whatever its
lines say, never to a rule, and a payment a rule found that no installment took is not extra principal.

## Writes

`tracking/proposals.ts` builds proposals from the existing restructure, convert, create, restore-split and
adjust-split documents, so the shared executor (`executeOutput` in `applyService.ts`) and its verification apply
them unchanged. `features/assets-debt/lib/trackingWrites.ts` (`applyProposals`) syncs first, records each write in
`debt_writes` before touching Actual, runs the executor, finishes the journal row, and stops at the first write
that does not apply. Loan-side rows are marked cleared together at the end of a batch.

A journal row is `applying`, `applied`, `failed` or `uncertain`. A unique index allows one `applying` row per loan,
so a second tab cannot start another write. An `uncertain` or interrupted row locks further writes until the person
checks Actual and resolves it through `PATCH .../tracking/writes/[writeId]`; it is never retried automatically.
When a write applied in Actual but its journal row cannot be finished, the run stops with a message and the row
stays `applying`.

The routes are under `/api/assets-debt/debts/[id]/tracking` (`route.ts` for the bundle, `ledger`, `rules`,
`writes`, `writes/[writeId]`).

## Persistence and versioning

Schema v60 adds, to `debts`, `tracking_start_due_date`, `opening_observation_id`, `principal_note_suffix`,
`interest_note_suffix` and `missing_grace_days`; to `debt_future_assumptions`, an `enabled` switch; and the tables
`debt_ledger_entries` (classifications, keyed by budget and Actual transaction), `debt_payment_rules` and
`debt_writes`. Tracking requires an off-budget loan account. Tracking settings and switched-on events do not change a
loan's revision hash.

It drops `debt_transaction_links`, `debt_posting_leases`, `financial_postings` and `debt_match_rules`. Before
dropping, each old repayment rule that named both a source account and an exact payee becomes a payment rule
(`migrated-<old rule id>`); a rule that also limited the amount is not carried over, because a payment rule has no
amount condition. Extra payments recorded from Actual as events are deleted, since the Loan Ledger reads them from
Actual.

## Calculation limits

Engine refusals reach the person through `lib/financial-models/loan/blockMessages.ts`, which gives each a plain
sentence and a kind (day-by-day interest lifts it, the loan needs a change, or it is not supported). The server
applies the same rule when a loan or its assumptions are saved (`assertCalculable` in `debtConfigService.ts`), so a
loan that once-per-period interest cannot follow is refused and rolled back.
