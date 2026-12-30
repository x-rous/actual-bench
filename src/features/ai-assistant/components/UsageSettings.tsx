"use client";

import { useState } from "react";
import { Select } from "@/components/ui/select";
import { sumUsage, type UsageSum } from "@/lib/ai/usage";
import { cn } from "@/lib/utils";
import { useAiUsage } from "../api";
import { SettingsGroup, SettingsHead } from "./SettingsParts";

const count = (n: number) => n.toLocaleString("en-US");
const monthName = (month: string) => new Date(`${month}-15T12:00:00`).toLocaleDateString("en-GB", { month: "long", year: "numeric" });
const dollars = (cost: number) => `$${cost.toFixed(cost > 0 && cost < 0.01 ? 4 : 2)}`;
/** What it cost, as far as it was told: a provider that names no price is not one that costs nothing. */
export const costText = ({ cost, costedRequests, requests }: Pick<UsageSum, "cost" | "costedRequests" | "requests">): string => (!costedRequests ? "Not reported" : costedRequests < requests ? `${dollars(cost)} or more` : dollars(cost));
const seconds = (ms: number) => (ms < 60_000 ? `${(ms / 1000).toFixed(1)} s` : `${Math.floor(ms / 60_000)} min ${Math.round((ms % 60_000) / 1000)} s`);

type Line = UsageSum & { key: string; cells: string[] };
/** The same figures for each model or each month. */
function UsageTable({ label, heads, lines }: { label: string; heads: string[]; lines: Line[] }) {
  const figures = ["Questions", "Requests", "Input tokens", "From cache", "Output tokens", "Time", "Cost"];
  return (
    <div className="overflow-x-auto rounded-lg border border-border" tabIndex={0} role="region" aria-label={label}>
      <table className="w-full text-xs whitespace-nowrap">
        <thead className="bg-muted text-muted-foreground"><tr>{heads.map((h) => <th key={h} scope="col" className="px-3 py-1.5 text-left font-medium">{h}</th>)}{figures.map((h) => <th key={h} scope="col" className="px-3 py-1.5 text-right font-medium">{h}</th>)}</tr></thead>
        <tbody>{lines.map((l) => (
          <tr key={l.key} className="border-t border-border/50">
            {l.cells.map((c, i) => <td key={i} className={cn("max-w-72 truncate px-3 py-1.5", i === 0 && "font-medium")} title={c}>{c}</td>)}
            {[count(l.questions), count(l.requests), count(l.inputTokens), count(l.cachedTokens), count(l.outputTokens), seconds(l.tookMs), costText(l)].map((v, i) => <td key={i} className="px-3 py-1.5 text-right tabular-nums">{v}</td>)}
          </tr>
        ))}</tbody>
      </table>
    </div>
  );
}

/** What the assistant used: tokens, time and cost, by month and model. */
export function UsageSettings() {
  const { data, error, isPending } = useAiUsage(), [chosen, setChosen] = useState("");
  const usage = data?.usage ?? [], months = [...new Set(usage.map((u) => u.month))], month = months.includes(chosen) ? chosen : months[0];
  const own = usage.filter((u) => u.month === month), sum = sumUsage(own);
  const tiles: [string, string][] = [["Cost", costText(sum)], ["Questions", count(sum.questions)], ["Tokens", count(sum.inputTokens + sum.outputTokens)], ["Time for a request, on average", sum.requests ? seconds(sum.tookMs / sum.requests) : "-"]];
  return (
    <div className="space-y-8">
      <SettingsHead title="Usage" about="What the assistant used, for all budgets on this Bench server. Connected apps are not in it: they run on their own account." />
      {error ? <p role="alert" className="text-xs text-destructive">{error.message}</p> : isPending ? null : !month ? <p className="rounded-lg border border-dashed border-border p-4 text-xs text-muted-foreground">Nothing yet. This fills up as you ask questions.</p> : <>
        <SettingsGroup title={monthName(month)} about="By model, the one used the most first." action={months.length > 1 ? <div className="w-44"><Select aria-label="Month" value={month} onValueChange={(v) => setChosen(v ?? "")} options={months.map((m) => ({ value: m, label: monthName(m) }))} /></div> : undefined}>
          <dl className="grid grid-cols-2 gap-px overflow-hidden rounded-lg border border-border bg-border lg:grid-cols-4">
            {tiles.map(([label, value]) => <div key={label} className="bg-background px-3 py-2 text-xs"><dt className="text-muted-foreground">{label}</dt><dd className="text-[15px] font-semibold tabular-nums">{value}</dd></div>)}
          </dl>
          <UsageTable label={`Usage by model, ${monthName(month)}`} heads={["Model", "Provider"]} lines={own.map((u) => ({ ...u, key: `${u.providerId} ${u.model}`, cells: [u.model, u.provider] }))} />
        </SettingsGroup>
        {months.length > 1 && <SettingsGroup title="By month" about="All models together."><UsageTable label="Usage by month" heads={["Month"]} lines={months.map((m) => ({ ...sumUsage(usage.filter((u) => u.month === m)), key: m, cells: [monthName(m)] }))} /></SettingsGroup>}
        <ul className="max-w-[76ch] list-disc space-y-1 pl-4 text-xs text-muted-foreground">
          <li>Cost is what the provider reports, in US dollars. OpenRouter does; for Anthropic and OpenAI, look at your account there. A model on your own computer has none.</li>
          <li>One question can take several requests: one for each round of lookups. Checking a model is a request without a question.</li>
          <li>An answer you stopped, or that failed, may be missing: its provider does not say what it used.</li>
          <li>Only these counts are kept, not what was asked. Deleting conversations does not change them.</li>
        </ul>
      </>}
    </div>
  );
}
