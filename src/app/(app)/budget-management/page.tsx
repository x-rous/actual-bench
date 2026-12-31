import type { Metadata } from "next";
import { Suspense } from "react";
import { BudgetManagementView } from "@/features/budget-management/components/BudgetManagementView";

export const metadata: Metadata = {
  title: "Budget Cockpit - Actual Bench",
};

export default function BudgetManagementPage() {
  // `useSearchParams` (a link can name the month) needs a boundary to prerender.
  return <Suspense fallback={null}><BudgetManagementView /></Suspense>;
}
