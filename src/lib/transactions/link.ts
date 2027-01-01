import { create } from "zustand";
import type { LedgerFilter } from "./ledger";
import type { InsightPicks, PickerConstraints, PickerFilterState } from "@/components/transactions/transactionPickerQuery";

/** Where the user came from to put something right, and what that was. */
export type LinkOrigin = { back: string; /** Where the way back leads, in words. */ to: string; about: string };
/** A list of transactions another page hands over to the Transactions page. Kept in memory, so no filter ends up in an address. */
export type TransactionsLink = {
  budgetSyncId: string; title: string; base: PickerFilterState; picks: InsightPicks; constraints: PickerConstraints;
  /** The words for the rules the other page set. */ labels?: Record<string, string>; back: string; origin?: LinkOrigin;
};
/** Filters another page opens the list with, as if they had been chosen there. */
type Asked = { budgetSyncId: string; filter: Partial<LedgerFilter>; /** The built-in view these filters are, if they are one. */ view?: string; origin?: LinkOrigin; /** The keys of the findings Review is opened for. */ review?: string[] };
type Store = { asked: Asked | null; ask: (asked: Asked) => void; link: TransactionsLink | null; hand: (link: TransactionsLink) => void; /** Takes it, once, when it is about this budget. */ take: (budgetSyncId: string) => TransactionsLink | null };
export const useTransactionsLink = create<Store>((set, get) => ({
  asked: null,
  ask: (asked) => set({ asked, link: null }),
  link: null,
  hand: (link) => set({ link, asked: null }),
  take: (budgetSyncId) => { const { link, asked } = get(); if (link || asked) set({ link: null, asked: null }); return link?.budgetSyncId === budgetSyncId ? link : null; },
}));
