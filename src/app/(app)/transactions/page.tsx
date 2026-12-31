import type { Metadata } from "next";
import { Suspense } from "react";
import { TransactionsView } from "@/features/transactions/components/TransactionsWorkspace";

export const metadata: Metadata = {
  title: "Transactions - Actual Bench",
};

export default function TransactionsPage() {
  // `useSearchParams` (Review has its own address) needs a boundary to prerender.
  return <Suspense fallback={null}><TransactionsView /></Suspense>;
}
