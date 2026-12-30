"use client";

import { useState, type MouseEvent } from "react";
import Link from "next/link";
import { AlertTriangle, Check, ChevronRight, ExternalLink, Loader2, Minus, TextSearch, X } from "lucide-react";
import { Button, buttonVariants } from "@/components/ui/button";
import { CHANGE_TOOLS } from "@/lib/ai/changes/tools";
import { AI_TOOLS, type ToolResult } from "@/lib/ai/tools/definitions";
import { readableCell, readableDates, readableLabel } from "@/lib/ai/tools/readable";
import { cn } from "@/lib/utils";
import { handOverQuery } from "@/features/query/lib/queryHandover";
import { LOOKUPS } from "../lib/lookupInfo";
import { lookupName, type LookupPart } from "../lib/session";
import { Answer } from "./Answer";
import type { SourceView } from "./Conversation";
import { useRowTransactions } from "./DrawnResult";
import { ResultTable, SaveCsv } from "./ResultView";

const infoOf = (name: string) => (Object.hasOwn(LOOKUPS, name) ? LOOKUPS[name as keyof typeof LOOKUPS] : undefined);
/** A refusal is written for the model. What is left for people is the sentences that name no lookup or option. */
const FOR_THE_MODEL = new RegExp(`\\b(${[...Object.keys(AI_TOOLS).filter((n) => n.includes("_")), ...Object.values(CHANGE_TOOLS).map((t) => t.name), "prepare_change"].join("|")}|The accounts are|[Cc]all (?:it )?again|Counting looks like|actualql guide|Use find|Give (?:where|set|either|only|more|notes)|belong together|Tell the user|Unrecognized key|input was not valid|Invalid input|guide and correct|Correct it)\\b`);
function reasonFor(error: string): string {
  if (error.startsWith("The budget could not be read")) return "The data could not be read.";
  return readableDates(error.split(/(?<=[.?!])\s+/).filter((s) => !FOR_THE_MODEL.test(s)).join(" ")) || "It was asked for in a way this lookup does not support.";
}

/** A guide page as paragraphs and lists: each line is one, and steps written in a row become a list. */
const guideText = (text: string) => text.split("\n").map((line) => (/^(\d+\.|-) |^[{[]/.test(line) ? line : `\n${line.replace(/ (?=\d\. [A-Z])/g, "\n")}\n`)).join("\n");

type Page = { label: string; href: string };
const periodOf = ({ period }: ToolResult) => period && `${readableDates(period.from)} to ${readableDates(period.to)}${period.partial ? ", not over yet" : ""}`;

const amountsIn = ({ currency }: ToolResult) => currency && `Amounts in ${currency}`;

/** A query opens on its page as it was run, or without what Bench worked out from it, and then the link says so. */
const openText = ({ query, queryIsData }: ToolResult, page: Page) => (query ? `Open ${queryIsData ? "the data behind this" : "this query"} in ${page.label}` : `Open ${page.label}`);
/** Not for a click that opens another tab: that tab cannot read it, and it would wait here for a later visit. */
const handOver = ({ query }: ToolResult, e: MouseEvent) => { if (query && !(e.metaKey || e.ctrlKey || e.shiftKey || e.altKey)) handOverQuery(query); };

/** On its own beside the conversation: the page it is from, the totals, the whole table, and how it was worked out. */
function FullResult({ part, page }: { part: LookupPart; page?: Page }) {
  const result = part.output as ToolResult, { onRow, dialog } = useRowTransactions(lookupName(part), part.input, result);
  const totals = Object.entries(result.totals ?? {});
  return (
    <div className="space-y-4 text-xs">
      {page && <Link href={page.href} onClick={(e) => handOver(result, e)} className={cn(buttonVariants({ variant: "outline", size: "sm" }))}><ExternalLink aria-hidden />{openText(result, page)}</Link>}
      {totals.length > 0 && (
        <dl className="grid grid-cols-[repeat(auto-fit,minmax(9.5rem,1fr))] gap-px overflow-hidden rounded-lg border border-border bg-border">
          {totals.map(([key, value]) => <div key={key} className="bg-background px-3 py-2"><dt className="text-muted-foreground">{readableLabel(key)}</dt><dd className="text-[15px] font-semibold break-words tabular-nums">{readableCell(value)}</dd></div>)}
        </dl>
      )}
      {result.currency && <p className="text-muted-foreground">{amountsIn(result)}</p>}
      <ResultTable result={result} full onRow={onRow} />{dialog}
      {result.text && <Answer text={guideText(result.text)} />}
      {result.listed && <p className="text-muted-foreground">{result.listed.shown} of {result.listed.of} listed.{result.totals ? " The totals cover all of them." : ""}</p>}
      {!!result.notes?.length && <section><h3 className="text-[13px] font-semibold">How it was worked out</h3><ul className="max-w-[76ch] list-disc space-y-1 pt-1.5 pl-4 text-muted-foreground">{result.notes.map((note) => <li key={note}>{readableDates(note)}</li>)}</ul></section>}
    </div>
  );
}

/** Under the answer, where there is less room. */
function Result({ part, page }: { part: LookupPart; page?: Page }) {
  const result = part.output as ToolResult, { onRow, dialog } = useRowTransactions(lookupName(part), part.input, result);
  return (
    <div className="space-y-2 px-2 py-2 text-xs">
      {(result.period || result.currency) && <p className="text-muted-foreground">{[periodOf(result), amountsIn(result)].filter(Boolean).join(" · ")}</p>}
      {result.totals && Object.keys(result.totals).length > 0 && (
        <dl className="grid grid-cols-[1fr_auto] gap-x-4 gap-y-0.5">
          {Object.entries(result.totals).map(([key, value]) => <div key={key} className="contents"><dt className="text-muted-foreground">{readableLabel(key)}</dt><dd className="text-right tabular-nums">{readableCell(value)}</dd></div>)}
        </dl>
      )}
      <ResultTable result={result} onRow={onRow} />{dialog}
      {result.text && <div className="max-h-72 overflow-auto" tabIndex={0}><Answer text={guideText(result.text)} /></div>}
      {result.listed && <p className="text-muted-foreground">{result.listed.shown} of {result.listed.of} listed.{result.totals ? " The totals cover all of them." : ""}</p>}
      {result.notes?.map((note) => <p key={note} className="text-muted-foreground">{readableDates(note)}</p>)}
      {page && <p><Link href={page.href} onClick={(e) => handOver(result, e)} className="font-medium underline underline-offset-2 hover:text-primary">{openText(result, page)}</Link></p>}
    </div>
  );
}

/** One lookup behind an answer: what was read, and on opening it the very figures the model was given. */
export function Source({ part, active, corrected, view }: { /** Set where sources open beside the conversation. */ view?: SourceView; part: LookupPart; /** The answer is still being worked on. */ active: boolean; /** It failed, and the same kind of lookup worked after it. */ corrected: boolean }) {
  const [openHere, setOpenHere] = useState(false);
  const open = view ? view.openId === part.toolCallId : openHere;
  const info = infoOf(lookupName(part));
  if (part.state === "output-available") {
    const result = part.output as ToolResult;
    return (
      <div className={cn("max-w-full", open && !view && "w-full")}>
        <button type="button" onClick={() => (view ? view.onOpen(part.toolCallId) : setOpenHere(!open))} aria-expanded={open} data-source={part.toolCallId} className={cn("flex max-w-full items-start gap-1.5 rounded-2xl border border-border px-2.5 py-1 text-left text-xs text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring", open && "border-blue-600 bg-accent font-medium text-foreground dark:border-blue-400")}>
          {active ? <Check className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden /> : <TextSearch className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden />}
          <span className="min-w-0 flex-1 break-words">{readableDates(result.title)}</span>
          {!view && <ChevronRight className={cn("mt-0.5 h-3.5 w-3.5 shrink-0 transition-transform", open && "rotate-90")} aria-hidden />}
        </button>
        {open && !view && <Result part={part} page={info?.page} />}
      </div>
    );
  }
  const failed = part.state === "output-error", doing = info?.doing ?? "Looking something up";
  const Icon = !failed ? (active ? Loader2 : Minus) : corrected ? Minus : AlertTriangle;
  const text = !failed ? (active ? `${doing}…` : `${doing}: stopped`)
    : corrected ? `${doing}: the first try was not valid, so it was asked again`
    : `${doing}: ${reasonFor(part.errorText ?? "") || "it did not work."}`;
  return (
    <p className="flex w-full items-start gap-1.5 py-1 text-xs text-muted-foreground">
      <Icon className={cn("mt-0.5 h-3.5 w-3.5 shrink-0", !failed && active && "animate-spin")} aria-hidden />
      <span className="min-w-0 break-words">{text}</span>
    </p>
  );
}

/** One source on its own, beside the conversation. */
export function SourceDetails({ part, onClose }: { part: LookupPart; onClose: () => void }) {
  const result = part.output as ToolResult;
  return (
    <section aria-label="Source" className="flex min-h-0 flex-1 flex-col">
      <div className="flex min-h-12 shrink-0 items-center justify-between gap-2 border-b border-border py-1.5 pr-2 pl-4">
        <div className="min-w-0 leading-tight"><h2 className="truncate text-[13px] font-semibold" title={readableDates(result.title)}>{readableDates(result.title)}</h2>{result.period && <p className="text-[11px] text-muted-foreground">{periodOf(result)}</p>}</div>
        <div className="flex shrink-0 items-center gap-1"><SaveCsv result={result} /><Button variant="ghost" size="icon-sm" aria-label="Close source" title="Close" onClick={onClose}><X /></Button></div>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto p-4"><FullResult part={part} page={infoOf(lookupName(part))?.page} /></div>
    </section>
  );
}
