"use client";

import { useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Check, Pencil, Plus, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { PILL_GROUP_CLASS, PillGroup, pillClass } from "@/components/ui/pill-group";
import { Switch } from "@/components/ui/switch";
import { getTransport } from "@/lib/actual";
import type { SyncSourceTransaction } from "@/lib/actual/transport";
import type { AccountDirectory } from "@/lib/assets-debt/actual/ledgerPort";
import { contractSchedule } from "@/lib/assets-debt/tracking/plan";
import { describeRule } from "@/lib/transactions/conditions";
import type { DebtPaymentRule } from "@/lib/app-db/debtTrackingRepository";
import { selectActiveInstance, useConnectionStore } from "@/store/connection";
import { useTransactionReference } from "@/components/transactions/useTransactionReference";
import { cn } from "@/lib/utils";
import { formatAmount } from "../../lib/money";
import { addOffset, offsetEvents, offsetOpeningBalance, reconcileTrackingComponents, simulationToModel, switchToDayByDay, updateOffset, type SaveIssue, type SimOffset, type SimulationState, type TrackingComponent, type TrackingState } from "../../lib/simulatorModel";
import { offsetRemovalPrompt, requestOffsetRemoval, type PendingOffsetRemoval } from "../simulator/offsetRemoval";
import { AddOffsetAccountsDialog } from "./AddOffsetAccountsDialog";
import { DEBT_TYPE_OPTIONS } from "../../lib/vocabulary";
import { AccountField, CategoryField, DateField, IntegerField, MoneyField, SelectField, TextField } from "../fields";

/**
 * Link to Actual (design spec 06 §7.1): the loan's account, how repayments are found, how interest is recorded, and
 * where tracking starts. Prefilled from a scan of the loan account, with the evidence beside the form. Saved with the
 * loan by the header's Save; saving never writes to Actual.
 */

const dt = (iso: string) => new Date(`${iso}T00:00:00Z`).toLocaleDateString("en-GB", { day: "2-digit", month: "short", year: "numeric", timeZone: "UTC" });
const RECEIVABLE = "loan-receivable";
/** When the schedule assumes a Missing installment is paid (an installment still within the grace days: today). */
const OVERDUE_CATCH_UP_OPTIONS = [
  { value: "next-installment", label: "With the next installment" },
  { value: "right-away", label: "Right away" },
];

/** One step of the page. Every step after the first is set off by a thin line above it. */
function Section({ n, done, title, lead, optional, children }: { n: string; done?: boolean; title: string; lead?: string; /** Shown as a small "Optional" tag beside the title. */ optional?: boolean; children: React.ReactNode }) {
  return (
    <section className="grid grid-cols-[28px_minmax(0,1fr)] gap-x-3 border-t border-border pt-5 first-of-type:border-t-0 first-of-type:pt-0">
      <span aria-hidden className={cn("mt-0.5 flex size-6 items-center justify-center rounded-full border text-xs font-semibold", done && "border-transparent bg-emerald-600 text-white dark:bg-emerald-500")}>{done ? <Check className="size-3.5" /> : n}</span>
      <div className="flex min-w-0 flex-col gap-2">
        <div><div className="flex items-baseline gap-2"><h2 className="text-sm font-semibold">{title}</h2>{optional ? <span className="text-[11px] text-muted-foreground">Optional</span> : null}</div>{lead ? <p className="text-xs text-muted-foreground">{lead}</p> : null}</div>
        {children}
      </div>
    </section>
  );
}

/** What the loan account already holds, to explain and prefill the defaults. */
export type Scan = {
  rows: SyncSourceTransaction[];
  openingRow: SyncSourceTransaction | null;
  transfersIn: number;
  lenderCharges: number;
  firstDate: string | null;
};

export function scanLoanAccount(rows: SyncSourceTransaction[], loanStart: string): Scan {
  const sorted = [...rows].filter((r) => !r.isChild).sort((a, b) => a.date.localeCompare(b.date));
  // The row that brings the loan into the account is its first: a transfer of the loan, or an opening balance.
  // A later row that adds to the debt is a draw or a charge, never the opening.
  const openingRow = sorted[0] && sorted[0].amount < 0 ? sorted[0] : null;
  const after = openingRow?.date ?? loanStart;
  return {
    rows: sorted, openingRow,
    transfersIn: sorted.filter((r) => r.amount > 0 && r.transferId).length,
    lenderCharges: sorted.filter((r) => r.amount < 0 && !r.transferId && r !== openingRow && r.date > after).length,
    firstDate: sorted[0]?.date ?? null,
  };
}

/** Resolve the displayed default and reject a start that no longer belongs to the schedule. */
export function resolveTrackingStart(sim: SimulationState, tracking: TrackingState, useDefault: boolean): TrackingState | null {
  if (!tracking.liabilityAccountId || sim.shape !== "term-loan" || tracking.direction !== "owed-by-me") return tracking;
  if (tracking.trackingStartDueDate === null && !useDefault) return tracking;
  const built = simulationToModel(sim);
  if (!built.ok) return null;
  const schedule = contractSchedule(built.model, "2200-01-01");
  if (!schedule.ok || !schedule.dues.length) return null;
  const date = tracking.trackingStartDueDate === null ? schedule.dues[0].date : tracking.trackingStartDueDate;
  return schedule.dues.some((due) => due.date === date) ? { ...tracking, trackingStartDueDate: date } : null;
}

export function LinkToActual({ sim, setSimulation, tracking, setTracking, directory, issues, rules, onEditRules, saved, readOnly = false }: {
  sim: SimulationState; /** Changes the calculation (an offset's "track from Actual"); absent when read-only. */ setSimulation?: (sim: SimulationState) => void;
  tracking: TrackingState; setTracking: (t: TrackingState) => void; directory: AccountDirectory | undefined; issues: SaveIssue[];
  /** Payment rules (saved separately), or null for a loan not saved yet. */ rules: DebtPaymentRule[] | null; onEditRules: () => void;
  /** The loan is saved, so a lender statement can be recorded for it. */ saved: boolean;
  readOnly?: boolean;
}) {
  const connection = useConnectionStore(selectActiveInstance);
  const set = (patch: Partial<TrackingState>) => setTracking({ ...tracking, ...patch });
  const issue = (field: string) => issues.find((i) => i.field === field)?.message;
  const digits = sim.minorDigits;
  const money = (minor: number) => formatAmount(minor, digits);
  const loan = directory?.accounts.find((a) => a.id === tracking.liabilityAccountId) ?? null;
  const scanQuery = useQuery({
    queryKey: ["assets-debt", "loan-scan", connection?.id, tracking.liabilityAccountId],
    queryFn: () => getTransport(connection!).listTransactionsForSync({ accountId: tracking.liabilityAccountId! }),
    enabled: !!connection && !!tracking.liabilityAccountId,
    staleTime: 60_000,
  });
  const built = useMemo(() => simulationToModel(sim), [sim]);
  const dues = useMemo(() => {
    if (!built.ok) return [];
    const run = contractSchedule(built.model, "2200-01-01");
    return run.ok ? run.dues : [];
  }, [built]);
  const scan = useMemo(() => (scanQuery.data && built.ok ? scanLoanAccount(scanQuery.data, built.model.terms.openingDate) : null), [scanQuery.data, built]);
  // The suggested start: the first installment after an opening balance well after the loan began; otherwise the first.
  const suggested = useMemo(() => {
    if (!dues.length || !built.ok) return null;
    const opening = scan?.openingRow?.date;
    const late = opening && Date.parse(opening) - Date.parse(built.model.terms.openingDate) > 31 * 86_400_000;
    return late ? dues.find((d) => d.date >= opening) ?? dues[0] : dues[0];
  }, [dues, scan, built]);
  const start = dues.find((d) => d.date === tracking.trackingStartDueDate) ?? null;
  const chosen = start ?? (!readOnly && tracking.trackingStartDueDate === null && tracking.liabilityAccountId ? dues[0] : null);
  useEffect(() => {
    if (!readOnly && tracking.liabilityAccountId && tracking.trackingStartDueDate === null && dues[0] && sim.shape === "term-loan" && tracking.direction === "owed-by-me") {
      setTracking({ ...tracking, trackingStartDueDate: dues[0].date });
    }
  }, [tracking, setTracking, dues, sim.shape, readOnly]);
  const before = chosen ? dues[chosen.no - 2] ?? null : null;
  const calculatedOpening = chosen && built.ok ? (before ? before.balanceAfterMinor : built.model.terms.openingPrincipalMinor) : null;
  // Each row counts once, as in the tracking plan: a transfer into the account after the previous installment is a
  // payment of a tracked installment (possibly made early), not part of the opening.
  const windowFrom = before?.date ?? (built.ok ? built.model.terms.openingDate : "");
  const actualOpening = scan && chosen
    ? -scan.rows.filter((r) => (r.date < chosen.date || r === scan.openingRow) && !(r.amount > 0 && r.transferId && r.date > windowFrom)).reduce((s, r) => s + r.amount, 0)
    : null;
  const statement = tracking.openingStatementDraft;
  /**
   * A draft is a scenario and records no lender statement. A draft that this save activates (named, loan account chosen, every
   * offset linked) is the exception: its statement is recorded in that same save.
   */
  const activatesOnSave = !!tracking.name.trim() && !!tracking.liabilityAccountId && sim.offsets.every((o) => !!tracking.offsetAccountMap[o.placeholderAccountId]);
  const statementAllowed = saved && (tracking.status !== "draft" || activatesOnSave);
  // Unlinking an offset after typing a statement would leave it to be dropped by a draft save: it goes back to the calculated balance.
  useEffect(() => {
    if (!readOnly && saved && statement && !statementAllowed) setTracking({ ...tracking, openingStatementDraft: null, openingObservationId: null });
  }, [readOnly, saved, statement, statementAllowed, tracking, setTracking]);
  const opening = statement ? statement.principalMinor : calculatedOpening;
  const difference = opening !== null && actualOpening !== null ? actualOpening - opening : null;
  const tolerance = tracking.driftToleranceMinor ?? 10 ** digits;
  const components = reconcileTrackingComponents(sim, tracking);
  const setComponent = (key: string, patch: Partial<TrackingComponent>) => set({ components: components.map((c) => (c.key === key ? { ...c, ...patch } : c)) });
  const interest = components.find((c) => c.economicKind === "interest");
  const fees = components.filter((c) => c.economicKind !== "principal" && c.economicKind !== "interest" && c.economicKind !== "draw");
  const lenderCharged = tracking.lenderPattern === "separate-interest";
  const termLoan = sim.shape === "term-loan" && tracking.direction === "owed-by-me";
  const accountProps = { accounts: directory?.accounts ?? [], closed: "disable", allowNone: true, noneLabel: "Not chosen yet", placeholder: "Choose the loan account" } as const;
  const categoryProps = { categories: directory?.categories ?? [], side: "expense", hidden: "exclude", allowNone: true, placeholder: "Choose a category" } as const;
  const [startMode, setStartMode] = useState<"number" | "date">("number");
  const noOffBudget = directory && !directory.accounts.some((a) => a.offBudget && !a.closed);
  const ref = useTransactionReference();
  const [adding, setAdding] = useState(false);
  const [pendingRemoval, setPendingRemoval] = useState<PendingOffsetRemoval | null>(null);
  // Rebuilt from the simulation on screen, so a saved loan reloaded meanwhile is never overwritten by an older one.
  const confirm = pendingRemoval && setSimulation ? offsetRemovalPrompt(sim, pendingRemoval, setSimulation) : null;
  const map = tracking.offsetAccountMap;
  const linkedTo = (o: SimOffset) => map[o.placeholderAccountId] || null;
  const used = new Set(sim.offsets.flatMap((o) => (linkedTo(o) ? [linkedTo(o)!] : [])));
  const daily = sim.profile.accrual !== "per-period";
  const positionName = (i: number) => (sim.offsets.length > 1 ? `Offset account ${i + 1}` : "Offset account");
  /**
   * Link an offset. Linking one that has nothing simulated yet (zero balance, no events) on a day-by-day loan also
   * turns on reading its balance from Actual: that is almost always why it is being linked, and nothing is lost.
   */
  const linkOffset = (o: SimOffset, accountId: string) => {
    // Clearing the account removes the entry, so a draft that is unlinked again compares equal to its saved state.
    const { [o.placeholderAccountId]: _previous, ...rest } = map;
    void _previous;
    set({ offsetAccountMap: accountId ? { ...rest, [o.placeholderAccountId]: accountId } : rest });
    const untouched = !offsetEvents(sim, o).length && (offsetOpeningBalance(sim, o)?.amountMinor ?? 0) === 0;
    if (accountId && !linkedTo(o) && daily && untouched && !o.useActualBalance && setSimulation) setSimulation(updateOffset(sim, o.key, { useActualBalance: true }));
  };
  const addAccounts = (accountIds: string[]) => {
    if (!setSimulation) return;
    let next = sim;
    const nextMap = { ...map };
    for (const accountId of accountIds) {
      const added = addOffset(next, { useActualBalance: true });
      next = added.sim;
      nextMap[added.offset.placeholderAccountId] = accountId;
    }
    setSimulation(daily ? next : switchToDayByDay(next));
    set({ offsetAccountMap: nextMap });
  };

  if (!termLoan) {
    return <p className="m-4 rounded-md border px-3 py-2 text-sm text-muted-foreground">Only loans you owe with a repayment schedule can be tracked in Actual. This loan stays a calculation in Terms &amp; Schedule.</p>;
  }

  return (
    <div className="grid min-h-0 flex-1 grid-cols-1 overflow-auto xl:grid-cols-[minmax(0,1fr)_440px]">
      <div className="flex flex-col gap-5 px-6 py-5">
        <Section n="1" done={!!loan?.offBudget && !!tracking.name.trim() && sim.offsets.every((o) => !!tracking.offsetAccountMap[o.placeholderAccountId])} title="Loan and its account" lead="The off-budget Actual account that holds this debt. One loan per account.">
          <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
            <TextField label="Name" value={tracking.name} onChange={(v) => set({ name: v })} issue={issue("name")} placeholder="Home loan" />
            <SelectField label="Kind of loan" value={tracking.debtType} options={DEBT_TYPE_OPTIONS.filter((o) => o.value !== RECEIVABLE && o.value !== "heloc")} onChange={(v) => set({ debtType: v as TrackingState["debtType"] })} />
            <AccountField {...accountProps} label="Loan account" filter={(a: { offBudget?: boolean }) => !!a.offBudget} value={tracking.liabilityAccountId ?? ""} onChange={(v) => set({ liabilityAccountId: v || null, trackingStartDueDate: v ? dues[0]?.date ?? null : null })} issue={issue("liabilityAccountId")} hint={noOffBudget ? "There is no off-budget account yet. Create one in Accounts, then choose it here." : "Off-budget accounts only: Actual keeps a loan off the budget."} />
          </div>
          {sim.minorDigits !== 2 ? <p role="note" className="rounded-md border border-amber-300 bg-amber-50/60 px-3 py-2 text-xs text-amber-900 dark:border-amber-900 dark:bg-amber-950/20 dark:text-amber-200">Tracking in Actual works with 2-decimal currencies for now; this loan uses {sim.minorDigits}. Its calculation in Terms &amp; Schedule is not affected.</p> : null}
          {sim.profile.accrual === "per-period" && tracking.liabilityAccountId && setSimulation ? (
            <div role="note" className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-border bg-muted/40 px-3 py-2 text-xs">
              <p className="min-w-0 flex-1">
                This loan works out interest once per repayment period. Payments made between repayment dates, which are normal when a loan is tracked from Actual, cannot be followed that way.
                Calculating day by day can; if your lender works interest out per period, the figures may differ slightly from its statements. Nothing is saved until you save the loan.
              </p>
              <Button type="button" size="sm" variant="outline" onClick={() => setSimulation(switchToDayByDay(sim))}>Calculate interest day by day</Button>
            </div>
          ) : null}
          {sim.offsets.length || setSimulation ? (
            <div role="group" aria-labelledby="offset-accounts-heading" className="flex flex-col gap-2 border-t border-border pt-3">
              <div>
                <h3 id="offset-accounts-heading" className="text-xs font-semibold">Offset accounts</h3>
                <p className="text-xs text-muted-foreground">{sim.offsets.length ? "The Actual account behind each offset. Optional while the loan is a draft; required before it can be saved as a live loan. Their terms are set in Terms & Schedule." : "None. Add the accounts whose balances reduce the interest on this loan."}</p>
              </div>
              {sim.offsets.map((o, i) => {
                const name = positionName(i);
                const accountId = linkedTo(o);
                const accountName = directory?.accounts.find((a) => a.id === accountId)?.name;
                const serverIssues = issues.filter((x) => x.field.startsWith(`offsets.${i}.`)).map((x) => x.message);
                return (
                  <div key={o.key} className="grid grid-cols-1 items-end gap-3 md:grid-cols-[minmax(0,1fr)_minmax(0,2fr)_auto]">
                    <AccountField {...accountProps} placeholder="Choose the offset account" label={name} value={accountId ?? ""} exclude={[tracking.liabilityAccountId, ...[...used].filter((id) => id !== accountId)]}
                      onChange={(v) => linkOffset(o, v)} issue={issue(`offset:${o.key}`)} />
                    <label className="flex min-h-8 items-center justify-between gap-3 text-xs">
                      <span><span className="font-medium">Track offset balance from Actual</span><span className="block text-muted-foreground">{!accountId ? "Choose the account first." : o.useActualBalance ? "Terms & Schedule reads this account's balances from Actual. Nothing is written." : "Off: the balance is simulated in Terms & Schedule."}</span></span>
                      <Switch aria-label={`Track ${name.toLowerCase()} balance from Actual`} checked={o.useActualBalance} disabled={!setSimulation || (!accountId && !o.useActualBalance)}
                        onCheckedChange={(checked) => setSimulation?.(updateOffset(sim, o.key, { useActualBalance: checked }))} />
                    </label>
                    {setSimulation ? <Button type="button" variant="ghost" size="icon-sm" aria-label={`Remove ${accountName ?? name.toLowerCase()}`} onClick={() => setPendingRemoval(requestOffsetRemoval(sim, { key: o.key, name: accountName ?? name }, setSimulation))}><Trash2 aria-hidden /></Button> : <span />}
                    {serverIssues.length ? <p className="text-[11px] font-medium text-destructive md:col-span-3">{serverIssues.join("; ")}</p> : null}
                  </div>
                );
              })}
              {setSimulation ? <Button type="button" size="sm" variant="outline" className="self-start" onClick={() => setAdding(true)}><Plus aria-hidden />Add offset accounts</Button> : null}
            </div>
          ) : null}
        </Section>

        <Section n="2" done={!!loan} title="Repayments" lead="Transfers into the loan account count automatically. Add a payment rule only for repayments recorded as an expense in a bank account.">
          <div className="flex flex-wrap items-center gap-2">
            {rules === null ? <p className="text-xs text-muted-foreground">Payment rules can be added once the loan is saved.</p>
              : rules.length === 0 ? <p className="text-xs text-muted-foreground">No payment rules. {scan && scan.transfersIn === 0 ? "No transfers into the loan account were found yet, so you may need one." : null}</p>
                : <ul className="flex min-w-0 flex-1 flex-col gap-1 text-xs">{rules.map((r) => <li key={r.id} className="truncate rounded-md border px-2 py-1.5"><span className="font-medium">{r.name}</span><span className="text-muted-foreground"> · {describeRule(r, ref.names)}</span></li>)}</ul>}
            {rules !== null ? <Button type="button" size="sm" variant="outline" onClick={onEditRules}><Pencil className="size-3.5" aria-hidden />{rules.length ? "Edit rules" : "Add a rule"}</Button> : null}
          </div>
        </Section>

        <Section n="3" done={!!interest?.categoryId} title="Interest" lead="How repayment interest is recorded in Actual.">
          <div role="radiogroup" aria-label="How interest is recorded" className={cn(PILL_GROUP_CLASS, "h-8 w-fit flex-wrap items-center")}>
            {([["embedded-interest", "Split each repayment"], ["separate-interest", "Lender charges interest into the loan account"]] as const).map(([value, label]) => {
              const disabled = value === "separate-interest" && !lenderCharged && !(scan && scan.lenderCharges > 0);
              return <button key={value} type="button" role="radio" aria-checked={tracking.lenderPattern === value} disabled={disabled} title={disabled ? "Needs the lender's own interest rows in the loan account" : undefined}
                onClick={() => set({ lenderPattern: value })} className={cn(pillClass(tracking.lenderPattern === value), "disabled:pointer-events-none disabled:opacity-50")}>{label}</button>;
            })}
          </div>
          <p className="text-xs text-muted-foreground">{lenderCharged ? "Repayments stay whole transfers; the lender's interest rows in the loan account carry the interest." : "Bench finds existing splits in Actual for you to review, edit and compare with its calculation. You can also review and split unsplit repayments."}</p>
          {!lenderCharged ? (
            <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-4">
              <CategoryField {...categoryProps} label="Interest category" value={interest?.categoryId ?? ""} onChange={(v) => interest && setComponent(interest.key, { categoryId: v || null })} issue={issue("config.components.1.categoryId")} />
              <CategoryField {...categoryProps} label="Loan payment category" value={tracking.loanPaymentCategoryId ?? ""} onChange={(v) => set({ loanPaymentCategoryId: v || null })} issue={issue("loanPaymentCategoryId")} hint="Actual needs a category on a transfer from a budget account to an off-budget one." />
              <TextField label="Added to the interest line" value={tracking.interestNoteSuffix} onChange={(v) => set({ interestNoteSuffix: v })} hint={`Example: ${["Mortgage payment", tracking.interestNoteSuffix.trim()].filter(Boolean).join(" ")}`} />
              <TextField label="Added to the principal line" value={tracking.principalNoteSuffix} onChange={(v) => set({ principalNoteSuffix: v })} placeholder="Nothing" hint="Each line keeps the payment's own Notes first." />
              {fees.map((f) => <CategoryField key={f.key} {...categoryProps} label={`${f.label || "Fee"} category`} value={f.categoryId ?? ""} onChange={(v) => setComponent(f.key, { categoryId: v || null })} />)}
            </div>
          ) : null}
        </Section>

        <Section n="4" done={!!start} title="Tracking start" lead="Choose the first repayment Bench should track. Earlier repayments are assumed paid as scheduled and are not matched or reported missing.">
          {!dues.length ? <p className="text-xs text-muted-foreground">Complete Terms &amp; Schedule first: the installments come from the loan&apos;s terms.</p> : (
            <>
              <div className="grid grid-cols-1 items-end gap-3 md:grid-cols-4">
                <div className="flex flex-col gap-1 text-xs">
                  <span className="text-muted-foreground">Choose the first installment by</span>
                  <PillGroup<"number" | "date"> className="h-8 w-fit items-center" value={startMode} onChange={setStartMode} options={[{ value: "number", label: "Installment no." }, { value: "date", label: "Due date" }]} />
                </div>
                {startMode === "number"
                  ? <IntegerField label="First installment" min={1} suffix={`of ${dues.length}`} issue={issue("trackingStartDueDate") ?? (tracking.trackingStartDueDate !== null && !start ? "Choose an installment in the current schedule" : undefined)} value={chosen?.no ?? null} onChange={(n) => set({ trackingStartDueDate: n && dues[n - 1] ? dues[n - 1].date : "" })} />
                  : <DateField label="First installment on or after" issue={issue("trackingStartDueDate") ?? (tracking.trackingStartDueDate !== null && !start ? "Choose an installment in the current schedule" : undefined)} value={chosen?.date ?? ""} onChange={(d) => set({ trackingStartDueDate: dues.find((x) => x.date >= d)?.date ?? "" })} />}
                <div className="flex flex-col gap-1 text-xs">
                  <span className="text-muted-foreground">{startMode === "number" ? `Due on (installments 1 to ${dues.length})` : "Installment"}</span>
                  <span className="flex h-8 items-center font-medium">{chosen ? (startMode === "number" ? dt(chosen.date) : `No. ${chosen.no} of ${dues.length}`) : "-"}</span>
                </div>
                <div className="flex h-8 items-center">
                  {suggested && suggested.no > 1 && chosen?.no !== suggested.no ? <Button type="button" size="sm" variant="outline" onClick={() => set({ trackingStartDueDate: suggested.date })}>Use installment {suggested.no}</Button> : null}
                </div>
              </div>
              {suggested && suggested.no > 1 && scan?.openingRow ? <p className="text-xs text-muted-foreground">{`Your loan account starts with ${scan.openingRow.transferId ? "the loan" : "an opening balance"} on ${dt(scan.openingRow.date)}. Suggested start: installment ${suggested.no} (${dt(suggested.date)}).`}{chosen?.no === suggested.no ? " Suggested start selected." : ""}</p> : null}
              {chosen ? (
                <>
                  <fieldset className="flex flex-col gap-2">
                    <legend className="text-sm font-medium">Starting balance</legend>
                    <p className="text-xs text-muted-foreground">Choose the balance owed before tracking begins.</p>
                    <div className="grid grid-cols-1 gap-2 md:grid-cols-2">
                      <label className={cn("flex cursor-pointer items-start gap-2 rounded-lg border px-3 py-2 text-xs", !statement && "border-primary bg-accent/40")}>
                        <input type="radio" name="starting-balance" checked={!statement} onChange={() => set({ openingStatementDraft: null, openingObservationId: null })} className="mt-1 accent-primary" />
                        <span><span className="block text-sm font-medium">Use calculated balance{calculatedOpening !== null ? ` · ${money(calculatedOpening)}` : ""}</span><span className="text-muted-foreground">{chosen.no === 1 ? "The original loan amount." : "Based on the loan terms and earlier repayments paid as scheduled."}</span></span>
                      </label>
                      <div className={cn("rounded-lg border px-3 py-2 text-xs", statement && "border-primary bg-accent/40", !statementAllowed && "opacity-60")}>
                        <label className={cn("flex items-start gap-2", statementAllowed ? "cursor-pointer" : "cursor-not-allowed")}>
                          <input type="radio" name="starting-balance" checked={!!statement} disabled={!statementAllowed} onChange={() => set({ openingStatementDraft: statement ?? { date: before?.date ?? chosen.date, principalMinor: calculatedOpening ?? 0 } })} className="mt-1 accent-primary" />
                          <span><span className="block text-sm font-medium">Use a lender statement</span><span className="text-muted-foreground">{!saved ? "Save the loan first to enter a statement." : statementAllowed ? "Enter the date and balance from your statement." : "A draft uses the calculated balance. Make the loan active to enter a statement."}</span></span>
                        </label>
                        {statement ? <div className="mt-3 grid grid-cols-1 gap-3 md:grid-cols-2">
                          <DateField label="Statement date" value={statement.date} onChange={(d) => set({ openingStatementDraft: { ...statement, date: d } })} issue={statement.date > chosen.date ? "The statement must be on or before the first tracked installment" : undefined} />
                          <MoneyField label="Principal owed on that date" valueMinor={statement.principalMinor} minorDigits={digits} fixedDecimals onChange={(m) => set({ openingStatementDraft: { ...statement, principalMinor: m ?? 0 } })} />
                        </div> : null}
                      </div>
                    </div>
                  </fieldset>
                  <dl className="grid grid-cols-3 divide-x rounded-lg border text-sm">
                    <div className="px-3 py-2"><dt className="text-xs text-muted-foreground">Starting balance</dt><dd className="text-base font-semibold tabular-nums">{opening === null ? "-" : money(opening)}</dd></div>
                    <div className="px-3 py-2"><dt className="text-xs text-muted-foreground">Actual account balance before installment {chosen.no}</dt><dd className="text-base font-semibold tabular-nums">{actualOpening === null ? (scanQuery.isLoading ? "Reading…" : "-") : money(actualOpening)}</dd></div>
                    <div className="px-3 py-2"><dt className="text-xs text-muted-foreground">Difference</dt><dd className={cn("text-base font-semibold tabular-nums", difference !== null && Math.abs(difference) > tolerance && "text-amber-700 dark:text-amber-400")}>{difference === null ? "-" : money(difference)}</dd></div>
                  </dl>
                  {statement && calculatedOpening !== null && Math.abs(calculatedOpening - statement.principalMinor) > tolerance ? (
                    <p className="text-xs text-muted-foreground">
                      The original schedule expected {money(calculatedOpening)} by then, so {calculatedOpening > statement.principalMinor
                        ? <>you&apos;ve repaid about {money(calculatedOpening - statement.principalMinor)} more principal than scheduled before tracking.</>
                        : <>about {money(statement.principalMinor - calculatedOpening)} less principal than scheduled was repaid before tracking.</>}
                    </p>
                  ) : null}
                  {difference !== null ? <p className="text-xs text-muted-foreground">{difference === 0 ? "Balances match." : Math.abs(difference) <= tolerance ? "Within your tolerance: no adjustment needed." : `Above the tolerance of ${money(tolerance)}. Repayments will offer an opening adjustment of ${money(Math.abs(difference))} to review and apply or skip.`}</p> : null}
                </>
              ) : null}
            </>
          )}
        </Section>

        <Section n="–" title="Advanced" optional>
          <div className="grid grid-cols-1 gap-3 md:grid-cols-4">
            <MoneyField label="Ignore differences up to" valueMinor={tolerance} minorDigits={digits} fixedDecimals onChange={(m) => set({ driftToleranceMinor: m })} hint="In a payment amount or the loan balance (rounding)." />
            <IntegerField label="Mark missing after" suffix="days late" value={tracking.missingGraceDays} onChange={(n) => set({ missingGraceDays: n ?? 5 })} hint="With no payment found. A later payment is still matched." />
            <SelectField label="Assume a missing installment is paid" value={tracking.overdueCatchUp} options={OVERDUE_CATCH_UP_OPTIONS} onChange={(v) => set({ overdueCatchUp: v as TrackingState["overdueCatchUp"] })} hint="For the schedule and forecasts only. Until then it shows as overdue." />
          </div>
        </Section>
      </div>

      <aside aria-label="What Bench found in Actual" className="flex flex-col gap-3 border-l px-5 py-5 text-xs">
        <h2 className="text-sm font-semibold">What Bench found in Actual</h2>
        {!loan ? <p className="text-muted-foreground">Choose the loan account to see what it holds.</p>
          : scanQuery.isLoading ? <p className="text-muted-foreground">Reading {loan.name}…</p>
            : scanQuery.isError ? <div className="flex flex-col gap-2"><p className="text-destructive">{scanQuery.error instanceof Error ? scanQuery.error.message : "The account could not be read."}</p><Button size="sm" variant="outline" className="w-fit" onClick={() => void scanQuery.refetch()}>Retry</Button></div>
              : scan ? (
                <ul className="flex list-disc flex-col gap-2 pl-4">
                  <li>{scan.rows.length} transactions in {loan.name}{scan.firstDate ? `, the first on ${dt(scan.firstDate)}` : ""}.</li>
                  {scan.openingRow ? <li>{scan.openingRow.transferId ? "The loan arrived as a transfer of" : "An opening balance of"} {money(-scan.openingRow.amount)} on {dt(scan.openingRow.date)}.</li> : <li>The account does not start with the loan: Bench compares from the first tracked installment.</li>}
                  <li>{scan.transfersIn ? `${scan.transfersIn} transfers into the loan account: these count as repayments by themselves.` : "No transfers into the loan account. If repayments are expenses in a bank account, add a payment rule."}</li>
                  <li>{scan.lenderCharges ? `${scan.lenderCharges} rows charged into the account after the opening: the lender may charge interest there.` : "No rows charged by the lender, so interest is split from each repayment."}</li>
                </ul>
              ) : null}
        <h3 className="mt-2 text-sm font-semibold">What happens next</h3>
        <ul className="flex list-disc flex-col gap-2 pl-4 text-muted-foreground">
          <li>Repayments lists each installment from the tracking start, with Apply on the ones to record.</li>
          <li>Each Apply is one write to Actual. Nothing is written until you Apply.</li>
        </ul>
      </aside>
      <AddOffsetAccountsDialog open={adding} onOpenChange={setAdding} directory={directory} used={used} digits={digits} needsDaily={!daily} onAdd={addAccounts} />
      <ConfirmDialog open={confirm !== null} onOpenChange={(open) => !open && setPendingRemoval(null)} state={confirm} />
    </div>
  );
}
