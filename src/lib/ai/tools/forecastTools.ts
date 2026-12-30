import { money } from "@/features/financial-insights/format";
import { addMonths, lastDayOf, monthLabel, monthOf } from "@/lib/financial-insights/period";
import type { ToolResult } from "./definitions";
import { categoryScope } from "./names";
import { budgetKind, counting, listNames, sum, type Runner } from "./shared";
import { ToolError } from "./source";

/** How this month is likely to end. A plain sum anybody can check, not a prediction by a model. */

const LOOK_BACK = 3;
/** More categories than this say more as groups. */
const MAX_CATEGORIES = 30;

/**
 * What is still to come is taken from what was spent after this day of the month in the last complete months. Spreading the month so
 * far evenly would count the rent, paid on the 1st, once for every day.
 */
export const getMonthForecast: Runner<"get_month_forecast"> = async (source, input): Promise<ToolResult> => {
  const month = monthOf(source.today), known = new Set(await source.budgetMonths()), day = source.today.slice(8);
  if (!known.has(month)) throw new ToolError(`There is no budget for ${monthLabel(month)}.`);
  const before = Array.from({ length: LOOK_BACK }, (_, i) => addMonths(month, i - LOOK_BACK)).filter((m) => known.has(m));
  const later = new Map<string, number>(), used: string[] = [];
  for (const m of before) {
    const base = [{ "account.offbudget": false }, { category: { $ne: null } }, { date: { $lte: lastDayOf(m) } }];
    const read = (from: string, sign: "$gt" | "$gte") => source.query<{ category: string; total: number }>({ table: "transactions", options: { splits: "inline" }, filter: { $and: [...base, { date: { [sign]: from } }] }, select: ["category", { total: { $sum: "$amount" } }], groupBy: ["category"] });
    // A month without any entry would halve the average: it was not kept.
    if (!(await read(`${m}-01`, "$gte")).length) continue;
    used.push(m);
    // After the last day nothing comes any more, also when the month before was longer. Before it, what was paid on a day this month does not have is still to come.
    if (source.today < lastDayOf(month) && `${m}-${day}` < lastDayOf(m)) for (const r of await read(`${m}-${day}`, "$gt")) later.set(r.category, (later.get(r.category) ?? 0) + r.total);
  }
  if (!used.length) throw new ToolError("There is no complete month before this one to compare with, so no forecast can be made.");
  const all = (await source.budgetMonth(month)).categoryGroups.flatMap((g) => g.categories.filter((c) => !g.is_income && !c.is_income).map((c) => ({ hidden: !!(g.hidden || c.hidden), id: c.id, name: c.name, groupName: g.name, budgeted: c.budgeted ?? 0, spent: 0 - (c.spent ?? 0), balance: c.balance ?? 0 })));
  // A tracking budget leaves hidden categories out of its totals, as get_budget does.
  const scope = categoryScope(all, input.category), type = await source.budgetType(), tracking = type === "tracking";
  const lines = (scope ? counting(scope.items, type) : (tracking ? all.filter((c) => !c.hidden) : all)).map((c) => { const toCome = Math.max(0, Math.round(-(later.get(c.id) ?? 0) / used.length)); return { ...c, toCome, end: c.spent + toCome, left: c.balance - toCome }; });
  const short = lines.filter((l) => l.left < 0).sort((a, b) => a.left - b.left), shown = lines.filter((l) => scope || l.budgeted || l.end || l.left).sort((a, b) => a.left - b.left);
  const total = (key: "budgeted" | "spent" | "toCome" | "end") => sum(lines.map((l) => l[key]));
  const over = total("end") - total("budgeted"), left = sum(lines.map((l) => l.left));
  const groups = [...new Set(shown.map((l) => l.groupName))], byGroup = shown.length > MAX_CATEGORIES && groups.length > 1;
  const cells = (own: typeof lines) => [money(sum(own.map((l) => l.budgeted))), money(sum(own.map((l) => l.spent))), money(sum(own.map((l) => l.toCome))), money(sum(own.map((l) => l.end))), money(sum(own.map((l) => l.left)))];
  return {
    title: `How ${monthLabel(month)} may end${scope ? `, ${scope.label}` : ""}`, period: { from: `${month}-01`, to: source.today, partial: true },
    totals: { budgeted: money(total("budgeted")), spent_so_far: money(total("spent")), likely_still_to_come: money(total("toCome")), likely_spent_at_month_end: money(total("end")), [over > 0 ? "likely_over_budget_by" : "likely_under_budget_by"]: money(Math.abs(over)), likely_left_at_month_end: money(left), categories_likely_short: short.length },
    ...(byGroup
      ? { columns: ["group", "budgeted", "spent so far", "likely still to come", "likely spent", "likely left"], rows: groups.map((g) => { const own = lines.filter((l) => l.groupName === g); return { own, left: sum(own.map((l) => l.left)) }; }).sort((a, b) => a.left - b.left).map(({ own }) => [own[0].groupName, ...cells(own)]) }
      : { columns: ["category", "budgeted", "spent so far", "likely still to come", "likely spent", "likely left", "group"], rows: shown.map((l) => [l.name, ...cells([l]), l.groupName]) }),
    notes: [
      ...(scope?.notes ?? []),
      `An estimate: what is still to come is the average of what was spent after day ${Number(day)} in ${listNames(used.map(monthLabel))}. A bill paid earlier or later than usual makes it wrong.`,
      `Likely left is the balance at the end of the month${tracking ? "" : ", with what was carried over"}. Below zero means ${tracking ? "over plan" : "overspent"}.`, `${budgetKind(type)} Spent is as the budget counts it, to compare with what is budgeted: transfers with a category count, and entries without one do not. So it can differ from spent elsewhere.`,
      ...(short.length ? [`${short.length} ${short.length === 1 ? "category is" : "categories are"} likely to end below zero, ${money(-sum(short.map((l) => l.left)))} together. That is not how far the whole is over its budget: others have money left. Most short: ${short.slice(0, 5).map((l) => `${l.name} ${money(-l.left)}`).join("; ")}.`] : []),
    ],
    hints: [`Answer with this: likely ${money(total("end"))} spent against ${money(total("budgeted"))} budgeted, so ${over === 0 ? "exactly on budget" : `${money(Math.abs(over))} ${over > 0 ? "over" : "under"} budget`}.`],
  };
};
