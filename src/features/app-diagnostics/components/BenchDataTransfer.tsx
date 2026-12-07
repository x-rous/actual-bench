"use client";

import { useState } from "react";
import { AlertTriangle, ArrowRightLeft, Download, Upload } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { PasswordInput } from "@/components/ui/password-input";
import { useAuthStatus } from "@/hooks/useAuthStatus";
import { fullPageLoad } from "@/lib/auth/fullPageLoad";

/** Mirrors `MIN_EXPORT_PASSPHRASE_LENGTH` in `src/lib/benchData/transfer.ts`, which enforces it. */
const MIN_PASSPHRASE_LENGTH = 8;

type ImportCheck = { kind: "server-address" | "backup-folder"; label: string; value: string };
type ImportSummary = {
  exportedAt: string;
  benchVersion: string | null;
  automationsPaused: number;
  rememberedServers: number;
  enrolledBudgets: number;
  checks: ImportCheck[];
  safetyCopyPath: string;
  passwordFromEnv: boolean;
};

async function errorFrom(response: Response): Promise<string> {
  const body = (await response.json().catch(() => null)) as { error?: string } | null;
  return body?.error ?? `The request failed (${response.status}).`;
}

function fileNameFrom(response: Response): string {
  const match = /filename="([^"]+)"/.exec(response.headers.get("content-disposition") ?? "");
  return match?.[1] ?? "actual-bench-data.benchdata";
}

function plural(count: number, one: string, many = `${one}s`): string {
  return `${count} ${count === 1 ? one : many}`;
}

function PasswordField({ id, value, onChange, disabled }: { id: string; value: string; onChange: (value: string) => void; disabled: boolean }) {
  return (
    <div className="space-y-1.5">
      <Label htmlFor={id}>Actual Bench password</Label>
      <PasswordInput id={id} autoComplete="current-password" value={value} onChange={(e) => onChange(e.target.value)} disabled={disabled} />
      <p className="text-xs text-muted-foreground">The password you sign in to this Actual Bench with.</p>
    </div>
  );
}

function ExportDialog({ askPassword, onClose }: { askPassword: boolean; onClose: () => void }) {
  const [passphrase, setPassphrase] = useState("");
  const [confirm, setConfirm] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const tooShort = passphrase.length > 0 && passphrase.trim().length < MIN_PASSPHRASE_LENGTH;
  const mismatch = confirm.length > 0 && confirm !== passphrase;
  const valid = passphrase.trim().length >= MIN_PASSPHRASE_LENGTH && confirm === passphrase && (!askPassword || password.length > 0);

  const submit = async () => {
    if (!valid || busy) return;
    setBusy(true);
    setError(null);
    try {
      const response = await fetch("/api/bench-data/export", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ passphrase, password }),
      });
      if (!response.ok) throw new Error(await errorFrom(response));
      const name = fileNameFrom(response);
      const url = URL.createObjectURL(await response.blob());
      const link = document.createElement("a");
      link.href = url;
      link.download = name;
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 10_000);
      setDone(name);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open onOpenChange={(open) => { if (!open && !busy) onClose(); }}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Export Actual Bench data</DialogTitle>
          <DialogDescription>
            One file with everything this Actual Bench holds: saved connections, enrolled automations and their secrets, sync flows, plans, loans,
            assets and settings. Your budgets stay on your Actual server. Import the file into another Actual Bench, desktop or server, to move there.
          </DialogDescription>
        </DialogHeader>
        {done ? (
          <p className="text-sm">
            Saved <span className="font-medium">{done}</span>. Keep it and its passphrase safe: together they open every secret this Actual Bench holds.
          </p>
        ) : (
          <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); void submit(); }}>
            <div className="space-y-1.5">
              <Label htmlFor="bench-export-passphrase">Passphrase for the file</Label>
              <PasswordInput id="bench-export-passphrase" autoComplete="new-password" value={passphrase} onChange={(e) => setPassphrase(e.target.value)} disabled={busy} aria-invalid={tooShort || undefined} />
              <p className={tooShort ? "text-xs text-destructive" : "text-xs text-muted-foreground"}>
                At least {MIN_PASSPHRASE_LENGTH} characters. The file is encrypted with it, and importing it asks for it. It can&apos;t be recovered.
              </p>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="bench-export-confirm">Passphrase again</Label>
              <PasswordInput id="bench-export-confirm" autoComplete="new-password" value={confirm} onChange={(e) => setConfirm(e.target.value)} disabled={busy} aria-invalid={mismatch || undefined} />
              {mismatch && <p className="text-xs text-destructive">The passphrases don&apos;t match.</p>}
            </div>
            {askPassword && <PasswordField id="bench-export-password" value={password} onChange={setPassword} disabled={busy} />}
            {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
            <button type="submit" hidden />
          </form>
        )}
        <DialogFooter>
          {done ? (
            <Button onClick={onClose}>Done</Button>
          ) : (
            <>
              <Button variant="outline" onClick={onClose} disabled={busy}>Cancel</Button>
              <Button onClick={() => void submit()} disabled={!valid || busy}>
                <Download aria-hidden /> {busy ? "Exporting…" : "Export"}
              </Button>
            </>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function ImportResult({ summary }: { summary: ImportSummary }) {
  return (
    <div className="space-y-3 text-sm">
      <p>
        Imported the data exported on {new Date(summary.exportedAt).toLocaleString()}: {plural(summary.rememberedServers, "saved server")} and{" "}
        {plural(summary.enrolledBudgets, "enrolled budget")}.
      </p>
      <p>
        Sign in again with the <span className="font-medium">password of the Actual Bench you exported from</span>: it came across with the data.
      </p>
      {summary.passwordFromEnv && (
        <p>
          This install sets its password with <code className="text-xs">ACTUAL_BENCH_PASSWORD</code>. At the next restart that password replaces
          the imported one and clears the saved connections: set it to the old install&apos;s password, or remove it.
        </p>
      )}
      {summary.automationsPaused > 0 && (
        <p>
          {plural(summary.automationsPaused, "automation was", "automations were")} switched off, so nothing runs here and on the old install at
          once. Stop the old Actual Bench, then switch {summary.automationsPaused === 1 ? "it" : "them"} back on in Automations.
        </p>
      )}
      {summary.checks.length > 0 && (
        <div className="space-y-1.5">
          <p className="font-medium">Check these settings, which may only work on the old install:</p>
          {summary.checks.some((check) => check.kind === "backup-folder") && (
            <p>
              The backups in those folders weren&apos;t in the file. Copy each folder, including its marker file, to the same path on this
              machine, or add a new destination for future backups.
            </p>
          )}
          <ul className="list-disc space-y-1 pl-5">
            {summary.checks.map((check) => (
              <li key={`${check.kind}:${check.label}:${check.value}`}>
                {check.kind === "server-address" ? "Server address" : "Backup folder"} <span className="font-medium">{check.label}</span>
                {check.value && check.value !== check.label && <>: <code className="text-xs">{check.value}</code></>}
              </li>
            ))}
          </ul>
        </div>
      )}
      {summary.safetyCopyPath && (
        <p className="text-xs text-muted-foreground">
          The data this install had before is kept at <code>{summary.safetyCopyPath}</code>.
        </p>
      )}
    </div>
  );
}

export function ImportDialog({ askPassword, onClose }: { askPassword: boolean; onClose: () => void }) {
  const [file, setFile] = useState<File | null>(null);
  const [passphrase, setPassphrase] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [summary, setSummary] = useState<ImportSummary | null>(null);
  const valid = file !== null && passphrase.length > 0 && (!askPassword || password.length > 0);

  const submit = async () => {
    if (!valid || busy || !file) return;
    setBusy(true);
    setError(null);
    try {
      const form = new FormData();
      form.set("file", file);
      form.set("passphrase", passphrase);
      form.set("password", password);
      const response = await fetch("/api/bench-data/import", { method: "POST", body: form });
      if (!response.ok) throw new Error(await errorFrom(response));
      setSummary(((await response.json()) as { summary: ImportSummary }).summary);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  };

  // Everything in this tab was read from the data just replaced, and this browser is signed out.
  const signInAgain = () => fullPageLoad("/connect");

  return (
    <Dialog open onOpenChange={(open) => { if (open || busy) return; if (summary) signInAgain(); else onClose(); }}>
      <DialogContent className="max-h-[92vh] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{summary ? "Data imported" : "Import Actual Bench data"}</DialogTitle>
          {!summary && (
            <DialogDescription>
              Replaces everything this Actual Bench holds with a file exported from another. Your budgets on your Actual server don&apos;t change.
            </DialogDescription>
          )}
        </DialogHeader>
        {summary ? (
          <ImportResult summary={summary} />
        ) : (
          <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); void submit(); }}>
            <div className="flex items-start gap-2 rounded-md border border-amber-400/40 bg-amber-50 px-3 py-2 text-sm text-amber-900 dark:bg-amber-950/20 dark:text-amber-200">
              <AlertTriangle aria-hidden className="mt-0.5 h-4 w-4 shrink-0" />
              <span>
                This install&apos;s saved connections, automations, flows, plans and settings are replaced, and its password becomes the exported
                one&apos;s. A copy of what is here now is kept in its data folder. Imported automations arrive switched off.
              </span>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="bench-import-file">Exported file</Label>
              <Input id="bench-import-file" type="file" accept=".benchdata" onChange={(e) => setFile(e.target.files?.[0] ?? null)} disabled={busy} />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="bench-import-passphrase">The file&apos;s passphrase</Label>
              <PasswordInput id="bench-import-passphrase" autoComplete="off" value={passphrase} onChange={(e) => setPassphrase(e.target.value)} disabled={busy} />
            </div>
            {askPassword && <PasswordField id="bench-import-password" value={password} onChange={setPassword} disabled={busy} />}
            {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
            <button type="submit" hidden />
          </form>
        )}
        <DialogFooter>
          {summary ? (
            <Button onClick={signInAgain}>Sign in again</Button>
          ) : (
            <>
              <Button variant="outline" onClick={onClose} disabled={busy}>Cancel</Button>
              <Button variant="destructive" onClick={() => void submit()} disabled={!valid || busy}>
                <Upload aria-hidden /> {busy ? "Importing…" : "Replace with imported data"}
              </Button>
            </>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** App Health: move this Actual Bench to another install, or bring another's here (#513). */
export function BenchDataTransferCard() {
  const { data: status } = useAuthStatus();
  const [open, setOpen] = useState<"export" | "import" | null>(null);
  // The public demo keeps nothing worth moving and has no durable data folder.
  if (status && !status.supported) return null;
  const askPassword = status?.passphraseSet ?? true;

  return (
    <section className="rounded-md border border-border bg-background shadow-sm">
      <div className="flex flex-col gap-3 px-4 py-4 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex min-w-0 items-start gap-3">
          <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-md bg-muted text-muted-foreground">
            <ArrowRightLeft className="h-4 w-4" />
          </div>
          <div className="min-w-0">
            <h2 className="text-sm font-semibold">Move to another Actual Bench</h2>
            <p className="mt-1 text-sm text-muted-foreground">
              Export everything this Actual Bench holds as one encrypted file, and import it into another: from Docker to the desktop app, or the other way.
            </p>
          </div>
        </div>
        <div className="flex shrink-0 gap-2">
          <Button size="sm" variant="outline" onClick={() => setOpen("export")}>
            <Download aria-hidden /> Export data
          </Button>
          <Button size="sm" variant="outline" onClick={() => setOpen("import")}>
            <Upload aria-hidden /> Import data
          </Button>
        </div>
      </div>
      {open === "export" && <ExportDialog askPassword={askPassword} onClose={() => setOpen(null)} />}
      {open === "import" && <ImportDialog askPassword={askPassword} onClose={() => setOpen(null)} />}
    </section>
  );
}

/** The connect page: a new install can take another's data before it connects to anything. */
export function ImportBenchDataLink() {
  const { data: status } = useAuthStatus();
  const [open, setOpen] = useState(false);
  if (!status?.supported) return null;
  return (
    <>
      <p className="text-sm text-muted-foreground">
        Moving from another Actual Bench?{" "}
        <button type="button" className="font-medium text-foreground underline underline-offset-4 hover:no-underline" onClick={() => setOpen(true)}>
          Import its data
        </button>
      </p>
      {open && <ImportDialog askPassword={status.passphraseSet} onClose={() => setOpen(false)} />}
    </>
  );
}
