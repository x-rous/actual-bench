import { useEffect, useMemo, useState } from "react";
import { keepPreviousData, useInfiniteQuery, useQuery } from "@tanstack/react-query";
import type { PickerConstraints } from "@/components/transactions/transactionPickerQuery";
import { fetchBalance, fetchLedger, fetchLedgerPage, fetchLedgerTotals, LEDGER_PAGE, ledgerConstraints, splitsWithText, type LedgerFilter, type LedgerSort } from "@/lib/transactions/ledger";
import { transferKind } from "@/lib/transactions/transferKind";
import { useAccountGroups } from "@/features/accounts/hooks/useAccountGroups";
import { useAccountClasses } from "@/features/accounts/hooks/useAccountClasses";
import { resolveAccountClass, type AccountClass } from "@/lib/account-class";
import type { Names } from "@/lib/transactions/planEdit";
import { addDays, emptyFilterState } from "@/components/transactions/transactionPickerQuery";
import type { ConnectionInstance } from "@/store/connection";
import { useStagedStore } from "@/store/staged";
import type { BaseEntity } from "@/types/entities";
import type { StagedMap } from "@/types/staged";
import { emptyFilter } from "../lib/startingViews";
import { CHECKED_DAYS } from "@/lib/transactions/findings";
import { findingsKey, ledgerKey, type ListMeta } from "../lib/write";

const SETTLE_MS = 250;
/** A value once it has stopped changing, so typing does not ask Actual for every letter. */
export function useSettled<T>(value: T): T {
  const [settled, setSettled] = useState(value);
  useEffect(() => { const timer = setTimeout(() => setSettled(value), SETTLE_MS); return () => clearTimeout(timer); }, [value]);
  return settled;
}

/** The entries of a filter, page by page, and what all of them add up to. Rows and totals go by the same filter. */
export function useLedger(connection: ConnectionInstance, wanted: LedgerFilter, given: PickerConstraints | undefined, sort: LedgerSort, today: string) {
  const filter = useSettled(wanted), term = filter.base.search.trim();
  const splits = useQuery({ queryKey: ledgerKey(connection, "splits", term), queryFn: () => splitsWithText(connection, term), enabled: !!term, gcTime: 60_000 });
  const constraints = useMemo(() => ({ ...ledgerConstraints(filter, given), ...(term && splits.data?.length ? { searchParentIds: splits.data } : {}) }), [filter, given, term, splits.data]);
  const ready = !term || splits.isSuccess, key = JSON.stringify([filter.base, constraints, today]);
  const list = useInfiniteQuery({
    queryKey: ledgerKey(connection, "page", key, sort), enabled: ready, initialPageParam: 0, gcTime: 60_000, meta: { base: filter.base, constraints, sort, today } satisfies ListMeta, placeholderData: keepPreviousData,
    queryFn: ({ pageParam }) => fetchLedgerPage(connection, filter.base, constraints, sort, today, pageParam),
    getNextPageParam: (page, pages) => (page.fetched < LEDGER_PAGE ? undefined : pages.length * LEDGER_PAGE),
  });
  const totals = useQuery({ queryKey: ledgerKey(connection, "totals", key), enabled: ready, gcTime: 60_000, placeholderData: keepPreviousData, queryFn: () => fetchLedgerTotals(connection, filter.base, constraints, today) });
  const entries = useMemo(() => { const seen = new Set<string>(); return (list.data?.pages ?? []).flatMap((p) => p.entries).filter((e) => !seen.has(e.id) && !!seen.add(e.id)); }, [list.data]);
  const { hasNextPage, isFetchingNextPage, fetchNextPage } = list;
  const loadMore = useMemo(() => () => { if (hasNextPage && !isFetchingNextPage) void fetchNextPage(); }, [hasNextPage, isFetchingNextPage, fetchNextPage]);
  // The exact tests can leave nothing of a page, and an empty list is never scrolled.
  useEffect(() => { if (!entries.length) loadMore(); }, [entries.length, loadMore, list.data]);
  return {
    /** The constraints are those of the filter as it is now, splits found by the search included: without them lines would be left out. */ isReady: ready && filter === wanted,
    entries, filter, constraints, totals: totals.data, totalsFailed: totals.isError, loadMore, hasMore: !!hasNextPage,
    isPending: list.isPending || (!!term && splits.isPending), isStale: list.isPlaceholderData || filter !== wanted, isFetching: list.isFetching, error: list.error ?? splits.error, updatedAt: list.dataUpdatedAt,
    retry: () => { void splits.refetch(); void list.refetch(); void totals.refetch(); },
  };
}

/** How many entries need a category. */
export const useUncategorized = (connection: ConnectionInstance, today: string) => useQuery({ queryKey: ledgerKey(connection, "uncategorized"), queryFn: () => { const filter = emptyFilter({ uncategorized: true }); return fetchLedgerTotals(connection, filter.base, ledgerConstraints(filter), today); } });
export const useBalance = (connection: ConnectionInstance, accountId: string | null) => useQuery({ queryKey: ledgerKey(connection, "balance", accountId), queryFn: () => fetchBalance(connection, accountId!), enabled: !!accountId });

/** At how many entries the checks look. */
export const CHECKED_MOST = 30_000;
export const useCheckedEntries = (connection: ConnectionInstance, today: string, enabled: boolean) => useQuery({
  queryKey: findingsKey(connection), enabled, retry: false,
  queryFn: () => { const base = emptyFilterState({ date: { preset: "custom", from: addDays(today, -CHECKED_DAYS) } }), filter = emptyFilter({ base }); return fetchLedger(connection, base, ledgerConstraints(filter), { key: "date", direction: "desc" }, CHECKED_MOST, today); },
});

const saved = <T extends BaseEntity>(rows: StagedMap<T>): T[] => Object.values(rows).flatMap((r) => (r.isNew ? [] : [r.original ?? r.entity]));
/** Accounts, categories and payees as Actual has them, without edits that are not saved yet. */
export function useNames() {
  const accounts = useStagedStore((s) => s.accounts), categories = useStagedStore((s) => s.categories), groups = useStagedStore((s) => s.categoryGroups), payees = useStagedStore((s) => s.payees), rules = useStagedStore((s) => s.rules), schedules = useStagedStore((s) => s.schedules), tags = useStagedStore((s) => s.tags);
  const accountGroups = useStagedStore((s) => s.accountGroups), { maps } = useAccountClasses();
  // A class is often set on a group, and the groups are otherwise only read by the Accounts page.
  useAccountGroups();
  return useMemo(() => {
    const lists = { accounts: saved(accounts), categories: saved(categories), groups: saved(groups), payees: saved(payees), rules: saved(rules), schedules: saved(schedules), tags: saved(tags) };
    const by = <T extends BaseEntity>(rows: T[]) => new Map(rows.map((r) => [r.id, r]));
    const names: Names = { accounts: by(lists.accounts), categories: by(lists.categories), payees: by(lists.payees) }, live = new Set(saved(accountGroups).map((g) => g.id));
    const classes: ReadonlyMap<string, AccountClass | null> = new Map(lists.accounts.map((a) => [a.id, resolveAccountClass(a.id, a.groupId && live.has(a.groupId) ? a.groupId : null, maps).accountClass]));
    const groupNames: ReadonlyMap<string, string> = new Map(lists.groups.map((g) => [g.id, g.name])), tagColors: ReadonlyMap<string, string> = new Map(lists.tags.flatMap((t) => (t.color ? [[t.name.replace(/^#/, ""), t.color] as const] : [])));
    return { ...lists, names, classes, groupNames, tagColors };
  }, [accountGroups, maps, accounts, categories, groups, payees, rules, schedules, tags]);
}
export type Budget = ReturnType<typeof useNames>;
/** What a transfer is for, by the classes the user gave its two accounts; null for what is no transfer. */
export function transferLabel(budget: Budget, r: { accountId: string; payeeId: string | null; amountMinor: number }): string | null {
  const to = r.payeeId ? budget.names.payees.get(r.payeeId)?.transferAccountId : null;
  return to ? transferKind(r.amountMinor, budget.classes.get(r.accountId), budget.classes.get(to)) : null;
}
/** The same for a split: a loan payment has the principal as a transfer in one of its lines. */
export const splitLabel = (budget: Budget, e: { lines: readonly { accountId: string; payeeId: string | null; amountMinor: number }[] }): string | null => e.lines.map((l) => transferLabel(budget, l)).find((l) => !!l) ?? null;
/** What stands in the category of a split. */
export function splitText(budget: Budget, e: Parameters<typeof splitLabel>[1]): string {
  const paid = splitLabel(budget, e);
  return paid ? `${paid}, split into ${e.lines.length}` : `Split into ${e.lines.length}`;
}
