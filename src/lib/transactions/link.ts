import { create } from "zustand";
import type { InsightPicks, PickerConstraints, PickerFilterState } from "@/components/transactions/transactionPickerQuery";

/** A list of transactions another page hands over to the Transactions page. Kept in memory, so no filter ends up in an address. */
export type TransactionsLink = {
  budgetSyncId: string; title: string; base: PickerFilterState; picks: InsightPicks; constraints: PickerConstraints;
  /** The words for the rules the other page set. */ labels?: Record<string, string>; back: string;
};
type Store = { link: TransactionsLink | null; hand: (link: TransactionsLink) => void; /** Takes it, once, when it is about this budget. */ take: (budgetSyncId: string) => TransactionsLink | null };
export const useTransactionsLink = create<Store>((set, get) => ({
  link: null,
  hand: (link) => set({ link }),
  take: (budgetSyncId) => { const { link } = get(); if (link) set({ link: null }); return link?.budgetSyncId === budgetSyncId ? link : null; },
}));
