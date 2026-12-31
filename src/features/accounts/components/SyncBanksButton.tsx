"use client";

import { Landmark } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { useBankSync } from "../hooks/useBankSync";

/** Asks Actual to sync every connected bank. The same button wherever a page offers it; nothing where it is not supported. */
export function SyncBanksButton({ onSettled }: { /** The sync ended, whether it worked or not. */ onSettled?: () => void }) {
  const { supported, syncBanks, isSyncing } = useBankSync();
  if (!supported) return null;
  return (
    <Button
      variant="outline"
      size="sm"
      onClick={() => syncBanks(undefined, { onSettled })}
      disabled={isSyncing}
      title="Ask Actual to pull new transactions from your connected banks"
    >
      <Landmark className={cn(isSyncing && "animate-pulse")} />
      {isSyncing ? "Syncing banks…" : "Sync banks"}
    </Button>
  );
}
