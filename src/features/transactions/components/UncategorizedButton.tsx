"use client";

import { usePathname, useRouter } from "next/navigation";
import { Tag } from "lucide-react";
import { Button } from "@/components/ui/button";
import { localToday } from "@/features/assets-debt/lib/calendarDate";
import { useTransactionsLink } from "@/lib/transactions/link";
import type { ConnectionInstance } from "@/store/connection";
import { useUncategorized } from "../hooks/useUncategorized";

/** In the top bar of every page: how many entries need a category, and the way to them. Nothing when there are none. */
export function UncategorizedButton({ connection, enabled }: { connection: ConnectionInstance; enabled: boolean }) {
  const router = useRouter(), onPage = usePathname() === "/transactions";
  const { data } = useUncategorized(connection, localToday(), { enabled, live: true });
  const count = data?.entries ?? 0;
  if (!count) return null;
  const words = `${count.toLocaleString("en-US")} uncategorized ${count === 1 ? "transaction" : "transactions"}`;
  const open = () => {
    useTransactionsLink.getState().ask({ budgetSyncId: connection.budgetSyncId, filter: { uncategorized: true }, view: "uncategorized" });
    // The page, when it is open already, takes it by itself.
    if (!onPage) router.push("/transactions");
  };
  return (
    <Button variant="ghost" size="sm" className="h-7 gap-1.5 text-xs text-muted-foreground" aria-label={words} title={`${words}. Open them to give each a category`} onClick={open}>
      <Tag className="h-3.5 w-3.5" />
      <span className="hidden lg:inline">Uncategorized</span>
      <span className="flex h-4 min-w-4 items-center justify-center rounded-full bg-amber-500 px-1 text-[10px] font-medium text-white tabular-nums" aria-hidden>{count > 999 ? "999+" : count}</span>
    </Button>
  );
}
