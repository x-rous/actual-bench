"use client";

import { useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import { SearchableCombobox } from "@/components/ui/combobox";
import type { AiProvider } from "@/lib/ai/providers";
import { useAllAiModels } from "../api";
import { modelKey, modelOptions } from "../lib/choice";

/**
 * The one picker for a model: favourites first, then every provider that is switched on. Where a provider gives no list, such as some local
 * servers, the name typed in the search box can be used as it is.
 */
export function ModelSelect({ providers, value, onChange, ariaLabel, placeholder = "Choose a model", without, disabled, quiet }: {
  providers: AiProvider[]; /** See `modelKey`. */ value: string; onChange: (key: string) => void; ariaLabel: string; placeholder?: string; /** Keys to leave out. */ without?: string[]; disabled?: boolean; /** Without a border of its own, inside the question box. */ quiet?: boolean;
}) {
  const on = useMemo(() => providers.filter((p) => p.enabled), [providers]);
  const queries = useAllAiModels(on.map((p) => p.id));
  const lists = queries.map((q) => q.data?.models);
  const options = modelOptions(on, lists, value).filter((o) => !without?.includes(o.id));
  // A name typed by hand is picked outside the list, so the list is drawn anew to close it.
  const [typed, setTyped] = useState(0);
  const unlisted = on.filter((_, i) => queries[i].isError || (queries[i].isSuccess && !lists[i]?.length));
  return (
    <SearchableCombobox key={typed} ariaLabel={ariaLabel} triggerClassName={quiet ? "h-7 border-transparent bg-transparent text-muted-foreground hover:bg-accent hover:text-foreground" : undefined} popupClassName={quiet ? "w-80 max-w-[90vw]" : undefined} options={options} value={value} allowNone={false} placeholder={on.length && queries.some((q) => q.isLoading) && !options.length ? "Loading models…" : placeholder} disabled={disabled || !on.length} onChange={(key) => { if (key) onChange(key); }}
      footer={unlisted.length ? (search) => (
        <div className="space-y-1 p-2 text-xs text-muted-foreground">
          {unlisted.map((p) => search.trim()
            ? <Button key={p.id} variant="ghost" size="xs" className="w-full justify-start" onClick={() => { setTyped(typed + 1); onChange(modelKey(p.id, search.trim())); }}><span className="truncate">Use “{search.trim()}” from {p.label}</span></Button>
            : <p key={p.id}>{p.label} gave no list. Type the name of a model above.</p>)}
        </div>
      ) : undefined} />
  );
}
