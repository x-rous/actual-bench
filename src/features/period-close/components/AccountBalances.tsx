"use client";
import { useEffect, useId, useRef, useState } from "react";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { minorToMajorText, parseMajorToMinor } from "@/features/assets-debt/lib/money";
import { formatDay } from "@/lib/financial-insights/period";
import { cn } from "@/lib/utils";
import { entriesIn, type BalanceRow } from "../lib/checks";
import { monthName } from "../lib/months";
import type { Span } from "../lib/reads";
import { FixButton, money, StatusBadge, TONE, type OnFix } from "./shared";

/** What was typed, in Actual's sign: of an account that is a debt the bank says what is owed, which Actual has as a negative balance. */
export function readBalance(text: string, owed: boolean): { ok: true; value: number | null } | { ok: false; message: string } {
  const trimmed = text.trim(), negative = /^(-|\(.*\)$)/.test(trimmed), read = parseMajorToMinor(trimmed.replace(/^-|[()]/g, ""), 2);
  if (!read.ok || read.value === null) return read;
  const signed = negative !== owed ? 0 - read.value : read.value;
  return { ok: true, value: signed === 0 ? 0 : signed };
}

/** Where the bank's balance is from. */
export const sourceOf = (proof: { source: "manual" | "reconciliation"; statement: string | null; derived?: boolean }) => (proof.source === "manual" ? "Entered by you" : `${proof.derived ? "Worked out from the reconciled statement" : "From the reconciled statement"}${proof.statement ? ` ${proof.statement}` : ""}`);

type Save = (accountId: string, amountMinor: number | null, actualMinor: number) => Promise<unknown>;
type Props = { rows: readonly BalanceRow[]; span: Span; onSave: Save; /** Whether something typed is not kept yet. */ onDraft: (accountId: string, open: boolean) => void; onFix: OnFix };
const COLUMNS = "@3xl:grid-cols-[minmax(7rem,1fr)_8rem_9.5rem_8rem_7.5rem] @6xl:grid-cols-[minmax(7rem,16rem)_8rem_9.5rem_8rem_7.5rem_minmax(0,1fr)]";

export function AccountBalances({ rows, span, ...rest }: Props) {
  const day = span.cutoff;
  return (
    <>
      <div aria-hidden className={cn("hidden gap-x-4 py-1 text-xs font-medium text-muted-foreground @3xl:grid", COLUMNS)}><span>Account</span><span className="text-right">Actual, {formatDay(day)}</span><span className="text-right">Bank, {formatDay(day)}</span><span className="text-right">Difference</span><span>Result</span></div>
      <ul aria-label="Account balances" className="divide-y divide-border/50">{rows.map((r) => <Line key={r.account.id} row={r} span={span} {...rest} />)}</ul>
      <p className="pt-1.5 text-xs text-muted-foreground">Enter what your bank says the account held at the end of {formatDay(day)}. The difference is the bank&apos;s balance less Actual&apos;s. Entries count by their date, whatever month tag is in the notes.</p>
    </>
  );
}

/** Its name on a narrow screen, where there is no line of headings. */
const Label = ({ children }: { children: string }) => <span className="text-xs text-muted-foreground @3xl:sr-only">{children}</span>;
const cell = "flex items-baseline justify-between gap-2 @3xl:block @3xl:text-right";

/** Where a difference comes from, as far as that is known, and the ways to put it right. Nothing is adjusted. */
function Resolve({ account, bankMinor, clearedMinor, unclearedMinor, span, onFix, onCorrect }: { account: BalanceRow["account"]; bankMinor: number; clearedMinor: number; unclearedMinor: number; span: Span; onFix: OnFix; onCorrect: () => void }) {
  const month = monthName(span.month), show = (label: string, filter: ReturnType<typeof entriesIn>) => <FixButton fix={{ label, to: "filter", filter }} about={account.name} onFix={onFix} />;
  return (
    <section aria-label={`Resolve the difference: ${account.name}`} className="space-y-1.5 rounded-md bg-muted/40 px-3 py-2 @3xl:col-span-full">
      <p><span className="font-medium">Resolve the difference.</span> Cleared <span className="tabular-nums">{money(clearedMinor)}</span> · Not cleared <span className="tabular-nums">{money(unclearedMinor)}</span> <span className="text-muted-foreground">(entries through {formatDay(span.cutoff)}, by their status now)</span></p>
      {bankMinor === clearedMinor && unclearedMinor !== 0 && <p>The bank agrees with what is cleared, so the difference is in the entries that are not cleared.</p>}
      <div className="flex flex-wrap items-center gap-1.5">
        <FixButton fix={{ label: "Reconcile statement", to: "page", href: `/reconciliation?account=${encodeURIComponent(account.id)}&tag=${encodeURIComponent(month)}` }} about={account.name} onFix={onFix} />
        {show(`${month} transactions`, entriesIn([account.id], "month", span))}
        {unclearedMinor !== 0 && show("Not cleared", entriesIn([account.id], "all", span, "uncleared"))}
        {show("Earlier transactions", entriesIn([account.id], "earlier", span))}
        <Button size="xs" variant="outline" className="font-normal" aria-label={`Correct the bank balance: ${account.name}`} onClick={onCorrect}>Correct the bank balance</Button>
      </div>
    </section>
  );
}

function Line({ row: { account, balanceMinor, clearedMinor, proof, owed }, span, onSave, onDraft, onFix }: { row: BalanceRow } & Pick<Props, "span" | "onSave" | "onDraft" | "onFix">) {
  const field = useRef<HTMLInputElement>(null);
  const kept = proof?.source === "manual" ? minorToMajorText(owed ? 0 - proof.amountMinor : proof.amountMinor, 2) : "", [draft, setDraft] = useState<string | null>(null), [saving, setSaving] = useState(false), [failed, setFailed] = useState<{ message: string; /** It was Clear that failed. */ clear: boolean } | null>(null), noteId = useId(), typed = useRef<string | null>(null);
  const text = draft ?? kept, read = readBalance(text, owed), open = draft !== null && draft !== kept;
  const value = read.ok ? read.value ?? (proof?.source === "reconciliation" && !open ? proof.amountMinor : null) : null, difference = value === null ? null : value - balanceMinor;
  const type = (next: string | null) => { typed.current = next; setDraft(next); setFailed(null); onDraft(account.id, next !== null && next !== kept); };
  // A save that ends after the user went to another month says nothing about that one.
  const shown = useRef(false);
  useEffect(() => { shown.current = true; return () => { shown.current = false; }; }, []);
  const save = async (amountMinor: number | null) => {
    const sent = typed.current;
    setSaving(true); setFailed(null);
    // What was typed meanwhile stays, and is not saved yet.
    try { await onSave(account.id, amountMinor, balanceMinor); if (!shown.current) return; if (typed.current === sent) type(null); else onDraft(account.id, typed.current !== null && typed.current !== (amountMinor === null ? "" : minorToMajorText(owed ? 0 - amountMinor : amountMinor, 2))); } catch (error) { setFailed({ message: error instanceof Error ? error.message : "It could not be saved.", clear: amountMinor === null }); } finally { setSaving(false); }
  };
  // Leaving the field keeps what is in it; one that cannot be read is only marked.
  const keep = () => { if (open && read.ok && !saving) void save(read.value); };
  // What is in the field now, which can be newer than what failed. Once it is the saved one again there is nothing to try, and only Clear clears.
  const again = () => { if (open) keep(); else if (failed?.clear) void save(null); };
  const source = saving ? "Saving…" : open ? (read.ok ? "Not saved yet" : null) : proof ? sourceOf(proof) : null;
  // Only the type says that an account is a debt, never its name.
  const hint = owed ? (read.ok && value !== null && text ? `Kept as ${money(value)}, as Actual shows a debt` : "Enter what you owe") : !account.accountClass && balanceMinor < 0 ? <>Use Actual&apos;s sign, with a minus for what you owe, or <Link href="/accounts" className="underline underline-offset-2">set its type</Link></> : null;
  const [status, label] = value === null ? (["not-applicable", "Not entered"] as const) : open || saving ? (["not-applicable", "Not saved yet"] as const) : difference === 0 ? (["passed", "Verified"] as const) : (["review", "Not matched"] as const);
  return (
    <li className={cn("grid items-center gap-x-4 gap-y-1 py-2 text-[13px]", COLUMNS)}>
      <span className="min-w-0 font-medium break-words @3xl:font-normal">{account.name}</span>
      <span className={cell}><Label>Actual</Label><span className="tabular-nums">{money(balanceMinor)}</span></span>
      <span className={cell}><Label>{owed ? "Amount owed" : "Bank"}</Label>
        <Input ref={field} value={text} onChange={(e) => type(e.target.value)} onBlur={keep} onKeyDown={(e) => { if (e.key === "Enter") keep(); if (e.key === "Escape" && open) { e.stopPropagation(); type(null); } }} inputMode="decimal" className="h-7 w-40 text-right text-[13px] tabular-nums @3xl:w-full"
          placeholder={proof?.source === "reconciliation" ? money(owed ? 0 - proof.amountMinor : proof.amountMinor) : owed ? "Amount owed" : "Enter balance"} aria-label={`${owed ? "Amount owed" : "Bank closing balance"}, ${account.name}`} aria-invalid={!read.ok} aria-describedby={noteId} />
      </span>
      <span className={cell}><Label>Difference</Label><span className={cn("tabular-nums", difference && cn("font-semibold", TONE.look))}>{difference === null ? "-" : money(difference)}</span></span>
      <span className="justify-self-start"><StatusBadge status={status} label={label} /></span>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 empty:hidden @3xl:col-span-5 @6xl:col-span-1">
        <span id={noteId} className="min-w-0 text-xs text-muted-foreground">
          {!read.ok ? <span className="text-destructive">{read.message}</span> : failed && (open || failed.clear) ? <span role="alert" className="text-destructive">Not saved: {failed.message} <Button size="xs" variant="outline" onClick={again}>Try again</Button></span> : (source || hint) && <>{source}{source && hint && " · "}{hint}</>}
        </span>
        <span className="-ml-2 flex flex-wrap items-center gap-1 empty:hidden @3xl:ml-auto @6xl:flex-nowrap">
          {proof?.source === "manual" && !open && <Button size="xs" variant="ghost" className="font-normal" disabled={saving} aria-label={`Clear the balance entered for ${account.name}`} title="Clear the balance entered" onClick={() => void save(null)}>Clear</Button>}
        </span>
      </div>
      {proof && difference !== null && difference !== 0 && !open && <Resolve account={account} bankMinor={proof.amountMinor} clearedMinor={clearedMinor} unclearedMinor={balanceMinor - clearedMinor} span={span} onFix={onFix} onCorrect={() => { field.current?.focus(); field.current?.select(); }} />}
    </li>
  );
}
