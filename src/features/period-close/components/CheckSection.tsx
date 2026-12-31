"use client";
import { useState, type ReactNode } from "react";
import { ArrowLeftRight, CalendarClock, ChevronDown, CreditCard, HandCoins, Landmark, Loader2, Tags, Wallet, type LucideIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { CheckId } from "@/lib/period-close/model";
import { cn } from "@/lib/utils";
import { CHECK_LABEL, type Finding } from "../lib/checks";
import { FixButton, money, type OnFix } from "./shared";

const ICON: Record<CheckId, LucideIcon> = { balances: Landmark, unreconciled: ArrowLeftRight, quality: Tags, schedules: CalendarClock, budget: Wallet, cards: CreditCard, loans: HandCoins };

/** One check in a line: what it is, how it stands and what it came to. What it found is under it, once it is opened. The same for a month that is closed. */
type LineProps = { id: string; title: string; icon: LucideIcon; badge: ReactNode; summary: ReactNode; action?: ReactNode; open: boolean; onToggle: () => void; /** Being read again: what is shown is from before. */ checking?: boolean; /** The badge says more. */ wide?: boolean; children?: ReactNode };
export const CheckSection = ({ id, ...rest }: Omit<LineProps, "id" | "title" | "icon"> & { id: CheckId }) => <CheckLine id={id} title={CHECK_LABEL[id]} icon={ICON[id]} {...rest} />;
export function CheckLine({ id, title, icon: Icon, badge, summary, action, open, onToggle, checking = false, wide = false, children }: LineProps) {
  const more = !!children;
  return (
    <section aria-labelledby={`check-${id}`} aria-busy={checking} className="@container border-b border-border last:border-0">
      <div className={cn("relative grid min-h-12 grid-cols-[minmax(0,1fr)_1rem] items-center @xs:grid-cols-[minmax(0,1fr)_auto_1rem] gap-x-3 gap-y-1 px-4 py-2.5", wide ? "@3xl:grid-cols-[14rem_12rem_minmax(0,1fr)_auto_1rem]" : "@3xl:grid-cols-[15rem_9rem_minmax(0,1fr)_auto_1rem]", more && "hover:bg-muted/40")}>
        <h3 id={`check-${id}`} className="flex min-w-0 items-center gap-2.5 text-[13px] font-semibold">
          <Icon className="size-4 shrink-0 text-muted-foreground" aria-hidden />
          {/* The whole line opens it, and what leads elsewhere lies above. */}
          {more ? <button type="button" aria-expanded={open} aria-controls={`found-${id}`} onClick={onToggle} className="text-left outline-none after:absolute after:inset-0 after:rounded-md focus-visible:after:ring-2 focus-visible:after:ring-ring focus-visible:after:ring-inset">{title}</button> : title}
        </h3>
        <div className="col-start-1 row-start-2 justify-self-start @xs:col-start-2 @xs:row-start-1">{badge}</div>
        <p className={cn("col-span-2 row-start-3 min-w-0 text-[13px] @xs:col-span-3 @xs:row-start-2 text-muted-foreground @3xl:col-span-1 @3xl:col-start-3 @3xl:row-start-1", checking && "opacity-60")}>{summary}{checking && <Loader2 className="ml-2 inline size-3.5 animate-spin motion-reduce:animate-none" aria-label="Checking again" />}</p>
        {action && <div className="relative col-span-2 row-start-4 justify-self-start @xs:col-span-3 @xs:row-start-3 @3xl:col-span-1 @3xl:col-start-4 @3xl:row-start-1 @3xl:justify-self-end">{action}</div>}
        {more && <ChevronDown className={cn("col-start-2 row-start-1 size-4 text-muted-foreground transition-transform motion-reduce:transition-none @xs:col-start-3 @3xl:col-start-5", open && "rotate-180")} aria-hidden />}
      </div>
      {/* Only hidden, so that what is typed in it stays. */}
      {more && <div id={`found-${id}`} hidden={!open} className="border-t border-border/60 bg-muted/20 px-4 py-2">{children}</div>}
    </section>
  );
}

/** How many findings are listed before the rest is asked for. */
const LISTED = 5;
/** What a check found, a line each. What is the same for all of them is said once. */
export function Findings({ id, findings, onFix }: { id: CheckId; findings: readonly Finding[]; onFix: OnFix }) {
  const [all, setAll] = useState(false), shown = all ? findings : findings.slice(0, LISTED);
  const same = findings.length > 1 && findings.every((f) => f.detail === findings[0].detail) ? findings[0].detail : undefined, priced = findings.some((f) => f.amountMinor !== undefined);
  return (
    <>
      {same && <p className="py-1 text-xs text-muted-foreground">{same}:</p>}
      <ul tabIndex={all && findings.length > LISTED ? 0 : undefined} aria-label={`What was found: ${CHECK_LABEL[id]}`} className={cn("divide-y divide-border/50", all && "max-h-96 overflow-y-auto")}>
        {shown.map((f) => (
          <li key={f.key} className={cn("grid grid-cols-[minmax(0,1fr)_auto] items-baseline gap-x-4 gap-y-0.5 py-1.5 text-[13px]", priced ? "@3xl:grid-cols-[14rem_minmax(0,1fr)_8rem_9rem]" : "@3xl:grid-cols-[14rem_minmax(0,1fr)_9rem]")}>
            <span className="min-w-0 break-words">{f.text}</span>
            <span className="order-last col-span-2 min-w-0 text-muted-foreground @3xl:order-none @3xl:col-span-1">{!same && f.detail}{f.unknown && <span className="text-destructive"> Couldn&apos;t check.</span>}</span>
            {priced && <span className="text-right tabular-nums">{f.amountMinor === undefined ? "" : money(f.amountMinor)}</span>}
            {f.fix && <FixButton quiet fix={f.fix} about={`${CHECK_LABEL[id]} · ${f.text}`} onFix={onFix} className="justify-self-start @3xl:justify-self-end" />}
          </li>
        ))}
      </ul>
      {findings.length > LISTED && <Button size="xs" variant="ghost" className="mt-1 -ml-2" onClick={() => setAll(!all)}>{all ? "Show fewer" : `Show all ${findings.length}`}</Button>}
    </>
  );
}
