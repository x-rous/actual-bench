import type { ActivitySnapshot } from "@/features/credit-cards/lib/activity";
import { billingOn, hasNoStatement, nearestClosing, SAME_CYCLE_DAYS } from "@/features/credit-cards/lib/cycles";
import { discoverPlans } from "@/features/credit-cards/lib/derive/planDiscovery";
import { NEW_CARD_DEFAULTS, type BillingChange, type Card, type RepaymentPlan, type Statement, type Workspace } from "@/features/credit-cards/lib/models";
import { statementReview } from "@/features/credit-cards/lib/statements";
import { createCreditCardStore } from "@/features/credit-cards/lib/store/store";
import { memoryPersistence } from "@/features/credit-cards/lib/store/persistence";
import { money } from "@/features/financial-insights/format";
import { classMapsFromRecords, resolveAccountClass } from "@/lib/account-class";
import { ToolError } from "@/lib/ai/tools/source";
import { pick } from "@/lib/ai/tools/shared";
import { diffWorkspaces } from "@/lib/credit-cards/changes";
import { generateId } from "@/lib/uuid";
import { addDays, addMonths, daysBetween } from "@/lib/financial-models/calendar/dates";
import type { Account } from "@/types/entities";
import { benchOf, item, plural, signed, titleOf, type ChangeReader } from "./directory";
import { same } from "./state";
import type { ChangeInput } from "./tools";
import type { ChangeItem, ChangePlan } from "./types";

type Line = ChangeInput<"cards">["items"][number];
const AUTO = { unknown: "autopay not set", off: "no autopay", minimum: "autopay of the minimum", full: "autopay in full", fixed: "autopay of a fixed amount" };
/** The limit a card has on a day: a change that starts later does not count yet. */
const limitOn = (w: Workspace, card: Card, day: string) => [...w.limitChanges].filter((l) => l.cardId === card.id && l.effectiveDate <= day).sort((a, b) => b.effectiveDate.localeCompare(a.effectiveDate))[0]?.limitMinor ?? card.creditLimitMinor;

/** What a person set about a card, in words; only what the line is about when `only` says so. */
function wordsOf(stored: Card, day: string, limit: number | null, only: (key: string) => boolean): string {
  const card = { ...stored, ...billingOn(stored, day) };
  const due = card.dueRule ? (card.dueRule.kind === "day-of-month" ? `due on day ${card.dueRule.value}` : `due ${card.dueRule.value} days after closing`) : "no due day";
  const parts: [string, string][] = [
    ["limit", limit === null ? "no limit" : `limit ${money(limit)}`], ["apr", card.purchaseAprBps === null ? "no rate" : `${card.purchaseAprBps / 100}% a year`],
    ["closing", card.closingDay ? `closes on day ${card.closingDay}` : card.closingDaysBeforeDue ? `closes ${card.closingDaysBeforeDue} days before it is due` : "no closing day"], ["due", due],
    ["minimum", `minimum ${card.minimumPercentBps === null ? "" : `${card.minimumPercentBps / 100}% `}${card.minimumFloorMinor === null ? "" : `at least ${money(card.minimumFloorMinor)}`}`.trim()],
    ["autopay", AUTO[card.autoPay]], ["fee", card.annualFeeMinor === null ? "no yearly fee" : `yearly fee ${money(card.annualFeeMinor)}${card.annualFeeRenewalDate ? ` on ${card.annualFeeRenewalDate}` : ""}`], ["status", card.status],
  ];
  return parts.filter(([key]) => only(key)).map(([, words]) => words).join(", ");
}

const touched = (line: Line) => (key: string) => ({ limit: line.limit, apr: line.apr_percent, closing: line.closing_day, due: line.due_day ?? line.due_days_after_closing, minimum: line.minimum_percent ?? line.minimum_at_least, autopay: line.autopay, fee: line.yearly_fee ?? line.yearly_fee_date, status: line.active })[key as "limit"] !== undefined;

/** Billing days given with a date start there. Without one they correct the days in force today, which can be those of an earlier change. */
function billing(line: Line, card: Card, today: string): Partial<Card> {
  const { closingDay, closingDaysBeforeDue, dueRule }: Partial<Card> = settings(line);
  if (closingDay === undefined && dueRule === undefined) { if (line.billing_from) throw new ToolError("billing_from needs the new closing_day, or when payment is due."); return {}; }
  const from = line.billing_from ?? card.billingChanges.findLast((b) => b.effectiveDate <= today)?.effectiveDate;
  if (!from) return {};
  const old = billingOn(card, from), rule = { closingDay: closingDay ?? old.closingDay, closingDaysBeforeDue: closingDaysBeforeDue === undefined ? old.closingDaysBeforeDue : closingDaysBeforeDue, dueRule: dueRule ?? old.dueRule };
  if (!rule.dueRule) throw new ToolError("Say when payment is due on the new billing days.");
  const change: BillingChange = { effectiveDate: from, ...rule, dueRule: rule.dueRule };
  return { closingDay: card.closingDay, closingDaysBeforeDue: card.closingDaysBeforeDue, dueRule: card.dueRule, billingChanges: [...card.billingChanges.filter((b) => b.effectiveDate !== from), change].sort((a, b) => a.effectiveDate.localeCompare(b.effectiveDate)) };
}

const figures = (s: Pick<Statement, "balanceMinor" | "minimumDueMinor" | "amountDueMinor" | "previousBalanceMinor" | "dueDate" | "periodStart">, all: boolean) => [
  `balance ${money(s.balanceMinor)}`, `minimum ${money(s.minimumDueMinor)}`, ...(s.amountDueMinor === null ? [] : [`amount due ${money(s.amountDueMinor)}`]), ...(s.previousBalanceMinor === null ? [] : [`previous balance ${money(s.previousBalanceMinor)}`]), `due ${s.dueDate}`, ...(all ? [`from ${s.periodStart}`] : []),
].join(", ");

const planWords = (p: RepaymentPlan, accounts: readonly Account[]) => [
  p.status, p.recordedAs === "plan-account" ? `in ${accounts.find((a) => a.id === p.planAccountId)?.name ?? "a plan account"}${p.planAccountTag ? ` ${p.planAccountTag}` : ""}` : p.recordedAs === "card-balance" ? "in the card balance" : "billed on the card",
  p.originalAmountMinor === null ? "original amount not known" : `original ${money(p.originalAmountMinor)}`, p.startDate && `from ${p.startDate}`, p.opening && `${money(p.opening.principalMinor)} left on ${p.opening.date}`, p.scheduleKind ?? "no schedule",
  p.instalmentCount && `${p.instalmentCount} instalments`, p.instalmentMinor && `${money(p.instalmentMinor)} each`, p.minimumPercentBps !== null && `minimum ${p.minimumPercentBps / 100}%${p.minimumFloorMinor === null ? "" : ` at least ${money(p.minimumFloorMinor)}`}`, p.firstDueDate && `first due ${p.firstDueDate}`, p.aprBps && `${p.aprBps / 100}% a year`, p.upfrontFeeMinor && `fee ${money(p.upfrontFeeMinor)}`, p.monthlyFeeMinor && `monthly fee ${money(p.monthlyFeeMinor)}`, p.expiryDate && `until ${p.expiryDate}`, p.endedOn && `ended ${p.endedOn}`,
].filter(Boolean).join(", ");

/** The plan a line adds or changes. One found in a plan account starts from what its transfers say, as on the page. */
function planOf(line: Line, card: Card, workspace: Workspace, snapshot: ActivitySnapshot, accounts: readonly Account[]) {
  if (!line.plan) throw new ToolError("Give the plan's name.");
  const wanted = line.plan.trim().toLowerCase(), is = (...names: (string | null)[]) => names.some((n) => n?.toLowerCase() === wanted), mine = workspace.plans.filter((p) => p.cardId === card.id && is(p.name, p.planAccountTag));
  if (mine.length > 1) throw new ToolError(`There are ${mine.length} plans "${line.plan}". Name it by its tag.`);
  const existing = mine[0], matches = existing ? [] : discoverPlans(card, workspace, snapshot).candidates.filter((c) => is(c.name, c.tag));
  if (matches.length > 1) throw new ToolError(`${matches.length} plans were found as "${line.plan}". Name the one meant by its tag.`);
  const found = matches[0], account = line.plan_account === undefined ? undefined : pick(accounts, line.plan_account, (a) => a.name, "account");
  const start: Partial<RepaymentPlan> = existing ?? (found ? {
    name: found.name, recordedAs: "plan-account", planAccountId: found.accountId, planAccountTag: found.tag, originalAmountMinor: found.originalMinor || null, startDate: found.startDate, status: found.finished ? "completed" : "active", endedOn: found.finished ? found.lastDate : null,
  } : { name: line.plan.trim(), recordedAs: line.kept_in ?? (account ? "plan-account" : undefined) });
  if (!start.recordedAs) throw new ToolError(`No plan "${line.plan}" is added or found for this card. To add one, say where it is kept with kept_in.`);
  if ((line.left === undefined) !== (line.left_on === undefined)) throw new ToolError("left and left_on go together.");
  const kind = line.kept_in ?? (account ? "plan-account" : start.recordedAs), schedule = line.schedule === undefined ? {} : line.schedule === "none" ? { scheduleKind: null, firstDueDate: null, instalmentCount: null, instalmentMinor: null, expiryDate: null } : { scheduleKind: line.schedule };
  const set = <K extends keyof RepaymentPlan>(key: K, value: RepaymentPlan[K] | undefined) => (value === undefined ? {} : { [key]: value });
  const plan = {
    ...start, id: existing?.id ?? generateId(), cardId: card.id, revision: existing?.revision ?? 1, ...set("name", line.rename), recordedAs: kind, ...(kind === "plan-account" ? set("planAccountId", account?.id) : { planAccountId: null, planAccountTag: null }), ...(kind === "plan-account" ? set("planAccountTag", line.plan_tag) : {}),
    ...set("originalAmountMinor", line.original === undefined ? undefined : signed(line.original)), ...set("startDate", line.start), ...(line.left_on !== undefined ? { opening: { date: line.left_on, principalMinor: signed(line.left!) } } : {}), ...schedule,
    ...set("firstDueDate", line.first_due), ...set("instalmentCount", line.instalments), ...set("instalmentMinor", line.instalment === undefined ? undefined : signed(line.instalment)), ...set("aprBps", line.plan_rate === undefined ? undefined : Math.round(line.plan_rate * 100)),
    ...set("upfrontFeeMinor", line.upfront_fee === undefined ? undefined : signed(line.upfront_fee)), ...set("monthlyFeeMinor", line.monthly_fee === undefined ? undefined : signed(line.monthly_fee)), ...set("expiryDate", line.plan_until), ...set("status", line.state), ...set("endedOn", line.state === "active" ? null : line.ended_on),
  };
  // As in the plan editor: only this schedule has a minimum, which starts as the card's own.
  if (plan.scheduleKind !== "minimum-deadline" && (line.minimum_percent ?? line.minimum_at_least) !== undefined) throw new ToolError("A minimum payment belongs to a plan with the schedule minimum-deadline.");
  const own = start.scheduleKind === "minimum-deadline" ? start : card;
  const minimum = plan.scheduleKind !== "minimum-deadline" ? { minimumPercentBps: null, minimumFloorMinor: null } : {
    minimumPercentBps: line.minimum_percent === undefined ? own.minimumPercentBps ?? null : Math.round(line.minimum_percent * 100),
    minimumFloorMinor: line.minimum_at_least === undefined ? own.minimumFloorMinor ?? null : signed(line.minimum_at_least),
  };
  return { plan: { ...plan, ...minimum }, existing, found };
}

function settings(line: Line) {
  return {
    ...(line.apr_percent !== undefined ? { purchaseAprBps: Math.round(line.apr_percent * 100) } : {}), ...(line.closing_day !== undefined ? { closingDay: line.closing_day, closingDaysBeforeDue: null } : {}),
    ...(line.due_day !== undefined ? { dueRule: { kind: "day-of-month" as const, value: line.due_day } } : line.due_days_after_closing !== undefined ? { dueRule: { kind: "days-after-close" as const, value: line.due_days_after_closing } } : {}),
    ...(line.minimum_percent !== undefined ? { minimumPercentBps: Math.round(line.minimum_percent * 100) } : {}), ...(line.minimum_at_least !== undefined ? { minimumFloorMinor: signed(line.minimum_at_least) } : {}),
    ...(line.autopay !== undefined ? { autoPay: line.autopay } : {}), ...(line.yearly_fee !== undefined ? { annualFeeMinor: signed(line.yearly_fee) } : {}), ...(line.yearly_fee_date !== undefined ? { annualFeeRenewalDate: line.yearly_fee_date } : {}),
    ...(line.active !== undefined ? { status: line.active ? ("active" as const) : ("inactive" as const) } : {}),
  };
}

/**
 * Setting up cards and entering their statements. The page's own commands work on a copy here, so their rules hold and what is kept
 * for later is exactly the change they made, guarded by the revisions it started from.
 */
export async function planCards(reader: ChangeReader, input: ChangeInput<"cards">): Promise<ChangePlan> {
  const store = benchOf(reader), budget = store.budgetSyncId, items: ChangeItem[] = [], warnings = new Set<string>();
  const accounts = (await reader.state.entities("account")) as Account[], maps = classMapsFromRecords(await store.classes());
  const copy = createCreditCardStore(memoryPersistence({ [budget]: await store.cards() }));
  await copy.getState().load(budget);
  const now = () => copy.getState().workspaces[budget];
  for (const line of input.items) {
    const account = pick(accounts, line.card, (a) => a.name, "account"), card = now().cards.find((c) => c.accountId === account.id), before = now();
    let shown: [what: string, now: string | null, next: string];
    try {
      if (line.do === "add") {
        if (account.closed || account.offBudget) throw new ToolError(`"${account.name}" is ${account.closed ? "closed" : "off budget"}. A card needs an open account on budget.`);
        if (card) throw new ToolError(`"${account.name}" is set up in Credit Cards already. Use change.`);
        const type = resolveAccountClass(account.id, account.groupId, maps).accountClass;
        if (type !== "credit-card") throw new ToolError(`"${account.name}" ${type ? "has another type" : "has no type yet"}. Give it the type credit-card first, with change_settings.`);
        await copy.getState().registerCard({ ...NEW_CARD_DEFAULTS, budgetSyncId: budget, accountId: account.id, bankTimeZone: Intl.DateTimeFormat().resolvedOptions().timeZone, ...(line.limit !== undefined ? { creditLimitMinor: signed(line.limit) } : {}), ...settings(line), .../* With one of the two still a guess, the first statement may correct them. */ (line.closing_day !== undefined && (line.due_day ?? line.due_days_after_closing) !== undefined ? { billingDaysSource: "user" } : {}) });
        const made = now().cards.find((c) => c.accountId === account.id)!;
        shown = [`Card ${account.name}`, null, wordsOf(made, reader.today, made.creditLimitMinor, () => true)];
        if (line.closing_day === undefined || (line.due_day ?? line.due_days_after_closing) === undefined) warnings.add("Billing days that were not given start as a guess, and are corrected by the first statement you enter.");
      } else if (!card) throw new ToolError(`"${account.name}" is not set up in Credit Cards yet. Add it first.`);
      else if (line.do === "change") {
        const { id, revision, ...values } = card, history = now().limitChanges.filter((l) => l.cardId === card.id).map(({ effectiveDate, limitMinor }) => ({ effectiveDate, limitMinor }));
        // A limit that was there is history: the page shows how much of it was used back then.
        const from = line.limit_from ?? reader.today, first = line.limit !== undefined && card.creditLimitMinor === null && !history.length;
        const limits = line.limit === undefined || first ? undefined : [...history.filter((l) => l.effectiveDate !== from), { effectiveDate: from, limitMinor: signed(line.limit) }];
        const asked = { ...settings(line), ...billing(line, card, reader.today) }, day = line.billing_from ?? reader.today;
        // Saving raises the revision the next line starts from, so a line that changes nothing is not even tried.
        if (same({ ...card, ...asked }, card) && (line.limit === undefined || limitOn(before, card, from) === signed(line.limit))) continue;
        await copy.getState().updateCard(budget, id, revision, { ...values, ...asked, ...(first ? { creditLimitMinor: signed(line.limit!) } : {}) }, limits);
        const only = touched(line), next = now().cards.find((c) => c.id === id)!;
        shown = [`Card ${account.name}`, wordsOf(card, day, limitOn(before, card, from), only), `${wordsOf(next, day, limitOn(now(), next, from), only)}${limits ? `, limit from ${from}` : ""}${line.billing_from ? `, billing days from ${line.billing_from}` : ""}`];
      } else if (line.do === "plan") {
        const snapshot = await reader.source.cardActivity?.(account.id);
        if (!snapshot) throw new ToolError(`The transactions of "${account.name}" could not be read, and a plan is checked against them. Try again later.`);
        const { plan, existing, found } = planOf(line, card, before, snapshot, accounts);
        if (existing && same(plan, existing)) continue;
        await copy.getState().savePlan(budget, existing?.revision ?? null, snapshot, plan, before.planEntries.filter((e) => e.planId === plan.id));
        const saved = now().plans.find((p) => p.id === plan.id)!;
        shown = [`Instalment plan ${saved.name} of ${account.name}`, existing ? planWords(existing, accounts) : null, planWords(saved, accounts)];
        if (found?.excessMinor) warnings.add(`${found.name}: ${money(found.excessMinor)} more came back to the card than was booked. A booking is missing, or a transfer has the wrong tag.`);
      } else if (line.do === "no-statement") {
        if (!line.closing_date) throw new ToolError("no-statement needs the closing_date of the cycle.");
        const closing = nearestClosing(card, line.closing_date), marked = hasNoStatement(card, closing), none = !line.expect_again;
        if (marked === none) continue;
        const saved = now().statements.find((s) => s.cardId === card.id && (s.closingDate === line.closing_date || s.closingDate === closing));
        if (none && saved) {
          const activity = await reader.source.cardActivity?.(account.id), review = activity && statementReview(saved, now(), activity);
          if (!review?.complete) throw new ToolError(`It could not be checked that the saved statement closed ${saved.closingDate} is empty: its transactions are not all read or decided. Try again later, or look at it on the Credit Cards page.`);
          if (review.memberships.some((m) => m.decision === "included")) throw new ToolError(`The statement closed ${saved.closingDate} has transactions on it, so the bank did issue one.`);
        }
        await copy.getState().setNoStatement(budget, card.id, card.revision, [closing], none, none && saved ? { id: saved.id, revision: saved.revision } : undefined);
        const [not, expected] = ["no statement issued", "statement expected"];
        shown = [`Cycle of ${account.name} closing ${closing}`, saved ? figures(saved, false) : none ? expected : not, none ? not : expected];
        if (saved) warnings.add(`The saved statement closed ${saved.closingDate} is replaced, and its review goes with it.`);
      } else if (now().statements.some((s) => s.cardId === card.id && s.closingDate === line.closing_date)) {
        const { id, revision, ...old } = now().statements.find((s) => s.cardId === card.id && s.closingDate === line.closing_date)!;
        const next = {
          periodStart: line.period_start ?? old.periodStart, closingDate: old.closingDate, dueDate: line.due_date ?? old.dueDate, balanceMinor: line.balance === undefined ? old.balanceMinor : signed(line.balance), minimumDueMinor: line.minimum === undefined ? old.minimumDueMinor : signed(line.minimum),
          amountDueMinor: line.amount_due === undefined ? old.amountDueMinor : signed(line.amount_due), previousBalanceMinor: line.previous_balance === undefined ? old.previousBalanceMinor : signed(line.previous_balance),
        };
        if (same({ ...old, ...next }, old)) continue;
        await copy.getState().correctStatement(budget, id, revision, next);
        shown = [`Statement of ${account.name}, closed ${old.closingDate}`, figures(old, true), figures(next, true)];
        if (old.reviewState !== "not_reviewed" && now().statements.find((s) => s.id === id)?.reviewState === "not_reviewed") warnings.add(`The statement closed ${old.closingDate} was reviewed. It has to be checked again on the Credit Cards page; the answers are kept.`);
      } else {
        const { closing_date, due_date, balance, minimum } = line;
        if (!closing_date || !due_date || balance === undefined || minimum === undefined) throw new ToolError("A statement needs closing_date, due_date, balance and minimum.");
        const last = now().statements.filter((s) => s.cardId === card.id && s.closingDate < closing_date).sort((a, b) => b.closingDate.localeCompare(a.closingDate))[0];
        // A cycle marked as having no statement stays out of this one, or its mark would go.
        const lastClose = [last?.closingDate, ...card.noStatementDates.filter((date) => daysBetween(date, closing_date) >= SAME_CYCLE_DAYS && date > (last?.closingDate ?? ""))].filter((date) => date !== undefined).sort().at(-1);
        await copy.getState().recordStatement(budget, card.id, { periodStart: line.period_start ?? (lastClose ? addDays(lastClose, 1) : addDays(addMonths(closing_date, -1), 1)), closingDate: closing_date, dueDate: due_date, balanceMinor: signed(balance), minimumDueMinor: signed(minimum), amountDueMinor: line.amount_due === undefined ? null : signed(line.amount_due), previousBalanceMinor: line.previous_balance === undefined ? null : signed(line.previous_balance) });
        const made = now().statements.find((s) => s.cardId === card.id && s.closingDate === closing_date)!;
        shown = [`Statement of ${account.name}, closed ${closing_date}`, null, figures(made, false)];
      }
    } catch (error) {
      if (error instanceof ToolError) throw error;
      throw new ToolError(`${account.name}: ${error instanceof Error && !error.message.startsWith("[") ? error.message : "these figures do not fit together. Check the dates and amounts."}`);
    }
    items.push(item(...shown, { do: "bench", kind: "cards", id: account.id, before: null, after: diffWorkspaces(before, now()) }));
  }
  return { title: items.length === 1 ? titleOf(items[0]) : plural(items.length, "credit card change"), items, warnings: [...warnings] };
}
