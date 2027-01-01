import { useSyncExternalStore } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { backupOutcomeFromRun, fetchRecoveryCenter, type ManualBackupOutcome, type PolicyWithAutomation } from "@/features/backups/lib/backupsApi";
import { runPolicyNow } from "@/features/backups/lib/runPolicy";
import { RunReadError, RunStillGoingError, waitForRun } from "@/features/automations/lib/runPolling";
import type { CloseRecord } from "@/lib/period-close/model";
import { connectionFingerprint } from "@/lib/sync/connectionRef";
import { generateId } from "@/lib/uuid";
import { isBrowserApiConnection, useConnectionStore, type ConnectionInstance } from "@/store/connection";
import { callPeriodClose, stateKey } from "./usePeriodClose";

/** The backup rules that copy this budget. One run from the browser needs the budget open in it. */
export function rulesFor(connection: ConnectionInstance, center: { policies: PolicyWithAutomation[]; sources: { connectionFingerprint: string; budgetSyncId: string }[] }): PolicyWithAutomation[] {
  const own = connectionFingerprint(connection), same = new Set(center.sources.filter((s) => s.budgetSyncId === connection.budgetSyncId).map((s) => s.connectionFingerprint));
  return center.policies.filter((p) => {
    const from = p.sourceRef.data.connectionFingerprint;
    if (!p.enabled || p.contents === "app-db" || !p.destinationIds.length || typeof from !== "string") return false;
    return p.scheduleKind === "manual" ? from === own && isBrowserApiConnection(connection) : from === own || same.has(from);
  });
}
export const useBackupRules = (connection: ConnectionInstance, enabled: boolean) => useQuery({ queryKey: ["backups", "period-close", connection.id], queryFn: async () => rulesFor(connection, await fetchRecoveryCenter()), enabled, retry: false, staleTime: 30_000 });

/** Attempts this tab is running itself. They outlive the page, and it has to notice when one is given up. */
let own: readonly string[] = [];
const listeners = new Set<() => void>(), setOwn = (next: readonly string[]) => { own = next; for (const tell of listeners) tell(); }, letGo = (attempt: string) => setOwn(own.filter((x) => x !== attempt));
const listen = (tell: () => void) => { listeners.add(tell); return () => { listeners.delete(tell); }; }, ownNow = () => own;
const said = (o: ManualBackupOutcome) => ({ verified: o.stored && o.verified, message: (o.message ?? (o.stored && !o.verified ? "It was stored, and could not be verified." : null))?.slice(0, 1_000) ?? null });

/** A backup that cannot be followed. `gone`: its run is not in the history any more, so nobody can tell. */
export type BackupLost = { gone: boolean; message: string; again: () => void };

/** The backup asked for with a close: made with an existing rule, once the close is kept. Whatever becomes of it, the month stays closed. */
export function useCloseBackup(connection: ConnectionInstance, close: CloseRecord | null) {
  const client = useQueryClient(), budget = connection.budgetSyncId, mine = useSyncExternalStore(listen, ownNow, ownNow);
  const send = async (command: Parameters<typeof callPeriodClose>[2] & object) => { const data = await callPeriodClose(budget, command.month, command); await client.cancelQueries({ queryKey: stateKey(budget, data.month) }); client.setQueryData(stateKey(budget, data.month), data); return data; };
  const start = async (record: CloseRecord) => {
    if (!record.backup) return;
    const { id, month, backup } = record, attempt = generateId();
    setOwn([...own, attempt]);
    try {
      // Bench gives a close to one attempt only, so a second tab or a second click starts nothing.
      await send({ action: "backup-start", month, id, attempt });
    } catch (error) { letGo(attempt); toast.error(error instanceof Error ? error.message : "The backup could not be started"); void client.invalidateQueries({ queryKey: stateKey(budget, month) }); return; }
    let end: { verified: boolean; message: string | null }, noted: Promise<unknown> = Promise.resolve();
    try {
      const rule = rulesFor(connection, await fetchRecoveryCenter()).find((p) => p.id === backup.policyId);
      if (!rule) throw new Error("The backup rule was deleted, switched off, or belongs to another budget. Look at it in Backups.");
      end = said(await runPolicyNow(rule, useConnectionStore.getState().instances, (runId) => { noted = send({ action: "backup-run", month, id, attempt, runId }).catch(() => {}); }));
    } catch (error) {
      // It goes on at the server, and not being able to read how it stands does not say that it failed: it is followed from there.
      if (error instanceof RunStillGoingError || error instanceof RunReadError) { letGo(attempt); return; }
      end = { verified: false, message: error instanceof Error ? error.message : "The backup did not work." };
    }
    // Its answer must not land after the end, and say that the backup is still running.
    await noted;
    await send({ action: "backup-end", month, id, attempt, ...end, message: end.message?.slice(0, 1_000) ?? null }).catch(async (error: Error) => {
      // It may have been kept although its answer was lost: what Bench has now says so, before this page follows the run again.
      const now = await client.fetchQuery({ queryKey: stateKey(budget, month), queryFn: () => callPeriodClose(budget, month), staleTime: 0, retry: false }).catch(() => null);
      if (!now || now.close?.backup?.state === "running") toast.error(error.message);
    });
    letGo(attempt);
    void client.invalidateQueries({ queryKey: ["backups"] });
  };
  const backup = close?.backup, follow = backup?.state === "running" && backup.runId && backup.attempt && !mine.includes(backup.attempt) ? { runId: backup.runId, attempt: backup.attempt } : null;
  const run = useQuery({
    queryKey: ["periodClose", "backupRun", budget, follow?.runId], enabled: !!follow && !!close, retry: false, staleTime: Infinity,
    queryFn: async () => {
      const outcome = said(backupOutcomeFromRun(await waitForRun(follow!.runId)));
      await send({ action: "backup-end", month: close!.month, id: close!.id, attempt: follow!.attempt, ...outcome });
      return outcome;
    },
  });
  // The run history keeps only so much, and a server can be away for a while: neither says that the backup failed.
  const lost: BackupLost | null = follow && run.isError && !run.isFetching ? { gone: run.error instanceof RunReadError && run.error.status === 404, message: run.error.message, again: () => void run.refetch() } : null;
  return { start, lost };
}
