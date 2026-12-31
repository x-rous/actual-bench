import type { VaultSummary } from "@/lib/credentials/vaultSummary";
import type {
  BackupArtifact,
  BackupArtifactLocation,
  BackupDestination,
  BackupPolicy,
} from "@/lib/app-db/backupRepository";
import type { AutomationRun } from "@/lib/app-db/types";
import { waitForRun } from "@/features/automations/lib/runPolling";
import type { DestinationCheck, DestinationFacts } from "@/lib/backup/destinations/types";
import type { BackupReadiness } from "@/lib/backup/readiness";
import type { PruneResult } from "@/lib/backup/prune";
import type { ScrubResult } from "@/lib/backup/scrub";
import type { DiscoveryResult } from "@/lib/backup/discover";
import type { InspectionResult } from "@/lib/backup/inspect";
import type { BackupSearchInput, BackupSearchResult } from "@/lib/backup/search";
import type { BackupComparison } from "@/lib/backup/compare";

/** Client for the backup routes (RD-077 / PR-047e). */

export type ArtifactWithLocations = BackupArtifact & {
  locations: (BackupArtifactLocation & { destinationName: string | null })[];
};

/** The automation carrying out a rule's schedule, when there is one. */
export type RuleAutomationState = {
  id: string;
  enabled: boolean;
  running: boolean;
  autoPausedAt: string | null;
  autoPauseReason: string | null;
  lastRunAt: string | null;
  nextRunAt: string | null;
  status: "ok" | "warning" | "failing" | "paused" | "idle";
  statusSummary: string;
  lastRunMessage: string | null;
};

export type PolicyWithAutomation = BackupPolicy & { automation: RuleAutomationState | null };

/** A sealed passphrase Bench still holds, and what depends on it. */
export type HeldPassphrase = {
  ref: string;
  label: string;
  createdAt: string;
  ruleExists: boolean;
  artifactCount: number;
  newestArtifactAt: string | null;
};

export type BackupSource = {
  connectionFingerprint: string;
  label: string;
  baseUrl: string;
  budgetSyncId: string;
};

export type RecoveryCenterData = {
  readiness: BackupReadiness;
  /** `holdsCopies`: where it points can no longer change. */
  destinations: (BackupDestination & { holdsCopies?: boolean })[];
  policies: PolicyWithAutomation[];
  artifacts: ArtifactWithLocations[];
  sources: BackupSource[];
  heldPassphrases: HeldPassphrase[];
  vault: VaultSummary;
};

async function readError(response: Response): Promise<never> {
  let message = `Request failed (${response.status})`;
  try {
    const body = (await response.json()) as { error?: string };
    if (body.error) message = body.error;
  } catch {
    // Keep the status-code message.
  }
  throw new Error(message);
}

async function json<T>(response: Response): Promise<T> {
  if (!response.ok) return readError(response);
  return (await response.json()) as T;
}

export async function fetchRecoveryCenter(): Promise<RecoveryCenterData> {
  return json<RecoveryCenterData>(await fetch("/api/backups", { cache: "no-store" }));
}

// ── destinations ─────────────────────────────────────────────────────────────

export type DestinationTestResponse = {
  result: { ok: boolean; checks: DestinationCheck[]; facts: DestinationFacts };
};

export async function inspectPath(path: string): Promise<{ checks: DestinationCheck[]; facts: DestinationFacts }> {
  return json(
    await fetch("/api/backups/destinations/inspect", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ path }),
    })
  );
}

export async function createDestination(input: Record<string, unknown>): Promise<BackupDestination> {
  const body = await json<{ destination: BackupDestination }>(
    await fetch("/api/backups/destinations", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input),
    })
  );
  return body.destination;
}

export async function patchDestination(
  id: string,
  input: Record<string, unknown>
): Promise<BackupDestination> {
  const body = await json<{ destination: BackupDestination }>(
    await fetch(`/api/backups/destinations/${id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input),
    })
  );
  return body.destination;
}

export async function deleteDestination(id: string): Promise<{ orphanedCopies: number }> {
  return json(await fetch(`/api/backups/destinations/${id}`, { method: "DELETE" }));
}

export async function testDestination(id: string): Promise<DestinationTestResponse["result"]> {
  const body = await json<DestinationTestResponse>(
    await fetch(`/api/backups/destinations/${id}/test`, { method: "POST" })
  );
  return body.result;
}

// ── rules ────────────────────────────────────────────────────────────────────

export async function createPolicy(input: Record<string, unknown>): Promise<BackupPolicy> {
  const body = await json<{ policy: BackupPolicy }>(
    await fetch("/api/backups/policies", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input),
    })
  );
  return body.policy;
}

export async function patchPolicy(id: string, input: Record<string, unknown>): Promise<BackupPolicy> {
  const body = await json<{ policy: BackupPolicy }>(
    await fetch(`/api/backups/policies/${id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input),
    })
  );
  return body.policy;
}

export async function deletePolicy(
  id: string
): Promise<{ keptArtifacts: number; encryptedArtifacts: number; keptPassphrase: boolean }> {
  return json(await fetch(`/api/backups/policies/${id}`, { method: "DELETE" }));
}

export async function forgetPassphrase(
  ref: string,
  strandBackups = false
): Promise<{ forgotten: boolean; strandedBackups: number }> {
  return json(
    await fetch("/api/backups/passphrases", {
      method: "DELETE",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ref, strandBackups }),
    })
  );
}

/** What a manual run concluded, in the three facts the page reports. */
export type ManualBackupOutcome = {
  stored: boolean;
  verified: boolean;
  message: string | null;
};

/**
 * Runs are slow and their conclusion is the point, so it comes back in full.
 *
 * A refusal (409: already running) is an answer too, not a transport error, so
 * it is returned rather than thrown.
 */
export async function backUpNow(
  policyId: string,
  /**
   * The archive, when this browser is the only thing that can produce it.
   *
   * Present for a direct rule and absent otherwise, which is what decides
   * whether the request is multipart or JSON. The endpoint is the same either
   * way: pressing "Back up now" should not depend on knowing which kind of rule
   * you are pressing.
   */
  archive?: { bytes: ArrayBuffer; budgetId: string | null; budgetName: string | null },
  /** Told the run's id as soon as there is one, so it can be followed from another page. */
  onStarted?: (runId: string) => void
): Promise<ManualBackupOutcome> {
  const body = archive
    ? (() => {
        const form = new FormData();
        form.append("archive", new Blob([archive.bytes], { type: "application/zip" }), "budget.zip");
        if (archive.budgetId) form.append("budgetId", archive.budgetId);
        if (archive.budgetName) form.append("budgetName", archive.budgetName);
        return form;
      })()
    : null;

  const response = await fetch(`/api/backups/policies/${policyId}/run`, {
    method: "POST",
    // Left to the browser for multipart, which has to set its own boundary.
    ...(body ? { body } : { headers: { "Content-Type": "application/json" }, body: "{}" }),
  });

  if (response.status === 409) {
    const body = (await response.json()) as { result: ManualBackupOutcome };
    return body.result;
  }
  if (!response.ok) return readError(response);

  const answer = (await response.json()) as
    | { mode: "run"; runId: string }
    | { mode?: "result"; result: ManualBackupOutcome };

  // The engine started the backup and answered with its id rather than making
  // the request wait for it (F-191). Follow it to the end and report the same
  // three facts the direct paths return.
  if (answer.mode === "run") {
    onStarted?.(answer.runId);
    return backupOutcomeFromRun(await waitForRun(answer.runId));
  }
  return answer.result;
}

/**
 * The three facts the page reports, read from a finished backup run. The job
 * records `stored`/`verified`/`message` in its result; a run that threw before
 * getting that far has only its status and roll-up to go by.
 */
export function backupOutcomeFromRun(run: AutomationRun): ManualBackupOutcome {
  const data = (run.result?.data ?? {}) as { stored?: unknown; verified?: unknown; message?: unknown };
  const succeeded = run.status === "succeeded";
  return {
    stored: typeof data.stored === "boolean" ? data.stored : succeeded,
    verified: typeof data.verified === "boolean" ? data.verified : succeeded,
    message:
      (typeof data.message === "string" && data.message ? data.message : null) ?? run.rollup?.message ?? null,
  };
}

export async function previewRetention(policyId: string): Promise<PruneResult> {
  const body = await json<{ result: PruneResult }>(
    await fetch(`/api/backups/policies/${policyId}/prune`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ apply: false }),
    })
  );
  return body.result;
}

/**
 * Remove what a preview showed, and nothing else.
 *
 * The ids travel with the request because the server works the plan out again
 * and a backup finishing in between can change it.
 */
export async function applyRetention(policyId: string, artifactIds: string[]): Promise<PruneResult> {
  const body = await json<{ result: PruneResult }>(
    await fetch(`/api/backups/policies/${policyId}/prune`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ apply: true, artifactIds }),
    })
  );
  return body.result;
}

// ── copies ───────────────────────────────────────────────────────────────────

/** "I deleted those on purpose": the copy counts as verified and becomes the new baseline. */
export async function acceptChange(artifactId: string): Promise<BackupArtifact> {
  const body = await json<{ artifact: BackupArtifact }>(
    await fetch(`/api/backups/artifacts/${artifactId}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ acceptChange: true }),
    })
  );
  return body.artifact;
}

/** Give a copy with no rule to a rule, whose retention then looks after it. */
export async function attachToRule(artifactId: string, policyId: string): Promise<BackupArtifact> {
  const body = await json<{ artifact: BackupArtifact }>(
    await fetch(`/api/backups/artifacts/${artifactId}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ policyId }),
    })
  );
  return body.artifact;
}

export async function setPinned(artifactId: string, pinned: boolean): Promise<BackupArtifact> {
  const body = await json<{ artifact: BackupArtifact }>(
    await fetch(`/api/backups/artifacts/${artifactId}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ pinned }),
    })
  );
  return body.artifact;
}

export async function deleteArtifact(artifactId: string): Promise<void> {
  const response = await fetch(`/api/backups/artifacts/${artifactId}`, { method: "DELETE" });
  if (!response.ok) await readError(response);
}

export async function inspectBackup(
  artifactId: string,
  passphrase?: string
): Promise<InspectionResult> {
  const body = await json<{ result: InspectionResult }>(
    await fetch(`/api/backups/artifacts/${artifactId}/inspect`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(passphrase ? { passphrase } : {}),
    })
  );
  return body.result;
}

/** Search inside a budget backup. Read-only; nothing is recorded. */
export async function searchBackup(
  artifactId: string,
  query: BackupSearchInput,
  passphrase?: string
): Promise<BackupSearchResult> {
  const body = await json<{ result: BackupSearchResult }>(
    await fetch(`/api/backups/artifacts/${artifactId}/search`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...query, ...(passphrase ? { passphrase } : {}) }),
    })
  );
  return body.result;
}

/** Compare a budget backup with the budget as it is now. */
export async function compareBackup(artifactId: string, passphrase?: string): Promise<BackupComparison> {
  const body = await json<{ result: BackupComparison }>(
    await fetch(`/api/backups/artifacts/${artifactId}/compare`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(passphrase ? { passphrase } : {}),
    })
  );
  return body.result;
}

export function downloadUrl(artifactId: string): string {
  return `/api/backups/artifacts/${artifactId}/download`;
}

export async function scrubNow(destinationIds?: string[]): Promise<ScrubResult[]> {
  const body = await json<{ results: ScrubResult[] }>(
    await fetch("/api/backups/scrub", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(destinationIds ? { destinationIds } : {}),
    })
  );
  return body.results;
}

export async function discoverBackups(destinationId?: string): Promise<DiscoveryResult[]> {
  const body = await json<{ results: DiscoveryResult[] }>(
    await fetch("/api/backups/discover", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(destinationId ? { destinationId } : {}),
    })
  );
  return body.results;
}
