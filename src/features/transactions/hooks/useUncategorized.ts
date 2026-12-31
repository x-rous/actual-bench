import { useQuery } from "@tanstack/react-query";
import { fetchLedgerTotals, ledgerConstraints } from "@/lib/transactions/ledger";
import type { ConnectionInstance } from "@/store/connection";
import { emptyFilter } from "../lib/startingViews";
import { ledgerKey } from "../lib/write";

/** How many entries need a category. `live`: also read again now and then, where nothing else on the page would. */
export const useUncategorized = (connection: ConnectionInstance, today: string, { enabled = true, live = false }: { enabled?: boolean; live?: boolean } = {}) => useQuery({
  queryKey: ledgerKey(connection, "uncategorized"), enabled,
  queryFn: () => { const filter = emptyFilter({ uncategorized: true }); return fetchLedgerTotals(connection, filter.base, ledgerConstraints(filter), today); },
  ...(live ? { staleTime: 60_000, refetchOnWindowFocus: true, refetchInterval: 5 * 60_000, retry: false } : {}),
});
