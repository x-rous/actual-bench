import type { Metadata } from "next";
import { Suspense } from "react";
import { PeriodCloseView } from "@/features/period-close/components/PeriodCloseView";

export const metadata: Metadata = {
  title: "Monthly Close - Actual Bench",
};

export default function PeriodClosePage() {
  // `useSearchParams` (the month is in the address) needs a boundary to prerender.
  return <Suspense fallback={null}><PeriodCloseView /></Suspense>;
}
