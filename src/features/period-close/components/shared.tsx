"use client";
import { AlertTriangle, CheckCircle2, Circle, CircleAlert, CircleDashed, Clock, Eye, HelpCircle, Loader2, MinusCircle, type LucideIcon } from "lucide-react";
import { useRouter } from "next/navigation";
import type { ComponentProps } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { emptyFilterState, emptyPicks } from "@/components/transactions/transactionPickerQuery";
import { formatAmount } from "@/features/assets-debt/lib/money";
import type { CheckStatus, MonthState, Tone } from "@/lib/period-close/model";
import { useTransactionsLink } from "@/lib/transactions/link";
import { cn } from "@/lib/utils";
import { STATUS_LABEL, type Fix } from "../lib/checks";
import { monthName } from "../lib/months";

export const money = (minor: number) => formatAmount(minor, 2);
export const TONE = { good: "text-emerald-700 dark:text-emerald-400", look: "text-amber-700 dark:text-amber-400", bad: "text-destructive", quiet: "text-muted-foreground" } as const;

type Look = { icon: LucideIcon; variant: ComponentProps<typeof Badge>["variant"]; tone: string };
const LOOK: Record<CheckStatus, Look> = {
  passed: { icon: CheckCircle2, variant: "status-active", tone: TONE.good }, review: { icon: AlertTriangle, variant: "status-warning", tone: TONE.look }, overdue: { icon: CircleAlert, variant: "status-error", tone: TONE.bad }, awaiting: { icon: Clock, variant: "status-inactive", tone: TONE.quiet },
  reviewed: { icon: Eye, variant: "status-inactive", tone: TONE.quiet }, unavailable: { icon: HelpCircle, variant: "status-error", tone: TONE.bad }, "not-applicable": { icon: MinusCircle, variant: "status-inactive", tone: TONE.quiet },
};
export const statusLook = (status: CheckStatus | null) => (status ? LOOK[status] : { icon: Loader2, tone: TONE.quiet, spin: true });
const STATUS_TONE: Record<CheckStatus, Tone> = { passed: "good", reviewed: "good", review: "look", overdue: "late", unavailable: "bad", awaiting: "quiet", "not-applicable": "quiet" };
export const statusTone = (status: CheckStatus) => STATUS_TONE[status];
/** A status in words, never by its colour alone. */
export function StatusBadge({ status, label, className }: { status: CheckStatus | null; /** Other words for it. */ label?: string; className?: string }) {
  return <Badge variant={status ? LOOK[status].variant : "status-inactive"} className={cn("rounded-sm", className)}>{!status && <Loader2 className="animate-spin motion-reduce:animate-none" aria-hidden />}{label ?? (status ? STATUS_LABEL[status] : "Checking…")}</Badge>;
}

const MONTH: Record<MonthState | "none", { label: string; full: string; icon: LucideIcon; tone: string; /** Of its chip. */ at: Tone }> = {
  closed: { label: "Closed", full: "Closed", icon: CheckCircle2, tone: TONE.good, at: "good" }, "closed-with-exceptions": { label: "Exceptions", full: "Closed with exceptions", icon: CircleAlert, tone: TONE.look, at: "look" },
  "in-progress": { label: "In progress", full: "In progress", icon: CircleDashed, tone: TONE.look, at: "look" }, none: { label: "Not started", full: "Not started", icon: Circle, tone: TONE.quiet, at: "quiet" },
};
export const monthLook = (state: MonthState | undefined) => MONTH[state ?? "none"];

/** A closed month in which something changed in Actual since. */
export const CHANGED = { label: "Changed", full: "Changed since you closed it", icon: AlertTriangle, tone: TONE.look };

/** Takes the user to where something is put right. The Transactions page says where they came from, and leads back to this month. */
export function useFix(budgetSyncId: string, month: string, onSettings: () => void) {
  const router = useRouter();
  return (fix: Fix, about: string) => {
    if (fix.to === "settings") return onSettings();
    if (fix.to === "page") return router.push(fix.href);
    const link = useTransactionsLink.getState(), back = `/monthly-close?month=${month}`, origin = { back, to: `${monthName(month)} close`, about };
    if (fix.to === "entries") link.hand({ budgetSyncId, title: fix.title, base: emptyFilterState(), picks: emptyPicks(), constraints: { namedIds: fix.ids }, back, origin });
    else link.ask({ budgetSyncId, filter: fix.to === "filter" ? fix.filter : {}, origin, ...(fix.to === "review" ? { review: fix.keys } : {}) });
    router.push(fix.to === "review" ? "/transactions?view=review" : "/transactions");
  };
}
export type OnFix = ReturnType<typeof useFix>;
/** The same as a button with only its icon, in a line that has many. */
export const FixIcon = ({ fix, about, onFix, icon: Icon }: { fix: Fix; about: string; onFix: OnFix; icon: LucideIcon }) =>
  <Button size="icon-xs" variant="ghost" title={fix.label} aria-label={`${fix.label}: ${about}`} onClick={() => onFix(fix, about)}><Icon /></Button>;
export const FixButton = ({ fix, about, onFix, quiet = false, big = false, className }: { fix: Fix; /** What it is about, in words. */ about: string; onFix: OnFix; quiet?: boolean; /** Beside a title, not in a line. */ big?: boolean; className?: string }) =>
  <Button size={big ? "sm" : "xs"} variant={quiet ? "ghost" : "outline"} className={cn("font-normal", className)} aria-label={`${fix.label}: ${about}`} onClick={() => onFix(fix, about)}>{fix.label}</Button>;
