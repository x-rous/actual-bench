"use client";
import { useId, useState } from "react";
import { X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { DateInput } from "@/components/ui/date-input";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";
import { addDays, daysBetween } from "@/lib/financial-models/calendar/dates";
import { closingAfter, cycleDates, type BillingDays } from "../lib/cycles";
import { CARD_DATE_FORMAT, formatCardDate } from "../lib/displayDates";
import type { BillingChange, DueRule } from "../lib/models";
import { billingWords } from "../lib/billingWords";

/** Billing days as they are typed. */
export type BillingDraft = { closingDay: string; dueKind: string; dueValue: string; closingDaysBeforeDue: string };

/** The billing days a draft stands for; throws what is wrong with it, in words. */
export function billingFrom(draft: BillingDraft): Pick<BillingChange, "closingDay" | "closingDaysBeforeDue"> & { dueRule: DueRule | null } {
  const floating = draft.dueKind === "close-before-due";
  const closingDay = !floating && draft.closingDay.trim() ? Number(draft.closingDay) : null;
  const closingDaysBeforeDue = floating ? Number(draft.closingDaysBeforeDue) : null;
  if (closingDaysBeforeDue !== null && (!Number.isInteger(closingDaysBeforeDue) || closingDaysBeforeDue < 1 || closingDaysBeforeDue > 28)) {
    throw new Error("Enter 1 to 28 days from closing to the due date");
  }
  if (floating && !draft.dueValue.trim()) throw new Error("Enter the payment due day");
  if (closingDay !== null && (!Number.isInteger(closingDay) || closingDay < 1 || closingDay > 31)) {
    throw new Error("Enter a statement closing day from 1 to 31");
  }
  const due = draft.dueValue.trim() ? Number(draft.dueValue) : null;
  if (due !== null && !Number.isInteger(due)) throw new Error("Enter whole days for the due rule");
  return { closingDay, closingDaysBeforeDue, dueRule: due === null ? null : { kind: draft.dueKind === "days-after-close" ? "days-after-close" : "day-of-month", value: due } };
}

/** The fields of billing days, the same in card Settings and for a change of them. */
export function BillingRuleFields({ value, onChange }: { value: BillingDraft; onChange: (key: keyof BillingDraft, value: string) => void }) {
  const prefix = useId(), floating = value.dueKind === "close-before-due", after = value.dueKind === "days-after-close";
  const field = (key: keyof BillingDraft, label: string, min: number, max: number, rest: { disabled?: boolean; placeholder?: string } = {}) => <div className="min-w-0 space-y-1">
    <Label htmlFor={`${prefix}-${key}`} className="text-xs leading-4 text-muted-foreground">{label}</Label>
    <Input id={`${prefix}-${key}`} type="number" min={min} max={max} value={rest.disabled ? "" : value[key]} onChange={(event) => onChange(key, event.target.value)} {...rest} />
  </div>;
  return <>
    {field("closingDay", "Statement closing day", 1, 31, floating ? { disabled: true, placeholder: "Varies by month" } : {})}
    <div className="min-w-0 space-y-1">
      <Label htmlFor={`${prefix}-kind`} className="text-xs leading-4 text-muted-foreground">Due date rule</Label>
      <Select id={`${prefix}-kind`} value={value.dueKind} onValueChange={(next) => onChange("dueKind", next)}
        options={[{ value: "days-after-close", label: "Days after closing" }, { value: "day-of-month", label: "Day of month" },
          { value: "close-before-due", label: "Day of month, closing varies" }]} />
    </div>
    {field("dueValue", after ? "Days until payment due" : "Payment due day", after ? 0 : 1, after ? 90 : 31)}
    {floating && field("closingDaysBeforeDue", "Days from closing to due date", 1, 28)}
  </>;
}

type Props = {
  /** The billing days before the first change. */
  starting: Required<BillingDays>;
  today: string;
  onChange: (changes: BillingChange[]) => void;
  onClose: () => void;
};

/** The last statement on the old days and the first on the new, so a change shows what it does before it is added. */
function transition(starting: Required<BillingDays>, changes: BillingChange[], from: string) {
  const days = { ...starting, billingChanges: changes }, first = cycleDates(days, closingAfter(days, addDays(from, -1)));
  return { ...first, length: daysBetween(first.periodStart, first.closingDate) + 1, last: addDays(first.periodStart, -1) };
}

/**
 * Record new billing days from a date (card Settings), past or to come. Statements that closed before it keep
 * the days they had. Saved with the card.
 */
export function BillingChangesDialog({ starting, today, onChange, onClose }: Props) {
  const changes = starting.billingChanges, latest = changes.at(-1) ?? starting;
  const [date, setDate] = useState(today);
  const [draft, setDraft] = useState<BillingDraft>(() => ({
    closingDay: latest.closingDay?.toString() ?? "", dueKind: latest.closingDaysBeforeDue !== null ? "close-before-due" : latest.dueRule?.kind ?? "day-of-month",
    dueValue: latest.dueRule?.value.toString() ?? "", closingDaysBeforeDue: latest.closingDaysBeforeDue?.toString() ?? "",
  }));
  const [error, setError] = useState("");
  // The field keeps its last good date while it shows one it could not read.
  const [dateRead, setDateRead] = useState(true);
  const prefix = useId();

  function withDraft(): BillingChange[] {
    if (!date || !dateRead) throw new Error("Enter the date the new billing days start");
    const { dueRule, ...rule } = billingFrom(draft);
    if (rule.closingDay === null && rule.closingDaysBeforeDue === null) throw new Error("Enter the new closing day");
    if (!dueRule || (dueRule.kind === "day-of-month" ? dueRule.value < 1 || dueRule.value > 31 : dueRule.value < 0 || dueRule.value > 90)) throw new Error("Enter when payment is due");
    return [...changes.filter((entry) => entry.effectiveDate !== date), { effectiveDate: date, ...rule, dueRule }].sort((a, b) => a.effectiveDate.localeCompare(b.effectiveDate));
  }
  let preview: ReturnType<typeof transition> | null = null;
  try { preview = transition(starting, withDraft(), date); } catch { preview = null; }
  function record() {
    try { onChange(withDraft()); setError(""); } catch (cause) { setError((cause as Error).message); }
  }

  return <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
    <DialogContent className="sm:max-w-xl">
      <DialogHeader>
        <DialogTitle>Change billing days from a date</DialogTitle>
        <DialogDescription>Statements closing on or after the date use the new days. Earlier ones keep the days they had, and saved statements never change.</DialogDescription>
      </DialogHeader>
      <div className="grid grid-cols-2 gap-3">
        <div className="col-span-2 w-1/2 space-y-1 pr-1.5">
          <Label htmlFor={`${prefix}-date`} className="text-xs text-muted-foreground">New days start on</Label>
          <DateInput id={`${prefix}-date`} value={date} onValueChange={setDate} onValidityChange={setDateRead} dateFormat={CARD_DATE_FORMAT} />
        </div>
        <BillingRuleFields value={draft} onChange={(key, value) => setDraft((current) => ({ ...current, [key]: value }))} />
      </div>
      {preview && <p role="status" className="border-y bg-muted/40 px-3 py-2 text-xs text-muted-foreground">
        The statement before closes <strong className="font-medium text-foreground">{formatCardDate(preview.last)}</strong>, the first on the new days closes{" "}
        <strong className="font-medium text-foreground">{formatCardDate(preview.closingDate)}</strong> ({preview.length} days) and is due{" "}
        <strong className="font-medium text-foreground">{formatCardDate(preview.dueDate)}</strong>.
      </p>}
      {error && <p role="alert" className="text-xs text-destructive">{error}</p>}
      <div className="flex justify-end"><Button type="button" size="sm" variant="outline" onClick={record}>Add change</Button></div>
      <div>
        <p className="mb-1 text-xs font-medium text-muted-foreground">Billing day history</p>
        <ul aria-label="Billing day history" className="divide-y rounded-md border text-sm">
          {[...changes].reverse().map((entry) => <li key={entry.effectiveDate} className="flex items-center gap-3 px-3 py-1.5">
            <span className="w-28 shrink-0">{formatCardDate(entry.effectiveDate)}</span>
            <span className="min-w-0 flex-1">{billingWords(entry)}</span>
            {entry.effectiveDate > today && <span className="text-xs text-muted-foreground">upcoming</span>}
            <Button type="button" size="icon-xs" variant="ghost" aria-label={`Remove the change on ${formatCardDate(entry.effectiveDate)}`}
              onClick={() => onChange(changes.filter((other) => other !== entry))}><X className="size-3" aria-hidden /></Button>
          </li>)}
          <li className="flex items-center gap-3 px-3 py-1.5 text-muted-foreground">
            <span className="w-28 shrink-0">Before</span><span className="min-w-0 flex-1">{billingWords(starting) || "Not set"}</span>
          </li>
        </ul>
      </div>
      <DialogFooter><Button type="button" onClick={onClose}>Done</Button></DialogFooter>
    </DialogContent>
  </Dialog>;
}
