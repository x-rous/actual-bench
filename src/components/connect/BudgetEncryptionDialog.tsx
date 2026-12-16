"use client";

import { useState } from "react";
import { Loader2 } from "lucide-react";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { changeBudgetEncryptionPassword } from "@/features/connect/changeBudgetEncryption";
import { invalidateVault } from "@/features/connect/vaultQueries";
import { parseApiError } from "./utils";
import type { ConnectionInstance } from "@/store/connection";

/**
 * Update a budget's end-to-end encryption password, for a budget whose key was changed in Actual. The password is
 * checked against the budget before anything is replaced, so a typo leaves the working one in place.
 */
export function BudgetEncryptionDialog({
  target,
  onClose,
}: {
  target: { serverFingerprint: string; budgetSyncId: string; name: string; instance?: ConnectionInstance; saved: boolean } | null;
  onClose: () => void;
}) {
  const queryClient = useQueryClient();
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  function close() {
    if (busy) return;
    setPassword("");
    setError(null);
    onClose();
  }

  async function submit() {
    if (!target || !password.trim()) return;
    setBusy(true);
    setError(null);
    try {
      await changeBudgetEncryptionPassword({ ...target, password });
      void invalidateVault(queryClient);
      // What failed to load under the old key is read again with the new one.
      if (target.instance) void queryClient.invalidateQueries();
      toast.success(`Encryption password updated for ${target.name}.`);
      setPassword("");
      onClose();
    } catch (err) {
      setError(parseApiError(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open={target !== null} onOpenChange={(open) => { if (!open) close(); }}>
      <DialogContent showCloseButton={false}>
        <form onSubmit={(e) => { e.preventDefault(); void submit(); }}>
          <DialogHeader>
            <DialogTitle>Update encryption password</DialogTitle>
            <DialogDescription>
              {target?.name}: enter the budget&apos;s current end-to-end encryption password, for example after you created a new key in Actual.
              {target?.saved ? " It replaces the one saved for this budget." : ""}
            </DialogDescription>
          </DialogHeader>
          <div className="my-3 flex flex-col gap-2">
            <Input size="lg" type="password" value={password} onChange={(e) => setPassword(e.target.value)} placeholder="Encryption password" aria-label="Encryption password" autoComplete="off" autoFocus disabled={busy} />
            {error && <p role="alert" className="text-xs text-destructive">{error}</p>}
          </div>
          <DialogFooter className="gap-2">
            <Button type="button" variant="outline" onClick={close} disabled={busy}>Cancel</Button>
            <Button type="submit" disabled={busy || !password.trim()}>
              {busy ? <Loader2 className="size-4 animate-spin" /> : "Update"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
