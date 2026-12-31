"use client";

import { useRouter } from "next/navigation";
import {
  Sheet, SheetContent, SheetHeader, SheetTitle, SheetDescription,
} from "@/components/ui/sheet";
import { emptyFilterState } from "@/components/transactions/transactionPickerQuery";
import type { LedgerFilter } from "@/lib/transactions/ledger";
import { useOpenTransactions } from "@/lib/transactions/useOpenTransactions";
import { useStagedStore } from "@/store/staged";
import type { Category } from "@/types/entities";
import type { StagedMap } from "@/types/staged";
import { useEntityUsage } from "../hooks/useEntityUsage";
import type { EntityUsageData } from "../types";

// ─── Props ────────────────────────────────────────────────────────────────────

type Props = {
  entityId: string | null;
  entityType: EntityUsageData["entityType"] | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
};

// ─── Helpers ──────────────────────────────────────────────────────────────────

const ENTITY_DISPLAY_NAME: Record<EntityUsageData["entityType"], string> = {
  account:       "Account",
  payee:         "Payee",
  category:      "Category",
  categoryGroup: "Category Group",
  schedule:      "Schedule",
  tag:           "Tag",
};

function rulesUrl(entityType: EntityUsageData["entityType"], entityId: string): string | null {
  switch (entityType) {
    case "account":  return `/rules?accountId=${entityId}`;
    case "payee":    return `/rules?payeeId=${entityId}`;
    case "category": return `/rules?categoryId=${entityId}`;
    default:         return null;
  }
}

/** What the Transactions page shows for one of these; closed accounts too, as they are counted here. Null where it has no such filter. */
export function transactionsFilter(entityType: EntityUsageData["entityType"], id: string, name: string, categories: StagedMap<Category>): Partial<LedgerFilter> | null {
  const of = (base: Parameters<typeof emptyFilterState>[0]) => ({ base: emptyFilterState(base), closed: true });
  switch (entityType) {
    case "account": return of({ accounts: { ids: [id], not: false } });
    case "payee": return of({ payees: { ids: [id], not: false, none: false } });
    case "category": return of({ categories: { ids: [id], not: false, uncategorized: false } });
    case "categoryGroup": return of({ categories: { ids: Object.values(categories).filter((c) => c.entity.groupId === id && !c.isNew && !c.isDeleted).map((c) => c.entity.id), not: false, uncategorized: false } });
    case "tag": return of({ tags: { names: [`#${name.replace(/^#/, "")}`.toLocaleLowerCase()], match: "any", none: false, not: false } });
    default: return null;
  }
}

// ─── UsageInspectorDrawer ─────────────────────────────────────────────────────

export function UsageInspectorDrawer({ entityId, entityType, open, onOpenChange }: Props) {
  const router = useRouter();
  const usage = useEntityUsage(entityId, entityType, open);

  const members = useStagedStore((s) => s.categories);
  // The notes carry a tag under its saved name, whatever becomes of a new one that is not saved yet.
  const savedTag = useStagedStore((s) => (entityType === "tag" && entityId ? s.tags[entityId]?.original?.name : undefined));
  const openTransactions = useOpenTransactions();
  const url = entityId && entityType && usage?.ruleCount ? rulesUrl(entityType, entityId) : null;
  const filter = entityId && entityType && usage && (entityType === "tag" || !!usage.txCount) ? transactionsFilter(entityType, entityId, savedTag ?? usage.entityLabel, members) : null;
  const links = [
    ...(filter ? [{ label: "View transactions →", go: () => openTransactions(filter) }] : []),
    ...(url ? [{ label: "View rules →", go: () => router.push(url) }] : []),
  ];

  const isEmpty =
    usage &&
    !usage.txLoading &&
    usage.ruleCount === 0 &&
    (usage.txCount === undefined || usage.txCount === 0) &&
    (usage.balance === undefined || Math.abs(usage.balance) === 0) &&
    usage.warnings.length === 0;

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent side="right" className="flex w-[380px] flex-col gap-0 p-0 sm:w-[420px]">
        <SheetHeader className="border-b border-border px-5 py-4">
          <SheetTitle className="text-sm font-semibold">
            {usage?.entityLabel || "Usage Inspector"}
          </SheetTitle>
          <SheetDescription className="text-xs text-muted-foreground">
            {usage ? ENTITY_DISPLAY_NAME[usage.entityType] : ""}
          </SheetDescription>
        </SheetHeader>

        <div className="flex-1 overflow-y-auto px-5 py-4 space-y-5">
          {!usage ? (
            <p className="text-xs text-muted-foreground">Loading...</p>
          ) : (
            <>
              {/* ── Stats row ────────────────────────────────────────────── */}
              <div className="flex flex-wrap gap-2">
                {/* Rules badge - always shown */}
                <StatBadge label="Rules" value={String(usage.ruleCount)} />

                {/* Tx count badge - not for tags */}
                {usage.entityType !== "tag" && (
                  <StatBadge
                    label="Transactions"
                    value={usage.txLoading ? "…" : String(usage.txCount ?? 0)}
                    loading={usage.txLoading}
                  />
                )}

                {/* Balance badge - accounts only */}
                {usage.entityType === "account" && usage.balance !== undefined && (
                  <StatBadge
                    label="Balance"
                    value={usage.balance.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                    variant={Math.abs(usage.balance) > 0 ? "warn" : "neutral"}
                  />
                )}

                {/* Child count - category groups only */}
                {usage.entityType === "categoryGroup" && usage.childCount !== undefined && (
                  <StatBadge label="Categories" value={String(usage.childCount)} />
                )}
              </div>

              {/* ── Tags note ────────────────────────────────────────────── */}
              {usage.entityType === "tag" && (
                <p className="text-xs text-muted-foreground italic">
                  Transactions are not counted for tags.
                </p>
              )}

              {/* ── Loading state ─────────────────────────────────────────── */}
              {usage.txLoading && (
                <p className="text-xs text-muted-foreground">Checking usage...</p>
              )}

              {/* ── Warnings ─────────────────────────────────────────────── */}
              {usage.warnings.length > 0 && (
                <section>
                  <h3 className="mb-1.5 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
                    Impact
                  </h3>
                  <ul className="space-y-1.5">
                    {usage.warnings.map((w) => (
                      <li key={String(w)} className="rounded-md border border-border/60 bg-muted/30 px-3 py-2 text-xs leading-relaxed">
                        {w}
                      </li>
                    ))}
                  </ul>
                </section>
              )}

              {/* ── Empty state ───────────────────────────────────────────── */}
              {isEmpty && (
                <p className="text-xs text-muted-foreground italic">
                  No known references found.
                </p>
              )}

              {/* ── Quick links ───────────────────────────────────────────── */}
              {links.length > 0 && (
                <section>
                  <h3 className="mb-1.5 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
                    Quick Links
                  </h3>
                  <div className="flex flex-col items-start gap-1.5">
                    {links.map(({ label, go }) => (
                      <button
                        key={label}
                        type="button"
                        className="text-xs text-primary underline hover:opacity-80"
                        onClick={() => { go(); onOpenChange(false); }}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                </section>
              )}
            </>
          )}
        </div>
      </SheetContent>
    </Sheet>
  );
}

// ─── StatBadge ────────────────────────────────────────────────────────────────

function StatBadge({
  label, value, loading = false, variant = "neutral",
}: {
  label: string;
  value: string;
  loading?: boolean;
  variant?: "neutral" | "warn";
}) {
  return (
    <div className="flex flex-col items-center rounded-md border border-border/60 bg-muted/20 px-3 py-2 min-w-[72px]">
      <span className={`text-sm font-semibold tabular-nums ${loading ? "text-muted-foreground" : variant === "warn" ? "text-amber-600 dark:text-amber-400" : ""}`}>
        {value}
      </span>
      <span className="text-[10px] text-muted-foreground">{label}</span>
    </div>
  );
}
