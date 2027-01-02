"use client";
import { useId, useMemo, useState, type KeyboardEvent, type ReactNode } from "react";
import { Checkbox } from "@/components/ui/checkbox";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";
import { DateInput } from "@/components/ui/date-input";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Check, Circle, CircleCheck, TriangleAlert } from "lucide-react";
import { generateId } from "@/lib/uuid";
import { formatAmount, minorToMajorText, parseMajorToMinor } from "@/features/assets-debt/lib/money";
import { addMonths } from "@/lib/financial-models/calendar/dates";
import { CARD_DATE_FORMAT, formatCardDate } from "../lib/displayDates";
import { bankToday, billingOn } from "../lib/cycles";
import { formatPercentBps, parsePercentBps } from "../lib/percent";
import { creditCardStore } from "../lib/store/store";
import { planSchema, type Card, type PlanEntry, type RepaymentPlan, type Workspace } from "../lib/models";
import type { ActivityRow, ActivitySnapshot } from "../lib/activity";
import { planEntryFor, planProgress, planProjection, planTermsRemaining } from "../lib/plans";
import { planLedger, planSignedAt } from "../lib/derive/planAccounts";
import { discoverPlans, type PlanCandidate } from "../lib/derive/planDiscovery";
import { foundPlanProblem } from "./FoundPlanPanel";
import { plural } from "./primitives/format";
import { GuideLink } from "./guide/CreditCardGuide";
import { useDiscardChanges } from "../hooks/useDiscardChanges";
import { cn } from "@/lib/utils";

function minor(value: string, optional = false) {
  const parsed = parseMajorToMinor(value.replaceAll(",", ""), 2);
  if (!parsed.ok || (!optional && parsed.value === null)) throw new Error(parsed.ok ? "Enter the required amounts" : parsed.message);
  return parsed.value;
}

const whole = (value: string) => (value.trim() ? Number(value) : null);

/** What the tag list offers besides tags, which always start with #. */
const NO_TAG = "none", TYPE_TAG = "type";

/** The amount spread evenly over the months, with a fee the monthly amount includes; "" until both are known. */
function evenMonthly(amount: string, months: string, fee: string, includesCosts: boolean) {
  const principal = parseMajorToMinor(amount.replaceAll(",", ""), 2), monthlyFee = parseMajorToMinor(fee.replaceAll(",", ""), 2), count = Number(months);
  if (!principal.ok || !principal.value || !Number.isInteger(count) || count < 1) return "";
  return minorToMajorText(Math.floor(principal.value / count) + (includesCosts && monthlyFee.ok ? monthlyFee.value ?? 0 : 0), 2);
}

/** The arrow keys pick the next or previous option; a group is one tab stop, on the picked one. */
function radioKeys(event: KeyboardEvent<HTMLElement>) {
  const by = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[event.key];
  if (!by) return;
  event.preventDefault();
  const radios = [...event.currentTarget.querySelectorAll<HTMLElement>("[role=radio]")];
  const next = radios[(radios.indexOf(event.target as HTMLElement) + by + radios.length) % radios.length];
  next.focus();
  next.click();
}

type Props = {
  budget: string;
  card: Card;
  row?: ActivityRow;
  /** A plan found in a plan account: the editor opens filled in from it. */
  candidate?: PlanCandidate;
  plan?: RepaymentPlan;
  workspace: Workspace;
  snapshot: ActivitySnapshot;
  available: boolean;
  onClose: () => void;
};

/**
 * Create or edit a plan (§8.2, §8.3, §9.10) in a two-column dialog: three questions on the left, what
 * the answers come to on the right. From a transaction, from a balance, or already running. Linking happens in the
 * plan view, not here; plan-account rows are owned by account or tag and need no links (D4).
 * Choosing a plan account registers it (the full list is in card Settings › Instalment plans).
 */
export function PlanEditor({ budget, card, row, plan, candidate, workspace, snapshot, available, onClose }: Props) {
  const prefix = useId();
  const [initial] = useState(() => ({ id: plan?.id ?? generateId(), revision: plan?.revision ?? null }));
  const [name, setName] = useState(plan?.name ?? candidate?.name ?? row?.label ?? "");
  const [recordedAs, setRecordedAs] = useState<RepaymentPlan["recordedAs"]>(plan?.recordedAs ?? "plan-account");
  const [accountId, setAccountId] = useState(plan?.planAccountId ?? candidate?.accountId ?? "");
  const [shared, setShared] = useState(Boolean(plan?.planAccountTag ?? candidate?.tag));
  const [tag, setTag] = useState(plan?.planAccountTag ?? candidate?.tag ?? "");
  const [amount, setAmount] = useState(minorToMajorText(plan ? plan.originalAmountMinor
    : candidate ? candidate.originalMinor || null : row ? -row.amountMinor : null, 2));
  const [start, setStart] = useState(plan ? plan.startDate ?? "" : candidate ? candidate.startDate ?? "" : row?.date ?? bankToday(card.bankTimeZone));
  const [openingDate, setOpeningDate] = useState(plan?.opening?.date ?? "");
  const [openingPrincipal, setOpeningPrincipal] = useState(minorToMajorText(plan?.opening?.principalMinor ?? null, 2));
  const [scheduleKind, setScheduleKind] = useState<RepaymentPlan["scheduleKind"]>(plan ? plan.scheduleKind : row ? "fixed" : null);
  const [months, setMonths] = useState(String(plan?.instalmentCount ?? (row ? 6 : "")));
  const [monthly, setMonthly] = useState(minorToMajorText(plan?.instalmentMinor ?? (row ? Math.floor(-row.amountMinor / 6) : null), 2));
  /** Typed by hand or saved before: the other terms leave it alone. Emptied, it is worked out again. */
  const [monthlyTyped, setMonthlyTyped] = useState(plan?.instalmentMinor != null);
  const dueRule = billingOn(card, bankToday(card.bankTimeZone)).dueRule;
  const dueDay = dueRule?.kind === "day-of-month" ? dueRule.value : 3;
  const [firstDue, setFirstDue] = useState(plan?.firstDueDate ?? (start ? addMonths(start, 1, dueDay) : ""));
  const [initialDates] = useState({ start, firstDue });
  const [apr, setApr] = useState(formatPercentBps(plan?.aprBps ?? 0));
  const [upfront, setUpfront] = useState(minorToMajorText(plan?.upfrontFeeMinor ?? 0, 2));
  const [fee, setFee] = useState(minorToMajorText(plan?.monthlyFeeMinor ?? 0, 2));
  const [includesCosts, setIncludesCosts] = useState(plan?.includesCosts ?? true);
  // The card's minimum is only where a new one starts: a saved plan keeps its own, also without a floor.
  const minimum = plan?.scheduleKind === "minimum-deadline" ? plan : { minimumPercentBps: card.minimumPercentBps ?? 500, minimumFloorMinor: card.minimumFloorMinor ?? 10_000 };
  const [minimumPercent, setMinimumPercent] = useState(formatPercentBps(minimum.minimumPercentBps ?? 0));
  const [minimumFloor, setMinimumFloor] = useState(minorToMajorText(minimum.minimumFloorMinor, 2));
  const [expiry, setExpiry] = useState(plan?.expiryDate ?? "");
  const [note, setNote] = useState(plan?.note ?? "");
  // A found plan whose principal is all back on the card is saved as finished on its last movement.
  const [status, setStatus] = useState<RepaymentPlan["status"]>(plan?.status ?? (candidate?.finished ? "completed" : "active"));
  const [endedOn, setEndedOn] = useState(plan?.endedOn ?? (candidate?.finished ? candidate.lastDate : ""));
  const [entries] = useState<PlanEntry[]>(() => {
    const saved = workspace.planEntries.filter((entry) => entry.planId === plan?.id);
    if (saved.length || !row) return saved;
    return [planEntryFor(initial.id, row, "original")];
  });
  const [error, setError] = useState("");
  const [typingTag, setTypingTag] = useState(false);
  const today = bankToday(card.bankTimeZone);
  const scheduled = scheduleKind === "fixed" || scheduleKind === "minimum-deadline";
  const needsOpening = recordedAs !== "plan-account" || shared;

  const parsed = (() => {
    try {
      const principal = openingPrincipal.trim() ? minor(openingPrincipal) : null;
      const value = planSchema.parse({
        id: initial.id,
        cardId: card.id,
        revision: initial.revision ?? 1,
        name,
        recordedAs,
        planAccountId: recordedAs === "plan-account" ? accountId || null : null,
        planAccountTag: recordedAs === "plan-account" && shared ? tag || null : null,
        status,
        endedOn: status === "active" ? null : endedOn || null,
        originalAmountMinor: minor(amount, true),
        startDate: start || null,
        opening: needsOpening && openingDate && principal !== null ? { date: openingDate, principalMinor: principal } : null,
        scheduleKind,
        firstDueDate: scheduled ? firstDue || null : null,
        instalmentCount: scheduled ? whole(months) : null,
        instalmentMinor: scheduleKind === "fixed" ? minor(monthly, true) : null,
        aprBps: parsePercentBps(apr) ?? 0,
        upfrontFeeMinor: minor(upfront, true) ?? 0,
        monthlyFeeMinor: minor(fee, true) ?? 0,
        includesCosts,
        minimumPercentBps: scheduleKind === "minimum-deadline" ? parsePercentBps(minimumPercent) : null,
        minimumFloorMinor: scheduleKind === "minimum-deadline" ? minor(minimumFloor, true) : null,
        expiryDate: scheduleKind === "promotional" ? expiry || null : null,
        note,
      });
      return { value, error: "" };
    } catch (cause) {
      const message = cause instanceof Error && "issues" in cause
        ? (cause as { issues: { message: string }[] }).issues.map((issue) => issue.message).join(". ")
        : cause instanceof Error ? cause.message : "Review the plan details";
      return { value: null, error: message };
    }
  })();
  const value = parsed.value;
  const opening = parsed.value?.opening ?? null;
  const projection = value ? planProjection(value, card) : null;

  // The workspace as it would be once saved, so the transfers and instalments shown are this draft's own.
  const others = useMemo(() => ({ ...workspace, plans: workspace.plans.filter((entry) => entry.id !== initial.id) }), [workspace, initial.id]);
  const withDraft = (draft: RepaymentPlan) => ({
    ...others, plans: [...others.plans, draft], planEntries: [...workspace.planEntries.filter((entry) => entry.planId !== draft.id), ...entries],
  });
  const progress = value && projection?.calculated ? planProgress(value, card, withDraft(value), snapshot) : null;
  const inAccount = (id: string) => discoverPlans(card, others, snapshot).candidates.filter((entry) => entry.accountId === id && entry.tag);
  const found = new Map(inAccount(accountId).flatMap((entry) => [entry.tag!, ...entry.alternativeTags].map((name) => [name, entry] as const)));
  const tags = [...new Set([...found.keys(), ...[plan?.planAccountTag, candidate?.tag].filter((name) => name != null)])];
  const tagChoice = !shared ? NO_TAG : typingTag || !tags.length || (tag && !tags.includes(tag)) ? TYPE_TAG : tag;
  /** What the transfers of the chosen account and tag add up to, whatever else is still missing. */
  const transfers = (() => {
    if (recordedAs !== "plan-account" || !accountId || (shared && !tag.trim())) return null;
    const probe = planSchema.safeParse({ id: initial.id, cardId: card.id, revision: 1, name: "Draft", recordedAs, planAccountId: accountId, planAccountTag: shared ? tag : null, opening });
    if (!probe.success) return null;
    const ledger = planLedger(card, withDraft(probe.data), snapshot);
    if (ledger.unavailable.includes(accountId)) return { read: false as const };
    const rows = ledger.rowsByPlan.get(initial.id) ?? [];
    const booked = -rows.reduce((sum, entry) => sum + Math.min(0, entry.amountMinor), 0);
    return {
      read: true as const, count: rows.length, booked, back: rows.reduce((sum, entry) => sum + Math.max(0, entry.amountMinor), 0),
      left: -(planSignedAt(probe.data, ledger, "9999-12-31") ?? 0),
    };
  })();
  const signature = JSON.stringify({
    name, recordedAs, accountId, shared, tag, amount, start, openingDate, openingPrincipal, scheduleKind, months, monthly, firstDue,
    apr, upfront, fee, includesCosts, minimumPercent, minimumFloor, expiry, note, status, endedOn, entries,
  });
  const [initialSignature] = useState(signature);
  const { requestClose, discardDialog } = useDiscardChanges(signature !== initialSignature, onClose);
  const originals = entries.filter((entry) => entry.role === "original");
  const accounts = (snapshot.accounts ?? []).filter((entry) => entry.offBudget && !entry.closed);

  async function save() {
    try {
      if (!available) throw new Error("Refresh Actual activity before saving");
      if (!value) throw new Error(parsed.error);
      await creditCardStore.getState().savePlan(budget, initial.revision, snapshot, value, entries);
      onClose();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not save the plan");
    }
  }

  // The monthly amount follows the other terms until it is typed: a hand-typed one is never replaced.
  const followTerms = (next: { amount?: string; months?: string; fee?: string; includesCosts?: boolean }) => {
    if (monthlyTyped) return;
    setMonthly(evenMonthly(next.amount ?? amount, next.months ?? months, next.fee ?? fee, next.includesCosts ?? includesCosts));
  };
  const chooseAccount = (id: string) => {
    setAccountId(id);
    // An account with other plans, or tags waiting to be one, needs a tag; the choice stays open.
    if (!tag) setShared(others.plans.some((entry) => entry.planAccountId === id) || inAccount(id).length > 0);
  };
  const chooseTag = (next: string) => {
    setShared(next !== NO_TAG);
    setTypingTag(next === TYPE_TAG);
    if (next === NO_TAG || next === TYPE_TAG) return;
    setTag(next);
    // What the transfers already say fills the fields that are still empty.
    const match = found.get(next);
    if (!match) return;
    if (!name.trim()) setName(match.name);
    if (!plan && match.startDate && start === initialDates.start) {
      setStart(match.startDate);
      if (firstDue === initialDates.firstDue) setFirstDue(addMonths(match.startDate, 1, dueDay));
    }
    if (!amount.trim() && match.originalMinor) {
      const text = minorToMajorText(match.originalMinor, 2);
      setAmount(text);
      followTerms({ amount: text });
    }
  };

  const field = (label: string, element: ReactNode) => <div className="min-w-0 space-y-1">
    <Label className="text-xs leading-4 text-muted-foreground" htmlFor={`${prefix}-${label}`}>{label}</Label>
    {element}
  </div>;
  const input = (label: string, text: string, update: (value: string) => void, placeholder?: string) => field(label,
    <Input id={`${prefix}-${label}`} value={text} placeholder={placeholder} onChange={(event) => update(event.target.value)} />);
  const date = (label: string, text: string, update: (value: string) => void) => field(label,
    <DateInput id={`${prefix}-${label}`} value={text} onValueChange={update} dateFormat={CARD_DATE_FORMAT} />);
  // An id can hold no spaces: a list of ids is split on them.
  const meaningId = (label: string, index: number) => `${prefix}-${label.replace(/\W+/g, "-")}-${index}`;
  // Every option says what it means before it is picked.
  const choice = <T extends string | null>(label: string, current: T, options: [T, string, string][], update: (value: T) => void) => <div
    role="radiogroup" aria-label={label} onKeyDown={radioKeys} className={cn("grid gap-2", options.length === 4 ? "grid-cols-4" : "grid-cols-3")}>
    {options.map(([option, title, meaning], index) => <button
      key={String(option)}
      type="button"
      role="radio"
      aria-checked={current === option}
      tabIndex={current === option ? 0 : -1}
      aria-label={title}
      aria-describedby={meaningId(label, index)}
      onClick={() => update(option)}
      className={cn("flex flex-col gap-0.5 rounded-md border px-3 py-2 text-left text-xs", current === option ? "border-foreground ring-1 ring-foreground ring-inset" : "hover:bg-muted/50")}
    >
      <span className="text-sm font-medium">{title}</span>
      <span id={meaningId(label, index)} className="text-muted-foreground">{meaning}</span>
    </button>)}
  </div>;
  const section = (title: string, children: ReactNode, aside?: ReactNode) => <section aria-label={title} className="space-y-3 border-b px-5 py-3.5 last:border-b-0">
    <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
      <h3 className="text-sm font-semibold">{title}</h3>
      {aside}
    </div>
    {children}
  </section>;

  const account = (snapshot.accounts ?? []).find((entry) => entry.id === accountId);
  const trackedAs = recordedAs === "plan-account"
    ? `${account ? `In ${account.name}` : "In a separate account (choose one)"}${shared ? `, by the tag ${tag || "(choose a tag)"}` : ", the whole account"}`
    : recordedAs === "card-instalments" ? "Instalments billed on the card" : "Part of the card balance";
  const placement: [string, boolean][] = recordedAs === "plan-account"
    ? [["Account", Boolean(accountId)], ...(shared ? [["Tag", Boolean(tag.trim())] as [string, boolean]] : [])]
    : [];
  const terms: [string, boolean][] = scheduled ? [
    ["Number of months", Boolean(months.trim())],
    scheduleKind === "fixed" ? ["Each month", Boolean(monthly.trim())] : ["Minimum %", Boolean(minimumPercent.trim())],
    ["First one due", Boolean(firstDue)],
  ] : [];
  // What the schedule on the right still needs, and (by name) what keeps the plan from being saved.
  const missing = terms.length ? [...placement, ["Amount", Boolean(amount.trim())] as [string, boolean], ...terms] : [];
  const needed = [
    ["Name", Boolean(name.trim())] as [string, boolean],
    ...(recordedAs === "plan-account" ? [] : [["Amount, or what is left to pay", Boolean(amount.trim() || (openingDate && openingPrincipal.trim()))] as [string, boolean]]),
    ...placement, ...terms,
  ].filter(([, done]) => !done).map(([label]) => label);
  const ready = value !== null && !needed.length;
  const standing = !available ? "Refresh Actual activity before saving."
    : needed.length ? `Still needed: ${needed.join(", ")}.`
      : value ? "Saved in Bench only. Actual stays unchanged." : parsed.error;

  const principal = value?.originalAmountMinor ?? null;
  const transferNote = !transfers ? null : !transfers.read ? { tone: "muted", text: "Bench reads the transfers of this account once the plan is saved." }
    : !transfers.count ? { tone: "muted", text: shared ? "No transfer with this tag yet." : "No transfer that belongs to this plan yet." }
      : {
        tone: transfers.left < 0 || (!opening && principal !== null && transfers.booked !== principal) ? "warn" : "ok",
        text: `${plural(transfers.count, "transfer")} found${opening ? ` after ${formatCardDate(opening.date)}` : ""}: ${formatAmount(transfers.booked, 2)} booked, ${formatAmount(transfers.back, 2)} moved back, ${
          transfers.left < 0 ? `${formatAmount(-transfers.left, 2)} too much` : `${formatAmount(transfers.left, 2)} left`}.${
          !opening && principal !== null && transfers.booked !== principal ? ` That is not the amount above (${formatAmount(principal, 2)}).` : ""}`,
      };
  const left = transfers?.read && transfers.count ? Math.max(0, transfers.left) : value ? planTermsRemaining(value, card, today) : null;
  const extra = projection?.calculated ? projection.totalMinor - projection.principalMinor : 0;
  // Without fees or a rate, an even split rounded to the cent comes to at most one cent a month more: not a cost.
  const costly = projection?.calculated ? extra > projection.rows.length || (extra > 0 && (projection.upfrontFeeMinor + projection.monthlyFeesMinor > 0 || Boolean(value?.aprBps))) : false;
  const stateOf = (index: number, dueDate: string) => {
    if (!progress) return "";
    const at = index - 1 - progress.earlier;
    if (at < 0) return "Earlier";
    if (at < progress.billedCount) return "Billed";
    if (dueDate <= today) return recordedAs !== "card-balance" && dueDate >= snapshot.from ? "Not seen" : "Past";
    return progress.next?.index === index || progress.rows.find((entry) => entry.date > today)?.index === index ? "Next" : "To come";
  };

  return <>
    <Dialog open onOpenChange={(open) => { if (!open) requestClose(); }}>
      <DialogContent className="flex max-h-[94dvh] w-[min(1320px,95vw)] flex-col gap-0 p-0 sm:max-w-[1320px]">
        <div className="flex items-center justify-between gap-4 border-b px-5 py-3 pr-14">
          <div className="min-w-0">
            <DialogTitle className="truncate">{plan ? `Edit instalment plan ${plan.name}` : "Add instalment plan"}</DialogTitle>
            <DialogDescription>Describe the plan and how Actual shows it. Bench never creates a transaction or extra debt.</DialogDescription>
          </div>
          <div role="radiogroup" aria-label="Plan status" onKeyDown={radioKeys} className="inline-flex shrink-0 overflow-hidden rounded-md border text-xs">
            {([["active", "Active"], ["completed", "Finished"], ["cancelled", "Cancelled"]] as const).map(([option, text]) => <button
              key={option} type="button" role="radio" aria-checked={status === option} tabIndex={status === option ? 0 : -1} onClick={() => setStatus(option)}
              className={cn("h-7 px-3 font-medium", status === option ? "bg-foreground text-background" : "text-muted-foreground hover:text-foreground")}
            >{text}</button>)}
          </div>
        </div>
        <div className="grid min-h-0 flex-1 grid-cols-[minmax(0,1fr)_380px]">
          <div className="min-h-0 overflow-y-auto">
            {section("What is it?", <>
              <div className={cn("grid gap-3", status === "active" ? "grid-cols-3" : "grid-cols-4")}>
                {input("Name", name, setName)}
                {input("Amount", amount, (next) => { setAmount(next); followTerms({ amount: next }); }, "If known")}
                {date("Started on", start, setStart)}
                {status !== "active" && date("Ended on (optional)", endedOn, setEndedOn)}
              </div>
              {candidate && foundPlanProblem(candidate) && <p role="status" className="text-xs text-amber-800 dark:text-amber-300">{foundPlanProblem(candidate)}</p>}
              {status !== "active" && <p className="text-xs text-muted-foreground">Changing the status never repays or removes recorded debt.</p>}
              {originals.length > 0 && <p className="text-xs text-muted-foreground">
                Made from {originals.map((item) => {
                  const source = snapshot.rows.find((entry) => entry.id === item.transactionId);
                  return source ? `${formatCardDate(source.date)} · ${source.label} · ${formatAmount(source.amountMinor, 2)}` : "an unavailable transaction";
                }).join(", ")}. Link more transactions in the plan view.
              </p>}
            </>)}
            {section("How does Actual show it?", <>
              {choice("How does Actual show it?", recordedAs, [
                ["plan-account", "In a separate account", "The debt moves to an off-budget account and comes back with each instalment."],
                ["card-instalments", "As monthly charges", "The bank converts the purchase and bills one instalment on each statement."],
                ["card-balance", "Only the purchase", "It stays in the card balance; Bench estimates what is left from the terms."],
              ], setRecordedAs)}
              {recordedAs === "plan-account" && <>
                <div className={cn("grid gap-3", tagChoice === TYPE_TAG ? "grid-cols-3" : "grid-cols-2")}>
                  {field("Account", <Select
                    id={`${prefix}-Account`}
                    value={accountId}
                    onValueChange={chooseAccount}
                    options={[{ value: "", label: "Choose an off-budget account" }, ...accounts.map((entry) => ({ value: entry.id, label: entry.name })),
                      // A saved plan keeps its account after that was closed in Actual.
                      ...(accountId && !accounts.some((entry) => entry.id === accountId) ? [{ value: accountId, label: account ? `${account.name} (closed)` : "An account not in Actual" }] : [])]}
                  />)}
                  {field("Tag in the transfer notes", <Select
                    id={`${prefix}-Tag in the transfer notes`}
                    value={tagChoice}
                    onValueChange={chooseTag}
                    placeholder="Choose a tag"
                    options={[
                      ...tags.map((entry) => ({ value: entry, label: found.get(entry)?.originalMinor ? `${entry} · ${formatAmount(found.get(entry)!.originalMinor, 2)} booked` : entry })),
                      { value: TYPE_TAG, label: "Type a tag" },
                      { value: NO_TAG, label: "None, the account holds only this plan" },
                    ]}
                  />)}
                  {tagChoice === TYPE_TAG && input("Tag", tag, (next) => { setTag(next); setTypingTag(true); }, "#laptop-plan")}
                </div>
                {transferNote && <p role="status" className={cn("flex items-start gap-2 rounded-md px-3 py-2 text-xs",
                  transferNote.tone === "ok" ? "bg-green-50 text-green-800 dark:bg-green-950/40 dark:text-green-300"
                    : transferNote.tone === "warn" ? "bg-amber-50 text-amber-900 dark:bg-amber-950/40 dark:text-amber-200" : "bg-muted/50 text-muted-foreground")}>
                  {transferNote.tone === "ok" ? <CircleCheck className="size-4 shrink-0" aria-hidden /> : transferNote.tone === "warn" ? <TriangleAlert className="size-4 shrink-0" aria-hidden /> : null}
                  {transferNote.text}
                </p>}
                {shared && candidate?.alternativeTags.length ? <p className="text-xs text-muted-foreground">
                  These transfers also carry {candidate.alternativeTags.join(", ")}. Use whichever tag names this plan.
                </p> : null}
                <p className="text-xs text-muted-foreground">{shared
                  ? "Transfers whose notes contain this exact tag belong to the plan."
                  : "Everything in this account belongs to the plan; no tags or links needed."}
                {" "}Saving registers it as a plan account; the full list is in card Settings › Instalment plans.</p>
              </>}
              {needsOpening && <div className="grid grid-cols-2 gap-3">
                {input("Already running? Left to pay", openingPrincipal, setOpeningPrincipal, "Optional")}
                {date("At the end of this date", openingDate, setOpeningDate)}
              </div>}
            </>, <GuideLink section="plans">How instalment plans work</GuideLink>)}
            {section("How do you repay it?", <>
              {choice("How do you repay it?", scheduleKind, [
                ["fixed", "Same amount monthly", "A set number of equal instalments."],
                ["minimum-deadline", "Minimum, then the rest", "A monthly minimum, and whatever is left on the last date."],
                ["promotional", "Special terms", "They end on a date; no schedule is estimated."],
                [null, "Just track what is left", "The balance only, without a schedule."],
              ], (next) => { setScheduleKind(next); if (next === "fixed") followTerms({}); })}
              {scheduled && <div className="grid grid-cols-3 gap-3">
                {input("Number of months", months, (next) => { setMonths(next); followTerms({ months: next }); })}
                {scheduleKind === "fixed" && input("Each month", monthly, (next) => { setMonthly(next); setMonthlyTyped(Boolean(next.trim())); }, "Worked out")}
                {date("First one due", firstDue, setFirstDue)}
                {scheduleKind === "minimum-deadline" && <div className="grid grid-cols-2 gap-3">
                  {input("Minimum %", minimumPercent, setMinimumPercent)}
                  {input("At least", minimumFloor, setMinimumFloor)}
                </div>}
                {input("Interest % a year", apr, setApr)}
                {input("One-time fee", upfront, setUpfront)}
                {input("Fee each month", fee, (next) => { setFee(next); followTerms({ fee: next }); })}
              </div>}
              {scheduleKind === "fixed" && <div className="flex items-center gap-2">
                <Checkbox id={`${prefix}-includes-costs`} checked={includesCosts} onCheckedChange={(next) => { setIncludesCosts(next); followTerms({ includesCosts: next }); }} />
                <Label htmlFor={`${prefix}-includes-costs`} className="text-xs">The monthly amount includes interest and fees</Label>
              </div>}
              {scheduleKind === "promotional" && <div className="grid grid-cols-3 gap-3">{date("Terms end on", expiry, setExpiry)}</div>}
              {input("Note", note, setNote, "Optional")}
            </>)}
          </div>
          <section aria-label="Your plan" className="min-h-0 space-y-4 overflow-y-auto border-l bg-muted/30 px-5 py-3.5">
            <div>
              <h3 className="text-sm font-semibold">Your plan</h3>
              <p className="text-xs text-muted-foreground">{trackedAs}</p>
            </div>
            {value && projection?.calculated ? <>
              <div>
                <p className="text-xl font-semibold tabular-nums">{scheduleKind === "fixed"
                  ? `${formatAmount(value.instalmentMinor ?? 0, 2)} × ${plural(value.instalmentCount ?? 0, "month")}`
                  : `Minimum monthly, the rest by ${formatCardDate(projection.rows.at(-1)!.date)}`}</p>
                <p className={cn("text-sm", costly ? "text-muted-foreground" : "text-green-700 dark:text-green-400")}>{costly
                  ? `Costs ${formatAmount(extra, 2)} on top of ${formatAmount(projection.principalMinor, 2)}` : extra > 0 ? `No extra cost, only ${formatAmount(extra, 2)} of rounding` : "No extra cost"}</p>
              </div>
              {progress && progress.tracked.length > 0 && <div className="space-y-1">
                <div className="h-2 overflow-hidden rounded-full bg-border" aria-hidden>
                  <div className="h-full bg-foreground" style={{ width: `${(progress.billedCount / progress.tracked.length) * 100}%` }} />
                </div>
                <p className="text-xs text-muted-foreground">{progress.billedCount} of {progress.tracked.length} billed{left === null ? "" : `, ${formatAmount(left, 2)} left`}</p>
              </div>}
              {projection.warning && <p className="rounded-md border border-amber-500/40 bg-amber-50 px-2 py-1.5 text-xs text-amber-900 dark:bg-amber-950/30 dark:text-amber-200">
                {projection.warning}
              </p>}
              <dl className="space-y-1 text-sm">
                {([
                  ["Amount", projection.principalMinor],
                  ["Interest (estimated)", projection.interestMinor],
                  ["One-time fee", projection.upfrontFeeMinor],
                  ["Monthly fees", projection.monthlyFeesMinor],
                ] as const).map(([label, total]) => <div key={label} className="flex justify-between gap-3">
                  <dt className="text-muted-foreground">{label}</dt><dd className="tabular-nums">{formatAmount(total, 2)}</dd>
                </div>)}
                <div className="flex justify-between gap-3 border-t pt-1 font-semibold">
                  <dt>You pay in all</dt><dd className="tabular-nums">{formatAmount(projection.totalMinor, 2)}</dd>
                </div>
              </dl>
              <table className="w-full text-left text-xs">
                <caption className="sr-only">Expected schedule</caption>
                <thead className="text-muted-foreground">
                  <tr><th className="py-1 font-medium">#</th><th className="font-medium">Due</th><th className="text-right font-medium">Expected</th><th className="w-20 text-right font-medium">State</th></tr>
                </thead>
                <tbody>{projection.rows.map((entry) => {
                  const state = stateOf(entry.index, entry.date);
                  return <tr key={entry.index} className={cn("border-t", entry.final && "font-medium")}>
                    <td className="py-1">{entry.index}</td>
                    <td>{formatCardDate(entry.date)}</td>
                    <td className="text-right tabular-nums">{formatAmount(entry.amountMinor, 2)}</td>
                    <td className={cn("text-right", state === "Billed" ? "text-green-700 dark:text-green-400" : state === "Not seen" ? "text-amber-700 dark:text-amber-400" : "text-muted-foreground")}>
                      {state === "Billed" && <Check className="mr-1 inline size-3" aria-hidden />}{state}
                    </td>
                  </tr>;
                })}</tbody>
              </table>
              <p className="text-xs text-muted-foreground">{projection.reason}</p>
            </> : missing.some(([, done]) => !done) ? <>
              <p className="text-xs text-muted-foreground">Enter these to see every instalment here:</p>
              <ul className="space-y-1 text-sm">{missing.map(([label, done]) => <li key={label} className="flex items-center gap-2">
                {done ? <Check className="size-3.5 text-green-700 dark:text-green-400" aria-hidden /> : <Circle className="size-3.5 text-muted-foreground" aria-hidden />}
                <span className={done ? "text-muted-foreground line-through" : undefined}>{label}</span>
                <span className="sr-only">{done ? "(entered)" : "(missing)"}</span>
              </li>)}</ul>
            </> : <>
              {left !== null && <p className="text-xl font-semibold tabular-nums">{formatAmount(left, 2)} left</p>}
              <p className="text-xs text-muted-foreground">{projection?.reason ?? (needed.length ? "Enter the plan details to see what they come to." : parsed.error)}</p>
            </>}
            <p className="border-t pt-3 text-xs text-muted-foreground">
              Expectations never create payments, fees or debt. Link billed instalments in the plan view.
            </p>
          </section>
        </div>
        <div className="flex items-center justify-between gap-3 border-t px-5 py-3">
          {error ? <p role="alert" className="text-xs text-destructive">{error}</p> : <p role="status" aria-label="Before saving" className="text-xs text-muted-foreground">{standing}</p>}
          <div className="flex shrink-0 gap-2">
            <Button variant="outline" onClick={requestClose}>Cancel</Button>
            <Button disabled={!available || !ready} onClick={save}>Save plan</Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
    {discardDialog}
  </>;
}
