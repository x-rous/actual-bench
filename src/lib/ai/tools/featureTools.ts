import { money } from "@/features/financial-insights/format";
import { accountClassLabel } from "@/lib/account-class";
import type { Computed } from "@/lib/cashflow-planning/engine";
import { SECTIONS, SECTION_LABEL } from "@/lib/cashflow-planning/types";
import { scheduleDates } from "@/lib/cashflow-planning/scheduleDates";
import { cardCosts } from "@/lib/financial-insights/debt";
import { buildLedger, rungOfFact } from "@/lib/financial-insights/measures";
import { formatDay, monthLabel, monthOf } from "@/lib/financial-insights/period";
import type { Schedule } from "@/types/entities";
import type { ToolCell, ToolResult } from "./definitions";
import { toMinor } from "./narrow";
import { daysPeriod, monthsPeriod, periodLabel } from "./periods";
import { cut, listNames, moneyOrNull, percent, pick, range, readLedger, sum, weekStart, type Runner } from "./shared";
import { fits, fold } from "./names";
import { ToolError, type CardFact, type LoanFact, type ToolSource } from "./source";

/** What the Loans, Credit Cards, Assets and Cashflow Planning pages show, and what is due next. */

/** Accounts of a type with a balance that the page for them does not know about, so a total is never taken for all there is. */
async function notAdded(source: ToolSource, type: "loan" | "credit-card", known: ReadonlySet<string>, page: string): Promise<string[]> {
  const ledger = buildLedger((await source.insights()).facts), month = monthOf(source.today);
  const others = [...ledger.account.values()].filter((a) => a.accountClass === type && !known.has(a.id) && ledger.balanceAt(a.id, month) !== 0);
  if (!others.length) return [];
  return [`${accountClassLabel(type)} accounts not added to the ${page} page, so not in these totals: ${others.slice(0, 8).map((a) => `${a.name} ${money(ledger.balanceAt(a.id, month))}`).join("; ")}${others.length > 8 ? `; and ${others.length - 8} more` : ""}. Balances are negative when owed.`];
}

const ratePercent = (value: number | null) => (value === null ? null : `${Number(value.toFixed(3))}%`);
const loanStatus = (l: LoanFact) => [l.state === "active" ? (l.tracked ? "tracked in Actual" : l.trackingUnread ? "calculated, its payments could not be read" : "calculated, not tracked") : l.state, l.schedule?.overdue ? `${l.schedule.overdue.count} overdue` : null].filter(Boolean).join(", ");

const MAX_LOAN_ROWS = 60;
/** Whole hundredths, without what adding up fractions leaves behind. */
const whole = (minor: number) => Math.round(Number(minor.toFixed(6)));

/** What loans cost over time: the lines of their schedules, as the Loans page has them, added up by month or year. */
async function loansOver(source: ToolSource, all: readonly LoanFact[], input: { loan?: string; period?: string; by?: "month" | "year" }): Promise<ToolResult> {
  const chosen = input.loan ? [pick(all, input.loan, (x) => x.name, "loan")] : all.filter((l) => !l.lent && (l.state === "active" || l.state === "paid off")), days = input.period?.trim() ? daysPeriod(input.period, source.today, await weekStart(source, input.period)) : null;
  const read = await Promise.all(chosen.map(async (l) => { try { return l.id && source.loanRows ? { loan: l, ...(await source.loanRows(l.id)) } : null; } catch { return null; } }));
  const loans = read.flatMap((r) => (r?.rows.length ? [r] : [])), missing = chosen.filter((l) => !loans.some((r) => r.loan === l)).map((l) => l.name);
  if (!loans.length) throw new ToolError(`The payments of ${listNames(chosen.map((l) => l.name)) || "your loans"} could not be worked out: the amount, rate or start date may be missing on the Loans page.`);
  const inside = (date: string) => !days || (date >= days.from && date <= days.to), counted = loans.map((l) => ({ ...l, own: l.rows.filter((r) => inside(r.date)) })), rows = counted.flatMap((l) => l.own);
  if (!rows.length) throw new ToolError(`Nothing was paid or charged on ${input.loan ? chosen[0].name : "the loans"} in this period. The first payment is of ${loans.map((l) => l.rows[0].date).sort()[0]}, the last of ${loans.map((l) => l.rows.at(-1)!.date).sort().at(-1)}.`);
  const dates = rows.map((r) => r.date).sort(), monthsLong = (Number(dates.at(-1)!.slice(0, 4)) - Number(dates[0].slice(0, 4))) * 12 + Number(dates.at(-1)!.slice(5, 7)) - Number(dates[0].slice(5, 7)) + 1;
  const by = input.by ?? (monthsLong > 24 ? "year" : "month"), length = by === "year" ? 4 : 7, spots = [...new Set(dates.map((d) => d.slice(0, length)))];
  // At the end of a month or year, or of the period where it ends in the middle of one. A loan that had not begun owes nothing yet.
  const owedAt = (spot: string) => whole(sum(loans.map((l) => {
    const by = (date: string) => date.slice(0, length) <= spot && (!days || date <= days.to), last = l.rows.filter((r) => by(r.date)).at(-1), [first] = l.rows;
    // Before its first payment a loan that has begun owes what that payment found.
    return last ? last.balanceMinor : l.openedOn && by(l.openedOn) ? first.balanceMinor + first.principalMinor : 0;
  })));
  // Loans can be kept in thousandths, so nothing is rounded before it is added up.
  const add = (of: typeof rows) => ({ paid: whole(sum(of.map((r) => r.paidMinor))), interest: whole(sum(of.map((r) => r.interestMinor))), fees: whole(sum(of.map((r) => r.feesMinor))), principal: whole(sum(of.map((r) => r.principalMinor))) });
  const been = add(rows.filter((r) => !r.ahead)), ahead = add(rows.filter((r) => r.ahead)), hasFees = rows.some((r) => r.feesMinor), some = { been: rows.some((r) => !r.ahead), ahead: rows.some((r) => r.ahead) };
  const told = (t: typeof been, end: string): Record<string, ToolCell> => ({ [`paid${end}`]: money(t.paid), [`principal${end}`]: money(t.principal), [`interest${end}`]: money(t.interest), ...(hasFees ? { [`fees${end}`]: money(t.fees) } : {}) });
  const shown = cut(spots, MAX_LOAN_ROWS), calculated = loans.filter((l) => !l.tracked).map((l) => l.loan.name);
  return {
    title: `${input.loan ? `Loan ${chosen[0].name}` : "Loans"} by ${by}`, period: { from: days?.from ?? dates[0], to: days?.to ?? dates.at(-1)! },
    totals: { ...(some.been ? told(been, "_so_far") : {}), ...(some.ahead ? told(ahead, "_still_to_come") : {}) },
    columns: [by, "paid", "principal", "interest", ...(hasFees ? ["fees"] : []), "owed at the end", "has it happened"], ...shown,
    rows: shown.rows.map((spot) => { const own = rows.filter((r) => r.date.startsWith(spot)), t = add(own), next = own.filter((r) => r.ahead).length; return [spot, money(t.paid), money(t.principal), money(t.interest), ...(hasFees ? [money(t.fees)] : []), money(owedAt(spot)), !next ? "yes" : next === own.length ? "no, planned" : "in part"]; }),
    notes: [
      ...(counted.length > 1 ? [`For each loan: ${listNames(counted.filter((l) => l.own.length).map((l) => { const t = add(l.own); return `${l.loan.name} ${money(t.interest)} interest and ${money(t.principal)} principal`; }), 12)}.`] : []),
      ...(some.ahead ? ["What is still to come is the schedule as it stands now: a new rate or an extra payment changes it."] : []),
      ...(calculated.length ? [`Calculated from the terms, not from recorded payments: ${listNames(calculated, 12)}.`] : []),
      ...(missing.length ? [`Not in this, because the payments could not be worked out: ${listNames(missing, 12)}.`] : []), ...(input.loan ? [] : ["Money lent to others is left out."]),
    ],
  };
}

export const getLoans: Runner<"get_loans"> = async (source, input): Promise<ToolResult> => {
  const all = await source.loans();
  if ((input.period?.trim() || input.by) && all.length) return loansOver(source, all, input);
  if (input.loan && all.length) {
    const l = pick(all, input.loan, (x) => x.name, "loan"), s = l.schedule;
    return {
      title: `Loan: ${l.name}`,
      totals: {
        type: l.type, status: loanStatus(l), [l.lent ? "owed_to_you" : "owed_now"]: moneyOrNull(l.owedMinor), original_amount: moneyOrNull(l.originalMinor),
        repaid_so_far: l.owedMinor !== null && l.originalMinor !== null ? money(Math.max(0, l.originalMinor - l.owedMinor)) : null, interest_rate: ratePercent(l.ratePercent),
        ...(s ? {
          next_payment: s.next ? `${money(s.next.amountMinor)} on ${formatDay(s.next.date)}` : null, regular_repayment: moneyOrNull(s.repaymentMinor), payments_made: `${s.paymentsMade} of ${s.totalPayments}`,
          interest_paid_so_far: money(s.interestPaidMinor), interest_next_12_months: money(s.interestNext12Minor), interest_still_to_come: money(s.interestLeftMinor), payoff_date: s.payoffDate, overdue: s.overdue ? money(s.overdue.amountMinor) : null,
        } : {}),
      },
      notes: [...(l.problem ? [`Some figures are missing because ${l.problem}.`] : []), ...(s?.overdue ? ["The next payment can include what is overdue."] : []), ...(l.tracked ? [] : ["Payments and interest are calculated from the loan's terms, not from recorded payments."]), ...(l.trackingUnread ? ["This loan is tracked in Actual, but its payments could not be read now."] : [])],
    };
  }
  const active = all.filter((l) => l.state === "active" && !l.lent), lent = all.filter((l) => l.state === "active" && l.lent);
  const known = active.filter((l) => l.owedMinor !== null), schedules = active.flatMap((l) => (l.schedule ? [l.schedule] : []));
  const missing = active.filter((l) => l.owedMinor === null || !l.schedule).map((l) => l.name);
  return {
    title: "Loans",
    totals: all.length ? {
      active_loans: active.length, total_owed: money(sum(known.map((l) => l.owedMinor!))), interest_paid_so_far: money(sum(schedules.map((s) => s.interestPaidMinor))), interest_next_12_months: money(sum(schedules.map((s) => s.interestNext12Minor))),
      ...(lent.length ? { owed_to_you: money(sum(lent.map((l) => l.owedMinor ?? 0))) } : {}),
    } : { active_loans: 0 },
    columns: ["loan", "owed", "rate", "next payment", "due", "interest still to come", "payoff date", "type", "status"],
    rows: [...all].sort((a, b) => (b.state === "active" ? b.owedMinor ?? 0 : -1) - (a.state === "active" ? a.owedMinor ?? 0 : -1)).map((l) => [
      l.name, moneyOrNull(l.owedMinor), ratePercent(l.ratePercent), moneyOrNull(l.schedule?.next?.amountMinor), l.schedule?.next?.date ?? null, moneyOrNull(l.schedule?.interestLeftMinor), l.schedule?.payoffDate ?? null, l.type, loanStatus(l),
    ]),
    notes: [
      ...(all.length ? ["Totals count active loans. What is owed comes from the loan accounts in Actual.", ...(active.some((l) => l.schedule?.overdue) ? ["A loan with an overdue payment has it added to the next one."] : [])] : ["No loans have been added to the Loans page."]),
      ...(missing.length ? [`Some figures are missing for ${listNames(missing)}, so the totals may be too low.`] : []), ...(await notAdded(source, "loan", new Set(all.flatMap((l) => (l.accountId ? [l.accountId] : []))), "Loans")),
    ],
  };
};

const billCells = (c: CardFact): ToolCell[] => [c.bill ? moneyOrNull(c.bill.leftToPayMinor) : null, c.bill?.dueDate ?? null, c.bill?.status ?? "no statement entered"];

/** Longer than two statements and the days to enter them. */
const OLD_STATEMENT_DAYS = 65;
const oldStatements = (cards: readonly CardFact[], today: string): string[] => {
  const old = cards.filter((c) => c.bill && Date.parse(today) - Date.parse(c.bill.closingDate) > OLD_STATEMENT_DAYS * 86_400_000);
  return old.length ? [`Newer statements are not entered: the last one of ${listNames(old.map((c) => `${c.name} is of ${formatDay(c.bill!.closingDate)}`), 8)}. What is to be paid now can be different.`] : [];
};

/** What cards cost: the entries in the categories the Credit Cards page keeps for the interest and fees of each card. */
async function cardCostsOver(source: ToolSource, all: readonly CardFact[], text: string, card: string | undefined, unread: readonly string[]): Promise<ToolResult> {
  if (!all.length) throw new ToolError("No cards have been added to the Credit Cards page, so it is not known which entries are their interest and fees. Try get_spending with the category.");
  const cards = card ? [pick(all, card, (x) => x.name, "card")] : all, ledger = buildLedger((await source.insights()).facts), period = monthsPeriod(text, source.today, ledger.firstMonth);
  const set = (c: CardFact) => !!(c.interestCategoryId || c.feeCategoryId) && ledger.account.has(c.accountId), known = cards.filter(set), unknown = cards.filter((c) => !set(c));
  const costs = known.map((c) => { const { interest, fees } = cardCosts(ledger, period, [{ accountId: c.accountId, interestCategoryId: c.interestCategoryId ?? null, feeCategoryId: c.feeCategoryId ?? null }]); return { card: c, interest, fees }; });
  const interest = sum(costs.map((c) => sum(c.interest))), fees = sum(costs.map((c) => sum(c.fees))), half = known.filter((c) => !c.interestCategoryId || !c.feeCategoryId);
  return {
    title: `Interest and fees of ${card ? cards[0].name : "credit cards"}, ${periodLabel(period)}`, period: range(period),
    totals: known.length ? { interest: money(interest), fees: money(fees), interest_and_fees: money(interest + fees) } : { interest_and_fees: null },
    ...(known.length ? card
      ? { columns: ["month", "interest", "fees"], rows: period.months.map((m, i) => [m, money(costs[0].interest[i]), money(costs[0].fees[i])]) }
      : { columns: ["card", "interest", "fees", "together"], rows: costs.map((c) => [c.card.name, money(sum(c.interest)), money(sum(c.fees)), money(sum(c.interest) + sum(c.fees))]) } : {}),
    notes: [
      "Counted are the entries on a card in the categories that the Credit Cards page keeps for its interest and fees, less what was refunded.",
      ...(unknown.length ? [`Not known for ${listNames(unknown.map((c) => c.name), 12)}: no category for interest or fees is set on the Credit Cards page${known.length ? ", so the total can be too low" : ""}.`] : []),
      ...(half.length ? [`Only one of the two categories is set for ${listNames(half.map((c) => c.name), 12)}.`] : []), ...unread,
    ],
  };
}

/** One list of a card, in full. */
function cardList(c: CardFact, list: "statements" | "plans" | "history", unread: readonly string[]): ToolResult {
  const notes = [...(c.problem ? [c.problem] : []), ...unread];
  if (list === "history") return { title: `Limits and billing days: ${c.name}`, columns: ["from", "what", "value"], rows: (c.history ?? []).map((h) => [h.from ?? "start", h.what, h.value]), notes };
  if (list === "plans") return {
    title: `Instalment plans: ${c.name}`, columns: ["plan", "state", "kept in", "original", "left", "start", "ended", "terms", "to check"],
    rows: (c.planList ?? []).map((p) => [p.name, p.state, p.where, moneyOrNull(p.originalMinor), moneyOrNull(p.leftMinor), p.start, p.end, p.terms, p.problem]),
    notes: [...notes, ...(c.planList?.length ? [] : ["No plans are added or found for this card."])],
  };
  return {
    title: `Statements: ${c.name}`, columns: ["period from", "closed", "due", "balance", "amount due", "minimum", "previous balance", "calculated", "paid", "left to pay", "status", "bank match"],
    rows: [...c.statements].sort((a, b) => b.closingDate.localeCompare(a.closingDate)).map((s) => [s.more?.periodStart ?? null, s.closingDate, s.dueDate, money(s.balanceMinor), moneyOrNull(s.more?.amountDueMinor ?? null), moneyOrNull(s.more?.minimumMinor ?? null), moneyOrNull(s.more?.previousMinor ?? null), moneyOrNull(s.more?.calculatedMinor ?? null), moneyOrNull(s.paidMinor), moneyOrNull(s.leftToPayMinor), s.estimate ? `${s.status}, not entered yet` : s.status, s.more?.match || null]),
    notes: [...notes, "Figures of a statement that is not entered yet are worked out from Actual. An empty amount due means the whole balance; an empty previous balance is carried over from the statement before.", ...(c.noStatement?.length ? [`The bank issued no statement for the cycles closing ${c.noStatement.join(", ")}.`] : [])],
  };
}

export const getCreditCards: Runner<"get_credit_cards"> = async (source, input): Promise<ToolResult> => {
  const { cards: all, unreadable } = await source.cards();
  if (input.list && !input.card) throw new ToolError("Give the card whose list is wanted.");
  if (input.list && input.period?.trim()) throw new ToolError("list gives all there is, without a period. period is for interest and fees: ask for one of the two.");
  const unread = unreadable ? [`${unreadable} saved credit card ${unreadable === 1 ? "record" : "records"} could not be read, so a card, statement or plan may be missing here.`] : [];
  if (input.period?.trim()) return cardCostsOver(source, all, input.period, input.card, unread);
  if (input.card && all.length) {
    const c = pick(all, input.card, (x) => x.name, "card");
    if (input.list) return cardList(c, input.list, unread);
    return {
      title: `Credit card: ${c.name}`,
      totals: {
        owed_now: moneyOrNull(c.owedMinor), ...(c.inPlansMinor ? { of_which_in_instalment_plans: money(c.inPlansMinor) } : {}), credit_limit: moneyOrNull(c.limitMinor), limit_used: c.limitMinor && c.owedMinor !== null ? percent(c.owedMinor, c.limitMinor) : null, purchase_rate: ratePercent(c.aprPercent),
        ...(c.bill ? { last_statement: `${money(c.bill.balanceMinor)}, closed ${formatDay(c.bill.closingDate)}`, left_to_pay: moneyOrNull(c.bill.leftToPayMinor), minimum_left_to_pay: moneyOrNull(c.bill.minimumLeftMinor), due_date: c.bill.dueDate, payment_status: c.bill.status } : {}),
      },
      columns: ["statement closed", "due", "balance", "paid", "left to pay", "status"],
      rows: [...c.statements].sort((a, b) => b.closingDate.localeCompare(a.closingDate)).slice(0, 12).map((s) => [s.closingDate, s.dueDate, money(s.balanceMinor), moneyOrNull(s.paidMinor), moneyOrNull(s.leftToPayMinor), s.estimate ? `${s.status}, not entered yet` : s.status]),
      notes: [
        ...(c.problem ? [c.problem] : []), ...oldStatements([c], source.today), ...unread, ...(c.inPlansMinor ? [`${money(c.inPlansMinor)} of what is owed is in accounts of its instalment plans, so the balance of the card itself in Actual is smaller by that.`] : []), ...(c.plans.length ? [`Instalment plans: ${c.plans.map((p) => `${p.name}${p.leftMinor === null ? "" : `, ${money(p.leftMinor)} left`} (${p.status})`).join("; ")}.`] : []),
        ...(c.statements.length > 12 ? ["The last 12 statements are listed. list statements gives all of them."] : []),
      ],
      hints: ["Bench cannot pay a card. If the user asked to pay it, say that first, then what is due."],
    };
  }
  const known = all.filter((c) => c.owedMinor !== null), planned = all.some((c) => c.inPlansMinor);
  const nameOf = (cards: CardFact[]) => listNames(cards.map((c) => c.name));
  const noBill = all.filter((c) => (c.bill?.leftToPayMinor ?? null) === null), noLimit = all.filter((c) => c.limitMinor === null);
  return {
    title: "Credit cards",
    totals: { cards: all.length, ...(all.length ? { total_owed: money(sum(known.map((c) => c.owedMinor!))), left_to_pay_on_last_statements: money(sum(all.map((c) => c.bill?.leftToPayMinor ?? 0))), total_limit: money(sum(all.map((c) => c.limitMinor ?? 0))) } : {}) },
    columns: ["card", "owed", ...(planned ? ["of that in plans"] : []), "left to pay", "due", "payment status", "limit", "limit used"],
    rows: all.map((c) => [c.name, moneyOrNull(c.owedMinor), ...(planned ? [c.owedMinor === null ? null : money(c.inPlansMinor)] : []), ...billCells(c), moneyOrNull(c.limitMinor), c.limitMinor && c.owedMinor !== null ? percent(c.limitUsedMinor ?? c.owedMinor, c.limitMinor) : null]),
    notes: [
      ...(all.length ? ["owed includes purchases since the last statement and instalment plans; left to pay is what remains of the last statement entered from the bank."] : ["No cards have been added to the Credit Cards page."]), ...(planned ? ["What is in plans has accounts of its own in Actual, so the balance of a card there is smaller than what is owed by that much."] : []), ...(all.some((c) => c.owedMinor !== null && c.limitUsedMinor != null && c.limitUsedMinor !== c.owedMinor) ? ["limit used counts payments and refunds that have not cleared as not there yet, so it can be more than what is owed."] : []), ...oldStatements(all, source.today), ...unread,
      ...(known.length < all.length ? [`The balance of ${nameOf(all.filter((c) => c.owedMinor === null))} could not be read, so the total is too low.`] : []),
      ...(noBill.length ? [`left_to_pay_on_last_statements does not include ${nameOf(noBill)}: what is left to pay there is not known.`] : []), ...(noLimit.length ? [`total_limit does not include ${nameOf(noLimit)}: no limit is entered.`] : []),
      ...(await notAdded(source, "credit-card", new Set(all.map((c) => c.accountId)), "Credit Cards")),
    ],
  };
};

export const getAssets: Runner<"get_assets"> = async (source, input): Promise<ToolResult> => {
  const period = monthsPeriod(input.period, source.today, buildLedger((await source.insights()).facts).firstMonth, "this-year");
  const { rows, equity } = await source.assets(period);
  const closing = (r: (typeof rows)[number]) => (r.kind === "registered" && r.state === "ready" ? r.bridge.closingMinor : r.closingMinor);
  const unregistered = rows.filter((r) => r.kind === "unregistered");
  return {
    title: `Assets, ${periodLabel(period)}`, period: range(period),
    totals: {
      assets: rows.length, total_value: money(sum(rows.map(closing))),
      ...(equity.state === "ready" ? { value_of_assets_with_a_loan: money(equity.valueMinor), debt_on_them: money(equity.debtMinor), equity_in_them: money(equity.endMinor), loan_to_value: equity.ltvPercent === null ? null : `${equity.ltvPercent.toFixed(1)}%` } : {}),
    },
    columns: ["asset", "value", "linked debt", "equity", "bought or added", "revalued", "depreciation", "sold", "type"],
    rows: rows.map((r) => {
      if (r.kind !== "registered" || r.state !== "ready") return [r.name, money(closing(r)), null, null, null, null, null, null, accountClassLabel(r.accountClass)];
      const b = r.bridge, end = r.equity.end;
      return [r.name, money(b.closingMinor), r.linked ? moneyOrNull(end.debtMinor) : null, r.linked ? moneyOrNull(end.equityMinor) : null, money(b.capitalMinor), money(b.revaluationMinor), money(b.depreciationMinor), money(b.disposalMinor), accountClassLabel(r.accountClass)];
    }),
    notes: [
      ...(rows.length ? ["Value is at the end of the period; the other columns are changes within it. Investments and retirement accounts are not assets here."] : ["There are no property, vehicle or other fixed asset accounts."]),
      ...(equity.state === "unavailable" ? [`Equity cannot be given: ${equity.reason}.`] : []), ...rows.flatMap((r) => (r.kind === "registered" && r.state === "unavailable" ? [`${r.name}: ${r.reason}. Only its balance is given.`] : [])),
      ...(unregistered.length ? [`Not added to the Assets page, so only the balance is known: ${listNames(unregistered.map((r) => r.name))}.`] : []),
    ],
  };
};

/** What more payments or income, once or every month for a time, do together to the cash of a plan. Money in is written with a minus. */
function whatIf(lines: readonly { amount: string; month?: string; every_month?: boolean; until?: string; name?: string }[], c: Computed, from: number, minimum: number | null) {
  const span = `It runs from ${monthLabel(c.months[from])} to ${monthLabel(c.months[c.months.length - 1])}.`, end = c.months.length - 1;
  const tried = lines.map((line) => {
    const start = line.month ? c.months.indexOf(line.month) : from;
    if (start < from) throw new ToolError(`The plan has no ${monthLabel(line.month!)} from now on. ${span}`);
    if (line.until && !line.every_month) throw new ToolError("until goes with every_month: without it a payment is made once.");
    if (line.until && line.until < c.months[start]) throw new ToolError(`until is ${monthLabel(line.until)}, before the first month, ${monthLabel(c.months[start])}.`);
    // A line that goes on after the plan ends counts to its end.
    const until = !line.every_month ? start : line.until && line.until < c.months[end] ? c.months.indexOf(line.until) : end, amount = toMinor(line.amount) * (line.amount.startsWith("-") ? -1 : 1);
    const when = `${line.every_month ? " every month from" : " in"} ${monthLabel(c.months[start])}${line.every_month && line.until ? ` to ${monthLabel(line.until)}` : ""}`;
    return { start, until, amount, text: `${line.name ? `${line.name}, ` : ""}${money(Math.abs(amount))} ${amount < 0 ? "more in" : "out"}${when}` };
  });
  const closing = c.closing.map((v, i) => tried.reduce((left, t) => left - (i < t.start ? 0 : t.amount * (Math.min(i, t.until) - t.start + 1)), v));
  const ahead = c.months.map((month, i) => ({ month, amount: closing[i], before: c.closing[i] })).slice(from), lowest = ahead.reduce((a, b) => (b.amount < a.amount ? b : a));
  const floor = minimum ?? 0, below = ahead.find((m) => m.amount < floor), already = ahead.find((m) => m.before < floor);
  const what = tried.map((t) => t.text).join("; "), limit = minimum === null ? "zero" : `the minimum of ${money(minimum)}`;
  return {
    closing, totals: { with_this_lowest: `${money(lowest.amount)} in ${monthLabel(lowest.month)}`, with_this_end_of_plan: money(closing[closing.length - 1]) },
    notes: [`With ${what}: ${below ? `cash is below ${limit} at the end of ${monthLabel(below.month)}${already ? `; without it, that happens at the end of ${monthLabel(already.month)}` : ", and without it never in this plan"}` : `cash stays at or above ${limit} at every month end of the plan`}. This is only worked out here; the plan is not changed. Cash within a month can be lower.`],
  };
}

export const getCashflowPlan: Runner<"get_cashflow_plan"> = async (source, input): Promise<ToolResult> => {
  const { names, unreadable } = await source.planNames();
  const broken = unreadable ? [`${unreadable} saved ${unreadable === 1 ? "plan" : "plans"} could not be read.`] : [];
  if (!names.length) return { title: "Cashflow plans", totals: { plans: 0 }, notes: ["No cashflow plan has been made on the Cashflow Planning page.", ...broken], hints: ["For a future month, get_budget, get_upcoming and past averages can still help."] };
  const { doc, computed: c, failedReads } = await source.plan(input.plan ? pick(names, input.plan, (n) => n, "plan") : names[0]);
  const from = Math.max(0, c.currentIndex);
  const shown = c.months.map((month, i) => ({ month, i })).slice(from, from + input.months);
  const last = shown[shown.length - 1];
  const at = (point: { month: string; amount: number } | null) => (point ? `${money(point.amount)} in ${monthLabel(point.month)}` : null);
  const idea = input.what_if ? whatIf(input.what_if, c, from, doc.minimumCash) : null;
  return {
    title: `Cashflow plan: ${doc.name}`, ...(last ? { period: { from: `${shown[0].month}-01`, to: last.month } } : {}),
    totals: {
      cash_now: money(c.kpis.cashNow), lowest_in_next_12_months: at(c.kpis.lowest12), end_of_this_year: at(c.kpis.endOfYear), end_of_plan: at(c.kpis.endOfPlan),
      ...(doc.minimumCash === null ? {} : { minimum_cash_wanted: money(doc.minimumCash), first_month_below_it: c.kpis.firstBelow }),
      ...idea?.totals,
    },
    columns: ["month", ...SECTIONS.map((s) => SECTION_LABEL[s].toLowerCase()), "net", "cash at end", ...(idea ? ["cash at end with this"] : []), ...(c.savings ? ["savings at end"] : [])],
    rows: shown.map(({ month, i }) => [month, ...SECTIONS.map((s) => money(c.sectionTotals[s][i])), money(c.net[i]), money(c.closing[i]), ...(idea ? [money(idea.closing[i])] : []), ...(c.savings ? [money(c.savings[i])] : [])]),
    notes: [
      ...(idea?.notes ?? []), "The user's own plan, not a prediction. Expenses, savings and debt are money out.", ...(c.currentIndex >= from && c.kinds[from] === "current" ? [`${monthLabel(c.months[from])} is what was recorded so far plus what the plan still expects.`] : []),
      ...c.goals.map((g) => `Goal ${g.goal.name}: ${money(g.goal.amount)} by ${monthLabel(g.goal.month)}${g.projected === null ? "" : `, plan reaches ${money(g.projected)}${g.shortfall ? `, short by ${money(g.shortfall)}` : ""}`}.`),
      ...(names.length > 1 && !input.plan ? [`This is the plan worked on last. Other plans: ${listNames(names.slice(1))}.`] : []), ...(failedReads.length ? [`Could not be read, so left out of the plan: ${failedReads.join(", ")}.`] : []), ...broken,
    ],
  };
};

/** Schedules can hold an approximate amount or a range: giving one figure for either would claim more than is known. */
/** From and to, of an amount that is not one exact figure. Actual takes "about" as 7.5% either way. */
const rangeOf = ({ amount, amountOp }: Schedule): { range?: [number, number] } => {
  if (amount && typeof amount === "object") { const [a, b] = [amount.num1, amount.num2].map(Math.abs); return { range: [Math.min(a, b), Math.max(a, b)] }; }
  const middle = Math.abs(amount ?? 0), off = Math.round(middle * 0.075);
  return amountOp === "isapprox" ? { range: [middle - off, middle + off] } : {};
};
const aboutOf = ({ amount, amountOp }: Schedule): { about?: string } =>
  amount && typeof amount === "object" ? { about: [amount.num1, amount.num2].map(Math.abs).sort((a, b) => a - b).map(money).join(" to ") } : amountOp === "isapprox" ? { about: `about ${money(Math.abs(amount ?? 0))}` } : {};

export type DueItem = { date: string; what: string; kind: "bill" | "income" | "transfer" | "loan" | "card"; minor: number | null; /** The amount as the schedule has it, where that is not one exact figure. */ about?: string; range?: [number, number]; account: string | null;
  payeeId?: string; /** The account it is paid from or comes into, and the own account on the other side of it. */ accountId?: string | null; otherId?: string | null; /** As the schedule has it: money out of `accountId` is negative. */ signed?: number;
};

/** A bill that may be a loan or card payment already in the list: the same amount around the same day suggests it but does not prove it. */
export function maybeTwice(items: readonly DueItem[]): DueItem[] {
  const debts = items.filter((i) => i.kind === "loan" || i.kind === "card");
  return items.filter((i) => i.kind === "bill" && i.minor && debts.some((d) => d.minor === i.minor && Math.abs(Date.parse(d.date) - Date.parse(i.date)) <= 3 * 86_400_000));
}

/** Everything due in the next `days` days, with what is overdue, and what could not be read or worked out. */
export async function readDue(source: ToolSource, days: number) {
  const until = new Date(Date.parse(`${source.today}T00:00:00Z`) + (days - 1) * 86_400_000).toISOString().slice(0, 10);
  const schedules = await source.schedules(), payees = new Map((await source.payees()).map((p) => [p.id, p])), accounts = new Map((await source.accounts()).map((a) => [a.id, a.name]));
  const items: DueItem[] = [], notes: string[] = [], unclear: string[] = [], paidTo = new Map<string, string[]>();
  for (const s of schedules) {
    if (s.completed) continue;
    const payee = s.payeeId ? payees.get(s.payeeId) : undefined, name = s.name?.trim() || payee?.name || "Unnamed schedule";
    const found = scheduleDates(s, until);
    if (!found.ok) { unclear.push(name); continue; }
    if (found.dates.length && payee?.transferAccountId) paidTo.set(payee.transferAccountId, [...(paidTo.get(payee.transferAccountId) ?? []), name]);
    const amount = s.amount == null ? null : typeof s.amount === "number" ? s.amount : Math.round((s.amount.num1 + s.amount.num2) / 2);
    for (const date of found.dates) items.push({ date, what: name, kind: payee?.transferAccountId ? "transfer" : (amount ?? 0) > 0 ? "income" : "bill", minor: amount === null ? null : Math.abs(amount), ...(amount === null ? {} : { ...aboutOf(s), ...rangeOf(s) }), account: (s.accountId && accounts.get(s.accountId)) || null, payeeId: s.payeeId ?? undefined, accountId: s.accountId, otherId: payee?.transferAccountId ?? null, ...(amount === null ? {} : { signed: amount }) });
  }
  /** Payments that are also there as a scheduled transfer, with what that is called. */
  const twice: { name: string; by: string[] }[] = [];
  const read = async <T,>(what: string, from: () => Promise<T[]>): Promise<T[]> => { try { return await from(); } catch { notes.push(`${what} could not be read, so their payments are missing.`); return []; } };
  for (const l of await read("Loans", () => source.loans())) {
    if (l.state !== "active" || l.lent || !l.schedule?.next || l.schedule.next.date > until) continue;
    items.push({ date: l.schedule.next.date, what: l.name, kind: "loan", minor: l.schedule.next.amountMinor, account: null, otherId: l.accountId });
    if (l.accountId && paidTo.has(l.accountId)) twice.push({ name: l.name, by: paidTo.get(l.accountId)! });
  }
  const before = notes.length;
  let unreadCards = 0;
  const cards = await read("Credit cards", async () => { const found = await source.cards(); unreadCards = found.unreadable; return found.cards; }), cardsRead = notes.length === before;
  if (unreadCards) notes.push(`${unreadCards} saved credit card ${unreadCards === 1 ? "record" : "records"} could not be read, so a card payment may be missing.`);
  for (const c of cards) {
    if (!c.bill?.leftToPayMinor || c.bill.dueDate > until) continue;
    items.push({ date: c.bill.dueDate, what: c.name, kind: "card", minor: c.bill.leftToPayMinor, account: null, otherId: c.accountId });
    if (paidTo.has(c.accountId)) twice.push({ name: c.name, by: paidTo.get(c.accountId)! });
  }
  // Silence about a card would read as nothing to pay.
  const noBill = cards.filter((c) => c.owedMinor !== 0 && (!c.bill || c.bill.leftToPayMinor === null)).map((c) => c.name);
  if (noBill.length) notes.push(`No payment can be shown for ${listNames(noBill)}: the Credit Cards page has no statement to work it out from.`);
  items.sort((a, b) => a.date.localeCompare(b.date));
  return { until, items, notes, unclear, twice, cards, cardsRead };
}

/** Days a scheduled transfer can be away from the payment it is for. */
const PAYS_WITHIN = 10;
/**
 * How much of a loan or card payment the scheduled transfers in the list pay. A loan takes one transfer of about the same amount: an extra
 * repayment does not replace it. A card bill is less by whatever goes to the card until it is due. One with no known amount pays all.
 */
function paidBy(items: readonly DueItem[], debt: DueItem): number {
  const due = debt.minor ?? 0, apart = (t: DueItem) => (Date.parse(t.date) - Date.parse(debt.date)) / 86_400_000;
  const to = items.filter((t) => t.kind === "transfer" && debt.otherId && t.otherId === debt.otherId && (t.signed ?? -1) < 0);
  if (debt.kind === "card") return Math.min(due, sum(to.filter((t) => apart(t) <= 3).map((t) => t.minor ?? due)));
  return to.some((t) => Math.abs(apart(t)) <= PAYS_WITHIN && (t.minor === null || Math.abs(t.minor - due) * 10 <= due)) ? due : 0;
}

type Ahead = { /** The balance at the end of the day of each item. */ after: Map<DueItem, number>; totals: Record<string, ToolCell>; notes: string[] };

/**
 * What the balance becomes as everything that is due comes and goes. Of all bank and cash accounts together, as the payday line of the
 * briefing counts, or of one account: then a loan or card payment is left out, because Bench does not know from which account it is paid.
 */
async function balancesAhead(source: ToolSource, wanted: string, items: readonly DueItem[]): Promise<Ahead> {
  const { today } = source, month = monthOf(today), every = buildLedger((await source.insights()).facts), cashIds = [...every.account.values()].filter((a) => a.accountClass === "bank" || a.accountClass === "cash").map((a) => a.id);
  const all = /^(all|cash)$/i.test(wanted.trim()) && ![...every.account.values()].some((a) => fold(a.name) === fold(wanted));
  if (all && !cashIds.length) throw new ToolError("There are no bank or cash accounts. Name an account, or leave out balances.");
  const read = all ? null : await readLedger(source, wanted), mine = new Set(read ? read.ledger.account.keys() : cashIds), whole = cashIds.length > 0 && cashIds.every((id) => mine.has(id));
  const due = items.filter((i) => i.date >= today), notes: string[] = [], unplaced: DueItem[] = [], open: DueItem[] = [], linked = new Set<DueItem>();
  const moved = (i: DueItem): number => {
    const debt = i.kind === "loan" || i.kind === "card", paid = debt ? paidBy(due, i) : 0;
    // The transfer that pays it is in the list by itself.
    if (paid) linked.add(i);
    if (i.minor !== null && paid >= i.minor && paid) return 0;
    const known = debt ? null : i.accountId ?? null, touches = (known !== null && mine.has(known)) || (!!i.otherId && mine.has(i.otherId)) || (known === null && whole);
    if (i.minor === null) { if (touches) open.push(i); return 0; }
    const amount = i.signed ?? paid - i.minor, own = known === null ? whole : mine.has(known);
    if (known === null && !whole) unplaced.push(i);
    return (own ? amount : 0) - (i.otherId && mine.has(i.otherId) ? amount : 0);
  };
  const change = new Map(due.map((i) => [i, moved(i)])), start = sum([...mine].map((id) => every.balanceAt(id, month)));
  const after = new Map<DueItem, number>(), days = [...new Set(due.map((i) => i.date))].sort(), ends: { date: string; balance: number }[] = [{ date: today, balance: start }];
  let balance = start;
  for (const date of days) { const own = due.filter((i) => i.date === date); balance += sum(own.map((i) => change.get(i)!)); ends.push({ date, balance }); for (const i of own) after.set(i, balance); }
  const lowest = (of: typeof ends) => of.reduce((a, b) => (b.balance < a.balance ? b : a));
  const low = lowest(ends), income = due.find((i) => i.kind === "income" && change.get(i)! > 0 && i.date > today), before = income && lowest(ends.filter((e) => e.date < income.date));
  const label = all ? "all bank and cash accounts" : read!.accountLabel!, saved = whole ? sum([...every.account.values()].filter((a) => rungOfFact(a) === "savings" && !mine.has(a.id)).map((a) => Math.max(0, every.balanceAt(a.id, month)))) : 0;
  const names = (of: readonly DueItem[]) => listNames([...new Set(of.map((i) => i.what))], 4), again = maybeTwice(due).filter((i) => change.get(i)! < 0 && whole);
  const late = items.filter((i) => i.date < today && i.kind !== "income" && i.minor && (i.accountId ? mine.has(i.accountId) : whole) && !(i.otherId && mine.has(i.otherId)));
  notes.push(
    `The balance is that of ${label}, at the end of each day. Only what is due in this list is taken off: shopping and other spending without a schedule is not, so expect less.`,
    ...(income && before ? [`Until the next income on ${income.date} (${income.what}) the lowest is ${money(before.balance)}${before.balance < 0 ? ", so it is not enough" : ""}.`] : ["No scheduled income comes in during this time."]),
    ...(all && mine.size > 1 ? [`Counted: ${listNames([...mine].map((id) => every.account.get(id)!.name), 12)}.`] : []),
    ...(late.length ? [`What is overdue is not taken off. If it is still to be paid, every balance is ${money(sum(late.map((i) => i.minor!)))} lower.`] : []),
    ...(open.length ? [`Not in the balance, because the amount is not known: ${names(open)}.`] : []),
    ...(unplaced.length ? [`Not in the balance, because it is not known from which account it is paid: ${names(unplaced)}.`] : []),
    ...(linked.size ? [`Counted once, with the transfer that pays it: ${names([...linked])}.`] : []),
    ...(again.length ? [`${names(again)} may be a loan or card payment that is counted twice; without it the balances after it are ${money(sum(again.map((i) => i.minor!)))} higher.`] : []),
    ...(saved ? [`Another ${money(saved)} is in savings that can be used now, and is not in the balance.`] : []),
  );
  return { after, notes, totals: { balance_today: money(start), lowest_balance: money(low.balance), lowest_on: low.date, balance_at_end: money(balance), ...(income && before ? { lowest_before_next_income: money(before.balance), next_income_on: income.date } : {}) } };
}

export const getUpcoming: Runner<"get_upcoming"> = async (source, input): Promise<ToolResult> => {
  const { until, items, notes, unclear, twice: both, cards, cardsRead } = await readDue(source, input.days);
  // Worked out before the list is narrowed to one bill: the others are paid all the same.
  const ahead = input.balances ? await balancesAhead(source, input.balances, items) : null;
  const settled = cards.filter((c) => c.bill?.leftToPayMinor === 0).map((c) => c.name), later = cards.filter((c) => c.bill?.leftToPayMinor && c.bill.dueDate > until);
  if (cardsRead) notes.push(...(await notAdded(source, "credit-card", new Set(cards.map((c) => c.accountId)), "Credit Cards").catch(() => [])));
  const missing = notes.length > 0;
  if (settled.length) notes.push(`Nothing is left to pay on the last statement of ${listNames(settled)}. What was bought since then comes with the next statement.`);
  if (later.length) notes.push(`Due after this time: ${later.map((c) => `${c.name} ${money(c.bill!.leftToPayMinor!)} on ${c.bill!.dueDate}`).join("; ")}.`);
  // What should already have happened is told apart: it is not due in this time, and it may only be missing from the records.
  if (input.text) {
    // Every figure below is then about this one.
    const wanted = input.text; items.splice(0, items.length, ...items.filter((i) => fits(i.what, wanted)));
    // What is missing from the list may be the very one that was asked for.
    const unread = [...(missing ? notes : []), ...(unclear.length ? [`The dates of ${listNames(unclear)} could not be worked out.`] : [])];
    if (!items.length && unread.length) throw new ToolError(`Nothing called "${wanted}" was found for the next ${input.days} days, but the list is not complete, so it may still be due. ${unread.join(" ")}`);
    if (!items.length) throw new ToolError(`Nothing called "${wanted}" is due in the next ${input.days} days. Ask for more days. list_schedules looks through every schedule.`);
  }
  const listed = new Set(items.map((i) => i.what)), twice = both.filter((t) => listed.has(t.name) && t.by.some((b) => listed.has(b))).map((t) => t.name);
  const isLate = (i: DueItem) => i.date < source.today, late = items.filter(isLate), due = items.filter((i) => !isLate(i));
  // Told in order, because a small model compares amounts that are close wrongly.
  const largest = due.filter((i) => i.minor && (i.kind === "bill" || i.kind === "loan" || i.kind === "card")).sort((a, b) => b.minor! - a.minor!).slice(0, 3);
  const add = (from: DueItem[]) => moneyOrNull(from.length ? sum(from.map((i) => i.minor ?? 0)) : null);
  const total = (kind: DueItem["kind"]) => add(due.filter((i) => i.kind === kind));
  // The sum is given, or a model adds the parts up itself. Transfers are left out, and there is none when a bill has the amount of a loan or card payment, or may have it: it may be the same payment.
  const toPay = due.filter((i) => i.minor !== null && (i.kind === "bill" || i.kind === "loan" || i.kind === "card")), bills = toPay.flatMap((i) => (i.kind === "bill" ? [i.range ?? [i.minor!, i.minor!]] : []));
  const inAll = new Set(toPay.map((i) => i.kind)).size > 1 && !toPay.some((i) => i.kind !== "bill" && bills.some(([from, to]) => i.minor! >= from && i.minor! <= to));
  const lateIn = late.filter((i) => i.kind === "income"), lateOut = late.filter((i) => i.kind !== "income");
  const shown = cut(items, 80), label = { bill: "scheduled bill", income: "scheduled income", transfer: "scheduled transfer", loan: "loan payment", card: "card payment" };
  return {
    title: `${input.text ? `"${input.text}" due` : "Due"} in the next ${input.days} days`, period: { from: source.today, to: until },
    totals: { scheduled_bills: total("bill"), scheduled_income: total("income"), scheduled_transfers: total("transfer"), loan_payments: total("loan"), card_payments: total("card"), ...(inAll ? { bills_loans_and_cards_together: add(toPay) } : {}), ...(lateOut.length ? { overdue_payments: add(lateOut) } : {}), ...(lateIn.length ? { overdue_income: add(lateIn) } : {}), ...ahead?.totals },
    columns: ["date", "what", "amount", "kind", "account", ...(ahead ? ["balance after this day"] : [])], ...shown, rows: shown.rows.map((i) => [i.date, i.what, i.about ?? moneyOrNull(i.minor), `${isLate(i) ? "overdue " : ""}${label[i.kind]}`, i.account, ...(ahead ? [moneyOrNull(ahead.after.get(i))] : [])]),
    notes: [
      ...(ahead?.notes ?? []),
      ...(largest.length > 1 ? [`Largest to pay: ${largest.map((i) => `${i.what} ${money(i.minor!)} on ${i.date}`).join("; ")}.`] : []),
      ...(items.some((i) => i.about) ? ["Amounts given as about, or as a range, are estimates. The totals use the middle of a range, so they are estimates too."] : []),
      ...(items.length ? ["The kind says which way the money goes. Only the next payment of each loan and the last statement of each card are included."] : ["Nothing is due in this time."]),
      ...(twice.length ? [`Also scheduled as a transfer, so listed twice: ${listNames(twice)}. The totals overlap.`] : items.some((i) => i.kind === "loan" || i.kind === "card") ? ["A loan or card payment may also be there as a scheduled bill, so the totals can overlap."] : []),
      ...(late.length ? [`${late.length} overdue: dated before today, and no payment is recorded. The other totals leave ${late.length === 1 ? "it" : "them"} out.`] : []), ...(items.some((i) => i.minor === null) ? ["Some schedules have no amount and are not in the totals."] : []),
      ...(unclear.length ? [`The dates of ${listNames(unclear)} could not be worked out.`] : []), ...notes,
    ],
    hints: [...(late.length ? ["Give what is overdue apart from what is due."] : []), ...(missing ? ["Say which cards or loans have no payment in this list, so the user does not take it for complete."] : [])],
  };
};
