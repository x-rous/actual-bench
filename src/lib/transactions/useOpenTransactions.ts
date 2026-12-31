"use client";
import { useRouter } from "next/navigation";
import { selectActiveInstance, useConnectionStore } from "@/store/connection";
import type { LedgerFilter } from "./ledger";
import { useTransactionsLink } from "./link";

/** Opens the Transactions page with filters that can be changed there. They are handed over in this tab, not in the address. */
export function useOpenTransactions() {
  const router = useRouter(), budgetSyncId = useConnectionStore(selectActiveInstance)?.budgetSyncId;
  return (filter: Partial<LedgerFilter>) => { if (!budgetSyncId) return; useTransactionsLink.getState().ask({ budgetSyncId, filter }); router.push("/transactions"); };
}
