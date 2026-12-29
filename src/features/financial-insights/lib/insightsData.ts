import { getTransport } from "@/lib/actual";
import type { AssetDebtLink } from "@/lib/asset-registry/financing";
import { CASHFLOW_TYPES, type Asset, type BookMetadata } from "@/lib/asset-registry/models";
import { registryRequest } from "@/features/asset-registry/api";
import { ASSET_ROW_LIMIT, reviewAssetEntries, valueChangeRows, type AssetEntry, type ReviewEntry, type SavedClassification } from "@/lib/financial-insights/assetReview";
import type { CategoryInfo } from "@/lib/financial-insights/breakdowns";
import type { AccountFact, AssetReview, DatedAmount, FinancialFacts, LoanCostRow, MovementRow, ReclassifiedRow } from "@/lib/financial-insights/measures";
import { readAssetEntries, readLinkedSales, readLoanCostRows, readMovement, readStartingBalances, readTransfersIn, readUncategorizedIn, type EntryCondition } from "@/lib/financial-insights/reads";
import type { ResolvedPeriod } from "@/lib/financial-insights/period";
import type { ConnectionInstance } from "@/store/connection";
import { readLoanSchedules, type LoanSchedules } from "./loanSchedules";

/**
 * The one read behind every Financial Insights figure, and the facts built from it. Kept out of the page's hook so the Budget
 * Assistant answers from the same rows and the same rules as the page does. Reads only.
 */

export type InsightsData = {
  movement: MovementRow[];
  startingBalances: DatedAmount[];
  uncategorizedIn: DatedAmount[];
  transfersIn: (DatedAmount & { transferAccountId: string })[];
  incomeCategories: string[];
  categories: CategoryInfo[];
  /** Rows the Asset Registry links to an asset sale. */
  linkedSales: ReclassifiedRow[];
  /** The rows of the asset accounts registered in the Asset Registry; null when they are too many to read. */
  assetEntries: AssetEntry[] | null;
  /** How many rows those accounts hold. */
  assetRowCount: number;
  /** False when the Asset Registry could not be read, so nothing in an asset account can be called classified. */
  registryRead: boolean;
  savedClassifications: SavedClassification[];
  /** The Asset Registry's assets, book metadata and loan links (empty when it could not be read). */
  registryAssets: Asset[];
  registryMetadata: BookMetadata[];
  debtLinks: AssetDebtLink[];
  loans: LoanSchedules;
  loanCosts: LoanCostRow[];
  readAt: string;
};

export async function readInsightsData(
  connection: ConnectionInstance,
  { today, excludedIds, loanAccountIds, onStage }: { today: string; excludedIds: readonly string[]; loanAccountIds: ReadonlySet<string>; /** Told what is being read now. */ onStage?: (stage: string) => void },
): Promise<InsightsData> {
  const budget = connection.budgetSyncId;
  // One request at a time: the transport queues them anyway, and this keeps a failure easy to place.
  onStage?.("Reading transactions…");
  const movement = await readMovement(connection, today);
  const startingBalances = await readStartingBalances(connection, today);
  const uncategorizedIn = await readUncategorizedIn(connection, today);
  const transfersIn = await readTransfersIn(connection, today);
  onStage?.("Reading categories…");
  const groups = await getTransport(connection).getCategoryGroups();
  const groupOf = new Map(groups.groups.map((g) => [g.id, g]));
  // A category is income when its group is, as in Actual's budget; the category's own flag is only used when the group is unknown.
  const isIncome = (c: (typeof groups.categories)[number]) => groupOf.get(c.groupId)?.isIncome ?? c.isIncome;
  const incomeCategories = groups.categories.filter(isIncome).map((c) => c.id);
  const groupIndex = new Map(groups.groups.map((g, i) => [g.id, i]));
  const seen = new Map<string, number>();
  const categories: CategoryInfo[] = groups.categories.map((c) => {
    const within = seen.get(c.groupId) ?? 0;
    seen.set(c.groupId, within + 1);
    return {
      id: c.id, name: c.name, groupId: c.groupId, groupName: groupOf.get(c.groupId)?.name ?? "Other", hidden: c.hidden || !!groupOf.get(c.groupId)?.hidden, isIncome: isIncome(c),
      order: (groupIndex.get(c.groupId) ?? 9999) * 100_000 + within,
    };
  });

  onStage?.("Reading the Asset Registry…");
  let registryRead = true;
  let savedClassifications: SavedClassification[] = [];
  let linkedIds: string[] = [];
  let registered: string[] = [];
  let registryAssets: Asset[] = [], registryMetadata: BookMetadata[] = [], debtLinks: AssetDebtLink[] = [];
  try {
    const registry = await registryRequest(budget);
    savedClassifications = registry.metadata.map((m) => ({ actualTransactionId: m.actualTransactionId, actualAccountId: m.actualAccountId, classification: m.classification }));
    linkedIds = (registry.cashflows ?? []).filter((m) => m.classification && Object.hasOwn(CASHFLOW_TYPES, m.classification)).map((m) => m.actualTransactionId);
    registered = [...new Set(registry.assets.map((asset) => asset.actualAccountId))];
    registryAssets = registry.assets; registryMetadata = registry.metadata; debtLinks = registry.debtLinks ?? [];
  } catch {
    registryRead = false;
  }
  const linkedSales = await readLinkedSales(connection, linkedIds, today);

  // Only the accounts registered as assets are read: they are the only ones the registry can classify.
  // An account left out of Financial Insights affects no figure here, so it is neither counted against the row limit nor read.
  const leftOut = new Set(excludedIds);
  registered = registered.filter((id) => !leftOut.has(id));
  let count = 0;
  const registeredSet = new Set(registered);
  for (const row of movement) if (registeredSet.has(row.accountId) && !row.transferAccountId) count += row.count;
  const assetEntries = count > ASSET_ROW_LIMIT ? null : await readAssetEntries(connection, registered, today);

  onStage?.("Reading loan schedules…");
  const loans = await readLoanSchedules(connection, { budgetSyncId: budget, today, loanAccountIds });
  const loanCosts = await readLoanCostRows(connection, loans.costRows, today);
  return { movement, startingBalances, uncategorizedIn, transfersIn, incomeCategories, categories, linkedSales, assetEntries, assetRowCount: count, registryRead, savedClassifications, registryAssets, registryMetadata, debtLinks, loans, loanCosts, readAt: new Date().toISOString() };
}

/** The entries of a period in registered asset accounts that nobody has classified yet, and what that means for income less spending. */
export function assetReviewOf(raw: Pick<InsightsData, "registryRead" | "assetEntries" | "assetRowCount" | "savedClassifications">, period: ResolvedPeriod): { review: ReviewEntry[]; assetReview: AssetReview } {
  // A sale linked to an asset is taken out of income and spending whatever the class of its account, so no failed read is let through.
  if (!raw.registryRead) return { review: [], assetReview: { unavailableReason: "The Asset Registry could not be read, so asset entries and linked sales cannot be classified", rowCount: 0, amountMinor: 0 } };
  if (raw.assetEntries === null) return { review: [], assetReview: { unavailableReason: `The registered asset accounts hold ${raw.assetRowCount.toLocaleString()} entries, more than can be read to classify them`, rowCount: 0, amountMinor: 0 } };
  const review = reviewAssetEntries(raw.assetEntries, raw.savedClassifications, period);
  return { review, assetReview: { unavailableReason: null, rowCount: review.length, amountMinor: review.reduce((sum, r) => sum + Math.abs(r.amountMinor), 0) } };
}

export function factsFromInsightsData(raw: InsightsData, accounts: readonly AccountFact[], excludedIds: readonly string[]): FinancialFacts {
  return {
    accounts, excluded: new Set(excludedIds), incomeCategories: new Set(raw.incomeCategories), movement: raw.movement, startingBalances: raw.startingBalances,
    uncategorizedIn: raw.uncategorizedIn, transfersIn: raw.transfersIn, loanCosts: raw.loanCosts,
    reclassified: [...raw.linkedSales, ...(raw.assetEntries ? valueChangeRows(raw.assetEntries, raw.savedClassifications) : [])],
  };
}

/**
 * The same facts with only the entries of some days, for a week or any other stretch that is not whole months. Read by the same
 * queries, so every calculator can work on them unchanged and the days of a month add up to that month. Balances are not in them.
 * With `where`, only the entries that fit it, such as those of one payee.
 */
export async function readFactsBetween(connection: ConnectionInstance, facts: FinancialFacts, from: string, to: string, where: readonly EntryCondition[] = []): Promise<FinancialFacts> {
  const within = (r: { date?: string }) => !!r.date && r.date >= from && r.date <= to;
  // Both are set against the movement below, so read with it: `facts` can be older, and an amount changed since would count as it was.
  const costs = facts.loanCosts.filter(within).flatMap(({ id, loanAccountId = "", kind, charged }) => (id ? [{ id, loanAccountId, kind, charged }] : []));
  const loanCosts = costs.length ? (await readLoanCostRows(connection, costs, to, where)).filter(within) : [];
  const kinds = new Map(facts.reclassified.filter(within).map((r) => [r.id, r.to]));
  const reclassified = kinds.size ? (await readLinkedSales(connection, [...kinds.keys()], to, where)).filter(within).map((r) => ({ ...r, to: kinds.get(r.id)! })) : [];
  return {
    ...facts,
    movement: await readMovement(connection, to, from, where), startingBalances: await readStartingBalances(connection, to, from, where),
    uncategorizedIn: await readUncategorizedIn(connection, to, from, where), transfersIn: await readTransfersIn(connection, to, from, where),
    loanCosts, reclassified,
  };
}
