"use client";
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { formatDay } from "@/lib/financial-insights/period";
import type { CloseCommand, CloseRecord } from "@/lib/period-close/model";
import type { ConnectionInstance } from "@/store/connection";
import { count, reasonOf } from "../lib/checks";
import { moment, monthName } from "../lib/months";
import { readChanges } from "../lib/reads";
import { changeWords, countsOf, type Change } from "../lib/watch";
import { Band, Note, number, State, Table, when } from "./parts";
import { FixButton, money, type OnFix } from "./shared";

const KIND: Record<Change["kind"], string> = { added: "Added", removed: "Deleted", moved: "Moved", changed: "Changed" };
const signed = (minor: number) => `${minor > 0 ? "+" : ""}${money(minor)}`;
/** Lines on the screen at first, and with each Show more. The numbers above them are of all. */
const STEP = 100;

/** A closed month beside what Actual has now: what is different, and the way to accept it or look into it. */
export function ClosedChanges({ connection, close, onAccept, onFix }: { connection: ConnectionInstance; close: CloseRecord; onAccept: (command: Extract<CloseCommand, { action: "accept" }>) => Promise<unknown>; onFix: OnFix }) {
  const { month, snapshot, accepts } = close, [busy, setBusy] = useState(false), [problem, setProblem] = useState<string | null>(null), [shown, setShown] = useState(STEP);
  const before = close.baseline ?? { entries: snapshot.entries ?? null, balances: snapshot.accounts.map((a): [string, number] => [a.id, a.balanceMinor]) };
  const { data, error, isFetching, refetch } = useQuery({ queryKey: ["periodClose", "changes", connection.id, connection.budgetSyncId, close.id, accepts.length], queryFn: () => readChanges(connection, month, before), retry: false, staleTime: 0, refetchOnMount: "always", refetchOnWindowFocus: false });
  const history = accepts.map((a) => <Note key={a.at}>Accepted on {moment(a.at)}: {changeWords(a) || "older entries"}{a.netMinor !== 0 && `, ${signed(a.netMinor)} in the month`}</Note>);
  if (error) return <section aria-label="Since you closed"><Band title="Since you closed" badge={<State tone="bad">Couldn&apos;t compare</State>} note={reasonOf(error)} actions={<Button size="sm" variant="outline" className="font-normal" disabled={isFetching} onClick={() => void refetch()}>Try again</Button>} /></section>;
  if (!data) return <section aria-label="Since you closed"><Band title="Since you closed" note="Comparing with Actual…" /></section>;
  const { changes, older, byEntry, names, payees } = data, counts = countsOf(changes), name = (id: string | null) => (id === null ? "No category" : names.get(id) ?? "Deleted"), nothing = !changes.length && !older.length;
  const limited = !byEntry && <Note>Bench has no list of this month&apos;s entries, so only the balances at its end are compared.</Note>;
  if (nothing) return <section aria-label="Since you closed"><Band title="Since you closed" badge={<State tone="good">{byEntry ? "Nothing changed" : "Balances are the same"}</State>} note={before.entries && byEntry ? `${count(before.entries.length, "entry", "entries")} compared with Actual` : undefined} />{(!byEntry || history.length > 0) && <div className="border-b border-border">{limited}{history}</div>}</section>;
  const accept = async () => { setBusy(true); setProblem(null); try { await onAccept({ action: "accept", month, id: close.id, seen: accepts.length, ...data.now, changes: counts }); } catch (e) { setProblem(reasonOf(e)); } finally { setBusy(false); } };
  const cell = (c: Change, of: (e: NonNullable<Change["now"]>) => string) => { const was = c.was && of(c.was), now = c.now && of(c.now); return was !== null && now !== null && was !== now ? <>{now} <span className="text-muted-foreground">was {was}</span></> : now ?? was; };
  const there = changes.filter((c) => c.now).map((c) => c.id);
  return (
    <section aria-label="Changed since you closed"><Band title="Changed since you closed" badge={changes.length > 0 && <State tone="look">{changeWords(counts)}</State>} note={counts.netMinor !== 0 && `${signed(counts.netMinor)} in the month`}
      actions={<>{there.length > 0 && <FixButton big fix={{ label: "View transactions", to: "entries", title: `Changed since ${monthName(month)} was closed`, ids: there }} about="Changed since you closed" onFix={onFix} />}<Button size="sm" disabled={busy || isFetching} onClick={() => void accept()}>Accept changes</Button></>} />
      {problem && <p role="alert" className="border-b border-border px-4 py-2 text-[13px] text-destructive">Not accepted: {problem}</p>}
      {changes.length > 0 && <Table caption="Changed since you closed" heads={[{ label: "Change" }, { label: "Entry" }, { label: "Date" }, { label: "Account" }, { label: "Category" }, { label: "Amount", right: true }]}>
        {changes.slice(0, shown).map((c) => <tr key={c.id}><td><State tone={c.kind === "removed" ? "late" : "look"}>{KIND[c.kind]}</State></td><td className="min-w-32">{payees.get(c.id) ?? "-"}</td><td className={when}>{cell(c, (e) => formatDay(e[1]))}</td><td>{cell(c, (e) => name(e[3]))}</td><td>{cell(c, (e) => name(e[4]))}</td><td className={number}>{cell(c, (e) => money(e[2]))}</td></tr>)}
      </Table>}
      <div className="border-b border-border">{changes.length > shown && <div className="flex items-center gap-3 px-4 py-2 text-xs text-muted-foreground">{shown} of {count(changes.length, "change")} are listed.<Button size="xs" variant="outline" onClick={() => setShown(shown + STEP)}>Show more</Button></div>}
      {older.map((o) => <Note key={o.account}>{byEntry ? `In ${names.get(o.account) ?? "a deleted account"}, the entries from before ${monthName(month)} come to ${money(Math.abs(o.minor))} ${o.minor > 0 ? "more" : "less"} than when you ${accepts.length ? "last accepted changes" : "closed it"}.` : `The closing balance of ${names.get(o.account) ?? "a deleted account"} changed by ${signed(o.minor)}.`}</Note>)}
      <Note>Accepting keeps the record of the close as it was, and compares the month with what Actual has now. To run the checks again, reopen the month.</Note>{limited}{history}</div>
    </section>
  );
}
