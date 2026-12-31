"use client";
import { useState, type KeyboardEvent } from "react";
import { Checkbox } from "@/components/ui/checkbox";
import type { ComboboxOption } from "@/components/ui/combobox";
import { SearchInput } from "@/components/ui/search-input";
import { cn } from "@/lib/utils";

const SHOWN_LIMIT = 200;
/** `color`: a dot in front of the name. */
export type FacetOption = ComboboxOption & { color?: string };
/**
 * A searchable checklist for a filter popover: options (with the account, category-group and section headings the app's
 * option builders produce), a search box, and at most 200 rows at a time so a payee list of thousands stays quick. What
 * was ticked when the list opened is repeated on top, and a group heading ticks all of its group.
 */
export function FacetList({ options, selected, onChange, ariaLabel, placeholder = "Search…" }: {
  options: FacetOption[]; selected: string[]; onChange: (ids: string[]) => void; ariaLabel: string; placeholder?: string;
}) {
  const [query, setQuery] = useState(""), [first] = useState(() => new Set(selected));
  const needle = query.trim().toLocaleLowerCase();
  const named = (o: FacetOption) => !needle || o.name.toLocaleLowerCase().includes(needle);
  // Headings stay only above a visible choice: a section heading carries its group headings until a choice follows.
  const ordered: FacetOption[] = [], found: string[] = []; let pending: FacetOption[] = []; let shown = 0;
  // The name of a group finds all of it. What Enter takes: the first with such a name itself, or else the first such group.
  let inGroup = false, best: string | null = null, bestGroup: FacetOption | null = null; let more = false;
  for (const o of options) {
    if (o.isGroupHeader) { pending = o.section ? [o] : [...pending.filter((h) => h.section), o]; inGroup = !!needle && !o.section && named(o); continue; }
    if (o.disabled || !(inGroup || named(o))) continue;
    if (needle) { found.push(o.id); if (named(o)) best ??= o.id; else bestGroup ??= pending.at(-1) ?? null; }
    if (shown >= SHOWN_LIMIT) { more = true; continue; }
    ordered.push(...pending); pending = []; shown++; ordered.push(o);
  }
  /** A group can be under both sections, with other members in each. */
  const placeOf = (o: ComboboxOption) => (o.isGroupHeader ? `${options.indexOf(o)}:${o.id}` : o.id);
  const chosen = new Set(selected);
  const toggle = (id: string) => onChange(chosen.has(id) ? selected.filter((s) => s !== id) : [...selected, id]);
  /** Everything under a group heading, also what a search leaves out of sight. */
  const membersOf = (heading: ComboboxOption) => { const from = options.indexOf(heading) + 1, end = options.findIndex((o, i) => i >= from && o.isGroupHeader); return options.slice(from, end < 0 ? undefined : end).filter((o) => !o.disabled).map((o) => o.id); };
  const toggleAll = (ids: string[], on: boolean) => { const set = new Set(ids); onChange(on ? [...selected, ...ids.filter((id) => !chosen.has(id))] : selected.filter((id) => !set.has(id))); };
  // A group that is ticked as a whole is one line on top.
  const whole = needle ? [] : options.filter((o) => o.isGroupHeader && !o.section && membersOf(o).length > 1 && membersOf(o).every((id) => first.has(id))), inWhole = new Set(whole.flatMap(membersOf));
  const grouped = new Set(options.filter((o) => o.isGroupHeader && !o.section).flatMap(membersOf));
  const onTop = needle ? [] : [...whole, ...options.filter((o) => !o.isGroupHeader && first.has(o.id) && !inWhole.has(o.id))];
  const allFound = found.length > 0 && found.every((id) => chosen.has(id));
  /** Enter takes the first one found, and the next word can be typed at once. */
  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => { if (event.key !== "Enter" || event.nativeEvent.isComposing || !found.length) return; event.preventDefault(); if (best) toggle(best); else if (bestGroup) { const ids = membersOf(bestGroup); toggleAll(ids, !ids.every((id) => chosen.has(id))); } event.currentTarget.select(); };
  const row = (o: FacetOption, key: string, under = false) => <li key={key} className={cn("group/row flex items-center rounded hover:bg-muted", o.id === best && "bg-muted/60", under && "ml-4")}><label className={cn("flex min-w-0 flex-1 cursor-pointer items-center gap-2 px-2 py-1 text-xs", o.hidden && "text-muted-foreground")}><Checkbox checked={chosen.has(o.id)} onCheckedChange={() => toggle(o.id)} aria-label={o.name} />{o.color && <span className="size-2.5 shrink-0 rounded-full" style={{ backgroundColor: o.color }} aria-hidden />}<span className="min-w-0 flex-1 truncate" title={o.name}>{o.name}</span>{o.trailing && <span className="text-xs text-muted-foreground">{o.trailing}</span>}</label><button type="button" aria-label={`Only ${o.name}`} title="Choose only this one" onClick={() => onChange([o.id])} className="mr-1 shrink-0 rounded px-1.5 text-[11px] text-muted-foreground opacity-0 group-hover/row:opacity-100 hover:bg-background hover:text-foreground focus-visible:opacity-100">Only</button></li>;
  const heading = (o: ComboboxOption, key = placeOf(o)) => {
    if (o.section) return <li key={key} role="presentation" className="px-2 pt-2 pb-1 text-[11px] font-semibold tracking-wide text-muted-foreground uppercase">{o.name}</li>;
    const ids = membersOf(o), on = ids.filter((id) => chosen.has(id)).length;
    return <li key={key} className="pt-1"><label className={cn("flex cursor-pointer items-center gap-2 rounded px-2 py-1 text-xs font-medium hover:bg-muted", !best && o === bestGroup && "bg-muted/60")}><Checkbox checked={on > 0 && on === ids.length} indeterminate={on > 0 && on < ids.length} onCheckedChange={() => toggleAll(ids, on < ids.length)} aria-label={`All of ${o.name}`} /><span className="min-w-0 flex-1 truncate">{o.name}</span><span className="font-normal text-muted-foreground tabular-nums">{on > 0 ? `${on} of ${ids.length}` : ids.length}</span></label></li>;
  };
  return <div className="grid gap-2">
    <SearchInput size="sm" className="w-full" aria-label={`Search ${ariaLabel}`} placeholder={placeholder} value={query} onValueChange={setQuery} onKeyDown={onKeyDown} />
    {found.length > 1 && <button type="button" onClick={() => toggleAll(found, !allFound)} className="rounded px-2 py-1 text-left text-xs font-medium hover:bg-muted">{allFound ? `Clear the ${found.length.toLocaleString("en-US")} found` : `Select all ${found.length.toLocaleString("en-US")} found`}</button>}
    <ul aria-label={ariaLabel} className="max-h-[max(8rem,min(22.5rem,calc(var(--available-height,100vh)-9rem)))] overflow-y-auto">
      {onTop.length > 0 && <li role="presentation" className="px-2 pb-1 text-[11px] font-semibold tracking-wide text-muted-foreground uppercase">Selected</li>}
      {onTop.map((o) => (o.isGroupHeader ? heading(o, `top:${placeOf(o)}`) : row(o, `top:${o.id}`)))}
      {onTop.length > 0 && <li role="presentation" className="my-1 border-t border-border" />}
      {ordered.map((o) => (o.isGroupHeader ? heading(o) : row(o, o.id, grouped.has(o.id))))}
      {ordered.length === 0 && <li className="px-2 py-3 text-center text-xs text-muted-foreground">Nothing matches.</li>}
    </ul>
    {more && <p className="px-2 text-[11px] text-muted-foreground">Showing the first {SHOWN_LIMIT}. Type to narrow the list.</p>}
  </div>;
}
