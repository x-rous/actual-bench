import { getTransport } from "@/lib/actual";
import type { ConnectionInstance } from "@/store/connection";
import type { CardEntry } from "../components/cardEntry";
import { readCardActivity, type ActivitySnapshot } from "./activity";
import { bankToday, cardActivityWindow } from "./cycles";
import { deriveCardView } from "./derive/cardView";
import { currentCardBalance } from "./derive/currentBalance";
import { limitOn } from "./derive/limits";
import { planAccountIds, totalOwed } from "./derive/planAccounts";
import { cardReadSnapshot } from "./readModel";
import type { Workspace } from "./models";
import { readCardDirectory } from "./read/directory";
import { httpPersistence, loadedWorkspace } from "./store/persistence";

/**
 * Every card as the Credit Cards page shows it, for a reader outside that page. The page's own calculators work the figures out;
 * only the reads are done here, one after another. A card whose activity cannot be read has no balance, never a zero.
 */
export async function readCards(connection: ConnectionInstance): Promise<{ workspace: Workspace; entries: CardEntry[]; /** Saved records this version cannot read. */ unsupported: number }> {
  const { workspace, unsupported } = loadedWorkspace(await httpPersistence.read(connection.budgetSyncId));
  if (workspace.cards.length === 0) return { workspace, entries: [], unsupported };
  const transport = getTransport(connection), direct = connection.mode === "browser-api";
  const { accounts, balances } = await readCardDirectory(transport);
  const latest = workspace.cards.map((card) => bankToday(card.bankTimeZone)).sort().at(-1)!;
  const tracking: (ActivitySnapshot | undefined)[] = [];
  for (const accountId of [...planAccountIds(workspace)].sort()) tracking.push(await readCardActivity(transport, accountId, "1900-01-01", latest).catch(() => undefined));
  const entries: CardEntry[] = [];
  for (const card of workspace.cards) {
    const today = bankToday(card.bankTimeZone);
    const { from, to } = cardActivityWindow(card, today, workspace.statements);
    const source = from <= to ? await readCardActivity(transport, card.accountId, from, to).catch(() => undefined) : undefined;
    const snapshot = source && cardReadSnapshot(source, accounts, tracking, balances, direct);
    const balance = currentCardBalance(card, balances.get(card.accountId), source, !source, direct);
    entries.push({
      card, name: accounts.find((a) => a.id === card.accountId)?.name ?? "Credit card", today, snapshot, fresh: !!source, balance, limitMinor: limitOn(card, workspace, today),
      owed: snapshot && balance ? totalOwed(card, workspace, snapshot, balance.signedBalanceMinor, today) : undefined,
      view: deriveCardView({ card, workspace, snapshot, rawSignedBalanceMinor: balance?.rawSignedBalanceMinor, today }),
    });
  }
  return { workspace, entries, unsupported };
}
