import { money } from "@/features/financial-insights/format";
import { ACCOUNT_CLASSES, accountClassLabel, type AccountClass } from "@/lib/account-class";
import { buildLedger, type Ledger } from "@/lib/financial-insights/measures";
import { formatDay, monthLabel, type ResolvedPeriod } from "@/lib/financial-insights/period";
import type { AiToolInput, AiToolName, ToolCell, ToolResult } from "./definitions";
import { eachName, fold, fullName, LIST_MARK, listed, matching, pick, pickCategory } from "./names";
import { ToolError, type EntryCondition, type InsightsSnapshot, type ToolSource } from "./source";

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
  if (!matching(accounts, text, (a) => a.name).found.length) throw noAccount(accounts, text, classOf);
  const one = pick(accounts, text, (a) => a.name, "account");
  return { accounts: [one], label: one.name };
}

function noAccount<T extends { name: string }>(accounts: readonly T[], text: string, classOf: (account: T) => AccountClass | undefined): ToolError {
  return new ToolError(`There is no account called "${text.replaceAll(LIST_MARK, "; ")}". The accounts are: ${accounts.slice(0, 40).map((a) => `${a.name} (${accountClassLabel(classOf(a) ?? "other-asset")})`).join("; ")}. Call again with one of them, or with a type such as credit-card.`);
}

/** The same for what is only read: several names, account groups as Actual has them, and a name that fits several accounts means all of them. */
export function accountsNamed<T extends { id: string; name: string }>(accounts: readonly T[], text: string, classOf: (account: T) => AccountClass | undefined, groupOf: (account: T) => string | null | undefined): { accounts: T[]; label: string } {
  const groupNames = [...new Set(accounts.flatMap((a) => groupOf(a) ?? []))];
  const read = eachName(text, (n) => [...accounts.map((a) => a.name), ...groupNames].some((name) => fold(name) === fold(n)), (name): { accounts: T[]; label: string } => {
    if (TYPE_NAMES.has(plainType(name)) && !accounts.some((a) => fold(a.name) === fold(name))) return pickAccounts(accounts, name, classOf);
    const own = matching(accounts, name, (a) => a.name), groups = matching(groupNames, name, (g) => g);
    if (groups.found.length && groups.level < own.level) return { accounts: accounts.filter((a) => groups.found.includes(groupOf(a) ?? "")), label: groups.found.join(", ") };
    if (!own.found.length) throw noAccount(accounts, name, classOf);
    return { accounts: own.found, label: own.found.length === 1 ? own.found[0].name : `accounts with "${name}"` };
  });
  return { accounts: [...new Set(read.flatMap((r) => r.accounts))], label: listed(read.map((r) => r.label)) };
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

/**
 * The ledger with only the entries of a period that count, where that is not everything in whole months. Where the data begins and the
 * balances stay those of the budget.
 */
export async function ledgerFor(source: ToolSource, ledger: Ledger, period: ResolvedPeriod, where: readonly EntryCondition[] = []): Promise<Ledger> {
  if (!period.days && !where.length) return ledger;
  const facts = await source.factsBetween(period.startDate, period.endDate, where);
  return { ...buildLedger({ ...facts, accounts: ledger.facts.accounts }), firstMonth: ledger.firstMonth, balanceAt: ledger.balanceAt };
}

/** `whole` also holds the accounts that were asked to be left out, to tell how much that is. */
export async function readLedger(source: ToolSource, accountName?: string, without?: string): Promise<{ snapshot: InsightsSnapshot; ledger: Ledger; whole: Ledger; notes: string[]; accountLabel: string | null; withoutLabel: string | null }> {
  const snapshot = await source.insights(), all = snapshot.facts.accounts;
  const isHidden = (name: string) => snapshot.excluded.some((a) => fold(a.name) === fold(name));
  type Named = ReturnType<typeof accountsNamed<(typeof all)[number]>>;
  const isName = (text: string) => isHidden(text) || all.some((a) => fold(a.name) === fold(text) || (!!a.groupName && fold(a.groupName) === fold(text)));
  /** Each name on its own: the accounts it means, or the text itself where the settings leave that account out. */
  const readNames = (text: string) => eachName(text, isName, (n): Named | string => (isHidden(n) ? n : accountsNamed(all, n, (a) => a.accountClass, (a) => a.groupName)));
  const together = (read: (Named | string)[]): Named | null => { const own = read.filter((r) => typeof r !== "string"); return own.length ? { accounts: [...new Set(own.flatMap((r) => r.accounts))], label: listed(own.map((r) => r.label)) } : null; };
  const wanted = accountName ? readNames(accountName) : [], hidden = wanted.find((r) => typeof r === "string");
  if (hidden) throw new ToolError(`"${hidden}" is left out of Financial Insights by your settings. Searching transactions can still read it.`);
  // One that the settings leave out already is not there to be left out again; a note says so.
  const chosen = together(wanted), left = without ? together(readNames(without)) : null;
  const asked = chosen?.accounts ?? all, accounts = left ? asked.filter((a) => !left.accounts.includes(a)) : asked;
  if (left && !accounts.length) throw new ToolError("Nothing is left to count: every account asked for is also one to leave out.");
  const whole = buildLedger(chosen ? { ...snapshot.facts, accounts: asked } : snapshot.facts);
  return {
    snapshot, whole, ledger: left ? buildLedger({ ...snapshot.facts, accounts }) : whole, accountLabel: chosen?.label ?? null, withoutLabel: left?.label ?? null,
    notes: [...snapshot.notes, ...(chosen && accounts.length > 1 ? [`Counted: ${accounts.length <= 8 ? accounts.map((a) => a.name).join("; ") : `${accounts.length} accounts`}.`] : [])],
  };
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

/** The day of a moment as Actual keeps it, in milliseconds as text; null when there is none. */
export function dayOfStamp(at: string | null | undefined): string | null {
  const date = at ? new Date(Number(at)) : null;
  return date && !Number.isNaN(date.getTime()) ? date.toISOString().slice(0, 10) : null;
}

/** Linked to a bank, as Actual and Bench's bank sync see it: the name of the provider alone may be left over from an earlier link. */
export const isLinked = (a: { account_sync_source?: string | null; account_id?: string | null }) => !!a.account_sync_source && !!a.account_id;
