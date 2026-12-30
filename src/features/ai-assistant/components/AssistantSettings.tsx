"use client";

import { useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useMutation } from "@tanstack/react-query";
import { ArrowRight, ChartColumn, CheckCircle2, Cpu, ListChecks, Loader2, MessageSquareText, Pencil, Plug, Plus, Shield, Trash2, X } from "lucide-react";
import { Button, buttonVariants } from "@/components/ui/button";
import { ConfirmDialog, type ConfirmState } from "@/components/ui/confirm-dialog";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { FormField } from "@/components/ui/form-field";
import { Input } from "@/components/ui/input";
import { PasswordInput } from "@/components/ui/password-input";
import { PillGroup } from "@/components/ui/pill-group";
import { Select } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { AI_PROVIDER_KINDS, AI_PROVIDER_PRESETS, type AiPrivacyLevel, type AiProvider, type AiProviderKind, type AiProviderPatch } from "@/lib/ai/providers";
import { MAX_FACTS, MAX_QUESTIONS } from "@/lib/ai/memory";
import { cn } from "@/lib/utils";
import type { ConnectionInstance } from "@/store/connection";
import { aiApi, useAiMemory, useAiModels, useProviderChange, useSaveAiMemory } from "../api";
import { modelKey, readModelKey } from "../lib/choice";
import { useAssistant } from "../lib/useAssistant";
import { CHANGES_HREF, mayPrepareChanges, SETTINGS_HREF, setMayPrepareChanges, setSpendingLead, spendingLead, useAssistantStore } from "../store";
import { WhatIsSent } from "./AssistantChat";
import { ConnectedApps } from "./ConnectedApps";
import { useConversations, useDeleteConversations } from "./History";
import { ModelSelect } from "./ModelSelect";
import { ModelTest } from "./ModelTest";
import { SettingsGroup, SettingsHead, SettingsRow } from "./SettingsParts";
import { UsageSettings } from "./UsageSettings";

const errorLine = (error: Error | null) => error && <p role="alert" className="text-xs text-destructive">{error.message}</p>;

const PRIVACY: { value: AiPrivacyLevel; label: string }[] = [
  { value: "zero-retention", label: "Companies that keep nothing" }, { value: "no-collection", label: "Companies that do not train on it" }, { value: "any", label: "Any company" },
];

/** Adds a provider, or changes one: its name, address, key and, for OpenRouter, who may process a question. */
export function ProviderDialog({ provider, onClose }: { /** Left out to add one. */ provider?: AiProvider; onClose: () => void }) {
  const [kind, setKind] = useState<AiProviderKind>(provider?.kind ?? "openrouter");
  const [label, setLabel] = useState(provider?.label ?? "");
  const [baseUrl, setBaseUrl] = useState(provider?.baseUrl ?? "");
  const [apiKey, setApiKey] = useState("");
  const [privacy, setPrivacy] = useState<AiPrivacyLevel>(provider?.privacy ?? "no-collection");
  const preset = AI_PROVIDER_PRESETS[kind];
  const address = baseUrl.trim() || preset.baseUrl, key = apiKey.trim();
  const moved = !!provider && !preset.fixedUrl && address !== provider.baseUrl;
  const save = useProviderChange(() => {
    const shared = { label: label.trim() || preset.label, privacy, ...(preset.fixedUrl ? {} : { baseUrl: address }), ...(key ? { apiKey: key } : {}) };
    return provider ? aiApi.changeProvider(provider.id, shared) : aiApi.addProvider({ kind, ...shared });
  }, onClose);
  const ready = !!address && (preset.key === "optional" || !!key || !!provider?.hasKey);
  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{provider ? `Edit ${provider.label}` : "Add a provider"}</DialogTitle>
          <DialogDescription>{preset.hint ?? "The assistant uses this on your own account with it."}</DialogDescription>
        </DialogHeader>
        <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); if (ready) save.mutate(undefined); }}>
          {!provider && <FormField label="Provider" htmlFor="ai-kind">
            <Select id="ai-kind" value={kind} onValueChange={(v) => { setKind(v as AiProviderKind); setBaseUrl(""); setApiKey(""); save.reset(); }} options={AI_PROVIDER_KINDS.map((k) => ({ value: k, label: AI_PROVIDER_PRESETS[k].label }))} />
          </FormField>}
          <FormField label="Name" htmlFor="ai-name"><Input id="ai-name" value={label} maxLength={100} placeholder={preset.label} onChange={(e) => setLabel(e.target.value)} /></FormField>
          {!preset.fixedUrl && <FormField label="Address" htmlFor="ai-url" note={moved && provider.hasKey ? "Enter the key again: a key is never sent to a new address." : "As reached from the computer Bench runs on."}>
            <Input id="ai-url" value={baseUrl} placeholder={preset.baseUrl || "http://server:8000/v1"} onChange={(e) => setBaseUrl(e.target.value)} />
          </FormField>}
          <FormField label={preset.key === "required" ? "API key" : "API key (if the server asks for one)"} htmlFor="ai-key" note="Kept encrypted on your Bench server, and sent only to this provider.">
            <PasswordInput id="ai-key" value={apiKey} autoComplete="off" placeholder={provider?.hasKey ? "Saved. Enter a new one to replace it" : undefined} onChange={(e) => setApiKey(e.target.value)} />
          </FormField>
          {kind === "openrouter" && <FormField label="Who may process your questions" htmlFor="ai-privacy" help="OpenRouter passes each question to a company that runs the model. With a stricter choice, some models cannot be used.">
            <Select id="ai-privacy" value={privacy} onValueChange={(v) => setPrivacy(v as AiPrivacyLevel)} options={PRIVACY} />
          </FormField>}
          {save.error && <p role="alert" className="text-xs text-destructive">{save.error.message}</p>}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>Cancel</Button>
            <Button type="submit" disabled={!ready || save.isPending}>{save.isPending && <Loader2 className="animate-spin" />}{provider ? "Save" : "Add provider"}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** What the switch cannot say: whether the provider answers. */
function ProviderStatus({ provider }: { provider: AiProvider }) {
  const models = useAiModels(provider.id, provider.enabled);
  const keyMissing = !provider.hasKey && AI_PROVIDER_PRESETS[provider.kind].key === "required";
  if (!provider.enabled) return <span className="text-muted-foreground">Off{provider.hasKey ? ", key kept" : ""}</span>;
  if (keyMissing) return <span className="text-destructive">Needs its API key</span>;
  if (models.isFetching) return <span className="flex items-center gap-1.5 text-muted-foreground"><Loader2 className="h-3 w-3 animate-spin" aria-hidden />Connecting…</span>;
  if (models.error) return <span className="block truncate text-destructive" title={models.error.message}>{models.error.message}</span>;
  const n = models.data?.models.length ?? 0;
  return <span>{n ? `${n} model${n === 1 ? "" : "s"} available` : "Reached, no model list"}</span>;
}

function ProviderRow({ provider, onEdit, onRemove }: { provider: AiProvider; onEdit: () => void; onRemove: () => void }) {
  const change = useProviderChange((patch: AiProviderPatch) => aiApi.changeProvider(provider.id, patch));
  return (
    <li className="space-y-1 rounded-lg border border-border px-3 py-2.5">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
        <Switch checked={provider.enabled} disabled={change.isPending} onCheckedChange={(enabled) => change.mutate({ enabled })} aria-label={`Use ${provider.label}`} title={provider.enabled ? "Switch off. The key is kept." : "Switch on"} />
        <div className="min-w-0 flex-1"><p className={cn("truncate text-[13px] font-medium", !provider.enabled && "text-muted-foreground")} title={provider.label}>{provider.label}</p><p className="truncate text-muted-foreground" title={provider.baseUrl}>{provider.baseUrl}</p></div>
        <span className="max-w-72 min-w-0"><ProviderStatus provider={provider} /></span>
        <span className="flex shrink-0 gap-1">
          <Button variant="ghost" size="sm" aria-label={`Edit ${provider.label}`} onClick={onEdit}><Pencil />Edit</Button>
          <Button variant="ghost" size="sm" aria-label={`Remove ${provider.label}`} onClick={onRemove}><Trash2 />Remove</Button>
        </span>
      </div>
      {errorLine(change.error)}
    </li>
  );
}

/** Tries a model with one small question. */
function ModelCheck({ test, onCheck, label }: { test: { isPending: boolean; error: Error | null; data?: Awaited<ReturnType<typeof aiApi.test>> }; onCheck: () => void; label: string }) {
  return (
    <span className="flex min-w-0 items-center gap-2 text-xs" role="status">
      <Button variant="outline" size="sm" disabled={test.isPending} aria-label={`Check ${label}`} title="Asks one small question, without budget data" onClick={onCheck}>{test.isPending && <Loader2 className="animate-spin" />}Check</Button>
      {!test.isPending && (test.data?.ok ? <span className="flex items-center gap-1"><CheckCircle2 className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400" aria-hidden />Works</span> : test.data || test.error ? <span className="text-destructive">{test.data && !test.data.ok ? test.data.message : test.error?.message}</span> : null)}
    </span>
  );
}

const useModelTest = () => useMutation({ mutationFn: (key: string) => { const { providerId, model } = readModelKey(key)!; return aiApi.test(providerId, model); } });

function Favourite({ provider, model, onRemove, disabled }: { provider: AiProvider; model: string; onRemove: () => void; disabled: boolean }) {
  const test = useModelTest();
  const name = useAiModels(provider.id, provider.enabled).data?.models.find((m) => m.id === model)?.name ?? model;
  return (
    <li className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-1.5 text-xs">
      <span className="min-w-0 flex-1 truncate" title={model}>{name}</span>
      <span className="shrink-0 text-muted-foreground">{provider.label}{provider.enabled ? "" : " (off)"}</span>
      {provider.enabled && <ModelCheck test={test} label={name} onCheck={() => test.mutate(modelKey(provider.id, model))} />}
      <Button variant="ghost" size="icon-sm" className="text-muted-foreground" disabled={disabled} aria-label={`Remove ${name} from favourites`} title="Remove from favourites" onClick={onRemove}><X /></Button>
    </li>
  );
}

function Models({ providers }: { providers: AiProvider[] }) {
  const choose = useAssistantStore((s) => s.choose);
  const test = useModelTest();
  const standard = providers.find((p) => p.isDefault && p.model);
  const value = standard ? modelKey(standard.id, standard.model) : "";
  const setDefault = useProviderChange((key: string) => { const { providerId, model } = readModelKey(key)!; return aiApi.changeProvider(providerId, { model, isDefault: true }); });
  const setFavourites = useProviderChange(({ id, favourites }: { id: string; favourites: string[] }) => aiApi.changeProvider(id, { favourites }));
  const favourites = providers.flatMap((p) => p.favourites.map((model) => ({ p, model })));
  return (
    <SettingsGroup title="Choosing a model" about="Any model of a provider that is switched on.">
      <div>
        <SettingsRow label="Default model" about={<><p>Used until you pick another one under your question. Choose a model that is good at using tools; Check tells you whether it can.</p>{standard && !standard.enabled && <p className="text-foreground">{standard.label} is switched off, so there is no default at the moment. Switch it on, or choose another model.</p>}{errorLine(setDefault.error)}</>}>
          {standard?.enabled && <span className="text-xs text-muted-foreground">{standard.label}</span>}
          <div className="flex w-72 max-w-full">
            <ModelSelect ariaLabel="Default model" providers={providers} value={standard?.enabled ? value : ""} placeholder={standard && !standard.enabled ? `${standard.model} (${standard.label} is off)` : undefined} disabled={setDefault.isPending} onChange={(key) => setDefault.mutate(key, { onSuccess: () => { choose("", ""); test.mutate(key); } })} />
          </div>
          {standard?.enabled && <ModelCheck test={test} label="the default model" onCheck={() => test.mutate(value)} />}
        </SettingsRow>
        <SettingsRow label="Favourites" about={<><p>Listed first wherever you pick a model.</p>{errorLine(setFavourites.error)}</>}>
          <div className="flex w-72 max-w-full"><ModelSelect ariaLabel="Add a favourite" placeholder="Add a favourite" providers={providers} value="" disabled={setFavourites.isPending} without={["favourites", ...favourites.map((f) => modelKey(f.p.id, f.model))]}
            onChange={(key) => { const { providerId, model } = readModelKey(key)!; const p = providers.find((x) => x.id === providerId)!; setFavourites.mutate({ id: p.id, favourites: [...p.favourites, model] }); }} /></div>
        </SettingsRow>
        {favourites.length > 0 && <ul className="divide-y divide-border border-b border-border">
          {favourites.map(({ p, model }) => <Favourite key={modelKey(p.id, model)} provider={p} model={model} disabled={setFavourites.isPending} onRemove={() => setFavourites.mutate({ id: p.id, favourites: p.favourites.filter((m) => m !== model) })} />)}
        </ul>}
        <ModelTest providers={providers} standard={standard?.enabled ? value : ""} />
      </div>
    </SettingsGroup>
  );
}

/** Facts and questions, one a line. Nothing gets here without the user: typed here, or applied from a change. */
function Lines({ label, items, max, placeholder, pending, onChange }: { label: string; items: string[]; max: number; placeholder: string; pending: boolean; onChange: (action: "add" | "remove", text: string, done?: () => void) => void }) {
  const [draft, setDraft] = useState("");
  const add = () => { const text = draft.trim(); if (text) onChange("add", text, () => setDraft((now) => (now.trim() === text ? "" : now))); };
  return (
    <div className="max-w-3xl space-y-2">
      {items.length > 0 && <ul className="divide-y divide-border rounded-lg border border-border">{items.map((text) => <li key={text} className="flex min-h-9 items-center gap-2 py-1 pr-1 pl-3 text-[13px]"><span className="min-w-0 flex-1 break-words">{text}</span><Button variant="ghost" size="icon" className="h-7 w-7 shrink-0 text-muted-foreground" aria-label={`Remove: ${text}`} title="Remove" disabled={pending} onClick={() => onChange("remove", text)}><Trash2 /></Button></li>)}</ul>}
      {items.length < max && <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); add(); }}><Input aria-label={label} className="min-w-0 flex-1" value={draft} placeholder={placeholder} maxLength={label === "Add a fact" ? 200 : 300} onChange={(e) => setDraft(e.target.value)} /><Button type="submit" variant="outline" disabled={!draft.trim() || pending}>Add</Button></form>}
    </div>
  );
}

function Memory({ connection }: { connection: ConnectionInstance }) {
  const { data, error } = useAiMemory(connection.budgetSyncId), save = useSaveAiMemory(connection.budgetSyncId);
  return (
    <>
      <SettingsGroup title="What the assistant knows" about="Facts about this budget that go with every question, such as &quot;The school fee is paid three times a year&quot;. Connected apps get them too.">
        {data && <Lines label="Add a fact" items={data.facts} max={MAX_FACTS} placeholder="One short sentence" pending={save.isPending} onChange={(action, text, done) => save.mutate({ do: action, list: "facts", text }, { onSuccess: done })} />}
        <p className="text-xs text-muted-foreground">You can also say &quot;remember that…&quot; in a conversation. It is kept once you press Apply.</p>
        {errorLine(error ?? save.error)}
      </SettingsGroup>
      <SettingsGroup title="Saved questions" about="Shown first when you start a conversation. You can also press Save under a question you asked.">
        {data && <Lines label="Add a question" items={data.questions} max={MAX_QUESTIONS} placeholder="Such as: What did I spend on groceries last month?" pending={save.isPending} onChange={(action, text, done) => save.mutate({ do: action, list: "questions", text }, { onSuccess: done })} />}
      </SettingsGroup>
    </>
  );
}

const SECTIONS = [["models", "Models", Cpu], ["answers", "Answers", MessageSquareText], ["changes", "Changes", ListChecks], ["apps", "Connected apps", Plug], ["usage", "Usage", ChartColumn], ["privacy", "Privacy & data", Shield]] as const;

/** Which providers and models the assistant uses, what it sends, and what is kept. The address names the open section. */
export function AssistantSettings({ connection, providers }: { connection: ConnectionInstance; providers: AiProvider[] }) {
  const [editing, setEditing] = useState<AiProvider | "new" | null>(null);
  const [confirm, setConfirm] = useState<ConfirmState | null>(null);
  const [lead, setLead] = useState(spendingLead);
  const [prepares, setPrepares] = useState(mayPrepareChanges);
  const wanted = useSearchParams().get("section"), section = SECTIONS.find(([id]) => id === wanted)?.[0] ?? "models";
  const { deleted } = useAssistant(connection, false);
  const saved = useConversations(connection.budgetSyncId).data?.conversations.length ?? 0;
  const removeAll = useDeleteConversations(connection.budgetSyncId, (id) => { if (useAssistantStore.getState().session) deleted(id); });
  const remove = useProviderChange((id: string) => aiApi.removeProvider(id));
  return (
    <div className="flex min-h-0 flex-1 flex-col md:flex-row">
      <nav aria-label="Settings" className="flex shrink-0 gap-0.5 overflow-x-auto border-b border-border p-2 md:w-56 md:flex-col md:border-r md:border-b-0">
        {SECTIONS.map(([id, label, Icon]) => <Link key={id} href={`${SETTINGS_HREF}?section=${id}`} replace scroll={false} aria-current={id === section ? "page" : undefined} className={cn("flex h-8 shrink-0 items-center gap-2 rounded-md px-2.5 text-[13px] whitespace-nowrap focus-visible:outline-2 focus-visible:outline-ring", id === section ? "bg-accent font-medium" : "text-muted-foreground hover:bg-accent/50 hover:text-foreground")}><Icon className="h-4 w-4 shrink-0" aria-hidden />{label}</Link>)}
      </nav>
      <div className="min-h-0 min-w-0 flex-1 overflow-y-auto p-4 md:px-8 md:py-6">
        <div className="max-w-[1100px]">
          {/* This one and Answers stay when another section is opened: a test of a model goes on, and what was typed is not lost. */}
          <div className="space-y-8" hidden={section !== "models"}>
            <SettingsHead title="Models" about="The companies or computers that run the AI, and which model answers." />
            <SettingsGroup title="Providers" about="Used on your own account with each. A provider that is off is sent nothing, and keeps its key and settings." action={<Button size="sm" onClick={() => setEditing("new")}><Plus />Add provider</Button>}>
              {providers.length
                ? <ul className="space-y-2">{providers.map((p) => <ProviderRow key={p.id} provider={p} onEdit={() => setEditing(p)} onRemove={() => setConfirm({ title: `Remove ${p.label}?`, message: `Its API key and favourites are deleted from Bench.${p.isDefault && providers.length > 1 ? " It holds the default model, so check the default afterwards." : ""} Your conversations stay. To stop using it for now, switch it off instead.`, destructiveLabel: "Remove", onConfirm: () => remove.mutate(p.id) })} />)}</ul>
                : <p className="rounded-lg border border-dashed border-border p-4 text-xs text-muted-foreground">No provider yet. Add OpenRouter, Anthropic, OpenAI, or a model on your own computer with Ollama or LM Studio.</p>}
              {errorLine(remove.error)}
            </SettingsGroup>
            {providers.length > 0 && <Models providers={providers} />}
          </div>
          <div className="space-y-8" hidden={section !== "answers"}>
            <div className="space-y-2">
              <SettingsHead title="Answers" about="What the assistant takes into account, and what it puts first." />
              <SettingsRow label="Spending figure that comes first" about={<>
                <p><span className="font-medium text-foreground">Spent</span> is what things cost you, with loan interest, as in Financial Insights. <span className="font-medium text-foreground">Money out</span> adds the loan principal you repaid: everything that left your household. The other one is always given too.</p>
                <p>Card payments are in neither, because the purchases are counted. Money moved to savings or investments is shown apart. Kept in this browser.</p>
              </>}><div role="group" aria-label="Figure that comes first" className="flex"><PillGroup value={lead} onChange={(next) => { setSpendingLead(next); setLead(next); }} options={[{ value: "spent", label: "Spent" }, { value: "money-out", label: "Money out" }]} /></div></SettingsRow>
            </div>
            <Memory connection={connection} />
          </div>
          {section === "changes" && <div className="space-y-2">
            <SettingsHead title="Changes" about="The assistant can prepare changes to your budget. It never applies one itself." />
            <SettingsRow label="Let the assistant prepare changes" about="You see every line before and after, and press Apply yourself. This switch is kept in this browser."><Switch checked={prepares} onCheckedChange={(on) => { setMayPrepareChanges(on); setPrepares(on); }} aria-label="Let the assistant prepare changes" /></SettingsRow>
            <SettingsRow label="Prepared changes" about="Everything that was prepared, applied and undone for this budget."><Link href={CHANGES_HREF} className={cn(buttonVariants({ variant: "outline", size: "sm" }))}>Open Changes<ArrowRight aria-hidden /></Link></SettingsRow>
          </div>}
          {section === "apps" && <ConnectedApps connection={connection} />}
          {section === "usage" && <UsageSettings />}
          {section === "privacy" && <div className="space-y-8">
            <SettingsHead title="Privacy & data" about="What leaves your Bench server, and what is kept on it." />
            <SettingsGroup title="What is sent when you ask"><div className="max-w-[76ch] space-y-2 text-[13px]"><WhatIsSent /></div></SettingsGroup>
            <section aria-label="Danger zone" className="rounded-lg border border-destructive/40 px-4 pt-3">
              <h3 className="text-sm font-semibold text-destructive">Danger zone</h3>
              <div className="[&>div]:border-b-0"><SettingsRow label="Delete all conversations" about={<><p>{saved ? `${saved} ${saved === 1 ? "conversation is" : "conversations are"} saved for this budget on your Bench server. Deleting them cannot be undone. Prepared changes stay.` : "No conversations are saved for this budget."}</p>{errorLine(removeAll.error)}</>}>
                <Button variant="destructive" size="sm" disabled={!saved || removeAll.isPending} onClick={() => setConfirm({ title: "Delete all conversations?", message: `All ${saved} saved conversations of this budget are deleted from your Bench server.`, destructiveLabel: "Delete all", onConfirm: () => removeAll.mutate(null) })}><Trash2 />Delete all</Button>
              </SettingsRow></div>
            </section>
          </div>}
        </div>
      </div>
      {editing && <ProviderDialog provider={editing === "new" ? undefined : editing} onClose={() => setEditing(null)} />}
      <ConfirmDialog open={!!confirm} onOpenChange={(open) => { if (!open) setConfirm(null); }} state={confirm} />
    </div>
  );
}
