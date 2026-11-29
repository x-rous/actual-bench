"use client";

import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { getTransport } from "@/lib/actual";
import type { AccountDirectory } from "@/lib/assets-debt/actual/ledgerPort";
import { cn } from "@/lib/utils";
import { selectActiveInstance, useConnectionStore } from "@/store/connection";
import { formatAmount } from "../../lib/money";

/**
 * Add several offset accounts in one step (owner decision: people can have up to 8). Lists the budget's open
 * on-budget accounts; one already used by an offset is shown but cannot be ticked. Read-only towards Actual.
 */
export function AddOffsetAccountsDialog({ open, onOpenChange, directory, used, digits, needsDaily, onAdd }: {
  open: boolean; onOpenChange: (open: boolean) => void; directory: AccountDirectory | undefined;
  /** Actual account ids already linked to an offset of this loan. */ used: ReadonlySet<string>;
  digits: number;
  /** The loan works out interest once per period: offsets need it day by day, so adding them switches it. */ needsDaily: boolean;
  onAdd: (accountIds: string[]) => void;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-[560px]">
        {open ? <Picker directory={directory} used={used} digits={digits} needsDaily={needsDaily} onCancel={() => onOpenChange(false)} onAdd={(ids) => { onAdd(ids); onOpenChange(false); }} /> : null}
      </DialogContent>
    </Dialog>
  );
}

function Picker({ directory, used, digits, needsDaily, onCancel, onAdd }: { directory: AccountDirectory | undefined; used: ReadonlySet<string>; digits: number; needsDaily: boolean; onCancel: () => void; onAdd: (ids: string[]) => void }) {
  const connection = useConnectionStore(selectActiveInstance);
  const [chosen, setChosen] = useState<string[]>([]);
  // Entity-page balances are decimal currency units (transport contract); shown only, never calculated with.
  const balances = useQuery({
    queryKey: ["assets-debt", "account-balances", connection?.id],
    queryFn: () => getTransport(connection!).getAccountBalances(),
    enabled: !!connection,
    staleTime: 60_000,
  });
  const accounts = (directory?.accounts ?? []).filter((a) => !a.offBudget && !a.closed);
  const toggle = (id: string, on: boolean) => setChosen((current) => (on ? [...current, id] : current.filter((x) => x !== id)));
  const balance = (id: string) => {
    const value = balances.data?.get(id);
    return value === undefined ? "" : formatAmount(Math.round(value * 10 ** digits), digits);
  };
  const count = chosen.length;
  return (
    <>
      <DialogHeader>
        <DialogTitle>Add offset accounts</DialogTitle>
        <DialogDescription>
          Each account you tick becomes an offset at 100% of its balance from the loan&apos;s start, with its balance read from Actual. Nothing is written to Actual. Change an offset&apos;s terms in Terms &amp; Schedule.
        </DialogDescription>
      </DialogHeader>
      {needsDaily ? <p role="note" className="rounded-md border border-border bg-muted/40 px-3 py-2 text-xs">Offsets change the interest day by day, so adding them switches this loan to calculating interest day by day. If your lender works interest out per period, the figures may differ slightly from its statements.</p> : null}
      {accounts.length ? (
        <ul aria-label="On-budget accounts" className="flex max-h-[50dvh] flex-col divide-y divide-border overflow-y-auto rounded-md border border-border">
          {accounts.map((a) => {
            const taken = used.has(a.id);
            return (
              <li key={a.id}>
                <label className={cn("flex h-9 items-center gap-2 px-3 text-sm", taken ? "cursor-not-allowed text-muted-foreground" : "cursor-pointer hover:bg-muted/40")}>
                  <Checkbox checked={taken || chosen.includes(a.id)} disabled={taken} onCheckedChange={(on) => toggle(a.id, on)} aria-label={a.name} />
                  <span className="min-w-0 flex-1 truncate">{a.name}</span>
                  {taken ? <span className="shrink-0 text-xs">Already an offset</span> : <span className="shrink-0 text-xs tabular-nums text-muted-foreground">{balance(a.id)}</span>}
                </label>
              </li>
            );
          })}
        </ul>
      ) : <p className="text-sm text-muted-foreground">This budget has no open on-budget accounts.</p>}
      <p className="text-xs text-muted-foreground">Lists open on-budget accounts. An off-budget account can still be chosen in an offset&apos;s own account picker.</p>
      <DialogFooter>
        <Button type="button" variant="outline" onClick={onCancel}>Cancel</Button>
        <Button type="button" disabled={!count} onClick={() => onAdd(chosen)}>
          {count ? `Add ${count} ${count === 1 ? "account" : "accounts"}` : "Add accounts"}
        </Button>
      </DialogFooter>
    </>
  );
}
