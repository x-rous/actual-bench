"use client";
import { useEffect, useId, useRef, useState, type RefObject } from "react";
import Link from "next/link";
import { ClipboardCheck, CircleDashed, Equal, History, List, X, type LucideIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { PillGroup } from "@/components/ui/pill-group";
import { minorToMajorText, parseMajorToMinor } from "@/features/assets-debt/lib/money";
import { formatDay } from "@/lib/financial-insights/period";
import { cn } from "@/lib/utils";
import { entriesIn, type BalanceRow, type Fix } from "../lib/checks";
import { monthName } from "../lib/months";
import type { Span } from "../lib/reads";
import { Band, Figures, Note, number, Table } from "./parts";
import { FixButton, FixIcon, money, StatusBadge, TONE, type OnFix } from "./shared";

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
type Props = { rows: readonly BalanceRow[]; span: Span; /** Accounts the user left out of the check. */ excluded: readonly string[]; onSave: Save; /** Whether something typed is not kept yet. */ onDraft: (accountId: string, open: boolean) => void; onFix: OnFix };
type Show = "all" | "open" | "differs" | "verified";
const showOf = (r: BalanceRow): Show => (r.differenceMinor === null ? "open" : r.differenceMinor ? "differs" : "verified");
/** The ways from an account to its entries. */
const waysOf = (account: BalanceRow["account"], span: Span) => {
  const month = monthName(span.month), entries = (label: string, part: "month" | "earlier" | "all", bank?: "uncleared"): Fix => ({ label, to: "filter", filter: entriesIn([account.id], part, span, bank) });
  return { reconcile: { label: "Reconcile statement", to: "page", href: `/reconciliation?account=${encodeURIComponent(account.id)}&tag=${encodeURIComponent(month)}` } as Fix, month: entries(`${month} transactions`, "month"), uncleared: entries("Not cleared", "all", "uncleared"), earlier: entries("Earlier transactions", "earlier") };
};
const KEY: readonly [LucideIcon, string][] = [[ClipboardCheck, "Reconcile statement"], [List, "Transactions of the month"], [CircleDashed, "Not cleared"], [History, "Earlier transactions"], [Equal, "Same as Actual"], [X, "Clear"]];

/** The balance of each account against what the bank says it held at the end of the month. One that does not match comes first, with the ways to put it right. */
export function AccountBalances({ rows, span, excluded, onFix, ...rest }: Props) {
  const [show, setShow] = useState<Show>("all"), of = (s: Show) => rows.filter((r) => showOf(r) === s), differs = of("differs"), open = of("open").length, verified = of("verified").length, day = formatDay(span.cutoff), fields = useRef(new Map<string, HTMLInputElement>());
  const correct = (id: string) => { const go = () => { const field = fields.current.get(id); field?.focus(); field?.select(); }; if (show === "all" || show === "differs") go(); else { setShow("all"); requestAnimationFrame(go); } };
  return (
    <>
      {differs.length ? differs.map((r) => <Resolve key={r.account.id} row={r} span={span} onFix={onFix} onCorrect={() => correct(r.account.id)} />)
        : <Figures items={[{ label: "Verified", value: `${verified} of ${rows.length}`, tone: verified === rows.length ? "good" : undefined }, { label: "Not entered", value: open, tone: open ? "look" : undefined }, { label: "Not matched", value: 0 }]} />}
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 border-b border-border px-4 py-2"><PillGroup options={[{ value: "all", label: `All ${rows.length}` }, { value: "open", label: `Not entered ${open}` }, { value: "differs", label: `Not matched ${differs.length}` }, { value: "verified", label: `Verified ${verified}` }]} value={show} onChange={setShow} /><p className="text-xs text-muted-foreground @3xl:ml-auto">Enter what your bank says each account held at the end of {day}</p></div>
      <Table caption="Account balances" heads={[{ label: "Account" }, { label: "Actual", right: true }, { label: "Not cleared", right: true }, { label: "Bank", right: true }, { label: "Difference", right: true }, { label: "Result" }, { label: "Source" }, { label: "Actions", right: true }]}>
        {/* Only hidden, so that what is typed in one of them stays. */}
        {rows.map((r) => <Line key={r.account.id} row={r} span={span} hidden={show !== "all" && showOf(r) !== show} fields={fields} onFix={onFix} {...rest} />)}
      </Table>
      <p aria-hidden className="flex flex-wrap gap-x-4 gap-y-1 border-b border-border px-4 py-2 text-xs text-muted-foreground">{KEY.map(([Icon, label]) => <span key={label} className="inline-flex items-center gap-1.5"><Icon className="size-3.5" />{label}</span>)}</p>
      <Note>The difference is the bank&apos;s balance less Actual&apos;s. Entries count by their date, whatever month tag is in the notes.{excluded.length > 0 && ` Left out by you: ${excluded.join(", ")}.`}</Note>
    </>
  );
}

/** Where a difference comes from, as far as that is known, and the ways to put it right. Nothing is adjusted. */
function Resolve({ row: { account, balanceMinor, clearedMinor, proof, differenceMinor }, span, onFix, onCorrect }: { row: BalanceRow; span: Span; onFix: OnFix; onCorrect: () => void }) {
  const ways = waysOf(account, span), bankMinor = proof!.amountMinor, unclearedMinor = balanceMinor - clearedMinor, way = (fix: Fix) => <FixButton fix={fix} about={account.name} onFix={onFix} />;
  return (
    <section aria-label={`Resolve the difference: ${account.name}`}>
      <Band title={account.name} badge={<StatusBadge status="review" label="Not matched" />} note={`Entries through ${formatDay(span.cutoff)}, by their status now`} />
      <Figures items={[{ label: "Actual", value: money(balanceMinor) }, { label: "Bank", value: money(bankMinor) }, { label: "Difference", value: money(differenceMinor!), tone: "look" }, { label: "Cleared", value: money(clearedMinor) }, { label: "Not cleared", value: money(unclearedMinor) }]} />
      <div className="flex flex-wrap items-center gap-2 border-b border-border px-4 py-2 text-[13px]">
        <p className="w-full min-w-0 @min-[72rem]:mr-auto @min-[72rem]:w-auto">{bankMinor === clearedMinor && unclearedMinor !== 0 ? "The bank agrees with what is cleared, so the difference is in the entries that are not cleared." : "An entry can be missing, doubled or dated in another month."}</p>
        {way(ways.reconcile)}{way(ways.month)}{way(ways.uncleared)}{way(ways.earlier)}
        <Button size="xs" variant="outline" className="font-normal" aria-label={`Correct the bank balance: ${account.name}`} onClick={onCorrect}>Correct the bank balance</Button>
      </div>
    </section>
  );
}

function Line({ row: { account, balanceMinor, clearedMinor, proof, owed }, span, hidden, fields, onSave, onDraft, onFix }: { row: BalanceRow; hidden: boolean; fields: RefObject<Map<string, HTMLInputElement>> } & Pick<Props, "span" | "onSave" | "onDraft" | "onFix">) {
  const kept = proof?.source === "manual" ? minorToMajorText(owed ? 0 - proof.amountMinor : proof.amountMinor, 2) : "", [draft, setDraft] = useState<string | null>(null), [saving, setSaving] = useState(false), [failed, setFailed] = useState<{ message: string; /** The button that failed, where nothing was typed. */ button: "clear" | "same" | null } | null>(null), noteId = useId(), typed = useRef<string | null>(null);
  const text = draft ?? kept, read = readBalance(text, owed), open = draft !== null && draft !== kept;
  const value = read.ok ? read.value ?? (proof?.source === "reconciliation" && !open ? proof.amountMinor : null) : null, difference = value === null ? null : value - balanceMinor;
  const type = (next: string | null) => { typed.current = next; setDraft(next); setFailed(null); onDraft(account.id, next !== null && next !== kept); };
  // A save that ends after the user went to another month says nothing about that one.
  const shown = useRef(false);
  useEffect(() => { shown.current = true; return () => { shown.current = false; }; }, []);
  const save = async (amountMinor: number | null, button: "clear" | "same" | null = null) => {
    const sent = typed.current;
    setSaving(true); setFailed(null);
    // What was typed meanwhile stays, and is not saved yet.
    try { await onSave(account.id, amountMinor, balanceMinor); if (!shown.current) return; if (typed.current === sent) type(null); else onDraft(account.id, typed.current !== null && typed.current !== (amountMinor === null ? "" : minorToMajorText(owed ? 0 - amountMinor : amountMinor, 2))); } catch (error) { setFailed({ message: error instanceof Error ? error.message : "It could not be saved.", button }); } finally { setSaving(false); }
  };
  // Leaving the field keeps what is in it; one that cannot be read is only marked.
  const keep = () => { if (open && read.ok && !saving) void save(read.value); };
  // What is in the field now, which can be newer than what failed. Once it is the saved one again there is nothing to try, except the button that failed.
  const again = () => { if (open) keep(); else if (failed?.button) void save(failed.button === "clear" ? null : balanceMinor, failed.button); };
  const source = saving ? "Saving…" : open ? (read.ok ? "Not saved yet" : null) : proof ? sourceOf(proof) : null;
  // Only the type says that an account is a debt, never its name.
  const hint = owed ? (read.ok && value !== null && text ? `Kept as ${money(value)}, as Actual shows a debt` : null) : !account.accountClass && balanceMinor < 0 ? <>Use Actual&apos;s sign, with a minus for what you owe, or <Link href="/accounts" className="underline underline-offset-2">set its type</Link></> : null;
  const [status, label] = value === null ? (["not-applicable", "Not entered"] as const) : open || saving ? (["not-applicable", "Not saved yet"] as const) : difference === 0 ? (["passed", "Verified"] as const) : (["review", "Not matched"] as const);
  const ways = waysOf(account, span), notes = !read.ok ? <span className="text-destructive">{read.message}</span> : failed && (open || failed.button) ? <span role="alert" className="text-destructive">Not saved: {failed.message} <Button size="xs" variant="outline" onClick={again}>Try again</Button></span> : hint;
  return <>
    <tr hidden={hidden}>
      <td className="min-w-28">{account.name}</td><td className={number}>{money(balanceMinor)}</td><td className={cn(number, "text-muted-foreground")}>{money(balanceMinor - clearedMinor)}</td>
      <td className="text-right"><Input ref={(el) => { const all = fields.current; if (el) all.set(account.id, el); else all.delete(account.id); }} value={text} onChange={(e) => type(e.target.value)} onBlur={keep} onKeyDown={(e) => { if (e.key === "Enter") keep(); if (e.key === "Escape" && open) { e.stopPropagation(); type(null); } }} inputMode="decimal" className="ml-auto h-7 w-28 text-right text-[13px] tabular-nums"
        placeholder={proof?.source === "reconciliation" ? money(owed ? 0 - proof.amountMinor : proof.amountMinor) : owed ? "Amount owed" : "Enter balance"} aria-label={`${owed ? "Amount owed" : "Bank closing balance"}, ${account.name}`} aria-invalid={!read.ok} aria-describedby={noteId} /></td>
      <td className={cn(number, difference && cn("font-semibold", TONE.look))}>{difference === null ? "-" : money(difference)}</td><td><StatusBadge status={status} label={label} /></td><td className="text-xs text-muted-foreground">{source === "Entered by you" ? <span className="whitespace-nowrap"><span className="hidden @4xl:inline">Entered by you</span><span className="@4xl:hidden">By you</span></span> : source ?? "-"}</td>
      <td><span className="flex justify-end"><FixIcon icon={ClipboardCheck} fix={ways.reconcile} about={account.name} onFix={onFix} /><FixIcon icon={List} fix={ways.month} about={account.name} onFix={onFix} /><FixIcon icon={CircleDashed} fix={ways.uncleared} about={account.name} onFix={onFix} /><FixIcon icon={History} fix={ways.earlier} about={account.name} onFix={onFix} />
        {proof?.source === "manual" && !open ? <Button size="icon-xs" variant="ghost" disabled={saving} aria-label={`Clear the balance entered for ${account.name}`} title="Clear the balance entered" onClick={() => void save(null, "clear")}><X /></Button>
          : <Button size="icon-xs" variant="ghost" disabled={saving || open || !!proof} aria-label={`Same as Actual: ${account.name}`} title={`Same as Actual: the bank shows ${money(balanceMinor)} too`} onClick={() => void save(balanceMinor, "same")}><Equal /></Button>}</span></td>
    </tr>
    {/* A line of its own, only where there is something to say. */}
    {notes && <tr hidden={hidden} className="border-t-0!"><td colSpan={8} className="pt-0!"><span id={noteId} className="text-xs text-muted-foreground">{notes}</span></td></tr>}
  </>;
}
