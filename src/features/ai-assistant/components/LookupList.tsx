"use client";

import { useState } from "react";
import { MessageSquarePlus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { SearchInput } from "@/components/ui/search-input";
import { catalogueFor, type CatalogueEntry } from "../lib/toolCatalogue";

/** What the assistant can look up and change, by subject, with a search. In the guide an example can be asked; in the editor of a skill a name can be put in. */
export function LookupList({ changes = true, onAsk, onPick }: { changes?: boolean; onAsk?: (example: string) => void; onPick?: (entry: CatalogueEntry) => void }) {
  const [search, setSearch] = useState("");
  const groups = catalogueFor(search, changes);
  return (
    <div className="space-y-5">
      <SearchInput size="default" className="w-full max-w-md" aria-label="Search lookups" placeholder="Search, such as loan or subscriptions" value={search} onValueChange={setSearch} />
      {groups.map((group) => (
        <section key={group.label} aria-label={group.label}>
          <h3 className="pb-1 text-[13px] font-semibold">{group.label}</h3>
          <ul className="divide-y divide-border/60 rounded-xl border border-border bg-card shadow-sm">
            {group.entries.map((e) => (
              <li key={e.id} className="grid gap-x-6 gap-y-1 px-4 py-2.5 text-xs md:grid-cols-[minmax(0,1fr)_minmax(0,19rem)] md:items-center">
                <div className="min-w-0">
                  <p className="flex flex-wrap items-baseline gap-x-2"><span className="text-[13px] font-medium">{e.title}</span><code className="font-mono text-[11px] text-muted-foreground">{e.named.replaceAll("`", "")}</code></p>
                  <p className="pt-0.5 leading-relaxed text-muted-foreground">{e.about}</p>
                </div>
                {onPick ? <div className="flex items-center justify-between gap-3"><span className="min-w-0 text-muted-foreground">{e.example}</span><Button type="button" variant="outline" size="sm" aria-label={`Add ${e.title}`} onClick={() => onPick(e)}>Add</Button></div>
                  : <button type="button" title="Put this in the question box" onClick={() => onAsk?.(e.example)} className="flex min-w-0 items-start gap-2 rounded-md px-2 py-1.5 text-left text-primary hover:bg-accent focus-visible:outline-2 focus-visible:outline-ring"><MessageSquarePlus className="mt-px size-3.5 shrink-0" aria-hidden />{e.example}</button>}
              </li>
            ))}
          </ul>
        </section>
      ))}
      {!groups.length && <p role="status" className="text-xs text-muted-foreground">Nothing matches. Clear the search to see all.</p>}
    </div>
  );
}
