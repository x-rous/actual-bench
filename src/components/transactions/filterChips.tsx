"use client";
import { useRef, useState, type ReactNode } from "react";
import { ChevronLeft, ChevronRight, Lock, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import type { ComboboxOption } from "@/components/ui/combobox";
import { DateInput } from "@/components/ui/date-input";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { formatAmount, minorToMajorText, parseMajorToMinor } from "@/features/assets-debt/lib/money";
import { cn } from "@/lib/utils";
import { useBudgetDateFormat } from "@/hooks/useBudgetDateFormat";
import { chosenMonths, DATE_PRESETS, filterOf, monthOf, MONTHS, periodLabel, stepped } from "./datePeriods";
import { FacetList, type FacetOption } from "./FacetList";
import { resolveDateRange, type IdFilter, type PickerFilterState } from "./transactionPickerQuery";

/** A small segmented control (one choice of a few), the same look as the app's other toggles. */
export function Segmented<T extends string>({ value, onChange, options, label }: { value: T; onChange: (v: T) => void; options: { value: T; label: string }[]; label: string }) {
  return <div role="group" aria-label={label} className="inline-flex gap-0.5 rounded-lg bg-muted/60 p-0.5">
    {options.map((o) => <button key={o.value} type="button" aria-pressed={value === o.value} onClick={() => onChange(o.value)} className={cn("h-6 rounded-md px-2 text-xs transition-colors", value === o.value ? "bg-background font-medium shadow-sm" : "text-muted-foreground hover:text-foreground")}>{o.label}</button>)}
  </div>;
}

/** How a filter looks that narrows the list, whatever kind of control it is. */
export const CHOSEN = "border-foreground/30 bg-accent/40";
/** One filter: a button showing its name and current value that opens a popover, with × to clear it when set. */
export function Chip({ name, summary, title, onClear, width = "w-80", typing = false, step, children }: {
  name: string; summary: string | null; /** All that is chosen, when the button has no room for it. */ title?: string; onClear: () => void; width?: string; /** Opens with the keyboard in its first text field. */ typing?: boolean;
  /** Arrows that move on without opening it. */ step?: { back: () => void; next: () => void }; /** Given what closes it, for a choice after which nothing is left to do. */ children: ReactNode | ((close: () => void) => ReactNode);
}) {
  const [open, setOpen] = useState(false), box = useRef<HTMLDivElement>(null);
  const arrow = (label: string, Icon: typeof ChevronLeft, go: () => void) => <button type="button" aria-label={label} title={label} onClick={go} className="inline-flex size-5 shrink-0 items-center justify-center rounded text-muted-foreground hover:bg-muted hover:text-foreground"><Icon className="size-3.5" aria-hidden /></button>;
  return <span className={cn("inline-flex h-7 items-center rounded-md border text-xs", summary ? CHOSEN : "bg-background")}>
    {step && <span className="pl-0.5">{arrow("The period before", ChevronLeft, step.back)}</span>}
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger render={<button type="button" title={title} aria-label={summary ? `${name} filter: ${summary}` : `${name} filter`} className={cn("inline-flex h-full max-w-64 items-center gap-1 rounded-md hover:bg-muted", step ? "px-1" : "px-2")} />}>
        <span className={summary ? "text-muted-foreground" : undefined}>{name}</span>{summary && <span className="truncate font-medium">{summary}</span>}
      </PopoverTrigger>
      <PopoverContent align="start" className={cn(width, "max-w-[calc(100vw-1rem)] p-3 text-xs")} initialFocus={typing ? () => box.current?.querySelector<HTMLElement>("input[type=text], input:not([type])") ?? true : undefined}>
        <div ref={box}>{typeof children === "function" ? children(() => setOpen(false)) : children}</div>{summary && <div className="mt-2 flex justify-end border-t border-border pt-2"><Button size="xs" variant="ghost" className="font-normal" onClick={onClear}><X className="size-3" aria-hidden />Clear</Button></div>}</PopoverContent>
    </Popover>
    {step && arrow("The period after", ChevronRight, step.next)}
    {summary && <button type="button" aria-label={`Clear ${name} filter`} onClick={onClear} className="mr-1 inline-flex size-5 items-center justify-center rounded hover:bg-muted"><X className="size-3" aria-hidden /></button>}
  </span>;
}
/** A rule the calling screen sets: shown so the user knows why rows are missing, and never removable. */
export function LockedChip({ label, reason }: { label: string; reason: string }) {
  return <span title={`Set by this screen: ${reason}`} aria-label={`${label}. Set by this screen: ${reason}`} className="inline-flex h-7 items-center gap-1 rounded-md border border-dashed px-2 text-xs text-muted-foreground"><Lock className="size-3" aria-hidden />{label}</span>;
}

type DateFilter = PickerFilterState["date"];
/** `today`: the day the list counts from, so that a month chosen here is the month that is asked for. */
export function DateChip({ value, onChange, today }: { value: DateFilter; onChange: (v: DateFilter) => void; today: string }) {
  const summary = periodLabel(value, today, useBudgetDateFormat()), back = stepped(value, -1, today), next = stepped(value, 1, today);
  return <Chip name="Date" summary={summary} onClear={() => onChange({ preset: "all" })} width="w-[21rem]" step={back && next ? { back: () => onChange(back), next: () => onChange(next) } : undefined}>
    {(close) => <DatePanel value={value} onChange={onChange} today={today} onNamed={close} />}
  </Chip>;
}
const PLAIN = "rounded px-2 py-1 text-xs hover:bg-muted", PRESSED = "bg-muted font-medium";
/** Periods with a name, the months of a year, and any two days: each is one click or one date away. */
function DatePanel({ value, onChange, today, onNamed }: { value: DateFilter; onChange: (v: DateFilter) => void; today: string; onNamed: () => void }) {
  const range = resolveDateRange(value, today), chosen = chosenMonths(value, today), [year, setYear] = useState(() => Number((range.to ?? today).slice(0, 4))), [clicked, setFirst] = useState<number | null>(null);
  // Only while the filter still is that month: it can be cleared or moved on from outside.
  const first = clicked !== null && chosen?.first === clicked && chosen.count === 1 ? clicked : null;
  const isOn = (month: number) => !!chosen && month >= chosen.first && month < chosen.first + chosen.count;
  // The first click is a month, and one on another month goes on to there.
  const pick = (month: number) => {
    if (first === null || first === month) { onChange(filterOf(month, 1, today)); setFirst(month); return; }
    onChange(filterOf(Math.min(first, month), Math.abs(month - first) + 1, today)); setFirst(null);
  };
  const days = (patch: { from?: string; to?: string }) => { const from = "from" in patch ? patch.from : range.from, to = "to" in patch ? patch.to : range.to; setFirst(null); onChange(from || to ? { preset: "custom", ...(from ? { from } : {}), ...(to ? { to } : {}) } : { preset: "all" }); };
  return <div className="grid gap-3">
    <div className="grid grid-cols-[6.5rem_minmax(0,1fr)] gap-2">
      <div role="group" aria-label="Date range" className="grid content-start gap-0.5 border-r border-border pr-2">
        {DATE_PRESETS.map((p) => <button key={p.value} type="button" aria-pressed={value.preset === p.value} onClick={() => { onChange({ preset: p.value }); onNamed(); }} className={cn(PLAIN, "text-left", value.preset === p.value && PRESSED)}>{p.label}</button>)}
      </div>
      <div>
        <div className="flex items-center justify-between">
          <Button size="icon-xs" variant="ghost" aria-label="The year before" disabled={year <= 1} onClick={() => setYear(year - 1)}><ChevronLeft aria-hidden /></Button>
          <button type="button" aria-pressed={chosen?.first === year * 12 && chosen.count === 12} title={`All of ${year}`} onClick={() => { setFirst(null); onChange(filterOf(year * 12, 12, today)); }} className={cn(PLAIN, "font-medium tabular-nums")}>{year}</button>
          <Button size="icon-xs" variant="ghost" aria-label="The year after" disabled={year >= 9999} onClick={() => setYear(year + 1)}><ChevronRight aria-hidden /></Button>
        </div>
        <div role="group" aria-label={`Months of ${year}`} className="mt-1 grid grid-cols-3 gap-0.5">
          {MONTHS.map((name, i) => { const month = year * 12 + i; return <button key={name} type="button" aria-label={`${name} ${year}`} aria-pressed={isOn(month)} onClick={() => pick(month)} className={cn("h-7 rounded text-xs hover:bg-muted", month === monthOf(today) && "ring-1 ring-border ring-inset", isOn(month) && "bg-primary text-primary-foreground hover:bg-primary/90")}>{name}</button>; })}
        </div>
        <p className="mt-1.5 text-[11px] text-muted-foreground">{first === null ? "Click a month, then another for all between." : "Click another month for all between."}</p>
      </div>
    </div>
    <div className="grid grid-cols-2 gap-2"><label className="grid gap-1 text-[11px] text-muted-foreground">From<DateInput size="sm" openOnClick aria-label="From date" value={range.from ?? ""} onValueChange={(from) => days({ from })} /></label><label className="grid gap-1 text-[11px] text-muted-foreground">To<DateInput size="sm" openOnClick aria-label="To date" value={range.to ?? ""} onValueChange={(to) => days({ to })} /></label></div>
  </div>;
}

const AMOUNT_MODES = [{ value: "equals", label: "Equals" }, { value: "between", label: "Between" }, { value: "more", label: "More" }, { value: "less", label: "Less" }] as const;
const money = (minor?: number) => minor === undefined ? "" : formatAmount(minor, 2);
type Direction = PickerFilterState["type"];
const DIRECTIONS: { value: Direction; label: string }[] = [{ value: "all", label: "Any" }, { value: "expenses", label: "Money out" }, { value: "income", label: "Money in" }];
/** The way a typed sign says, if there is one. */
const signOf = ({ a, b }: { a: string; b: string }, /** Only what can be seen counts. */ both: boolean): Direction | null => { const sign = /^\s*([+-])/.exec(a)?.[1] ?? (both ? /^\s*([+-])/.exec(b)?.[1] : undefined); return sign ? (sign === "-" ? "expenses" : "income") : null; };
const unsigned = (text: string) => text.replace(/^\s*[+-]/, "");
/** `direction`: which way the money goes is asked for too, and a sign that is typed decides it. Without it only the size counts. */
export function AmountChip({ value, onChange, direction }: { value: PickerFilterState["amount"]; onChange: (v: PickerFilterState["amount"], direction?: Direction) => void; direction?: Direction }) {
  const [draft, setDraft] = useState({ a: value.a === undefined ? "" : minorToMajorText(value.a, 2), b: value.b === undefined ? "" : minorToMajorText(value.b, 2) });
  // The comparison is kept here, not derived from the applied value: before an amount is typed there is nothing to apply, yet the choice must stay.
  const [mode, setMode] = useState<(typeof AMOUNT_MODES)[number]["value"]>(value.mode === "any" ? "equals" : value.mode);
  // The last value this chip handed to its owner: a different one arriving means the owner changed it (Clear all), so the draft follows.
  const [emitted, setEmitted] = useState(value);
  if (value !== emitted) {
    setEmitted(value);
    if (value.mode === "any") { setDraft({ a: "", b: "" }); setMode("equals"); }
  }
  const apply = (next: { mode?: typeof mode; a?: string; b?: string }) => {
    const d = { ...draft, ...(next.a !== undefined ? { a: next.a } : {}), ...(next.b !== undefined ? { b: next.b } : {}) }; setDraft(d);
    const m = next.mode ?? mode; setMode(m);
    const parse = (t: string) => { const p = parseMajorToMinor(t.trim().replace(/^[+-]/, "").replace(/,/g, ""), 2); return p.ok && p.value !== null && t.trim() ? p.value : undefined; };
    const a = parse(d.a); const b = parse(d.b);
    const result: PickerFilterState["amount"] = a === undefined || (m === "between" && b === undefined) ? { mode: "any" } : { mode: m, a, ...(m === "between" ? { b } : {}) };
    // A sign that was typed and is taken away again takes its direction along.
    const said = signOf(d, m === "between"), before = signOf(draft, mode === "between");
    setEmitted(result); if (direction === undefined) onChange(result); else onChange(result, said ?? (before ? "all" : direction));
  };
  const turn = (to: Direction) => { setDraft({ a: unsigned(draft.a), b: unsigned(draft.b) }); onChange(value, to); };
  const size = value.mode === "any" ? null : value.mode === "between" ? `${money(value.a)} - ${money(value.b)}` : `${value.mode === "equals" ? "=" : value.mode === "more" ? ">" : "<"} ${money(value.a)}`;
  const way = direction && direction !== "all" ? DIRECTIONS.find((d) => d.value === direction)!.label : null;
  return <Chip name="Amount" typing summary={[way, size].filter(Boolean).join(" ") || null} onClear={() => { setDraft({ a: "", b: "" }); setMode("equals"); if (direction === undefined) onChange({ mode: "any" }); else onChange({ mode: "any" }, "all"); }} width="w-80">
    <div className="grid justify-items-start gap-2">
      {direction !== undefined && <Segmented label="Direction" value={direction} options={DIRECTIONS} onChange={turn} />}
      <Segmented label="Amount comparison" value={mode} options={[...AMOUNT_MODES]} onChange={(m) => apply({ mode: m })} />
      <div className="flex w-full items-center gap-2"><Input className="h-7 text-xs" aria-label={mode === "between" ? "Amount from" : "Amount"} inputMode="decimal" placeholder="0.00" value={draft.a} onChange={(e) => apply({ a: e.target.value })} />
        {mode === "between" && <><span className="text-xs text-muted-foreground">and</span><Input className="h-7 text-xs" aria-label="Amount to" inputMode="decimal" placeholder="0.00" value={draft.b} onChange={(e) => apply({ b: e.target.value })} /></>}</div>
      <p className="text-[11px] text-muted-foreground">{direction === undefined ? "Compared without the sign, so a payment and a refund of the same size both match." : "Type -50 or +50 for one direction only. Money out has transfers in it too."}</p>
    </div>
  </Chip>;
}

/** The is / is not switch shared by the id facets. */
const IsNot = ({ not, onChange }: { not: boolean; onChange: (not: boolean) => void }) => <Segmented label="Match" value={not ? "not" : "is"} options={[{ value: "is", label: "is" }, { value: "not", label: "is not" }]} onChange={(v) => onChange(v === "not")} />;
/** A checkbox for what has none of these, beside the comparison. */
const None = ({ label, checked, onChange }: { label: string; checked: boolean; onChange: (checked: boolean) => void }) => <label className="ml-auto flex cursor-pointer items-center gap-1.5 text-[11px] text-muted-foreground hover:text-foreground"><Checkbox checked={checked} onCheckedChange={(c) => onChange(c === true)} aria-label={label} />{label}</label>;
/** The name of the group, when exactly one group is chosen as a whole. */
function groupName(options: readonly ComboboxOption[], ids: readonly string[]): string | null {
  const chosen = new Set(ids);
  let name: string | null = null, members: string[] = [];
  const whole = () => name !== null && members.length === chosen.size && members.length > 1 && members.every((id) => chosen.has(id));
  for (const o of options) { if (!o.isGroupHeader) { members.push(o.id); continue; } if (whole()) return name; name = o.section ? null : o.name; members = []; }
  return whole() ? name : null;
}
const NAMED_MOST = 20;
const inFull = (names: string[]) => names.length > 1 ? names.slice(0, NAMED_MOST).join("\n") + (names.length > NAMED_MOST ? `\nand ${names.length - NAMED_MOST} more` : "") : undefined;
const summarize = (ids: string[], not: boolean, nameOf: (id: string) => string, extra?: string) => {
  const parts = [...ids.map(nameOf), ...(extra ? [extra] : [])];
  return parts.length === 0 ? null : `${not ? "not " : ""}${parts.length === 1 ? parts[0] : `${parts.length} selected`}`;
};
export function FacetChip({ name, plural, options, value, onChange, onReset, nameOf, extra }: {
  name: string; plural: string; options: ComboboxOption[]; value: IdFilter; onChange: (v: IdFilter) => void; nameOf: (id: string) => string;
  /** Clears the whole filter in one update (the ids, the switch and the extra choice together). */ onReset: () => void;
  /** One more choice above the list (Uncategorized, No payee), shown as a checkbox. */ extra?: { label: string; checked: boolean; onChange: (checked: boolean) => void };
}) {
  const more = extra?.checked ? extra.label : undefined, group = value.ids.length > 1 && !more ? groupName(options, value.ids) : null;
  return <Chip name={name} typing summary={group ? `${value.not ? "not " : ""}${group}` : summarize(value.ids, value.not, nameOf, more)} title={inFull([...value.ids.map(nameOf), ...(more ? [more] : [])])} onClear={onReset}>
    <div className="grid gap-2">
      <div className="flex items-center gap-2"><IsNot not={value.not} onChange={(not) => onChange({ ...value, not })} />{extra && <None {...extra} />}</div>
      <FacetList options={options} selected={value.ids} onChange={(ids) => onChange({ ...value, ids })} ariaLabel={plural} placeholder={`Search ${plural}…`} />
    </div>
  </Chip>;
}

/** Any and all were once told apart for "is not" too; such a filter still works, and is named by what it says. */
const TAG_MODES = [{ value: "any", label: "Any of" }, { value: "all", label: "All of" }, { value: "none", label: "None of" }] as const;
export function TagsChip({ options, value, onChange }: { options: FacetOption[]; value: PickerFilterState["tags"]; onChange: (v: PickerFilterState["tags"]) => void }) {
  const parts = [...value.names, ...(value.none ? ["No tags"] : [])];
  const summary = parts.length === 0 ? null : `${value.not ? "not " : ""}${parts.length === 1 ? parts[0] : `${value.match === "all" && value.names.length > 1 ? "all of " : ""}${parts.length}`}`;
  const mode = !value.not ? value.match : value.match === "all" && value.names.length > 1 ? null : "none";
  return <Chip name="Tags" typing summary={summary} title={inFull(parts)} onClear={() => onChange({ names: [], match: "any", none: false, not: false })}>
    <div className="grid gap-2">
      <div className="flex items-center gap-2"><Segmented<string> label="Tag match" value={mode ?? ""} options={[...TAG_MODES]} onChange={(m) => onChange({ ...value, match: m === "all" ? "all" : "any", not: m === "none" })} /><None label="No tags" checked={value.none} onChange={(none) => onChange({ ...value, none })} /></div>
      <FacetList options={options} selected={value.names} onChange={(names) => onChange({ ...value, names })} ariaLabel="tags" placeholder="Search tags…" />
    </div>
  </Chip>;
}

export function TransfersChip({ value, onChange }: { value: PickerFilterState["transfers"]; onChange: (v: PickerFilterState["transfers"]) => void }) {
  return <Chip name="Transfers" summary={value === "include" ? null : value === "exclude" ? "excluded" : "only"} onClear={() => onChange("include")} width="w-60">
    <Segmented label="Transfers" value={value} options={[{ value: "include", label: "Include" }, { value: "exclude", label: "Exclude" }, { value: "only", label: "Only" }]} onChange={onChange} />
  </Chip>;
}
