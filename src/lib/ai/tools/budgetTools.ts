import { money } from "@/features/financial-insights/format";
import type { TransportBudgetMonth } from "@/lib/actual/transport";
import { addMonths, lastDayOf, monthLabel, monthOf, type ResolvedPeriod } from "@/lib/financial-insights/period";
import type { ToolCell, ToolResult } from "./definitions";
import { categoryScope } from "./names";
import { daysPeriod, periodLabel } from "./periods";
import { budgetKind, counting, percent, range, sum, weekStart, type Runner } from "./shared";
import { ToolError, type ToolSource } from "./source";

/** The budget as Actual keeps it: an amount for each category and month, what was spent, and what is left. */

const MAX_MONTHS = 36;

const ONLY = { overspent: "Over budget", "money-left": "Money left", "not-budgeted": "Spent without a budget" } as const;

/** One category in one month. `spent` is positive for money out; for an income category it is what was received. */
type Cell = { month: string; id: string; name: string; groupName: string; isIncome: boolean; hidden: boolean; budgeted: number; spent: number; balance: number; rollover: boolean };

function cellsOf(data: TransportBudgetMonth, month: string): Cell[] {
  return data.categoryGroups.flatMap((g) => g.categories.map((c): Cell => {
    // The budget goes by the category's own mark: one moved between groups keeps it.
    const isIncome = g.is_income || c.is_income === true;
    return { month, id: c.id, name: c.name, groupName: g.name, isIncome, hidden: !!(c.hidden || g.hidden), budgeted: c.budgeted ?? 0, spent: isIncome ? c.received ?? c.spent ?? 0 : 0 - (c.spent ?? 0), balance: c.balance ?? 0, rollover: !!c.carryover };
  }));
}

/**
 * What a category still needs for its goal. Actual sets the goal when budget templates are applied. One that grows over time is held
 * against the balance, any other against what is budgeted in the month, as the colours in Actual's budget do.
 */
type Goal = { minor: number; short: number; long: boolean };
async function readGoals(source: ToolSource, type: "envelope" | "tracking", cells: readonly Cell[], months: readonly string[]): Promise<Map<string, Goal>> {
  const rows = await source.query<{ month: number | string; category: string; goal: number | null; long_goal: number | null }>({
    table: type === "tracking" ? "reflect_budgets" : "zero_budgets", filter: { $and: [{ month: { $gte: Number(months[0].replace("-", "")) } }, { month: { $lte: Number(months[months.length - 1].replace("-", "")) } }, { goal: { $ne: null } }] }, select: ["month", "category", "goal", "long_goal"],
  });
  const at = new Map(cells.map((c) => [`${c.id} ${c.month.replace("-", "")}`, c]));
  return new Map(rows.flatMap((r): [string, Goal][] => { const key = `${r.category} ${String(r.month).replace("-", "")}`, cell = at.get(key), long = !!r.long_goal; return cell && r.goal !== null ? [[`${cell.id} ${cell.month}`, { minor: r.goal, short: Math.max(0, r.goal - (long ? cell.balance : cell.budgeted)), long }]] : []; }));
}

/** The months asked for that the budget has, also those still to come. */
function monthsAsked(text: string | undefined, today: string, known: readonly string[], firstDayOfWeek: number): { months: string[]; missing: string[] } {
  const current = monthOf(today), days = text?.trim() ? daysPeriod(text, today, firstDayOfWeek) : { from: current, to: current };
  if (!known.length) throw new ToolError("The budget has no months yet.");
  // All of it up to now: months ahead are only counted when they are asked for.
  if (!days) return { months: known.filter((m) => m <= current), missing: [] };
  const asked: string[] = [];
  for (let m = monthOf(days.from); m <= monthOf(days.to) && asked.length < 600; m = addMonths(m, 1)) asked.push(m);
  const have = new Set(known), months = asked.filter((m) => have.has(m));
  if (!months.length) throw new ToolError(`There is no budget for ${asked.length === 1 ? monthLabel(asked[0]) : "these months"}. Budgets run from ${monthLabel(known[0])} to ${monthLabel(known[known.length - 1])}.`);
  return { months, missing: asked.filter((m) => !have.has(m)) };
}

function periodOf(months: readonly string[], today: string): ResolvedPeriod {
  const startMonth = months[0], endMonth = months[months.length - 1], partial = endMonth === monthOf(today);
  return { startMonth, endMonth, months: [...months], startDate: `${startMonth}-01`, endDate: partial ? today : lastDayOf(endMonth), partial, label: "" };
}

export const getBudget: Runner<"get_budget"> = async (source, input): Promise<ToolResult> => {
  const known = [...(await source.budgetMonths())].sort(), { months, missing } = monthsAsked(input.period, source.today, known, await weekStart(source, input.period));
  if (months.length > MAX_MONTHS) throw new ToolError(`The budget can be read for up to ${MAX_MONTHS} months at a time, and this is ${months.length}. Use a shorter period.`);
  const type = await source.budgetType(), data: TransportBudgetMonth[] = [];
  for (const month of months) data.push(await source.budgetMonth(month));
  const all = data.flatMap((d, i) => cellsOf(d, months[i]));
  // A category can be missing from a month it did not exist in, so names come from all of them, as they are now.
  const names = [...new Map(all.map((c) => [c.id, c])).values()], found = categoryScope(names, input.category), scope = found && { ...found, items: [...counting(found.items, type)] }, ids = scope && new Set(scope.items.map((c) => c.id));
  // A tracking budget leaves hidden categories out of its totals, an envelope budget does not.
  const cells = ids ? all.filter((c) => ids.has(c.id)) : type === "tracking" ? all.filter((c) => !c.hidden) : all;
  const current = monthOf(source.today), one = months.length === 1, period = periodOf(months, source.today);
  const incomeOnly = !!scope && scope.items.every((c) => c.isIncome), counted = cells.filter((c) => c.isIncome === incomeOnly);
  const used = incomeOnly ? "received" : "spent", single = scope?.items.length === 1;

  const by = input.by ?? (scope && !one ? "month" : "category");
  const budgeted = sum(counted.map((c) => c.budgeted)), spent = sum(counted.map((c) => c.spent));
  const lastCells = counted.filter((c) => c.month === months[months.length - 1]), left = sum(lastCells.map((c) => c.balance));

  // What is over: its balance is below zero, as Budget Cockpit marks it. Over several months, more was spent than budgeted.
  const overspent = one && !incomeOnly ? counted.filter((c) => c.balance < 0).map((c) => ({ ...c, earlier: Math.min(-c.balance, Math.max(0, c.budgeted - c.spent - c.balance)) })).sort((a, b) => a.balance - b.balance) : [];
  const over = -sum(overspent.map((o) => o.balance)), earlier = sum(overspent.map((o) => o.earlier));
  const overTotals: Record<string, ToolCell> = overspent.length || (one && !single && !incomeOnly) ? { overspent_categories: overspent.length, total_overspent: money(over), ...(earlier > 0 ? { of_which_from_earlier_months: money(earlier), of_which_from_this_month: money(over - earlier) } : {}) } : {};

  // One month of the categories, or one category over the months: elsewhere goals of different months or categories would be added up.
  const goalsFit = !input.only && !incomeOnly && ((one && by === "category") || (single && by === "month"));
  let goals = new Map<string, Goal>(), goalsUnread = false;
  if (goalsFit) try { goals = await readGoals(source, type, counted, months); } catch { goalsUnread = true; }
  const goalCells = (id: string, month: string): ToolCell[] => { if (!goals.size) return []; const g = goals.get(`${id} ${month}`); return [g ? money(g.minor) : null, g ? (g.short ? money(g.short) : "reached") : null]; };
  const goalColumns = goals.size ? ["goal", "still needed for goal"] : [], short = one ? [...goals.values()].filter((g) => g.short > 0) : [];
  const goalTotals: Record<string, ToolCell> = goals.size && one ? { categories_with_a_goal: goals.size, goals_not_reached: short.length, still_needed_for_goals: money(sum(short.map((g) => g.short))) } : {};

  const label = `${scope ? `, ${scope.label}` : ""}`, said = one ? monthLabel(months[0]) : periodLabel(period);
  const ahead = months.filter((m) => m > current);
  const notes = [
    ...(scope?.notes ?? []),
    ...(ahead.length === months.length ? [budgeted ? `${one ? "This month has" : "These months have"} not started: these are planned amounts.` : `Nothing is budgeted for ${one ? "this month" : "these months"} yet; balances are what is carried over.`] : ahead.length ? [`${monthLabel(ahead[0])}${ahead.length > 1 ? ` to ${monthLabel(ahead[ahead.length - 1])}` : ""} ${ahead.length > 1 ? "have" : "has"} not started, so nothing is spent there yet.`] : []),
    ...(!one && months.includes(current) ? [`${monthLabel(current)} is not over.`] : []),
    ...(goals.size ? ["A goal comes from Actual's budget templates, as they were last applied. It is held against what is budgeted in the month, or against the balance for a goal to save up to."] : []), ...(goalsUnread ? ["Goals could not be read."] : []),
    ...(missing.length ? [`The budget has no ${missing.length === 1 ? monthLabel(missing[0]) : `${missing.length} of the months asked for`}. It runs from ${monthLabel(known[0])} to ${monthLabel(known[known.length - 1])}.`] : []),
  ];
  const kindNote = `${budgetKind(type)} On-budget accounts only; transfers with a category count as spent, as Actual counts them.`;
  const head = { title: `Budget for ${said}${label}`, period: range(period) };

  if (input.only === "overspent" && one) {
    return { ...head, title: `Overspent in ${said}${label}`, totals: { overspent_categories: overspent.length, total_overspent: money(over), ...overTotals }, columns: ["category", "overspent by", "budgeted", "spent", ...(earlier > 0 ? ["from earlier months"] : []), "group"], rows: overspent.map((o) => [o.name, money(-o.balance), money(o.budgeted), money(o.spent), ...(earlier > 0 ? [o.earlier ? money(o.earlier) : null] : []), o.groupName]), notes: [...notes, "Largest first. Overspent means the category's balance is below zero, as in Budget Cockpit.", kindNote] };
  }

  // The headline of a tracking budget, as To Budget is that of an envelope budget: what was planned to be saved, and what was.
  const income = cells.filter((c) => c.isIncome), planned = sum(income.map((c) => c.budgeted)) - budgeted, begun = months.filter((m) => m <= current);
  const savings: Record<string, ToolCell> = scope || type !== "tracking" ? {} : { savings_planned: money(planned), ...(begun.length ? { [begun.includes(current) ? "saved_so_far" : "saved"]: money(sum(income.map((c) => c.spent)) - spent) } : {}) };

  const totals: Record<string, ToolCell> = {
    ...(scope && !incomeOnly && cells.some((c) => c.isIncome) ? { income_received: money(sum(cells.filter((c) => c.isIncome).map((c) => c.spent))) } : {}),
    ...(!scope ? { income: money(sum(data.map((d) => d.totalIncome))), ...(cells.some((c) => c.isIncome && c.budgeted) ? { income_budgeted: money(sum(cells.filter((c) => c.isIncome).map((c) => c.budgeted))) } : {}) } : {}),
    budgeted: money(budgeted), [used]: money(spent), [incomeOnly ? "still_to_come" : "budgeted_less_spent"]: money(budgeted - spent), ...(!incomeOnly && budgeted > 0 ? { spent_of_budget: percent(spent, budgeted) } : {}),
    ...(incomeOnly ? {} : { [one ? "balance" : "balance_at_end"]: money(left) }),
    ...(!scope && one && type === "envelope" ? { to_budget: money(data[0].toBudget), ...(data[0].forNextMonth ? { held_for_next_month: money(data[0].forNextMonth) } : {}), ...(data[0].lastMonthOverspent ? { overspent_last_month: money(Math.abs(data[0].lastMonthOverspent)) } : {}) } : {}),
    ...savings, ...goalTotals,
    ...(single && !one ? { average_budgeted: money(Math.round(budgeted / months.length)) } : {}),
    ...overTotals,
  };
  if (single && lastCells[0] && !incomeOnly) notes.push(lastCells[0].rollover ? "Overspending rolls over to the next month." : type === "envelope" ? "Overspending is not rolled over in the category." : "What is left or overspent does not roll over to the next month.");
  if (single && scope.items[0].hidden) notes.push("This category is hidden.");
  notes.push(kindNote);

  if (by === "month") {
    // Which categories were over, had money left, or had no budget, in each month: another one with money left does not hide them.
    const asked = counted.filter((c) => !input.only || (input.only === "overspent" ? c.spent > c.budgeted : input.only === "money-left" ? c.balance > 0 : !c.budgeted && c.spent > 0));
    const chosen = input.only ? months.filter((m) => asked.some((c) => c.month === m)) : months, several = !!input.only && !single;
    const rows = chosen.map((m) => { const own = asked.filter((c) => c.month === m), b = sum(own.map((c) => c.budgeted)), s = sum(own.map((c) => c.spent)); return [m, ...(several ? [own.length] : []), money(b), money(s), money(b - s), ...(incomeOnly ? [] : [money(sum(own.map((c) => c.balance)))]), ...(single ? goalCells(scope.items[0].id, m) : [])] as ToolCell[]; });
    if (scope && !single && scope.items.length <= 15) notes.unshift(`Budgeted and ${used} for each: ${scope.items.map((c) => { const own = counted.filter((x) => x.id === c.id); return `${c.name} ${money(sum(own.map((x) => x.budgeted)))} and ${money(sum(own.map((x) => x.spent)))}`; }).join("; ")}.`);
    if (input.only) {
      const own = asked;
      return { ...head, title: `${ONLY[input.only]} by month, ${said}${label}`, totals: { months: chosen.length, budgeted: money(sum(own.map((c) => c.budgeted))), [used]: money(sum(own.map((c) => c.spent))) }, columns: ["month", ...(several ? ["categories"] : []), "budgeted", used, "difference", ...(incomeOnly ? [] : ["balance"])], rows, notes: [`Only the ${several ? "categories and " : ""}months this is true for; the totals are theirs.`, ...notes] };
    }
    return { ...head, totals, columns: ["month", "budgeted", used, "difference", ...(incomeOnly ? [] : ["balance"]), ...goalColumns], rows, notes };
  }

  type Line = { id: string; name: string; group: string | null; isIncome: boolean; budgeted: number; spent: number; balance: number; over: number };
  const lines = new Map<string, Line>(), byMonth = new Map<string, { line: Line; month: string; over: number }>();
  for (const c of cells) {
    const key = by === "group" ? c.groupName : c.id, line = lines.get(key) ?? { id: c.id, name: by === "group" ? c.groupName : c.name, group: by === "group" ? null : c.groupName, isIncome: c.isIncome, budgeted: 0, spent: 0, balance: 0, over: 0 };
    line.budgeted += c.budgeted; line.spent += c.spent;
    if (c.month === months[months.length - 1]) line.balance += c.balance;
    const cell = byMonth.get(`${key} ${c.month}`) ?? { line, month: c.month, over: 0 };
    if (!c.isIncome) cell.over += c.spent - c.budgeted;
    byMonth.set(`${key} ${c.month}`, cell);
    lines.set(key, line);
  }
  for (const { line, month, over: by } of byMonth.values()) if (by > 0 && month <= current) line.over += 1;
  // Of a part of the budget every category is listed, also with nothing in it: "nothing is budgeted" is an answer too.
  let shown = [...lines.values()].filter((l) => scope || l.budgeted || l.spent || l.balance || (one && goals.has(`${l.id} ${months[0]}`)));
  if (input.only) {
    const expenses = shown.filter((l) => !l.isIncome);
    if (input.only === "overspent") { shown = expenses.filter((l) => l.spent > l.budgeted).sort((a, b) => b.spent - b.budgeted - a.spent + a.budgeted); notes.unshift("More was spent than budgeted over these months, largest first."); }
    else if (input.only === "money-left") { shown = expenses.filter((l) => l.balance > 0).sort((a, b) => b.balance - a.balance); notes.unshift("Categories with a balance above zero, largest first."); }
    else { shown = expenses.filter((l) => !l.budgeted && l.spent > 0).sort((a, b) => b.spent - a.spent); notes.unshift("Money was spent and nothing is budgeted, largest first."); }
    // The totals of the whole would be read as those of the list.
    return { ...head, title: `${ONLY[input.only]}, ${said}${label}`, totals: { categories: shown.length, budgeted: money(sum(shown.map((l) => l.budgeted))), spent: money(sum(shown.map((l) => l.spent))), balance: money(sum(shown.map((l) => l.balance))) }, columns: ["category", "budgeted", "spent", "balance", "group"], rows: shown.map((l) => [l.name, money(l.budgeted), money(l.spent), money(l.balance), l.group]), notes };
  }
  return {
    ...head, title: `${head.title}${by === "group" ? " by group" : ""}`, totals, columns: [by, "budgeted", "spent (income: received)", ...(one ? [] : ["difference", "months over budget"]), "balance", ...(by === "group" ? [] : [...goalColumns, "group"])],
    rows: shown.map((l) => [l.name, money(l.budgeted), money(l.spent), ...(one ? [] : [money(l.budgeted - l.spent), l.isIncome ? null : l.over]), l.isIncome ? null : money(l.balance), ...(by === "group" ? [] : [...goalCells(l.id, months[0]), l.group])]), notes,
  };
};
