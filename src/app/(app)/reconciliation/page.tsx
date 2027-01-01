import type { Metadata } from "next";
import { Suspense } from "react";
import { ReconciliationView } from "@/features/reconciliation/components/ReconciliationView";

export const metadata: Metadata = {
  title: "Bank Reconciliation - Actual Bench",
};

export default function ReconciliationPage() {
  // `useSearchParams` (an account can be in the address) needs a boundary to prerender.
  return (
    <Suspense fallback={null}>
      <ReconciliationView />
    </Suspense>
  );
}
