"use client";
import { CalendarCheck } from "lucide-react";
import type { ComponentProps, ReactNode, Ref } from "react";
import { Badge } from "@/components/ui/badge";
import type { Tone } from "@/lib/period-close/model";
import { cn } from "@/lib/utils";
import { TONE } from "./shared";

/** The parts every screen of Monthly Close is made of: flat, from edge to edge, with thin lines between them. */
export const toneText = (tone: Tone | undefined) => tone && TONE[tone === "late" ? "bad" : tone];

const CHIP: Record<Tone, ComponentProps<typeof Badge>["variant"]> = { good: "status-active", look: "status-warning", late: "status-error", bad: "status-error", quiet: "status-inactive" };
/** How one thing stands, always in words. */
export const State = ({ tone, children }: { tone: Tone; children: ReactNode }) => <Badge variant={CHIP[tone]} className="h-auto min-h-5 max-w-full shrink rounded-sm text-left whitespace-normal">{children}</Badge>;

export type Figure = { label: string; value: ReactNode; tone?: Tone; /** Below it, such as what was planned. */ note?: ReactNode };
/** What a screen comes to, in one row of figures. */
export const Figures = ({ items }: { items: readonly Figure[] }) => (
  <dl className={cn("grid grid-cols-2 gap-px overflow-hidden border-b border-border bg-border @3xl:flex", items.length === 3 && "@md:flex")}>{items.map((f) => (
    <div key={f.label} className="min-w-0 flex-1 bg-background px-4 py-2.5 last:odd:col-span-2"><dt className="text-xs text-muted-foreground">{f.label}</dt><dd className={cn("text-lg leading-7 font-semibold tabular-nums", toneText(f.tone))}>{f.value}</dd>{f.note && <dd className="text-xs text-muted-foreground tabular-nums">{f.note}</dd>}</div>))}</dl>
);

/** The heading of a part. */
export const Band = ({ id, title, icon, badge, note, actions }: { id?: string; title: ReactNode; icon?: ReactNode; badge?: ReactNode; note?: ReactNode; actions?: ReactNode }) => (
  <div className="flex min-h-10 flex-wrap items-center gap-x-3 gap-y-1 border-b border-border bg-muted/60 px-4 py-1.5">{icon}<h3 id={id} className="text-sm font-semibold break-words">{title}</h3>{badge}{note && <p className="min-w-0 text-xs text-muted-foreground">{note}</p>}{actions && <div className="ml-auto flex flex-wrap items-center gap-2 empty:hidden">{actions}</div>}</div>
);
/** The day a month is meant to be closed, or was closed. */
export const DayLine = ({ label, day, note, action }: { label: string; day: string; note?: string; action?: ReactNode }) => (
  <p className="flex min-h-10 flex-wrap items-center gap-x-2 gap-y-1 border-b border-border px-4 py-1.5 text-[13px]"><CalendarCheck className="size-4 text-muted-foreground" aria-hidden /><span className="text-muted-foreground">{label}</span><span className="font-semibold tabular-nums">{day}</span>{note && <span className="text-muted-foreground tabular-nums">{note}</span>}{action && <span className="ml-auto">{action}</span>}</p>
);
/** Words below a part. */
export const Note = ({ children }: { children: ReactNode }) => <p className="px-4 py-2.5 text-xs text-muted-foreground">{children}</p>;

export type Head = { label: string; right?: boolean; /** Takes the room that is left. */ wide?: boolean; /** Only for a screen reader. */ quiet?: boolean };
/** A name: whole on one line where there is room for it. */
export const title = "min-w-32 @min-[50rem]:whitespace-nowrap";
export const number = "text-right whitespace-nowrap tabular-nums", when = "whitespace-nowrap tabular-nums";
export const OPEN: Head = { label: "Open", quiet: true };
/** One table for every screen: figures on the right, a line for each thing. */
export const Table = ({ caption, heads, small = false, children }: { caption: string; heads: readonly Head[]; /** For lines with many columns. */ small?: boolean; children: ReactNode }) => (
  <div className="overflow-x-auto border-b border-border"><table className={cn("w-full", small ? "text-xs" : "text-[13px]", "[&_td]:px-1.5 [&_td]:py-1.5 2xl:[&_td]:px-3 [&_td:first-child]:pl-4 [&_td:last-child]:pr-4 [&_tbody>tr]:border-t [&_tbody>tr]:border-border/60")}><caption className="sr-only">{caption}</caption>
    <thead className="bg-muted/40 text-xs text-muted-foreground"><tr>{heads.map((h) => <th key={h.label} scope="col" className={cn("px-1.5 py-1.5 font-medium whitespace-nowrap first:pl-4 last:pr-4 2xl:px-3", h.right ? "text-right" : "text-left", h.wide && "w-full")}>{h.quiet ? <span className="sr-only">{h.label}</span> : h.label}</th>)}</tr></thead>
    <tbody>{children}</tbody></table></div>
);

const FILL: Record<Tone, string> = { good: "bg-emerald-600 dark:bg-emerald-500", look: "bg-amber-600 dark:bg-amber-500", late: "bg-destructive", bad: "bg-destructive", quiet: "bg-muted-foreground/60" };
/** How much of something is done. The figures are beside it in words, so it says nothing by itself. */
export const Progress = ({ part, tone, className }: { /** From 0 to 1. */ part: number; tone: Tone; className?: string }) => <span aria-hidden className={cn("block h-1.5 overflow-hidden rounded-xs bg-muted", className)}><span className={cn("block h-full", FILL[tone])} style={{ width: `${Math.min(100, Math.max(0, part * 100))}%` }} /></span>;

/** A list, and beside it what is chosen in it. Side by side each scrolls by itself; on a narrow screen they are below each other, and the page scrolls. */
export const Split = ({ list, paneRef, children }: { list: ReactNode; paneRef?: Ref<HTMLDivElement>; children: ReactNode }) => (
  <div className="@4xl/page:flex @4xl/page:min-h-0 @4xl/page:flex-1">
    <div className="@4xl/page:w-64 @4xl/page:shrink-0 @4xl/page:overflow-auto @4xl/page:border-r @4xl/page:border-border @min-[90rem]/page:w-72">{list}</div>
    <div ref={paneRef} className="min-w-0 @4xl/page:flex-1 @4xl/page:overflow-auto">{children}</div>
  </div>
);
