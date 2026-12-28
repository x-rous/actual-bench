import { money, signedMoney } from "@/features/financial-insights/format";
import { addMonths, monthLabel, monthOf } from "@/lib/financial-insights/period";
import { oneMonth } from "@/lib/ai/tools/periods";
import { fold } from "@/lib/ai/tools/shared";
import { ToolError } from "@/lib/ai/tools/source";
import type { CategoryInfo } from "@/lib/financial-insights/breakdowns";
import type { TransportBudgetMonthCategory } from "@/lib/actual/transport";
import { item, plural, readDirectory, signed, type ChangeReader } from "./directory";
import { draftBudget, type Drafted } from "./planDraft";
import type { ChangeInput } from "./tools";
import type { ChangeItem, ChangePlan } from "./types";

export async function planBudget(reader: ChangeReader, input: ChangeInput<"budget">): Promise<ChangePlan> {
  const { source, state, today } = reader;
  if (!input.set?.length && !input.move?.length && !input.fill && !input.rollover?.length && input.hold_for_next_month === undefined) throw new ToolError("Give set, move, fill, rollover or hold_for_next_month.");
  const dir = await readDirectory(reader), envelope = (await source.budgetType()) === "envelope", known = new Set(await state.months());
  const first = oneMonth(input.month, today), months = Array.from({ length: input.months }, (_, i) => addMonths(first, i));
  const missing = months.filter((m) => !known.has(m));
  if (missing.length) throw new ToolError(`The budget has no ${missing.map(monthLabel).join(", ")} yet. Actual keeps months up to a year or so ahead.`);
  if (input.hold_for_next_month !== undefined && !envelope) throw new ToolError("Only an envelope budget can hold money for next month.");
  const budgeted = (name: string): CategoryInfo => {
    const c = dir.category(name);
    if (c.isIncome && envelope) throw new ToolError(`"${c.name}" is an income category. An envelope budget has no amount for those.`);
    return c;
  };

  const items: ChangeItem[] = [], warnings: string[] = [];
  /** What the months before leave the next ones less, or more, of To Budget. What is only held comes back a month later. */
  let passedOn = 0;
  for (const month of months) {
    const label = monthLabel(month), data = await state.month(month);
    const cells = new Map(data.categoryGroups.flatMap((g) => g.categories).map((c) => [c.id, c]));
    /** What each category is given by this change so far: two lines on one category follow each other. */
    const planned = new Map<string, number>();
    const cellOf = (c: CategoryInfo): TransportBudgetMonthCategory => { const cell = cells.get(c.id); if (!cell) throw new ToolError(`"${c.name}" is not in the budget of ${label}.`); return cell; };
    const now = (c: CategoryInfo) => planned.get(c.id) ?? cellOf(c).budgeted ?? 0;
    const give = (c: CategoryInfo, after: number, why: string | null = null) => {
      const before = now(c);
      if (after === before) return;
      planned.set(c.id, after);
      items.push(item(`${c.name}, ${label}`, money(before), `${money(after)}${why ? ` (${why})` : ""}`, { do: "budget", month, categoryId: c.id, before, after }));
    };
    const before = [...cells.values()].reduce((s, c) => s + (c.budgeted ?? 0), 0);

    if (input.fill) {
      const { from, group, only_empty } = input.fill, only = group ? dir.group(group).id : null;
      const wanted = dir.categories.map(dir.info).filter((c) => cells.has(c.id) && !c.hidden && !(c.isIncome && (envelope || from === "overspent")) && (!only || c.groupId === only) && !(only_empty && now(c) !== 0));
      const count = from.startsWith("average-") ? Number(from.slice(8)) : from === "last-month" ? 1 : 0;
      const end = from.startsWith("average-") && month >= monthOf(today) ? addMonths(monthOf(today), -1) : addMonths(month, -1);
      const earlier: Map<string, TransportBudgetMonthCategory>[] = [];
      for (let i = 0; i < count; i += 1) { const m = addMonths(end, -i); if (known.has(m)) earlier.push(new Map((await state.month(m)).categoryGroups.flatMap((g) => g.categories).map((c) => [c.id, c]))); }
      if (count && !earlier.length) throw new ToolError("There is no earlier month in the budget to take the amounts from.");
      if (count > 1 && earlier.length < count) warnings.push(`Only ${plural(earlier.length, "earlier month")} could be averaged.`);
      let drafted: Map<string, Drafted> | null = null;
      if (from === "draft") {
        const lastMonth = addMonths(month, -1), last = known.has(lastMonth) ? new Map((await state.month(lastMonth)).categoryGroups.flatMap((g) => g.categories).map((c) => [c.id, c.budgeted ?? 0])) : new Map<string, number>();
        const made = await draftBudget(source, month, wanted.map((c) => ({ id: c.id, name: c.name, isIncome: c.isIncome, budgeted: now(c) })), last, envelope ? data.toBudget + passedOn + wanted.reduce((s, c) => s + now(c), 0) : null);
        drafted = made.by; warnings.push(...made.notes);
      }
      for (const c of wanted) {
        const cell = cells.get(c.id)!;
        if (from === "zero") give(c, 0);
        else if (from === "overspent") { if ((cell.balance ?? 0) < 0) give(c, now(c) - (cell.balance ?? 0)); }
        else if (from === "draft") { const d = drafted!.get(c.id)!; give(c, d.amount, d.bills ? `bills ${money(d.bills)}${d.usual ? `, usual ${money(d.usual)}` : ""}` : d.usual ? `usual ${money(d.usual)}` : null); }
        else if (from === "last-month") give(c, earlier[0].get(c.id)?.budgeted ?? 0);
        else give(c, Math.max(0, Math.round(earlier.reduce((s, m) => s + (m.get(c.id)?.spent ?? 0), 0) / earlier.length) * (c.isIncome ? 1 : -1)) + 0);
      }
    }
    for (const line of input.set ?? []) {
      if ((line.amount === undefined) === (line.add === undefined)) throw new ToolError(`Give either amount or add for "${line.category}".`);
      const c = budgeted(line.category);
      give(c, line.amount !== undefined ? signed(line.amount) : now(c) + signed(line.add!));
    }
    for (const line of input.move ?? []) {
      if (/^to[ -]?budget$/.test(fold(line.from)) || /^to[ -]?budget$/.test(fold(line.to))) throw new ToolError("To Budget is what is left over, so nothing is moved to or from it. Use set, with add, on the other category.");
      const from = budgeted(line.from), to = budgeted(line.to), amount = signed(line.amount), start: [number, number] = [now(from), now(to)];
      if (from.id === to.id) throw new ToolError("Money can only be moved between two different categories.");
      if (amount === 0) continue;
      const left = (cellOf(from).balance ?? 0) + start[0] - (cellOf(from).budgeted ?? 0);
      if (left < amount) warnings.push(`${from.name} has ${money(left)} available in ${label}, so moving ${money(amount)} leaves it overspent.`);
      planned.set(from.id, start[0] - amount); planned.set(to.id, start[1] + amount);
      items.push(item(`Move ${money(amount)} from ${from.name} to ${to.name}, ${label}`, `${money(start[0])} and ${money(start[1])}`, `${money(start[0] - amount)} and ${money(start[1] + amount)}`, { do: "move", month, from: from.id, to: to.id, amount, before: start }));
    }

    let left = data.toBudget + passedOn;
    const change = [...cells.values()].reduce((s, c) => s + (planned.get(c.id) ?? c.budgeted ?? 0), 0) - before;
    if (input.hold_for_next_month !== undefined) {
      const after = signed(input.hold_for_next_month), held = data.forNextMonth;
      if (after !== held) {
        // Actual lets go of what is held first, and then holds no more than is left. Letting all of it go always works.
        const most = Math.max(0, left - change + held);
        if (after > most) throw new ToolError(`No more than ${money(most)} can be held in ${label}: that is what is left to budget, with what is held now.`);
        items.push(item(`Held for next month, ${label}`, money(held), money(after), { do: "hold", month, before: held, after }));
        left -= after - held;
      }
    }
    if (envelope) {
      // Overspending comes off To Budget of the next month, unless it rolls over: covering it takes nothing from there.
      const covered = [...planned].reduce((s, [id, after]) => { const c = cells.get(id)!, was = c.balance ?? 0; return c.carryover ? s : s + Math.max(0, -was) - Math.max(0, -(was + after - (c.budgeted ?? 0))); }, 0);
      passedOn += covered - change;
    }
    if (envelope && change !== 0) {
      const next = left - change;
      if (next < 0 && next < left) warnings.push(`To Budget of ${label} goes from ${money(left)} to ${money(next)}: more is budgeted than there is.`);
      else if (months.length === 1) warnings.push(`To Budget of ${label} goes from ${money(left)} to ${money(next)}.`);
    }
    if (!envelope && input.move?.length) warnings.push("This is a tracking budget: this changes the plan of these categories. No money is moved.");
    if (!envelope && change !== 0 && months.length === 1) warnings.push(`Budgeted in ${label} in all: ${signedMoney(change)}.`);
  }
  for (const { category, on } of input.rollover ?? []) {
    const c = budgeted(category), cell = await state.cell(first, c.id);
    if (!cell) throw new ToolError(`"${c.name}" is not in the budget of ${monthLabel(first)}.`);
    if (!!cell.carryover !== on) items.push(item(`Rollover of overspending for ${c.name}, from ${monthLabel(first)} on`, cell.carryover ? "on" : "off", on ? "on" : "off", { do: "carryover", month: first, categoryId: c.id, before: !!cell.carryover, after: on, later: { before: await state.turnsAfter(first, c.id), after: [] } }));
  }
  const span = months.length > 1 ? `${monthLabel(months[0])} to ${monthLabel(months.at(-1)!)}` : monthLabel(first);
  return { title: `Budget of ${span}`, items, warnings };
}
