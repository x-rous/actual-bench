import type { ActivitySnapshot } from "@/features/credit-cards/lib/activity";
import type { LoanRow } from "@/lib/assets-debt/services/loanSummaryEvents";
import type { LoanTrial } from "@/features/assets-debt/lib/loanTrial";
import type { TrackedLoanRead } from "@/features/assets-debt/lib/trackedLoan";
import type { AccountClassRecordLike } from "@/lib/account-class";
import { classMapsFromRecords, isAccountClassAllowed, resolveAccountClass } from "@/lib/account-class";
import { accessOf } from "@/lib/account-class/access";
import { accessOverrides, flagMapsFromRecords, isExcluded, type AccountFlag, type AccountFlagScope } from "@/lib/account-class/flags";
import type { TransportBudgetMonth } from "@/lib/actual/transport";
import type { CategoryInfo, PayeeRow } from "@/lib/financial-insights/breakdowns";
import type { PlanDocument } from "@/lib/cashflow-planning/types";
import type { Computed } from "@/lib/cashflow-planning/engine";
import type { BufferCategoryRow, BufferSettings } from "@/lib/financial-insights/bufferScenario";
import type { AccountFact, CashBuffer, FinancialFacts, Status } from "@/lib/financial-insights/measures";
import type { ResolvedPeriod } from "@/lib/financial-insights/period";
import type { EntryCondition } from "@/lib/financial-insights/reads";
import type { Statements } from "@/lib/financial-insights/statements";
import type { AssetValueRow, HomeEquity } from "@/lib/financial-insights/wealth";
import type { PayeeCleanupMetadata } from "@/features/payee-cleanup/types";
import type { PayeeCleanupSuppressionRecord, RuleDiagnosticsDismissalRecord } from "@/lib/app-db/types";
import type { ActualTransactionSnapshot } from "@/lib/reconciliation/types";
import type { Skill } from "../skills/skill";
import type { StatementFile } from "../statement";
import type { BenchStatus } from "../status";
import type { Account, AccountGroup, Category, CategoryGroup, Payee, Rule, Schedule, Tag } from "@/types/entities";

/**
 * Everything the assistant's tools can reach. It has no way to write: the connection itself is never handed to a tool, so whatever
 * a model asks for, the worst a tool can do is read.
 */
export type ToolSource = {
  /** The user's calendar day, YYYY-MM-DD. */
  today: string;
  budgetName: string;
  accounts(): Promise<Account[]>;
  payees(): Promise<Payee[]>;
  rules(): Promise<Rule[]>;
  schedules(): Promise<Schedule[]>;
  tags(): Promise<Tag[]>;
  /** Notes of accounts, categories, groups and budget months, by the id Actual keeps them under. */
  notes(): Promise<Map<string, string>>;
  categories(): Promise<{ groups: CategoryGroup[]; categories: Category[] }>;
  budgetType(): Promise<"envelope" | "tracking">;
  budgetMonths(): Promise<string[]>;
  budgetMonth(month: string): Promise<TransportBudgetMonth>;
  /** The rows behind Financial Insights with the account facts they are counted by. Read once and kept, so every figure in an answer comes from the same moment. */
  insights(): Promise<InsightsSnapshot>;
  /** The Statements tab of Financial Insights for whole months. */
  financeStatements?(period: ResolvedPeriod): Promise<Statements>;
  /** The facts of `insights` with only the entries from one day to another, and of those only the ones that fit every condition. */
  factsBetween(from: string, to: string, where?: readonly EntryCondition[]): Promise<FinancialFacts>;
  /** The one currency of the whole budget, as chosen in Actual's settings, or null where none is. */
  currency?(): Promise<string | null>;
  /** The day a week starts on in Actual's settings; 0 is Sunday. */
  firstDayOfWeek(): Promise<number>;
  payeeRows(startDate: string, endDate: string, where?: readonly EntryCondition[]): Promise<PayeeRow[]>;
  query<T>(actualQL: Record<string, unknown>): Promise<T[]>;
  /** Queries saved under ActualQL Queries. All budgets of this Bench share them and a name can tell of another budget, so a connected app has none. */
  /** The skills of this budget. */
  skills?(): Promise<Skill[]>;
  savedQueries?(): Promise<{ name: string; query: string }[]>;
  /** What the Loans, Credit Cards, Assets, Financial Insights and Cashflow Planning pages work out, by their own calculators. */
  loans(): Promise<LoanFact[]>;
  /** Every payment and charge of a loan, those that were and those still planned, by its id. */
  loanRows?(id: string): Promise<LoanRows>;
  /** One loan by its id, to try changes on. */
  loanTrial?(id: string): Promise<LoanTrial>;
  /** One loan with its payments in Actual, as its Repayments tab plans them. */
  trackedLoan?(debtId: string): Promise<TrackedLoanRead>;
  cards(): Promise<{ cards: CardFact[]; /** Saved card records this version cannot read. */ unreadable: number; /** Accounts that hold the instalment plans of cards. */ planAccountIds?: readonly string[] }>;
  /** What was posted on one card and in its plan accounts, by the card's account: a plan is only saved against it. Null when it could not be read. */
  cardActivity?(accountId: string): Promise<ActivitySnapshot | null>;
  assets(period: ResolvedPeriod): Promise<{ rows: AssetValueRow[]; equity: HomeEquity; /** The day the value of each asset was last set or written down, by its id. */ valuedOn?: ReadonlyMap<string, string> }>;
  cashBuffer(): Promise<{ buffer: Status<CashBuffer>; settings: BufferSettings; /** What the typical month is made of. */ categories?: readonly BufferCategoryRow[] }>;
  /** The entries of an account from one day to another, as Bank Reconciliation compares them. */
  accountEntries(accountId: string, from: string, to: string): Promise<ActualTransactionSnapshot[]>;
  /** Files attached in this conversation, the newest last. Nothing for a connected app. */
  statements?(): StatementFile[];
  /** What Rule Diagnostics and Payee Cleanup look at besides the rules and payees, with what was dismissed there. */
  upkeep(): Promise<UpkeepFacts>;
  /** How the automations, backups and syncs of this budget are doing. */
  status(): Promise<BenchStatus>;
  /** The plans' names, the last one worked on first. */
  planNames(): Promise<{ names: string[]; unreadable: number }>;
  plan(name: string): Promise<{ doc: Pick<PlanDocument, "name" | "minimumCash" | "goals" | "useActuals">; computed: Computed; failedReads: readonly string[] }>;
};

export type UpkeepFacts = {
  categories: Category[]; groups: CategoryGroup[]; payeeMetadata: Map<string, PayeeCleanupMetadata>; /** Transactions of each payee; one that is not there has none. */ uses: Map<string, number>;
  dismissals: RuleDiagnosticsDismissalRecord[]; suppressions: PayeeCleanupSuppressionRecord[];
};

/** One loan of the Loans page. All amounts are hundredths, and positive when owed or to be paid. */
export type LoanFact = {
  id?: string; name: string; type: string; state: "active" | "paid off" | "draft" | "not usable"; accountId: string | null;
  /** Money lent to somebody else: it is owed to the user, not by them. */
  lent: boolean;
  /** Follows its payments in Actual; otherwise everything but the balance is calculated from the terms. */
  tracked: boolean;
  /** It is set to follow its payments, but they could not be read now. */
  trackingUnread?: boolean;
  owedMinor: number | null; originalMinor: number | null; ratePercent: number | null;
  /** What its terms say is owed today, for a loan that does not follow its payments. */ calculatedMinor?: number | null; /** The decimals of its own amounts. */ digits?: number;
  schedule: {
    next: { date: string; amountMinor: number } | null; repaymentMinor: number | null; /** How many repayments a year; 12 where it is not said, null where they follow no rule. */ perYear?: number | null; paymentsMade: number; totalPayments: number; interestPaidMinor: number; interestNext12Minor: number; interestLeftMinor: number;
    payoffDate: string | null; overdue: { count: number; amountMinor: number } | null;
  } | null;
  problem: string | null;
};

export type LoanRows = { /** From what was recorded in Actual; otherwise all of it is calculated from the terms. */ tracked: boolean; /** The day the loan began. */ openedOn?: string; /** In hundredths that can have a fraction: round what they add up to. */ rows: LoanRow[] };

/** One card of the Credit Cards page. Hundredths; positive when owed. */
export type CardFact = {
  /** The categories the page keeps for its interest and its fees. */ interestCategoryId?: string | null; feeCategoryId?: string | null;
  name: string; accountId: string; owedMinor: number | null; /** Of what is owed, the part in instalment plans. */ inPlansMinor: number; /** And in plans that stay in the balance of the card itself. */ inBalancePlansMinor?: number; limitMinor: number | null; /** How much of the limit is used, as the page counts it: a payment or refund that has not cleared frees nothing yet. */ limitUsedMinor?: number | null; aprPercent: number | null; /** The least to pay on what is owed now, by the card's own rule. */ minimumMinor?: number | null;
  /** The last statement entered from the bank. */
  bill: { closingDate: string; dueDate: string; balanceMinor: number; leftToPayMinor: number | null; minimumLeftMinor: number | null; status: string; /** What the entries in Actual come to for it, and whether the page could compare the two. */ match?: { state: "matches" | "differs" | "open"; calculatedMinor: number | null; label: string } } | null;
  statements: { closingDate: string; dueDate: string; balanceMinor: number; paidMinor: number | null; leftToPayMinor: number | null; status: string; estimate: boolean; /** What the bank printed, and how it compares. */ more?: { periodStart: string; minimumMinor: number | null; amountDueMinor: number | null; previousMinor: number | null; calculatedMinor: number | null; match: string } }[];
  /** Cycles the user marked as having no statement from the bank, by their closing date. */ noStatement?: string[];
  /** What held before, and from when: the limit and the billing days. The first line has no date. */ history?: { from: string | null; what: "limit" | "billing days"; value: string }[];
  /** Every plan, ended ones too, and those found in the plan accounts that are not added yet. */
  planList?: { name: string; state: string; where: string; originalMinor: number | null; leftMinor: number | null; start: string | null; end: string | null; terms: string; problem: string | null }[];
  plans: { name: string; status: string; leftMinor: number | null }[];
  problem: string | null;
};

export type InsightsSnapshot = { facts: FinancialFacts; categories: ReadonlyMap<string, CategoryInfo>; excluded: { id: string; name: string }[]; notes: string[] };

export type { EntryCondition };

/** A problem worth telling the model about, in words written here: safe to show and to send. */
export class ToolError extends Error {}

export type AccountFlagRecordLike = { scope: AccountFlagScope; targetId: string; flag: AccountFlag };

/**
 * The accounts as Financial Insights counts them. That page waits until every account has a type; a question should not have to, so
 * an account without a usable type is counted as everyday money (on budget) or another asset (off budget), and a note says so.
 */
export function accountFacts(accounts: readonly Account[], groups: readonly AccountGroup[], classRecords: readonly AccountClassRecordLike[], flagRecords: readonly AccountFlagRecordLike[]): { facts: AccountFact[]; excluded: { id: string; name: string }[]; notes: string[] } {
  const classMaps = classMapsFromRecords(classRecords);
  const flagMaps = flagMapsFromRecords(flagRecords);
  const groupNames = new Map(groups.map((g) => [g.id, g.name]));
  const facts: AccountFact[] = [], excluded: { id: string; name: string }[] = [], assumed: string[] = [];
  for (const account of accounts) {
    const groupId = account.groupId && groupNames.has(account.groupId) ? account.groupId : null;
    const resolved = resolveAccountClass(account.id, groupId, classMaps);
    if (account.offBudget && isExcluded(account.id, groupId, flagMaps, resolved.source === "group")) { excluded.push({ id: account.id, name: account.name }); continue; }
    const usable = resolved.accountClass && isAccountClassAllowed(resolved.accountClass, account.offBudget) ? resolved.accountClass : null;
    if (!usable && !account.closed) assumed.push(account.name);
    const accountClass = usable ?? (account.offBudget ? "other-asset" : "bank");
    facts.push({
      id: account.id, name: account.name, groupId, groupName: groupId ? groupNames.get(groupId) ?? null : null, accountClass, offBudget: account.offBudget, closed: account.closed,
      access: accessOf(accountClass, account.offBudget, accessOverrides(account.id, accountClass, account.offBudget, flagMaps)),
    });
  }
  const notes: string[] = [];
  if (excluded.length) notes.push(`Left out by your Financial Insights settings: ${nameList(excluded.map((a) => a.name))}.`);
  if (assumed.length) notes.push(`No account type is set for ${nameList(assumed)}. On-budget ones are counted as everyday money and off-budget ones as other assets.`);
  return { facts, excluded, notes };
}

function nameList(names: string[]): string {
  return names.length <= 5 ? names.join(", ") : `${names.slice(0, 5).join(", ")} and ${names.length - 5} more`;
}
