import { emptyFilterState, emptyPicks } from "@/components/transactions/transactionPickerQuery";
import type { LedgerFilter } from "@/lib/transactions/ledger";
import { FIRST_COLUMNS, type ViewDefinition } from "@/lib/transactions/views";

export const emptyFilter = (more: Partial<LedgerFilter> = {}): LedgerFilter => ({ base: emptyFilterState(), picks: emptyPicks(), bank: "any", scope: "all", closed: false, uncategorized: false, scheduled: false, ...more });
export const plainView = (more: Partial<ViewDefinition> = {}): ViewDefinition => ({ filter: emptyFilter(), sort: { key: "date", direction: "desc" }, columns: [...FIRST_COLUMNS], density: "compact", ...more });
/** Views every budget starts with. */
export const BUILT_IN: { id: string; name: string; filter: LedgerFilter }[] = [
  { id: "all", name: "All", filter: emptyFilter() },
  { id: "uncategorized", name: "Uncategorized", filter: emptyFilter({ uncategorized: true }) },
  { id: "uncleared", name: "Not cleared", filter: emptyFilter({ bank: "uncleared" }) },
  { id: "scheduled", name: "Scheduled", filter: emptyFilter({ scheduled: true }) },
];
