"use client";
import { AlertTriangle, CheckCircle2, CircleAlert, CircleDashed, HelpCircle, Loader2, MinusCircle, type LucideIcon } from "lucide-react";
import { useRouter } from "next/navigation";
import type { ComponentProps } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { emptyFilterState, emptyPicks } from "@/components/transactions/transactionPickerQuery";
import { formatAmount } from "@/features/assets-debt/lib/money";
import type { CheckStatus, MonthState } from "@/lib/period-close/model";
import { useTransactionsLink } from "@/lib/transactions/link";
import { cn } from "@/lib/utils";
import { STATUS_LABEL, type Fix } from "../lib/checks";
import { monthName } from "../lib/months";

export const money = (minor: number) => formatAmount(minor, 2);
export const TONE = { good: "text-emerald-700 dark:text-emerald-400", look: "text-amber-700 dark:text-amber-400", bad: "text-destructive", quiet: "text-muted-foreground" } as const;
export const cardClass = "rounded-lg border border-border bg-card";

type Look = { icon: LucideIcon; variant: ComponentProps<typeof Badge>["variant"] };
const LOOK: Record<CheckStatus, Look> = {
  passed: { icon: CheckCircle2, variant: "status-active" }, review: { icon: AlertTriangle, variant: "status-warning" },
  unavailable: { icon: HelpCircle, variant: "status-error" }, "not-applicable": { icon: MinusCircle, variant: "status-inactive" },
};
/** A status in words and an icon, never by its colour alone. */
export function StatusBadge({ status, label, className }: { status: CheckStatus | null; /** Other words for it. */ label?: string; className?: string }) {
  const { icon: Icon, variant } = status ? LOOK[status] : { icon: Loader2, variant: "status-inactive" as const };
  return <Badge variant={variant} className={className}><Icon className={cn(!status && "animate-spin motion-reduce:animate-none")} aria-hidden />{label ?? (status ? STATUS_LABEL[status] : "Checking…")}</Badge>;
}

const MONTH: Record<MonthState | "none", { label: string; /** In full, where the short one leaves something out. */ full: string; icon: LucideIcon | null; tone: string }> = {
  closed: { label: "Closed", full: "Closed", icon: CheckCircle2, tone: TONE.good }, "closed-with-exceptions": { label: "Closed", full: "Closed with exceptions", icon: CircleAlert, tone: TONE.look },
  "in-progress": { label: "In progress", full: "In progress", icon: CircleDashed, tone: TONE.look }, none: { label: "Not started", full: "Not started", icon: null, tone: TONE.quiet },
};
export const monthLook = (state: MonthState | undefined) => MONTH[state ?? "none"];

/** Takes the user to where something is put right. The Transactions page says where they came from, and leads back to this month. */
export function useFix(budgetSyncId: string, month: string, onSettings: () => void) {
  const router = useRouter();
  return (fix: Fix, about: string) => {
    if (fix.to === "settings") return onSettings();
    if (fix.to === "page") return router.push(fix.href);
    const link = useTransactionsLink.getState(), back = `/period-close?month=${month}`, origin = { back, to: `${monthName(month)} close`, about };
    if (fix.to === "entries") link.hand({ budgetSyncId, title: fix.title, base: emptyFilterState(), picks: emptyPicks(), constraints: { namedIds: fix.ids }, back, origin });
    else link.ask({ budgetSyncId, filter: fix.to === "filter" ? fix.filter : {}, origin, ...(fix.to === "review" ? { review: fix.keys } : {}) });
    router.push(fix.to === "review" ? "/transactions?view=review" : "/transactions");
  };
}
export type OnFix = ReturnType<typeof useFix>;
export const FixButton = ({ fix, about, onFix, quiet = false, className }: { fix: Fix; /** What it is about, in words. */ about: string; onFix: OnFix; quiet?: boolean; className?: string }) =>
  <Button size="xs" variant={quiet ? "ghost" : "outline"} className={cn("font-normal", className)} aria-label={`${fix.label}: ${about}`} onClick={() => onFix(fix, about)}>{fix.label}</Button>;
