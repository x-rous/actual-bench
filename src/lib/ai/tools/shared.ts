import { money } from "@/features/financial-insights/format";
import { ACCOUNT_CLASSES, accountClassLabel, type AccountClass } from "@/lib/account-class";
import { buildLedger, type Ledger } from "@/lib/financial-insights/measures";
import { formatDay, monthLabel, type ResolvedPeriod } from "@/lib/financial-insights/period";
import type { AiToolInput, AiToolName, ToolCell, ToolResult } from "./definitions";
import { fold, fullName, matching, pick, pickCategory } from "./names";
import { ToolError, type InsightsSnapshot, type ToolSource } from "./source";

/** What the tools have in common: finding things by name, and writing results out. */

export type Runner<N extends AiToolName> = (source: ToolSource, input: AiToolInput<N>) => Promise<ToolResult>;

// ─── Names ───────────────────────────────────────────────────────────────────

export { fold, fullName, pick, pickCategory };

const plainType = (text: string) => fold(text).replace(/\b(accounts?|my|all)\b/g, "").replace(/[^a-z]/g, "").replace(/s$/, "");
const TYPE_NAMES = new Map<string, AccountClass>([...ACCOUNT_CLASSES.flatMap((c) => [[plainType(c), c], [plainType(accountClassLabel(c)), c]] as [string, AccountClass][]), ["card", "credit-card"], ["creditcard", "credit-card"]]);

/**
 * The accounts meant by a name or by a type: people say "my credit cards" more often than an account's exact name. An account that is
 * called exactly that comes first. A name that fits nothing is refused with the names there are, so the next try can be right.
 */
export function pickAccounts<T extends { id: string; name: string }>(accounts: readonly T[], text: string, classOf: (account: T) => AccountClass | undefined): { accounts: T[]; label: string } {
  const type = TYPE_NAMES.get(plainType(text));
  if (type && !accounts.some((a) => fold(a.name) === fold(text))) {
    const found = accounts.filter((a) => classOf(a) === type);
    if (!found.length) throw new ToolError(`There are no accounts of the type ${accountClassLabel(type)}.`);
    return { accounts: found, label: found.length === 1 ? found[0].name : `${accountClassLabel(type)} accounts` };
  }
  if (!matching(accounts, text, (a) => a.name).found.length) {
    throw new ToolError(`There is no account called "${text}". The accounts are: ${accounts.slice(0, 40).map((a) => `${a.name} (${accountClassLabel(classOf(a) ?? "other-asset")})`).join("; ")}. Call again with one of them, or with a type such as credit-card.`);
  }
  const one = pick(accounts, text, (a) => a.name, "account");
  return { accounts: [one], label: one.name };
}

export const isUncategorized = (name: string) => fold(name) === "uncategorized";

// ─── Results ─────────────────────────────────────────────────────────────────

export const range = (p: ResolvedPeriod): ToolResult["period"] => ({ from: p.startDate, to: p.endDate, ...(p.partial ? { partial: true } : {}) });

/** The day a week starts on, read only for texts that speak of weeks. */
export const weekStart = async (source: ToolSource, ...texts: (string | undefined)[]): Promise<number> => (texts.some((t) => /week/i.test(t ?? "")) ? source.firstDayOfWeek() : 0);

export function periodNotes(ledger: Ledger, period: ResolvedPeriod): string[] {
  if (!ledger.firstMonth) return ["There are no transactions for this."];
  return ledger.firstMonth > period.startMonth ? [`The first transactions are in ${monthLabel(ledger.firstMonth)}, so earlier months are empty.`] : period.days && period.months.length > 1 ? [`Only ${formatDay(period.startDate)} to ${formatDay(period.endDate)} is counted, so the first or last month is not whole.`] : [];
}

/** The ledger with only the days of the period, where that is not whole months. Where the data begins and the balances stay those of the budget. */
export async function ledgerFor(source: ToolSource, ledger: Ledger, period: ResolvedPeriod): Promise<Ledger> {
  if (!period.days) return ledger;
  const facts = await source.factsBetween(period.startDate, period.endDate);
  return { ...buildLedger({ ...facts, accounts: ledger.facts.accounts }), firstMonth: ledger.firstMonth, balanceAt: ledger.balanceAt };
}

export async function readLedger(source: ToolSource, accountName?: string): Promise<{ snapshot: InsightsSnapshot; ledger: Ledger; notes: string[]; accountLabel: string | null }> {
  const snapshot = await source.insights();
  if (!accountName) return { snapshot, ledger: buildLedger(snapshot.facts), notes: snapshot.notes, accountLabel: null };
  const hidden = snapshot.excluded.map((a) => a.name);
  if (hidden.some((n) => fold(n) === fold(accountName))) throw new ToolError(`"${accountName}" is left out of Financial Insights by your settings. Searching transactions can still read it.`);
  const { accounts, label } = pickAccounts(snapshot.facts.accounts, accountName, (a) => a.accountClass);
  return { snapshot, ledger: buildLedger({ ...snapshot.facts, accounts }), notes: [...snapshot.notes, ...(accounts.length > 1 ? [`Counted: ${accounts.length <= 8 ? accounts.map((a) => a.name).join("; ") : `${accounts.length} accounts`}.`] : [])], accountLabel: label };
}

export const sum = (values: readonly number[]) => values.reduce((a, b) => a + b, 0);

export const percent = (part: number, whole: number): ToolCell => (whole > 0 && part >= 0 ? `${(Math.round((part * 1000) / whole) / 10).toFixed(1)}%` : null);

/** The first `limit` rows, and what was left off. */
export function cut<T>(rows: readonly T[], limit: number): { rows: T[]; listed?: { shown: number; of: number } } {
  return rows.length > limit ? { rows: rows.slice(0, limit), listed: { shown: limit, of: rows.length } } : { rows: [...rows] };
}

/** The first `limit` rows, and one more that adds up the rest: a model that needs an "Other" line then has a true one to copy. */
export function withOthers<T>(items: readonly T[], limit: number, row: (item: T) => ToolCell[], others: (left: readonly T[], name: string) => ToolCell[]): ToolCell[][] {
  if (items.length <= limit + 1) return items.map(row);
  const left = items.slice(limit);
  return [...items.slice(0, limit).map(row), others(left, `All ${left.length} others`)];
}

export const shorten = (text: string | null | undefined, max = 160): string | null => (!text ? null : text.length > max ? `${text.slice(0, max)}…` : text);

/** An amount that may not be known: never written as zero. */
export const moneyOrNull = (minor: number | null | undefined): string | null => (minor == null ? null : money(minor));

export const listNames = (names: readonly string[], max = 6) => (names.length <= max ? names.join(", ") : `${names.slice(0, max).join(", ")} and ${names.length - max} more`);

/** What the two kinds of budget in Actual mean by their figures. The same word is not the same thing in both. */
export const budgetKind = (type: "envelope" | "tracking"): string => type === "tracking"
  ? "This is a tracking budget: a monthly plan beside what happened. A balance is what is left of the plan, not money set aside; there is no To Budget. What counts is savings: income less expenses. Hidden categories are left out."
  : "This is an envelope budget: money already received is given to categories. A balance is money still set aside there, and To Budget is what is not given out yet. Hidden categories count too.";

/** In a tracking budget a hidden category is out of the totals of its group; one that was asked for by its own name is still answered. */
export const counting = <T extends { hidden?: boolean }>(items: readonly T[], type: "envelope" | "tracking"): readonly T[] => {
  const seen = type === "tracking" && items.length > 1 ? items.filter((c) => !c.hidden) : items;
  return seen.length ? seen : items;
};

/** Linked to a bank, as Actual and Bench's bank sync see it: the name of the provider alone may be left over from an earlier link. */
export const isLinked = (a: { account_sync_source?: string | null; account_id?: string | null }) => !!a.account_sync_source && !!a.account_id;
