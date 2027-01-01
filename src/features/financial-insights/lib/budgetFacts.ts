import type { AccountClassRecordLike } from "@/lib/account-class";
import { getTransport } from "@/lib/actual";
import { isAccountGroupsUnsupported } from "@/lib/api/accountGroups";
import { accountFacts, type AccountFlagRecordLike, type InsightsSnapshot } from "@/lib/ai/tools/source";
import type { ConnectionInstance } from "@/store/connection";
import type { Account } from "@/types/entities";
import { factsFromInsightsData, readInsightsData, type InsightsData } from "./insightsData";

export async function readBench<T>(path: string, budgetSyncId: string, more: Record<string, string> = {}): Promise<T> {
  const response = await fetch(`${path}?${new URLSearchParams({ budgetSyncId, ...more })}`);
  if (!response.ok) throw new Error(`${path} answered ${response.status}`);
  return (await response.json()) as T;
}
export type AccountRecords = { accountClasses: AccountClassRecordLike[]; accountFlags: AccountFlagRecordLike[] };
export async function readAccountRecords(budgetSyncId: string): Promise<AccountRecords> {
  const [{ accountClasses }, { accountFlags }] = await Promise.all([
    readBench<Pick<AccountRecords, "accountClasses">>("/api/account-classes", budgetSyncId), readBench<Pick<AccountRecords, "accountFlags">>("/api/account-flags", budgetSyncId),
  ]);
  return { accountClasses, accountFlags };
}
/** The account groups, none where the server has no such thing. */
export const readAccountGroups = async (connection: ConnectionInstance) => (await getTransport(connection).getAccountGroups?.().catch((error: unknown) => { if (isAccountGroupsUnsupported(error)) return []; throw error; })) ?? [];

/** The facts behind Financial Insights for a reader outside that page. An account without a type is taken by where it is, and a note says so. */
export async function readBudgetFacts(connection: ConnectionInstance, today: string, given: { accounts?: () => Promise<Account[]>; records?: () => Promise<AccountRecords> } = {}): Promise<{ raw: InsightsData; snapshot: InsightsSnapshot }> {
  const list = await (given.accounts?.() ?? getTransport(connection).getAccounts()), groups = await readAccountGroups(connection);
  const { accountClasses, accountFlags } = await (given.records?.() ?? readAccountRecords(connection.budgetSyncId));
  const { facts, excluded, notes } = accountFacts(list, groups, accountClasses, accountFlags), excludedIds = excluded.map((a) => a.id);
  const raw = await readInsightsData(connection, { today, excludedIds, loanAccountIds: new Set(facts.filter((a) => a.accountClass === "loan").map((a) => a.id)) });
  return {
    raw,
    snapshot: {
      facts: factsFromInsightsData(raw, facts, excludedIds), categories: new Map(raw.categories.map((c) => [c.id, c])), excluded,
      notes: [
        ...notes, ...(raw.registryRead ? [] : ["Bench's Assets records could not be read, so sales and value changes of assets may be counted as income or spending."]),
        ...(raw.assetEntries === null ? ["The accounts of your assets hold too many entries to read, so their value changes may be counted as income or spending."] : []),
      ],
    },
  };
}
