import type { Metadata } from "next";
import { TransactionsView } from "@/features/transactions/components/TransactionsWorkspace";

export const metadata: Metadata = {
  title: "Transactions - Actual Bench",
};

export default function TransactionsPage() {
  return <TransactionsView />;
}
