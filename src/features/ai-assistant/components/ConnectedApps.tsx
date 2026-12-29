"use client";

import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, Copy, List, Loader2, Plug, Trash2 } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ConfirmDialog, type ConfirmState } from "@/components/ui/confirm-dialog";
import { DateInput } from "@/components/ui/date-input";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { FormField } from "@/components/ui/form-field";
import { Input } from "@/components/ui/input";
import { PillGroup } from "@/components/ui/pill-group";
import { EnrolConnection, useEnrolledFingerprints } from "@/features/automations/components/EnrolConnection";
import { connectionFingerprint } from "@/lib/sync/connectionRef";
import { benchAddress, isExpired, MCP_CALLS_KEPT, type McpAccess, type McpClient } from "@/lib/mcp/clients";
import type { ConnectionInstance } from "@/store/connection";
import { aiApi, MCP_CLIENTS_KEY } from "../api";
import { SettingsHead } from "./SettingsParts";
import { ACCESS } from "../lib/access";
import { appSetup, SETUP_APPS, type SetupApp } from "../lib/appSetup";

function CopyBlock({ label, text }: { label: string; text: string }) {
  const [copied, setCopied] = useState(false);
  const copy = () => void navigator.clipboard?.writeText(text).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1500); });
  return (
    <div className="flex items-start gap-2 rounded-md border border-border bg-muted/40 p-2">
      <pre aria-label={label} className="max-h-52 min-w-0 flex-1 overflow-auto font-mono text-[11px] leading-relaxed break-all whitespace-pre-wrap select-all">{text}</pre>
      <Button variant="outline" size="xs" onClick={copy} aria-label={`Copy ${label.toLowerCase()}`}>{copied ? <Check aria-hidden /> : <Copy aria-hidden />}{copied ? "Copied" : "Copy"}</Button>
    </div>
  );
}

/** The token, for the only time, and how to give it to an app. */
function Setup({ token }: { token: string }) {
  const [app, setApp] = useState<SetupApp>("claude-code");
  const [tools, setTools] = useState<"all" | "everyday">("all");
  const { about, text } = appSetup(app, `${window.location.origin}/mcp${tools === "everyday" ? "?tools=everyday" : ""}`, token);
  return (
    <div className="min-w-0 space-y-3 text-xs">
      <p role="status">Copy this now. The token is shown only once; if you lose it, disconnect the app and connect it again.</p>
      <CopyBlock label="Access token" text={token} />
      <div role="group" aria-label="App" className="flex"><PillGroup value={app} onChange={setApp} options={SETUP_APPS} /></div>
      <div className="flex flex-wrap items-center gap-2"><div role="group" aria-label="Tools" className="flex"><PillGroup value={tools} onChange={setTools} options={[{ value: "all", label: "All tools" }, { value: "everyday", label: "Everyday tools" }]} /></div><span className="text-muted-foreground">{tools === "all" ? "Everything Bench can do." : "Accounts, spending, budget and transactions. Better for small and local models."}</span></div>
      <p className="text-muted-foreground">{about}</p>
      <CopyBlock label="Setup" text={text} />
      <p className="text-muted-foreground">Anyone with this token can use the budget as this app can. Keep it out of files you share. Use an https address when Bench is not on this computer.</p>
    </div>
  );
}

/** What ChatGPT asks for when Bench is added there. */
function ChatGptSetup({ client, secret }: { client: McpClient; secret: string }) {
  return (
    <div className="min-w-0 space-y-3 text-xs">
      <p role="status">Copy the secret now. It is shown only once; if you lose it, disconnect the app and connect it again.</p>
      <p className="text-muted-foreground">On chatgpt.com, open Plugins and add a custom MCP server. Choose Server URL and give this address:</p>
      <CopyBlock label="Server URL" text={`${client.address}/mcp`} />
      <p className="text-muted-foreground">Choose OAuth, open the advanced OAuth settings, and give these two:</p>
      <CopyBlock label="Client ID" text={client.id} />
      <CopyBlock label="Client secret" text={secret} />
      <p className="text-muted-foreground">ChatGPT then opens a page of Bench where you press Allow. OpenAI decides which ChatGPT plans can add a custom server.</p>
    </div>
  );
}

function ConnectDialog({ connection, onClose }: { connection: ConnectionInstance; onClose: () => void }) {
  const queryClient = useQueryClient();
  const [label, setLabel] = useState("");
  const [access, setAccess] = useState<McpAccess>("suggest"), chosen = ACCESS.find((a) => a.value === access)!;
  const [expiresOn, setExpiresOn] = useState(""), [dateValid, setDateValid] = useState(true);
  const [signsIn, setSignsIn] = useState(false), [address, setAddress] = useState(() => benchAddress(window.location.origin) ?? "");
  const reachable = !signsIn || benchAddress(address) !== null;
  const enrolled = useEnrolledFingerprints(), fingerprint = connectionFingerprint(connection);
  const ready = enrolled.data?.fingerprints.has(fingerprint) ?? false;
  const create = useMutation({
    mutationFn: () => aiApi.connectApp({ label: label.trim(), connectionFingerprint: fingerprint, access, expiresOn: expiresOn || null, address: signsIn ? address : null, timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone }),
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: MCP_CLIENTS_KEY }),
  });
  return (
    <Dialog open onOpenChange={(open) => { /* Its token is shown only once, so the answer is waited for. */ if (!open && !create.isPending) onClose(); }}>
      <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>{create.data ? `Set up ${create.data.client.label}` : "Connect an AI app"}</DialogTitle>
          <DialogDescription>{create.data ? `${ACCESS.find((a) => a.value === create.data.client.access)?.short ?? "Reads"} ${connection.label}.` : `The app gets access to ${connection.label} only. What it reads goes to the AI provider behind that app.`}</DialogDescription>
        </DialogHeader>
        {create.data ? (create.data.client.address ? <ChatGptSetup client={create.data.client} secret={create.data.token} /> : <Setup token={create.data.token} />) : (
          <form id="connect-app" className="space-y-3" onSubmit={(e) => { e.preventDefault(); if (label.trim() && ready && dateValid && reachable) create.mutate(); }}>
            <div className="space-y-1.5"><p id="app-kind" className="text-xs font-medium">App</p><fieldset disabled={create.isPending} aria-labelledby="app-kind" className="flex"><PillGroup value={signsIn ? "chatgpt" : "token"} onChange={(kind) => setSignsIn(kind === "chatgpt")} options={[{ value: "token", label: "Claude, VS Code and others" }, { value: "chatgpt", label: "ChatGPT on the web" }]} /></fieldset><p className="text-xs text-muted-foreground">{signsIn ? "ChatGPT signs in: it opens a page of Bench, and you allow it there." : "The app gets an access token to keep."}</p></div>
            {signsIn && <FormField label="Address of this Bench" htmlFor="app-address" note="ChatGPT's servers have to reach it from the internet over https, such as https://bench.example.com."><Input id="app-address" value={address} maxLength={300} onChange={(e) => setAddress(e.target.value)} /></FormField>}
            <FormField label="Name" htmlFor="app-label" note="So you can tell your apps apart, such as Claude on my laptop."><Input id="app-label" value={label} maxLength={60} onChange={(e) => setLabel(e.target.value)} /></FormField>
            <div className="space-y-1.5"><p id="app-access" className="text-xs font-medium">What it may do</p><fieldset disabled={create.isPending} aria-labelledby="app-access" className="flex"><PillGroup value={access} onChange={setAccess} options={ACCESS.map(({ value, label }) => ({ value, label }))} /></fieldset><p className="text-xs text-muted-foreground">{chosen.about}</p></div>
            <FormField label="Last day (optional)" htmlFor="app-expires" note="It works through the end of that day. Leave it empty to let it work until you disconnect it."><DateInput id="app-expires" className="w-44" value={expiresOn} onValueChange={setExpiresOn} onValidityChange={setDateValid} disabled={create.isPending} /></FormField>
            {!ready && <><p className="text-xs">The app asks your Bench server, not this page, so the server has to be able to open the budget by itself.</p><EnrolConnection connection={connection} allowDirect /></>}
            {create.error && <p role="alert" className="text-xs text-destructive">{create.error.message}</p>}
          </form>
        )}
        <DialogFooter>
          <Button variant={create.data ? "default" : "outline"} disabled={create.isPending} onClick={onClose}>{create.data ? "Done" : "Cancel"}</Button>
          {!create.data && <Button type="submit" form="connect-app" disabled={!label.trim() || !ready || !dateValid || !reachable || create.isPending}>{create.isPending ? <Loader2 className="animate-spin" /> : <Plug />}Connect</Button>}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

const when = (iso: string | null) => (iso ? `Last used ${new Date(iso).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })}` : "Not used yet");

const day = (iso: string) => new Date(`${iso}T00:00:00Z`).toLocaleDateString(undefined, { dateStyle: "medium", timeZone: "UTC" });
const lasts = (c: McpClient) => (!c.expiresOn ? "" : isExpired(c) ? ` Its access ended with ${day(c.expiresOn)}; connect it again to use it.` : ` Works until the end of ${day(c.expiresOn)}.`);
const kilobytes = (bytes: number) => `${(bytes / 1024).toLocaleString(undefined, { minimumFractionDigits: 1, maximumFractionDigits: 1 })} KB`;
const seconds = (ms: number) => `${(ms / 1000).toLocaleString(undefined, { minimumFractionDigits: 1, maximumFractionDigits: 1 })} s`;

/** What an app called lately: enough to see what it does, and which lookups fail. */
function CallsDialog({ client, onClose }: { client: McpClient; onClose: () => void }) {
  const [only, setOnly] = useState<"all" | "failed">("all");
  const { data, error } = useQuery({ queryKey: [...MCP_CLIENTS_KEY, client.id, "calls"], queryFn: () => aiApi.appCalls(client.id), staleTime: 0 });
  const calls = data?.calls ?? [], failed = calls.filter((c) => !c.ok), shown = only === "failed" ? failed : calls;
  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent className="sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>Calls of {client.label}</DialogTitle>
          <DialogDescription>The latest {MCP_CALLS_KEPT} calls, without what was asked or answered. They are deleted when you disconnect the app.</DialogDescription>
        </DialogHeader>
        {error ? <p role="alert" className="text-xs text-destructive">{error.message}</p> : !data ? <Loader2 className="h-4 w-4 animate-spin" aria-label="Loading" /> : !calls.length ? <p className="text-xs text-muted-foreground">It has not called anything yet.</p> : (
          <div className="min-w-0 space-y-2 text-xs">
            <div role="group" aria-label="Show" className="flex"><PillGroup value={only} onChange={setOnly} options={[{ value: "all", label: `All ${calls.length}` }, { value: "failed", label: `Failed ${failed.length}` }]} /></div>
            <div className="max-h-[55vh] overflow-auto rounded-md border border-border">
              <table className="w-full whitespace-nowrap">
                <thead className="sticky top-0 bg-muted text-left"><tr><th className="px-2 py-1.5 font-medium">Time</th><th className="px-2 py-1.5 font-medium">Tool</th><th className="px-2 py-1.5 font-medium">Result</th><th className="px-2 py-1.5 text-right font-medium">Answer</th><th className="px-2 py-1.5 text-right font-medium">Took</th></tr></thead>
                <tbody>{shown.map((c) => (
                  <tr key={c.id} className="border-t border-border">
                    <td className="px-2 py-1">{new Date(c.at).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "medium" })}</td><td className="px-2 py-1 font-mono text-[11px]">{c.tool}</td>
                    <td className={c.ok ? "px-2 py-1" : "px-2 py-1 text-destructive"}>{c.ok ? "Worked" : "Failed"}</td><td className="px-2 py-1 text-right tabular-nums">{kilobytes(c.sizeBytes)}</td><td className="px-2 py-1 text-right tabular-nums">{seconds(c.tookMs)}</td>
                  </tr>
                ))}</tbody>
              </table>
              {!shown.length && <p className="p-3 text-muted-foreground">None of them failed.</p>}
            </div>
          </div>
        )}
        <DialogFooter><Button onClick={onClose}>Close</Button></DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** The AI apps that may use a budget through Bench's MCP server. */
export function ConnectedApps({ connection }: { connection: ConnectionInstance }) {
  const queryClient = useQueryClient();
  const [adding, setAdding] = useState(false), [callsOf, setCallsOf] = useState<McpClient | null>(null);
  const [confirm, setConfirm] = useState<ConfirmState | null>(null);
  const { data, error } = useQuery({ queryKey: MCP_CLIENTS_KEY, queryFn: aiApi.apps });
  const remove = useMutation({ mutationFn: aiApi.disconnectApp, onSuccess: () => void queryClient.invalidateQueries({ queryKey: MCP_CLIENTS_KEY }) });
  const clients = data?.clients ?? [], problem = error ?? remove.error;
  return (
    <section aria-label="Connected apps" className="space-y-4">
      <SettingsHead title="Connected apps" about="Use your budget from Claude, VS Code and other apps that speak MCP, with the same lookups and changes. No provider is needed here." action={<Button size="sm" variant="outline" onClick={() => setAdding(true)}><Plug />Connect an app</Button>} />
      {data && !clients.length && <p className="rounded-lg border border-dashed border-border p-4 text-xs text-muted-foreground">No app is connected yet.</p>}
      {clients.length > 0 && <ul className="space-y-2">
        {clients.map((c) => (
          <li key={c.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg border border-border px-3 py-2.5 text-xs">
            <Plug className="h-4 w-4 shrink-0" aria-hidden />
            <div className="min-w-0 flex-1"><p className="truncate text-[13px] font-medium">{c.label}</p><p className="truncate text-muted-foreground">{c.budget ? `Uses ${c.budget}` : "Its budget is no longer enrolled, so it cannot be used"}. {when(c.lastUsedAt)}.{lasts(c)}</p></div>
            {isExpired(c) && <Badge variant="destructive">Expired</Badge>}
            <Badge variant="outline">{ACCESS.find((a) => a.value === c.access)?.label ?? "Read"}</Badge>
            <Button variant="ghost" size="sm" className="text-muted-foreground" aria-label={`Calls of ${c.label}`} onClick={() => setCallsOf(c)}><List aria-hidden />Calls</Button>
            <Button variant="ghost" size="sm" className="text-muted-foreground" aria-label={`Disconnect ${c.label}`} title="Disconnect" disabled={remove.isPending}
              onClick={() => setConfirm({ title: `Disconnect ${c.label}?`, message: "It loses its access at once. What it already read stays with that app and its AI provider.", destructiveLabel: "Disconnect", onConfirm: () => remove.mutate(c.id) })}><Trash2 aria-hidden />Disconnect</Button>
          </li>
        ))}
      </ul>}
      {problem && <p role="alert" className="text-xs text-destructive">{problem.message}</p>}
      {callsOf && <CallsDialog client={callsOf} onClose={() => setCallsOf(null)} />}
      {adding && <ConnectDialog connection={connection} onClose={() => setAdding(false)} />}
      <ConfirmDialog open={!!confirm} onOpenChange={(open) => { if (!open) setConfirm(null); }} state={confirm} />
    </section>
  );
}
