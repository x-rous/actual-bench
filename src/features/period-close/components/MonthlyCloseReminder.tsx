"use client";
import { useMemo, useState } from "react";
import { AlertTriangle, CalendarCheck } from "lucide-react";
import Link from "next/link";
import { Button, buttonVariants } from "@/components/ui/button";
import { localToday } from "@/features/assets-debt/lib/calendarDate";
import { addMonths } from "@/lib/financial-insights/period";
import { cn } from "@/lib/utils";
import { selectActiveInstance, useConnectionStore, type ConnectionInstance } from "@/store/connection";
import { useWatch } from "../hooks/useWatch";
import { count } from "../lib/checks";
import { isPutOff, lastLook, putOff } from "../lib/lastLook";
import { moment, monthName } from "../lib/months";
import { TONE } from "./shared";

/** On the home page: a month that is over and not closed, and closed months that changed since. Nothing where there is nothing to do. */
export function MonthlyCloseReminder({ firstMonth }: { /** Of the first entry, or null without any. Before it there is no month to check, but closed months can have lost their entries. */ firstMonth: string | null }) {
  const connection = useConnectionStore(selectActiveInstance);
  return connection ? <Reminder key={`${connection.id}:${connection.budgetSyncId}`} connection={connection} firstMonth={firstMonth} /> : null;
}

const row = "flex flex-wrap items-center gap-x-3 gap-y-1.5 px-3 py-2 text-[13px]", go = cn(buttonVariants({ size: "sm", variant: "outline" }), "font-normal");
function Reminder({ connection, firstMonth }: { connection: ConnectionInstance; firstMonth: string | null }) {
  const { data } = useWatch(connection), budget = connection.budgetSyncId, month = addMonths(localToday().slice(0, 7), -1), [putNow, setPutNow] = useState<string | null>(null);
  // By month, as the page can stay open into the next one.
  const { later, look } = useMemo(() => ({ later: isPutOff(budget, month), look: lastLook(budget, month) }), [budget, month]);
  if (!data) return null;
  const state = data.months[month], ready = firstMonth !== null && firstMonth <= month && !later && putNow !== month && state !== "closed" && state !== "closed-with-exceptions", [changed] = data.changed.slice(-1), others = data.changed.length - 1;
  if (!ready && !changed) return null;
  return (
    <section aria-label="Monthly Close" className="divide-y divide-border rounded-xl border border-border">
      {ready && <div className={row}><CalendarCheck className="size-4 text-muted-foreground" aria-hidden /><p className="mr-auto min-w-0"><span className="font-semibold">{monthName(month)} is ready to check</span> <span className="text-muted-foreground">{look ? `${look.left ? `${count(look.left, "thing")} left` : "Nothing left, you can close it"} when you looked on ${moment(look.at)}` : "See what is missing before you move on"}</span></p>
        <Link href={`/monthly-close?month=${month}`} className={go}>Open Monthly Close</Link><Button size="sm" variant="ghost" className="font-normal" aria-label={`Not now: ${monthName(month)}`} onClick={() => { putOff(budget, month); setPutNow(month); }}>Not now</Button></div>}
      {changed && <div className={row}><AlertTriangle className={cn("size-4", TONE.look)} aria-hidden /><p className="mr-auto min-w-0"><span className="font-semibold">{monthName(changed)} changed since you closed it</span>{others > 0 && <span className="text-muted-foreground"> and {count(others, "other closed month")} too</span>}</p>
        <Link href={`/monthly-close?month=${changed}`} className={go}>See what changed</Link></div>}
    </section>
  );
}
