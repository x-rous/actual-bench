import { NEW_CARD_DEFAULTS, type Card, type Workspace } from "@/features/credit-cards/lib/models";
import { createCreditCardStore } from "@/features/credit-cards/lib/store/store";
import { memoryPersistence } from "@/features/credit-cards/lib/store/persistence";
import { money } from "@/features/financial-insights/format";
import { classMapsFromRecords, resolveAccountClass } from "@/lib/account-class";
import { ToolError } from "@/lib/ai/tools/source";
import { pick } from "@/lib/ai/tools/shared";
import { diffWorkspaces } from "@/lib/credit-cards/changes";
import { addDays, addMonths } from "@/lib/financial-models/calendar/dates";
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
function wordsOf(card: Card, limit: number | null, only: (key: string) => boolean): string {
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
        shown = [`Card ${account.name}`, null, wordsOf(made, made.creditLimitMinor, () => true)];
        if (line.closing_day === undefined || (line.due_day ?? line.due_days_after_closing) === undefined) warnings.add("Billing days that were not given start as a guess, and are corrected by the first statement you enter.");
      } else if (!card) throw new ToolError(`"${account.name}" is not set up in Credit Cards yet. Add it first.`);
      else if (line.do === "change") {
        const { id, revision, ...values } = card, history = now().limitChanges.filter((l) => l.cardId === card.id).map(({ effectiveDate, limitMinor }) => ({ effectiveDate, limitMinor }));
        // A limit that was there is history: the page shows how much of it was used back then.
        const from = line.limit_from ?? reader.today, first = line.limit !== undefined && card.creditLimitMinor === null && !history.length;
        const limits = line.limit === undefined || first ? undefined : [...history.filter((l) => l.effectiveDate !== from), { effectiveDate: from, limitMinor: signed(line.limit) }];
        // Saving raises the revision the next line starts from, so a line that changes nothing is not even tried.
        if (same({ ...card, ...settings(line) }, card) && (line.limit === undefined || limitOn(before, card, from) === signed(line.limit))) continue;
        await copy.getState().updateCard(budget, id, revision, { ...values, ...settings(line), ...(first ? { creditLimitMinor: signed(line.limit!) } : {}) }, limits);
        const only = touched(line), next = now().cards.find((c) => c.id === id)!;
        shown = [`Card ${account.name}`, wordsOf(card, limitOn(before, card, from), only), `${wordsOf(next, limitOn(now(), next, from), only)}${limits ? `, from ${from}` : ""}`];
      } else {
        const { closing_date, due_date, balance, minimum } = line;
        if (!closing_date || !due_date || balance === undefined || minimum === undefined) throw new ToolError("A statement needs closing_date, due_date, balance and minimum.");
        const last = now().statements.filter((s) => s.cardId === card.id && s.closingDate < closing_date).sort((a, b) => b.closingDate.localeCompare(a.closingDate))[0];
        await copy.getState().recordStatement(budget, card.id, { periodStart: line.period_start ?? (last ? addDays(last.closingDate, 1) : addDays(addMonths(closing_date, -1), 1)), closingDate: closing_date, dueDate: due_date, balanceMinor: signed(balance), minimumDueMinor: signed(minimum), amountDueMinor: null, previousBalanceMinor: null });
        shown = [`Statement of ${account.name}, closed ${closing_date}`, null, `balance ${money(signed(balance))}, minimum ${money(signed(minimum))}, due ${due_date}`];
      }
    } catch (error) {
      if (error instanceof ToolError) throw error;
      throw new ToolError(`${account.name}: ${error instanceof Error && !error.message.startsWith("[") ? error.message : "these figures do not fit together. Check the dates and amounts."}`);
    }
    items.push(item(...shown, { do: "bench", kind: "cards", id: account.id, before: null, after: diffWorkspaces(before, now()) }));
  }
  return { title: items.length === 1 ? titleOf(items[0]) : plural(items.length, "credit card change"), items, warnings: [...warnings] };
}
