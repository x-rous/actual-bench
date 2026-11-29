"use client";

import { useRef, useState } from "react";
import { ChevronDown, ChevronRight, Plus, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { cn } from "@/lib/utils";
import { bpsToFraction, formatAmount, fractionToBps } from "../../lib/money";
import { addOffset, firstEligibleFundingRepaymentDate, isOffsetAssumptionKind, offsetNames, offsetOpeningBalance, setOffsetOpeningBalance, simKey, updateOffset, type SimComponent, type SimOffset, type SimulationState } from "../../lib/simulatorModel";
import type { OffsetTracking } from "../../lib/useOffsetHistory";
import { OFFSET_BASIS_OPTIONS, REPAYMENT_FREQUENCY_OPTIONS, REVOLVING_MODEL_OPTIONS } from "../../lib/vocabulary";
import { DateField, FeatureSwitch, IntegerField, MoneyField, PercentField, ReadOnlyField, SelectField } from "../fields";
import { offsetRemovalPrompt, requestOffsetRemoval, type PendingOffsetRemoval } from "./offsetRemoval";
import { ConfigurationSection } from "./ConfigurationSection";
import { InterestOnlyControl } from "./InterestOnlyControl";

/**
 * Optional features (P1.3b T206; FR-220). Each appears only when switched on
 * or relevant. A feature switched off keeps its values here (UI state) so
 * switching it back restores them, but contributes nothing to the model.
 * Anything the period-by-period calculation cannot represent goes through
 * `propose`, which asks before switching to day-by-day (O1).
 */

/** What Link to Actual knows about the offsets: linked account names by placeholder id, and a way to go and link the rest. */
export type OffsetAccounts = { names: Record<string, string>; onLink?: () => void };

type Props = {
  sim: SimulationState; change: (next: SimulationState) => void; propose: (next: SimulationState) => void;
  /** Absent outside a loan workspace (no Link to Actual): offsets are then named by position and show no link status. */
  accounts?: OffsetAccounts;
  /** Actual balance history of the offsets tracked from Actual. */
  history?: OffsetTracking;
};


export function FeatureControls({ sim, change, propose, accounts, history }: Props) {
  const [stash, setStash] = useState<{ offsets: SimOffset[]; offsetEvents: SimulationState["assumptions"]; components: SimComponent[] }>({ offsets: [], offsetEvents: [], components: [] });
  const [feesOpen, setFeesOpen] = useState(false);
  const [offsetAdvancedOpen, setOffsetAdvancedOpen] = useState(false);
  const derivedRepayment = useRef<SimulationState["profile"]["repaymentDerivation"]>(
    sim.profile.repaymentDerivation === "contractual-fixed" || sim.profile.repaymentDerivation === "lender-provided"
      ? "annuity-at-payment-frequency"
      : sim.profile.repaymentDerivation,
  );
  const [openOffset, setOpenOffset] = useState<string | null>(null);
  const [pendingRemoval, setPendingRemoval] = useState<PendingOffsetRemoval | null>(null);
  const confirm = pendingRemoval ? offsetRemovalPrompt(sim, pendingRemoval, change) : null;
  const names = offsetNames(sim, accounts?.names);
  const nameOf = (o: SimOffset) => names.get(o.placeholderAccountId) ?? "Offset account";
  const multiple = sim.offsets.length > 1;
  // One offset is always open; with several, one at a time so the list stays a list.
  const openKey = multiple ? openOffset : sim.offsets[0]?.key ?? null;
  const fundingOffset = sim.offsets.find((item) => item.fundScheduledRepayments) ?? null;
  const firstEligibleFundingDate = fundingOffset ? firstEligibleFundingRepaymentDate(sim, fundingOffset) : null;
  const money = (minor: number) => formatAmount(minor, sim.minorDigits);

  const toggleOffset = (on: boolean) => {
    if (!on) {
      setStash((s) => ({ ...s, offsets: sim.offsets, offsetEvents: sim.assumptions.filter((a) => isOffsetAssumptionKind(a.kind)) }));
      change({ ...sim, offsets: [], assumptions: sim.assumptions.filter((a) => !isOffsetAssumptionKind(a.kind)) });
      return;
    }
    if (stash.offsets.length) propose({ ...sim, offsets: stash.offsets, assumptions: [...sim.assumptions, ...stash.offsetEvents] });
    else propose(addOffset(sim).sim);
  };
  const addAnother = () => {
    const added = addOffset(sim);
    propose(added.sim);
    setOpenOffset(added.offset.key);
    setOffsetAdvancedOpen(false);
  };
  const remove = (o: SimOffset) => setPendingRemoval(requestOffsetRemoval(sim, { key: o.key, name: nameOf(o) }, change));

  const setFundingSource = (key: string | null) => propose({
    ...sim,
    offsets: sim.offsets.map((item) => ({ ...item, fundScheduledRepayments: item.key === key })),
  });
  const setFundingStart = (date: string) => change({
    ...sim,
    offsets: sim.offsets.map((item) => item.key === fundingOffset?.key ? { ...item, fundScheduledRepaymentsFrom: date || null } : item),
  });

  /** Today's Actual balance of a tracked offset, on the balance it uses; null while unread. */
  const actualBalance = (o: SimOffset): number | null => {
    const point = history?.snapshots?.find((snapshot) => snapshot.accountId === o.placeholderAccountId)?.points.at(-1);
    return point ? (o.basis === "cleared" ? point.clearedBalanceMinor : point.totalBalanceMinor) : null;
  };
  const summary = (o: SimOffset): string => [
    o.useActualBalance ? "From Actual" : money(offsetOpeningBalance(sim, o)?.amountMinor ?? 0),
    `${(o.percentageBps / 100).toLocaleString("en-GB", { maximumFractionDigits: 2 })}%`,
    o.basis === "cleared" ? "cleared" : null,
    o.capMinor !== null ? `cap ${money(o.capMinor)}` : null,
    o.effectiveFrom !== sim.startDate ? `from ${o.effectiveFrom}` : null,
    o.effectiveTo ? `until ${o.effectiveTo}` : null,
    o.fundScheduledRepayments ? "funds repayments" : null,
  ].filter(Boolean).join(" · ");
  const unlinked = (o: SimOffset) => !!accounts && !accounts.names[o.placeholderAccountId];
  const simulatedTotal = sim.offsets.reduce((total, o) => total + (o.useActualBalance ? 0 : (offsetOpeningBalance(sim, o)?.amountMinor ?? 0)), 0);
  const trackedCount = sim.offsets.filter((o) => o.useActualBalance).length;

  const toggleFees = (on: boolean) => {
    if (!on) {
      setStash((s) => ({ ...s, components: sim.components }));
      change({ ...sim, components: [] });
      return;
    }
    change({ ...sim, components: stash.components.length ? stash.components : [{ key: simKey("cost"), economicKind: "fee", amountRule: "fixed", fixedAmountMinor: null, treatment: "cash-paid" }] });
    setFeesOpen(true);
  };

  const balloon = sim.contractTermMonths !== null;
  const toggleBalloon = (on: boolean) => change({
    ...sim,
    contractTermMonths: on ? Math.min(sim.termMonths ?? 60, 60) : null,
    profile: { ...sim.profile, finalPayment: on ? "contractual-balloon" : sim.profile.finalPayment === "contractual-balloon" ? "true-up-to-zero" : sim.profile.finalPayment },
  });
  const setContractualPayment = (amount: number | null) => {
    if (amount !== null) {
      if (sim.profile.repaymentDerivation !== "contractual-fixed" && sim.profile.repaymentDerivation !== "lender-provided") {
        derivedRepayment.current = sim.profile.repaymentDerivation;
      }
      change({ ...sim, contractualPaymentMinor: amount, profile: { ...sim.profile, repaymentDerivation: "contractual-fixed", presetId: null } });
      return;
    }
    change({
      ...sim,
      contractualPaymentMinor: null,
      profile: {
        ...sim.profile,
        repaymentDerivation: sim.profile.repaymentDerivation === "contractual-fixed" || sim.profile.repaymentDerivation === "lender-provided" ? derivedRepayment.current : sim.profile.repaymentDerivation,
        presetId: null,
      },
    });
  };
  const cashPaidEachRepayment = sim.components.reduce((total, component) => total + (component.treatment === "capitalized" ? 0 : (component.fixedAmountMinor ?? 0)), 0);
  const addedToLoanEachRepayment = sim.components.reduce((total, component) => total + (component.treatment === "capitalized" ? (component.fixedAmountMinor ?? 0) : 0), 0);
  return (
    <>
      <ConfigurationSection
        title="Repayments"
        helpDescription="The contractual payment schedule and any lender-provided anchors."
        help={[{ items: [
          { term: "Frequency", description: "Generates the regular contractual repayment dates. New simulations default to Monthly." },
          { term: "Contract repayment amount", description: "Optional. When entered, the lender-provided amount is used instead of a derived regular repayment." },
          { term: "First repayment date", description: "Optional. Leave blank to use the existing automatically derived first date; clearing a saved date restores that default." },
          { term: "Contract maturity date", description: "Optional lender-stated final contractual date. It does not replace the amortization or final-payment settings." },
          { term: "Line of credit fields", description: "For revolving credit, the credit limit and minimum-payment rule replace fixed-term repayment inputs where applicable." },
        ] }]}
      >
        <SelectField label="Frequency" value={sim.profile.repaymentFrequency} options={REPAYMENT_FREQUENCY_OPTIONS} onChange={(repaymentFrequency) => change({ ...sim, profile: { ...sim.profile, repaymentFrequency: repaymentFrequency as SimulationState["profile"]["repaymentFrequency"] } })} />
        {sim.shape === "term-loan" && sim.profile.amortization !== "progressive-principal" ? <MoneyField label="Contract repayment amount (optional)" valueMinor={sim.contractualPaymentMinor} minorDigits={sim.minorDigits} onChange={setContractualPayment} /> : null}
        <DateField label="First repayment date (optional)" value={sim.firstPaymentDate ?? ""} onChange={(firstPaymentDate) => propose({ ...sim, firstPaymentDate: firstPaymentDate || null })} />
        {sim.shape === "term-loan" ? <DateField label="Contract maturity date (optional)" value={sim.maturityDate ?? ""} onChange={(maturityDate) => change({ ...sim, maturityDate: maturityDate || null })} /> : null}
        {sim.shape === "revolving-credit" ? (
          <div className="grid grid-cols-2 gap-2 border-t border-border pt-3">
            <MoneyField className="col-span-2" label="Credit limit" valueMinor={sim.creditLimitMinor} minorDigits={sim.minorDigits} onChange={(creditLimitMinor) => change({ ...sim, creditLimitMinor })} />
            <SelectField className="col-span-2" label="Minimum payment" value={sim.revolving?.paymentModel ?? ""} options={REVOLVING_MODEL_OPTIONS} onChange={(paymentModel) => change({ ...sim, revolving: { paymentModel: paymentModel as NonNullable<SimulationState["revolving"]>["paymentModel"], percentOfBalanceBps: sim.revolving?.percentOfBalanceBps ?? null, minimumFloorMinor: sim.revolving?.minimumFloorMinor ?? null } })} />
            {sim.revolving?.paymentModel === "percent-of-balance" ? <>
              <PercentField label="Share of balance" valueFraction={sim.revolving.percentOfBalanceBps === null ? null : bpsToFraction(sim.revolving.percentOfBalanceBps)} onChange={(fraction) => change({ ...sim, revolving: { ...sim.revolving!, percentOfBalanceBps: fractionToBps(fraction) } })} />
              <MoneyField label="Minimum amount" valueMinor={sim.revolving.minimumFloorMinor} minorDigits={sim.minorDigits} onChange={(minimumFloorMinor) => change({ ...sim, revolving: { ...sim.revolving!, minimumFloorMinor } })} />
            </> : null}
          </div>
        ) : null}
      </ConfigurationSection>

      <InterestOnlyControl sim={sim} propose={propose} />

      <ConfigurationSection
        title="Balloon payment"
        enabled={balloon}
        onEnabledChange={toggleBalloon}
        collapsedSummary="End the contract before full amortization"
        helpDescription="An optional contractual end before the balance is fully amortized."
        help={[{ items: [
          { term: "Contract term", description: "The number of months until the contractual balloon event. The section defaults off; when first enabled it uses up to 60 months from the amortization term." },
          { term: "Final balance", description: "The remaining debt is handled by the existing contractual-balloon calculation method; this section does not change its allocation or rounding." },
          { term: "Disabled", description: "The ordinary final-payment setting applies and no contractual balloon is generated." },
        ] }]}
      >
        <IntegerField label="Contract term" suffix="months" min={1} value={sim.contractTermMonths} onChange={(contractTermMonths) => change({ ...sim, contractTermMonths })} />
      </ConfigurationSection>

      <ConfigurationSection
        title="Offset accounts"
        enabled={sim.offsets.length > 0}
        onEnabledChange={toggleOffset}
        collapsedSummary="Reduce eligible debt with offset balances"
        helpDescription="Controls the offset balances used by the configured interest calculation."
        help={[{ title: "Accounts", items: [
          { term: "Several accounts", description: "Add one offset for each account that offsets this loan. Their eligible balances are added together. Accounts with the same terms can also be simulated as one combined balance." },
          { term: "Linking", description: "Each offset is linked to its Actual account in Link to Actual, where several accounts can be added at once." },
          { term: "Remove", description: "Removes the offset and its deposits, withdrawals and balance changes, as if it never existed. To keep the interest an account has already saved, set its offset end date instead." },
        ] }, { title: "Balance and eligibility", items: [
          { term: "Starting balance", description: "Defaults to zero. It is the opening simulated offset balance; add later deposits and withdrawals under Events. An offset tracked from Actual shows its Actual balance instead." },
          { term: "Offset share", description: "Defaults to 100%. It is the percentage of the offset balance eligible to reduce the configured debt basis." },
          { term: "Balance used", description: "Defaults to Total balance and selects which outstanding debt balance is eligible for the offset." },
          { term: "Cap", description: "Optionally limits the eligible offset amount without changing the account balance itself." },
          { term: "Offset start/end", description: "A new offset starts on the loan date with no end date. These fields control the effective interval without introducing new date synchronization or calculation rules." },
        ] }, { title: "Repayment funding", items: [
          { term: "Draw repayments", description: "When enabled, available funds in the selected offset account simulate funding regular scheduled repayments and the final true-up. Only that account is drawn from." },
          { term: "Start drawing from", description: "Optional. Blank uses the existing default; when set, only eligible repayments on or after that date draw from offset." },
          { term: "Actual transactions", description: "Repayment funding is simulation-only. It does not create, move or match transactions in Actual." },
        ] }]}
      >
        {sim.offsets.length ? (
          <div className="flex flex-col gap-3">
            {multiple ? (
              <p className="text-xs text-muted-foreground">
                {[`${sim.offsets.length} offset accounts`, trackedCount < sim.offsets.length ? `${money(simulatedTotal)} simulated starting balance` : null, trackedCount ? `${trackedCount} from Actual` : null].filter(Boolean).join(" · ")}
              </p>
            ) : null}
            {multiple ? (
              <ul aria-label="Offset accounts" className="flex flex-col divide-y divide-border rounded-md border border-border">
                {sim.offsets.map((o) => {
                  const open = o.key === openKey;
                  const name = nameOf(o);
                  return (
                    <li key={o.key} className="flex flex-col">
                      <div className="flex h-9 items-center gap-1 pl-2 pr-1">
                        <button type="button" aria-expanded={open} onClick={() => { setOpenOffset(open ? null : o.key); setOffsetAdvancedOpen(false); }} className="flex h-full min-w-0 flex-1 items-center gap-1.5 text-left text-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
                          <ChevronRight className={cn("size-3.5 shrink-0 transition-transform", open && "rotate-90")} aria-hidden="true" />
                          <span className="shrink-0 font-medium text-foreground">{name}</span>
                          <span className="truncate text-muted-foreground">{summary(o)}</span>
                        </button>
                        {unlinked(o) ? <LinkTag onLink={accounts?.onLink} /> : null}
                        <Button type="button" variant="ghost" size="icon-xs" aria-label={`Remove ${name}`} onClick={() => remove(o)}><Trash2 aria-hidden="true" /></Button>
                      </div>
                      {open ? (
                        <div className="border-t border-border p-2">
                          <OffsetFields sim={sim} offset={o} change={change} actualMinor={actualBalance(o)} history={history} advancedOpen={offsetAdvancedOpen} onAdvancedOpenChange={setOffsetAdvancedOpen} />
                        </div>
                      ) : null}
                    </li>
                  );
                })}
              </ul>
            ) : (
              <>
                {unlinked(sim.offsets[0]) ? <p className="flex items-center gap-2 text-xs text-muted-foreground">Not linked to an Actual account yet. <LinkTag onLink={accounts?.onLink} /></p> : null}
                <OffsetFields sim={sim} offset={sim.offsets[0]} change={change} actualMinor={actualBalance(sim.offsets[0])} history={history} advancedOpen={offsetAdvancedOpen} onAdvancedOpenChange={setOffsetAdvancedOpen} />
              </>
            )}
            <Button type="button" variant="outline" size="sm" className="self-start" onClick={addAnother}><Plus aria-hidden="true" />Add offset account</Button>
            <div className="border-t border-border pt-3">
              {sim.offsets.length === 1 ? (
                <FeatureSwitch
                  label="Draw scheduled repayments from offset"
                  checked={sim.offsets[0].fundScheduledRepayments}
                  onChange={(on) => setFundingSource(on ? sim.offsets[0].key : null)}
                />
              ) : (
                <SelectField
                  label="Scheduled repayment funding account"
                  value={fundingOffset?.key ?? "none"}
                  options={[
                    { value: "none", label: "Other funds only" },
                    ...sim.offsets.map((item) => ({ value: item.key, label: nameOf(item) })),
                  ]}
                  onChange={(value) => setFundingSource(value === "none" ? null : value)}
                />
              )}
              {fundingOffset ? (
                <DateField
                  className="mt-3"
                  label="Start drawing from (optional)"
                  value={fundingOffset.fundScheduledRepaymentsFrom ?? ""}
                  hint={fundingOffset.fundScheduledRepaymentsFrom
                    ? firstEligibleFundingDate
                      ? `First eligible funded repayment: ${firstEligibleFundingDate}. The offset reduces interest before then.`
                      : "No scheduled repayment falls within this funding interval. The offset still reduces interest while active."
                    : undefined}
                  onChange={setFundingStart}
                />
              ) : null}
            </div>
          </div>
        ) : null}
      </ConfigurationSection>
      <ConfirmDialog open={confirm !== null} onOpenChange={(open) => !open && setPendingRemoval(null)} state={confirm} />

      <ConfigurationSection
        title="Fees and other costs"
        enabled={sim.components.length > 0}
        onEnabledChange={toggleFees}
        collapsedSummary="Add recurring fees, insurance or other costs"
        helpDescription="Recurring amounts attached to scheduled repayments. One-off fees remain available under Events."
        help={[{ items: [
          { term: "Recurring costs", description: "The section defaults off. When enabled, add fees, insurance, escrow, tax or other amounts applied with each scheduled repayment." },
          { term: "Paid in cash", description: "Included in the displayed payment cash movement without being added to the loan balance." },
          { term: "Added to loan", description: "Capitalized using the existing fee treatment, increasing debt instead of the cash paid with that repayment." },
          { term: "Disabled", description: "Recurring costs are retained temporarily by the simulator so they can be restored, but they do not affect the projection." },
        ] }]}
      >
        {sim.components.length ? (
          <div className="flex flex-col gap-3 text-xs">
            <div className="flex flex-wrap gap-x-3 gap-y-1 text-muted-foreground">
              <span>{sim.components.length} recurring {sim.components.length === 1 ? "cost" : "costs"}</span>
              {cashPaidEachRepayment > 0 ? <span><strong className="font-medium text-foreground">{formatAmount(cashPaidEachRepayment, sim.minorDigits)}</strong> paid each repayment</span> : null}
              {addedToLoanEachRepayment > 0 ? <span><strong className="font-medium text-foreground">{formatAmount(addedToLoanEachRepayment, sim.minorDigits)}</strong> added to the loan each repayment</span> : null}
            </div>
            <ul className="flex flex-col gap-1">
              {sim.components.map((component) => <li key={component.key}>{labelOfKind(component.economicKind)} · {component.fixedAmountMinor === null ? "Amount not set" : formatAmount(component.fixedAmountMinor, sim.minorDigits)} · {component.treatment === "capitalized" ? "Added to loan" : "Paid in cash"}</li>)}
            </ul>
            <Button type="button" variant="outline" size="sm" className="self-start" onClick={() => setFeesOpen(true)}>Manage costs</Button>
          </div>
        ) : null}
      </ConfigurationSection>

      <FeesDialog open={feesOpen} onClose={() => setFeesOpen(false)} sim={sim} change={change} />
    </>
  );
}

/** "Not linked": opens Link to Actual where the offset gets its account. */
function LinkTag({ onLink }: { onLink?: () => void }) {
  const className = "shrink-0 rounded border border-amber-300 px-1.5 py-0.5 text-[11px] font-medium text-amber-800 dark:border-amber-800 dark:text-amber-300";
  return onLink
    ? <button type="button" onClick={onLink} className={cn(className, "hover:bg-amber-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring dark:hover:bg-amber-950/30")} title="Link it in Link to Actual">Not linked</button>
    : <span className={className}>Not linked</span>;
}

/** One offset's own terms. A tracked offset shows its Actual balance in place of a starting balance it would ignore. */
function OffsetFields({ sim, offset, change, actualMinor, history, advancedOpen, onAdvancedOpenChange }: {
  sim: SimulationState; offset: SimOffset; change: (next: SimulationState) => void; /** Minor units; null while unread. */ actualMinor: number | null;
  history?: OffsetTracking; advancedOpen: boolean; onAdvancedOpenChange: (open: boolean) => void;
}) {
  const opening = offsetOpeningBalance(sim, offset);
  const set = (patch: Partial<SimOffset>) => change(updateOffset(sim, offset.key, patch));
  /** The starting offset balance moves with the offset's start date. */
  const setFrom = (date: string) => {
    if (!date) return;
    const next = updateOffset(sim, offset.key, { effectiveFrom: date });
    change({ ...next, assumptions: next.assumptions.map((a) => (opening && a.key === opening.key ? { ...a, effectiveFrom: date } : a)) });
  };
  const setStartingBalance = (minor: number | null) => change(setOffsetOpeningBalance(sim, offset, minor ?? 0));
  return (
    <div className="flex flex-col gap-3">
      <div className="grid grid-cols-2 gap-2">
        {offset.useActualBalance ? (
          <ReadOnlyField label="Balance from Actual" value={actualMinor !== null ? formatAmount(actualMinor, sim.minorDigits) : history?.loading ? "Reading…" : "Not read yet"} hint={actualMinor !== null && history ? `On ${history.asOfDate}` : undefined} />
        ) : (
          <MoneyField label="Offset starting balance" valueMinor={opening?.amountMinor ?? 0} minorDigits={sim.minorDigits} onChange={setStartingBalance} />
        )}
        <DateField label="Offset start date" value={offset.effectiveFrom} onChange={setFrom} />
        <PercentField label="Offset share" valueFraction={bpsToFraction(offset.percentageBps)} onChange={(fraction) => { const bps = fractionToBps(fraction); if (bps && bps >= 1 && bps <= 10_000) set({ percentageBps: bps }); }} />
        <SelectField label="Balance used" value={offset.basis} options={OFFSET_BASIS_OPTIONS} onChange={(basis) => set({ basis: basis as SimOffset["basis"] })} />
      </div>
      <div className="border-t border-border pt-3">
        <button type="button" aria-expanded={advancedOpen} onClick={() => onAdvancedOpenChange(!advancedOpen)} className="flex w-full items-center justify-between gap-2 text-left text-xs font-medium text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
          Advanced offset settings
          <ChevronDown className={cn("size-4 transition-transform", advancedOpen && "rotate-180")} aria-hidden="true" />
        </button>
        {advancedOpen ? (
          <div className="mt-3 grid grid-cols-2 gap-2">
            <MoneyField label="Offset cap (optional)" valueMinor={offset.capMinor} minorDigits={sim.minorDigits} onChange={(capMinor) => set({ capMinor: capMinor && capMinor > 0 ? capMinor : null })} />
            <DateField label="Offset end date (optional)" value={offset.effectiveTo ?? ""} onChange={(effectiveTo) => set({ effectiveTo: effectiveTo || null })} />
          </div>
        ) : null}
      </div>
    </div>
  );
}

const KIND_OPTIONS = [
  { value: "fee", label: "Fee" },
  { value: "insurance", label: "Insurance" },
  { value: "escrow", label: "Escrow" },
  { value: "tax", label: "Tax" },
  { value: "other", label: "Other cost" },
];
const labelOfKind = (k: string) => KIND_OPTIONS.find((o) => o.value === k)?.label ?? k;

function FeesDialog({ open, onClose, sim, change }: { open: boolean; onClose: () => void; sim: SimulationState; change: (next: SimulationState) => void }) {
  const set = (key: string, patch: Partial<SimComponent>) => change({ ...sim, components: sim.components.map((c) => (c.key === key ? { ...c, ...patch } : c)) });
  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-[640px]">
        <DialogHeader>
          <DialogTitle>Fees and other costs</DialogTitle>
          <DialogDescription>Amounts paid with each repayment. A fee can instead be added to the loan. One-off fees are added under Events.</DialogDescription>
        </DialogHeader>
        <ul className="flex flex-col gap-3">
          {sim.components.map((c, i) => (
            <li key={c.key} className="grid grid-cols-2 gap-2 rounded border border-border p-2">
              <SelectField label={`Cost ${i + 1}`} value={c.economicKind} options={KIND_OPTIONS} onChange={(v) => set(c.key, { economicKind: v as SimComponent["economicKind"], treatment: v === "fee" ? (c.treatment ?? "cash-paid") : null })} />
              <MoneyField label="Amount each repayment" valueMinor={c.fixedAmountMinor} minorDigits={sim.minorDigits} onChange={(v) => set(c.key, { fixedAmountMinor: v })} />
              {c.economicKind === "fee" ? (
                <SelectField
                  label="How it is paid"
                  className="col-span-2"
                  value={c.treatment ?? "cash-paid"}
                  options={[
                    { value: "cash-paid", label: "Paid in cash with the repayment" },
                    { value: "capitalized", label: "Added to the loan" },
                  ]}
                  onChange={(v) => set(c.key, { treatment: v as SimComponent["treatment"] })}
                />
              ) : null}
              <Button type="button" variant="ghost" size="sm" className="col-span-2 justify-self-start" onClick={() => change({ ...sim, components: sim.components.filter((x) => x.key !== c.key) })}>
                Remove cost {i + 1}
              </Button>
            </li>
          ))}
        </ul>
        <DialogFooter>
          <Button type="button" variant="outline" onClick={() => change({ ...sim, components: [...sim.components, { key: simKey("cost"), economicKind: "fee", amountRule: "fixed", fixedAmountMinor: null, treatment: "cash-paid" }] })}>
            Add a cost
          </Button>
          <Button type="button" onClick={onClose}>
            Done
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
