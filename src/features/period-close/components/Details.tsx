"use client";
import { useId, useState, type ReactNode } from "react";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { CheckId } from "@/lib/period-close/model";
import { cn } from "@/lib/utils";
import { CHECK_LABEL, type Finding } from "../lib/checks";
import { FixButton, money, type OnFix } from "./shared";

/** What the chosen line came to: how it stands, what to do about it, and what was found. The same for a month that is closed. */
export function Details({ title, badge, summary, actions, checking = false, children }: { title: string; badge?: ReactNode; summary?: ReactNode; actions?: ReactNode; /** Being read again: what is shown is from before. */ checking?: boolean; children?: ReactNode }) {
  const id = useId();
  return (
    <section aria-labelledby={id} aria-busy={checking} className="@container space-y-3">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
        <h2 id={id} className="text-base font-semibold break-words">{title}</h2>{badge}
        {checking && <Loader2 className="size-3.5 animate-spin text-muted-foreground motion-reduce:animate-none" aria-label="Checking again" />}
        {actions && <div className="flex flex-wrap items-center gap-2 empty:hidden @2xl:ml-auto">{actions}</div>}
      </div>
      {summary && <div className={cn("text-[13px]", checking && "opacity-60")}>{summary}</div>}
      {children}
    </section>
  );
}

/** How many findings are listed before the rest is asked for. */
const LISTED = 25;
/** What a check found, a line each. What is the same for all of them is said once. */
export function Findings({ id, findings, onFix }: { id: CheckId; findings: readonly Finding[]; onFix: OnFix }) {
  const [all, setAll] = useState(false), shown = all ? findings : findings.slice(0, LISTED);
  const same = findings.length > 1 && findings.every((f) => f.detail === findings[0].detail) ? findings[0].detail : undefined, priced = findings.some((f) => f.amountMinor !== undefined), mixed = findings.some((f) => !f.unknown);
  return (
    <div>
      {same && <p className="pb-1 text-xs text-muted-foreground">{same}:</p>}
      <ul aria-label={`What was found: ${CHECK_LABEL[id]}`} className="divide-y divide-border/50 border-y border-border">
        {shown.map((f) => (
          <li key={f.key} className={cn("grid grid-cols-[minmax(0,1fr)_auto] items-baseline gap-x-4 gap-y-0.5 py-1.5 text-[13px]", priced ? "@3xl:grid-cols-[12rem_minmax(0,1fr)_7rem_8rem]" : "@3xl:grid-cols-[12rem_minmax(0,1fr)_8rem]")}>
            <span className="min-w-0 break-words">{f.text}</span>
            <span className="order-last col-span-2 min-w-0 text-muted-foreground @3xl:order-none @3xl:col-span-1">{!same && f.detail}{f.unknown && mixed && <span className="text-destructive"> Couldn&apos;t check.</span>}</span>
            {priced && <span className="text-right tabular-nums">{f.amountMinor === undefined ? "" : money(f.amountMinor)}</span>}
            {f.fix && <FixButton quiet fix={f.fix} about={`${CHECK_LABEL[id]} · ${f.text}`} onFix={onFix} className="justify-self-start @3xl:justify-self-end" />}
          </li>
        ))}
      </ul>
      {findings.length > LISTED && <Button size="xs" variant="ghost" className="mt-1 -ml-2" onClick={() => setAll(!all)}>{all ? "Show fewer" : `Show all ${findings.length}`}</Button>}
    </div>
  );
}
