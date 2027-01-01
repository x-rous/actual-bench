"use client";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import { useNowMs } from "@/hooks/useNowMs";
import { BACKUP_SILENT_MS, type CloseRecord } from "@/lib/period-close/model";
import type { BackupLost } from "../hooks/useCloseBackup";
import { moment } from "../lib/months";
import { StatusBadge } from "./shared";

/** What became of the backup asked for with a close. Whatever it is, the month stays closed. */
export function BackupStatus({ close: { backup }, lost, onBackup }: { close: CloseRecord; lost: BackupLost | null; onBackup: () => void }) {
  const now = useNowMs();
  if (!backup) return <div className="flex min-h-11 flex-wrap items-center gap-x-3 gap-y-1 border-b border-border px-4 py-2 text-[13px]"><h3 className="font-semibold">Backup</h3><p role="status" className="text-muted-foreground">Not requested</p></div>;
  const { state, message } = backup, silent = state === "running" && !backup.runId && !!backup.startedAt && now - Date.parse(backup.startedAt) > BACKUP_SILENT_MS;
  const look = lost ? ([lost.gone ? "review" : "unavailable", lost.gone ? "Not known" : "Couldn't check"] as const) : state === "verified" ? (message ? (["review", "Verified, incomplete"] as const) : (["passed", "Verified"] as const)) : state === "failed" ? (["unavailable", "Failed"] as const) : silent ? (["review", "No word"] as const) : state === "wanted" ? (["not-applicable", "Not started"] as const) : ([null, "In progress"] as const);
  const covers = backup.holdsBench ? "budget and Bench data, with this record" : "budget only, without this record";
  const text = lost ? (lost.gone ? "Its run is not in the history any more, so Bench can't tell how it ended. Look in Backups before you start another one." : `How it stands could not be read: ${lost.message}`) : state === "verified" ? `${moment(backup.finishedAt!)} · ${backup.policyName} · ${covers}${message ? `. ${message}` : ""}` : state === "failed" ? `${message ? `${message.replace(/\.$/, "")}. ` : ""}The month stays closed.` : state === "wanted" ? "Asked for, and not started yet."
    : silent ? "No word from it for a while. Look in Backups before you start another one." : `With the rule ${backup.policyName}.${backup.runId ? "" : " Keep this tab open until it is done."}`;
  return (
    <div className="flex min-h-11 flex-wrap items-center gap-x-3 gap-y-1 border-b border-border px-4 py-2 text-[13px]">
      <h3 className="font-semibold">Backup</h3>
      <StatusBadge status={look[0]} label={look[1]} />
      <p role="status" className="min-w-0 text-muted-foreground">{text}</p>
      {lost && !lost.gone && <Button size="xs" variant="outline" onClick={lost.again}>Check again</Button>}
      {(state === "failed" || state === "wanted" || silent || lost?.gone) && <Button size="xs" variant="outline" onClick={onBackup}>{state === "wanted" ? "Start backup" : lost ? "Start another" : "Try again"}</Button>}
      <Link href="/backups" className="text-xs underline underline-offset-2">Open Backups</Link>
    </div>
  );
}
