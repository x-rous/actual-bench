import { fractionToPercent, percentToFraction } from "@/features/assets-debt/lib/money";
import { dailyEngineReason, newSimulation, newTracking, openingRate, simKey, switchToDayByDay, type SimulationState, type TrackingState } from "@/features/assets-debt/lib/simulatorModel";
import { money } from "@/features/financial-insights/format";
import { classMapsFromRecords, resolveAccountClass } from "@/lib/account-class";
import { ToolError } from "@/lib/ai/tools/source";
import { fold, pick } from "@/lib/ai/tools/shared";
import type { Account } from "@/types/entities";
import { loanValue, type LoanValue } from "./bench";
import { benchOf, item, plural, signed, titleOf, type ChangeReader } from "./directory";
import type { ChangeInput } from "./tools";
import type { ChangeItem, ChangePlan } from "./types";

type States = { simulation: SimulationState; tracking: TrackingState };
const fraction = (percent: string): string => { const parsed = percentToFraction(percent); if (!parsed.ok || parsed.value === null) throw new ToolError("Give a rate as a plain percentage, such as 5.4."); return parsed.value; };

/** The payments of a loan that are in Actual and not split into principal and interest yet, as its Repayments tab would record them. */
async function planRepayments({ source }: ChangeReader, debt: { id: string; name: string; currentRevision: number }, until: string | undefined, warnings: Set<string>): Promise<{ items: ChangeItem[]; leftToUser: boolean }> {
  const read = await source.trackedLoan?.(debt.id);
  if (!read || read.state === "untracked") throw new ToolError(`Bench does not follow the payments of "${debt.name}" yet. The user can turn that on under Link to Actual on the loan's page.`);
  if (read.state !== "ready") throw new ToolError(`The payments of "${debt.name}" could not be read: ${read.reason}.`);
  const { plan, debt: { liabilityAccountId }, forWrites } = read.loan;
  if (!forWrites || forWrites.unresolved) throw new ToolError(`An earlier write to "${debt.name}" is not settled. The loan's Repayments tab asks what became of it; nothing else is written before that.`);
  const { accounts, transferPayeeByAccount } = forWrites.context, wanted = plan.installments.filter((i) => !until || i.dueDate <= until), items: ChangeItem[] = [], interestOnly: string[] = [];
  for (const inst of wanted) {
    if (inst.status !== "unrecorded" || !inst.proposal || !inst.payment) continue;
    if (inst.proposal.kind === "interest") { interestOnly.push(inst.dueDate); continue; }
    const { row } = inst.payment, used = [liabilityAccountId, row.accountId], split = inst.proposal.kind === "split";
    items.push(item(`Repayment ${inst.no} of ${debt.name}, paid ${row.date} from ${accounts.find((a) => a.id === row.accountId)?.name ?? "an account"}`, `${money(row.amount)} as one transaction`,
      split ? [`principal ${money(inst.principalMinor)}`, `interest ${money(inst.interestMinor)}`, inst.feesMinor ? `fees ${money(inst.feesMinor)}` : null].filter(Boolean).join(", ") : "a transfer to the loan account",
      { do: "loanRepayment", debtId: debt.id, revision: debt.currentRevision, loanAccountId: liabilityAccountId, payees: Object.fromEntries(Object.entries(transferPayeeByAccount).filter(([id]) => used.includes(id))), offBudget: accounts.filter((a) => a.offBudget && used.includes(a.id)).map((a) => a.id), proposal: inst.proposal }));
  }
  const check = wanted.filter((i) => i.status === "check"), missing = wanted.filter((i) => i.status === "missing");
  if (check.length) warnings.add(`${plural(check.length, "repayment")} of ${debt.name} ${check.length === 1 ? "needs" : "need"} a decision on its Repayments tab: ${check.slice(0, 5).map((i) => `${i.dueDate}${i.note ? ` (${i.note.replace(/\.$/, "")})` : ""}`).join("; ")}.`);
  // Bench keeps its own record of such a payment, which only the loan's page writes.
  if (interestOnly.length) warnings.add(`${plural(interestOnly.length, "repayment")} of ${debt.name} ${interestOnly.length === 1 ? "is" : "are"} interest only (due ${interestOnly.slice(0, 6).join(", ")}${interestOnly.length > 6 ? " and later" : ""}). Record ${interestOnly.length === 1 ? "it" : "them"} on its Repayments tab.`);
  if (missing.length) warnings.add(`No payment was found for ${plural(missing.length, "repayment")} of ${debt.name}, due ${missing.slice(0, 6).map((i) => i.dueDate).join(", ")}${missing.length > 6 ? " and later" : ""}.`);
  if (plan.openingAdjustment) warnings.add(`The opening balance of ${debt.name} differs from Actual by ${money(plan.opening.differenceMinor)}. That is put right on its Repayments tab.`);
  if (!items.length && !check.length && !missing.length && !interestOnly.length) warnings.add(`Every repayment of ${debt.name} so far is recorded.`);
  return { items, leftToUser: interestOnly.length > 0 };
}

/** Loans: setting one up, a new rate, planned extra repayments and its name. */
export async function planLoans(reader: ChangeReader, input: ChangeInput<"loans">): Promise<ChangePlan> {
  const store = benchOf(reader), items: ChangeItem[] = [], warnings = new Set<string>(), debts = await store.debts();
  const accounts = (await reader.state.entities("account")) as Account[], open = new Map<string, States & { value: LoanValue }>(), made = new Set(debts.map((d) => fold(d.name))), recorded = new Set<string>();
  let leftToUser = false;
  const built = (states: States, name: string): LoanValue => {
    const result = loanValue(states.simulation, states.tracking, store.budgetSyncId);
    if (!result.ok) throw new ToolError(`${name}: ${result.error}.`);
    return result.value;
  };
  /** A date inside a repayment period needs the calculation by day; the page asks about it, so here it is said. */
  const settled = (sim: SimulationState, name: string): SimulationState => {
    if (!dailyEngineReason(sim)) return sim;
    warnings.add(`${name} is calculated day by day from now on, because a date falls inside a repayment period.`);
    return switchToDayByDay(sim);
  };

  for (const line of input.items) {
    if (line.do === "add") {
      const { amount, rate_percent, term_months, start_date } = line;
      if (!amount || rate_percent === undefined || !term_months || !start_date) throw new ToolError(`Adding "${line.loan}" needs amount, rate_percent, term_months and start_date.`);
      if (made.has(fold(line.loan))) throw new ToolError(`There is already a loan called "${line.loan}".`);
      made.add(fold(line.loan));
      const account = line.account ? pick(accounts, line.account, (a) => a.name, "account") : null, payFrom = line.pay_from ? pick(accounts, line.pay_from, (a) => a.name, "account") : null;
      if (account && (account.closed || !account.offBudget)) throw new ToolError(`"${account.name}" is ${account.closed ? "closed" : "on budget"}. A loan needs an open off-budget account.`);
      if (account && debts.some((d) => d.liabilityAccountId === account.id)) throw new ToolError(`"${account.name}" belongs to another loan already.`);
      const type = account ? resolveAccountClass(account.id, account.groupId, classMapsFromRecords(await store.classes())).accountClass : null;
      if (account && type !== "loan") warnings.add(`The account ${account.name} does not have the type Loan yet, so other pages may count it differently.`);
      const base = newSimulation({ currency: debts[0]?.currency ?? "USD", minorDigits: 2, today: start_date });
      const simulation = settled({ ...base, principalMinor: signed(amount), termMonths: term_months, startDate: start_date, rates: [{ ...openingRate(start_date), annualRateDecimal: fraction(rate_percent) }], firstPaymentDate: line.first_payment ?? null }, line.loan);
      const tracking: TrackingState = { ...newTracking(simulation), name: line.loan, debtType: line.type ?? "personal-loan", direction: line.lent ? "owed-to-me" : "owed-by-me", liabilityAccountId: account?.id ?? null, paymentAccountId: payFrom?.id ?? null, status: account ? "active" : "draft" };
      const value = built({ simulation, tracking }, line.loan);
      items.push(item(`New loan ${line.loan}`, null, `${money(signed(amount))} at ${rate_percent}% over ${plural(term_months, "month")} from ${start_date}${account ? `, in ${account.name}` : ", saved as a draft"}`, { do: "bench", kind: "loan", id: "", before: null, after: value }));
      if (!account) warnings.add("Without its account in Actual the loan is a draft. Link it on the Loans page.");
      else warnings.add("Following its payments in Actual is switched on afterwards, on the loan's own page.");
      continue;
    }
    const debt = pick(debts, line.loan, (d) => d.name, "loan"), now = open.get(debt.id) ?? (await store.loan(debt.id));
    if (!now) throw new ToolError(`"${debt.name}" cannot be changed here. Open it on the Loans page.`);
    // The split of a repayment follows from the loan's saved terms, so the two are never changed together.
    if (recorded.has(debt.id) || (line.do === "record" && open.has(debt.id))) throw new ToolError(`Record the repayments of "${debt.name}" once, in a change without any other line about this loan.`);
    if (line.do === "record") {
      recorded.add(debt.id);
      const read = await planRepayments(reader, debt, line.until, warnings);
      items.push(...read.items); leftToUser ||= read.leftToUser;
      continue;
    }
    let { simulation, tracking } = now, shown: [string, string | null, string];
    if (line.do === "rename") {
      if (!line.rename) throw new ToolError(`Give the new name of "${debt.name}" in rename.`);
      if (made.has(fold(line.rename)) && fold(line.rename) !== fold(debt.name)) throw new ToolError(`There is already a loan called "${line.rename}".`);
      if (line.rename === tracking.name) continue;
      shown = [`Loan ${tracking.name}`, tracking.name, line.rename]; tracking = { ...tracking, name: line.rename };
    } else if (line.do === "rate") {
      const { rate_percent, date } = line;
      if (rate_percent === undefined || !date) throw new ToolError(`A new rate for "${debt.name}" needs rate_percent and date.`);
      if (date <= simulation.startDate) throw new ToolError(`The rate the loan started with is changed on its own page. Give a date after ${simulation.startDate}.`);
      const earlier = [...simulation.rates].filter((r, i) => i === 0 || r.accrualEffectiveFrom <= date).sort((a, b) => a.accrualEffectiveFrom.localeCompare(b.accrualEffectiveFrom)).at(-1);
      // It is that rate already on this day: nothing to add, and nothing for the next line to go on from.
      if (Number(fraction(rate_percent)) === Number(earlier?.annualRateDecimal ?? NaN)) continue;
      shown = [`Rate of ${debt.name} from ${date}`, `${fractionToPercent(earlier?.annualRateDecimal ?? null)}%`, `${rate_percent}%`];
      simulation = settled({ ...simulation, rates: [...simulation.rates.filter((r, i) => i === 0 || r.accrualEffectiveFrom !== date), { ...openingRate(date), annualRateDecimal: fraction(rate_percent) }].sort((a, b) => a.accrualEffectiveFrom.localeCompare(b.accrualEffectiveFrom)) }, debt.name);
    } else {
      const { amount, date, until } = line;
      if (!amount || !date) throw new ToolError(`An extra repayment on "${debt.name}" needs amount and date.`);
      if (date <= simulation.startDate) throw new ToolError(`Give a date after ${simulation.startDate}, when the loan started.`);
      shown = [`Planned extra repayment on ${debt.name}`, null, `${money(signed(amount))} ${until ? `every month from ${date} to ${until}` : `on ${date}`}`];
      simulation = settled({ ...simulation, assumptions: [...simulation.assumptions, { key: simKey("assumption"), kind: "extra-repayment", effectiveFrom: date, recurrence: until ? { frequency: "monthly", until } : null, amountMinor: signed(amount), feeTreatment: null, offsetAccountId: null, note: line.note ?? null }] }, debt.name);
      warnings.add("A planned extra repayment changes the loan's forecast. It moves no money.");
    }
    const value = built({ simulation, tracking }, debt.name);
    open.set(debt.id, { simulation, tracking, value });
    items.push(item(...shown, { do: "bench", kind: "loan", id: debt.id, before: now.value, after: value }));
  }
  // Nothing to prepare for any loan: say what is left, not that it is like this already.
  if (!items.length && leftToUser) throw new ToolError([...warnings].join(" "));
  return { title: items.length === 1 ? titleOf(items[0]) : plural(items.length, "loan change"), items, warnings: [...warnings] };
}
