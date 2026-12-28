import type { DebtSummary } from "@/lib/assets-debt/services/debtConfigService";
import { attributeBook, type readBook } from "@/lib/asset-registry/ledger";
import type { Asset, BookMetadata } from "@/lib/asset-registry/models";
import { ASSET_ROW_LIMIT } from "@/lib/financial-insights/assetReview";
import type { Ledger } from "@/lib/financial-insights/measures";
import type { AssetBook, LoanRef } from "@/lib/financial-insights/wealth";

/** How the Asset Registry's records become what `assetValues` reads: shared by Property & assets and the AI Assistant. */

const ASSET_CLASSES = ["property", "vehicle", "fixed-asset", "other-asset"];

/** Every active asset on a property, vehicle, fixed-asset or other-asset account: `assetValues` decides which of them are still fixed assets. */
export const heldAssets = (assets: readonly Asset[], ledger: Ledger): Asset[] => assets.filter((a) => a.status !== "archived" && ASSET_CLASSES.includes(ledger.account.get(a.actualAccountId)?.accountClass ?? ""));

/** The accounts with more entries than are read, each with the reason. */
export function tooManyEntries(accountIds: readonly string[], ledger: Ledger): Map<string, string> {
  const rows = new Map<string, number>();
  for (const r of ledger.facts.movement) if (accountIds.includes(r.accountId)) rows.set(r.accountId, (rows.get(r.accountId) ?? 0) + r.count);
  return new Map([...rows].filter(([, n]) => n > ASSET_ROW_LIMIT).map(([id, n]) => [id, `The account holds ${n.toLocaleString()} entries, more than can be read to value it`]));
}

export function assetBookOf(snapshot: Awaited<ReturnType<typeof readBook>>, assets: Asset[], metadata: BookMetadata[]): AssetBook {
  const book = attributeBook(snapshot, assets, metadata);
  return { available: book.available, rows: book.rows.map((r) => ({ assetId: r.assetId, date: r.date, classification: r.classification, amountMinor: r.amountMinor })) };
}

export const loanRefs = (debts: readonly DebtSummary[], linked: readonly string[]): LoanRef[] =>
  debts.filter((d) => linked.includes(d.id)).map((d) => ({ debtId: d.id, accountId: d.liabilityAccountId ?? null, signConvention: d.signConvention as LoanRef["signConvention"] }));
