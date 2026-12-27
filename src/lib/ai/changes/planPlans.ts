import { money } from "@/features/financial-insights/format";
import { ToolError } from "@/lib/ai/tools/source";
import { oneMonth } from "@/lib/ai/tools/periods";
import { fold, listNames, pick } from "@/lib/ai/tools/shared";
import { addGroup, createPlanDocument, createRow, parsePlanDocument, PlanDocumentError, planEndMonth, setCells } from "@/lib/cashflow-planning/document";
import { addMonths, monthRange, monthsBetween } from "@/lib/cashflow-planning/months";
import { MAX_MONTHS, MIN_MONTHS, SECTION_LABEL, type Basis, type PlanDocument, type PlanRow } from "@/lib/cashflow-planning/types";
import { monthLabel } from "@/lib/financial-insights/period";
import { generateId } from "@/lib/uuid";
import type { Schedule } from "@/types/entities";
import { infoOf, PAST_END, pastEnd, readPart, writePart } from "./bench";
import { benchOf, item, plural, readDirectory, signed, titleOf, type ChangeReader } from "./directory";
import type { ChangeInput } from "./tools";
import type { BenchStep, ChangeItem, ChangePlan } from "./types";

type RowLine = NonNullable<ChangeInput<"plans">["rows"]>[number];
const LINKED = { schedule: "schedules", loan: "the loan's repayments", manual: "typed amounts" };
const basisWords = (b: Basis) => (b.kind === "average" ? `the average of ${b.months} months${b.growthPct ? `, growing ${b.growthPct}% a year` : ""}` : b.kind === "budget" ? "the budget" : LINKED[b.kind]);
const ruleWords = (r: PlanRow["rules"][number]) => `${money(r.amount)} ${r.every === 1 ? "every month" : r.every === 12 ? "every year" : `every ${r.every} months`} from ${monthLabel(r.start)}${r.end ? ` to ${monthLabel(r.end)}` : ""}${r.growthPct ? `, growing ${r.growthPct}% a year` : ""}`;

/** Cashflow plans: a new one, its rows, typed amounts and goals. Plans are Bench's own; nothing here reaches Actual. */
export async function planPlans(reader: ChangeReader, input: ChangeInput<"plans">): Promise<ChangePlan> {
  const store = benchOf(reader), { today } = reader, records = await store.plans(), dir = await readDirectory(reader), items: ChangeItem[] = [], warnings = new Set<string>();
  const month = (text: string) => oneMonth(text, today);
  let doc: PlanDocument, planId: string;
  if (input.create) {
    const { months = 24, start } = input.create, name = input.create.name;
    if (records.some((r) => fold(r.name) === fold(name))) throw new ToolError(`There is already a plan called "${name}".`);
    if (months < MIN_MONTHS || months > MAX_MONTHS) throw new ToolError(`A plan covers ${MIN_MONTHS} to ${MAX_MONTHS} months.`);
    doc = createPlanDocument({ name, startMonth: start ? month(start) : today.slice(0, 7), months }); planId = generateId();
    items.push(item(`New plan ${name}`, null, `${monthLabel(doc.startMonth)} to ${monthLabel(planEndMonth(doc))}`, { do: "bench", kind: "plan", id: planId, before: null, after: doc }));
  } else {
    if (!records.length) throw new ToolError("There is no cashflow plan yet. Use create to make one.");
    const record = input.plan ? pick(records, input.plan, (r) => r.name, "plan") : [...records].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0];
    if (input.delete_plan) {
      if (!input.plan) throw new ToolError("Name the plan to delete.");
      return { title: `Delete the plan ${record.name}`, items: [item(`Plan ${record.name}`, plural(record.document.rows.length, "row"), "deleted", { do: "bench", kind: "plan", id: record.id, before: record.document, after: null })], warnings: [] };
    }
    doc = record.document; planId = record.id;
  }
  const change = (id: string, after: unknown): BenchStep => {
    const before = readPart(doc, id);
    doc = writePart(doc, id, after);
    return { do: "bench", kind: "planPart", id, of: planId, before, after };
  };
  const inPlan = (m: string) => { if (m < doc.startMonth || m > planEndMonth(doc)) throw new ToolError(`${monthLabel(m)} is outside the plan, which runs from ${monthLabel(doc.startMonth)} to ${monthLabel(planEndMonth(doc))}.`); return m; };
  const rowNamed = (name: string) => pick(doc.rows, name, (r) => r.name, "row");

  if (input.settings) {
    const { rename, months, minimum_cash, savings_growth_percent } = input.settings, before = infoOf(doc);
    const after = { ...before, ...(rename ? { name: rename } : {}), ...(months ? { months } : {}), ...(minimum_cash !== undefined ? { minimumCash: minimum_cash === "none" ? null : signed(minimum_cash) } : {}), ...(savings_growth_percent !== undefined ? { savingsGrowthPct: savings_growth_percent } : {}) };
    if (after.months !== before.months && pastEnd(doc, after)) throw new ToolError(PAST_END);
    if (rename && records.some((r) => r.id !== planId && fold(r.name) === fold(rename))) throw new ToolError(`There is already a plan called "${rename}".`);
    const say = (i: typeof before) => [rename ? i.name : "", months ? `${i.months} months` : "", minimum_cash !== undefined ? `minimum cash ${i.minimumCash === null ? "none" : money(i.minimumCash)}` : "", savings_growth_percent !== undefined ? `savings grow ${i.savingsGrowthPct}% a year` : ""].filter(Boolean).join(", ");
    if (say(before) !== say(after)) items.push(item(`Plan ${before.name}`, say(before), say(after), change("info", after)));
  }

  const schedules = input.rows?.some((r) => r.schedules) || (input.rows?.length && doc.rows.some((r) => r.basis.kind === "schedule")) ? ((await reader.state.entities("schedule")) as Schedule[]) : [];
  const linksOf = (line: RowLine) => ({
    categories: (line.categories ?? []).map((c) => dir.category(c).id), categoryGroups: (line.category_groups ?? []).map((g) => dir.group(g).id),
    accounts: (line.accounts ?? []).map((a) => ({ id: dir.account(a).id })),
  });
  const basisOf = (line: RowLine, linked: boolean, now: Basis): Basis => {
    if (line.schedules) return { kind: "schedule", scheduleIds: line.schedules.map((s) => pick(schedules, s, (x) => x.name ?? "", "schedule").id) };
    const from = line.forecast ?? (line.amount ? "manual" : linked ? now.kind === "manual" ? "average-12" : null : null);
    if (from === null) return now.kind === "average" && line.growth_percent !== undefined ? { kind: "average", months: now.months, ...(line.growth_percent ? { growthPct: line.growth_percent } : {}) } : now;
    if (from === "manual") return { kind: "manual" };
    if (from === "budget") return { kind: "budget" };
    if (from === "loan") return { kind: "loan" };
    return { kind: "average", months: Number(from.slice(8)) as 3 | 6 | 12 | 24, ...(line.growth_percent && !line.amount ? { growthPct: line.growth_percent } : {}) };
  };
  /** What a row takes its figures from, by name: two rows with the same forecast can follow different things. */
  const followed = (r: PlanRow): string => {
    const named = (list: readonly { id: string; name: string }[], ids: readonly string[]) => ids.map((id) => list.find((x) => x.id === id)?.name ?? "something deleted");
    const due = r.basis.kind === "schedule" ? r.basis.scheduleIds.map((id) => schedules.find((s) => s.id === id)?.name || "a schedule without a name") : [];
    const names = [...named(dir.categories, r.links.categories), ...named(dir.groups, r.links.categoryGroups), ...named(dir.accounts, r.links.accounts.map((a) => a.id))];
    return [due.length ? `scheduled as ${listNames(due)}` : "", names.length ? `following ${listNames(names)}` : ""].filter(Boolean).join(", ");
  };
  for (const line of input.rows ?? []) {
    if (line.do === "remove") { const row = rowNamed(line.row); items.push(item(`Row ${row.name}`, `in ${SECTION_LABEL[row.section]}`, "removed", change(`row:${row.id}`, null))); continue; }
    const old = line.do === "add" ? null : rowNamed(line.row);
    if (!old && doc.rows.some((r) => fold(r.name) === fold(line.row))) throw new ToolError(`The plan has a row called "${line.row}" already. Use change.`);
    const section = old?.section ?? line.section, steps: BenchStep[] = [];
    if (!section) throw new ToolError(`Row "${line.row}" needs section: income, expenses, savings or debt.`);
    let groupId = old?.groupId ?? null;
    if (line.group) {
      const known = doc.groups.find((g) => g.section === section && fold(g.name) === fold(line.group!));
      if (known) groupId = known.id;
      else { const added = addGroup(doc, section, line.group); groupId = added.groupId; steps.push(change(`group:${groupId}`, added.doc.groups.find((g) => g.id === groupId)!)); }
    }
    const links = linksOf(line), linked = links.categories.length + links.categoryGroups.length + links.accounts.length > 0;
    const taken = [...links.categories, ...links.categoryGroups].filter((id) => doc.rows.some((r) => r.id !== old?.id && (r.links.categories.includes(id) || r.links.categoryGroups.includes(id))));
    if (taken.length) throw new ToolError(`Another row of the plan follows ${listNames(taken.map((id) => dir.categories.find((c) => c.id === id)?.name ?? dir.groups.find((g) => g.id === id)?.name ?? "it"))} already, so it would count twice.`);
    const base = old ?? createRow({ name: line.row, section }), basis = basisOf(line, linked, base.basis);
    if ((basis.kind === "average" || basis.kind === "budget" || basis.kind === "loan") && !linked && !base.links.categories.length && !base.links.categoryGroups.length && !base.links.accounts.length) throw new ToolError(`Row "${line.row}" has to follow categories, category_groups or accounts for its forecast to come from them.`);
    // Growth alone: of the forecast the row has, or of its repeating amounts.
    const regrown = line.growth_percent !== undefined && !line.amount && basis.kind === "manual" && base.rules.length ? base.rules.map(({ growthPct: _was, ...r }) => { void _was; return { ...r, ...(line.growth_percent ? { growthPct: line.growth_percent } : {}) }; }) : null;
    if (line.growth_percent !== undefined && !line.amount && !regrown && basis.kind !== "average") throw new ToolError(`Row "${line.row}" cannot grow by a percentage: it follows ${basisWords(basis)}. Give an amount or an average forecast with it.`);
    const rule = line.amount ? { id: generateId(), amount: signed(line.amount), start: line.from ? month(line.from) : doc.startMonth > today.slice(0, 7) ? doc.startMonth : addMonths(today.slice(0, 7), 1), ...(line.until ? { end: month(line.until) } : {}), every: line.every_months ?? 1, ...(line.growth_percent ? { growthPct: line.growth_percent } : {}) } : null;
    if (rule?.end && rule.end < rule.start) throw new ToolError(`The amount of "${line.row}" ends before it starts.`);
    const row: PlanRow = { ...base, name: line.rename ?? base.name, groupId, links: linked ? links : base.links, basis, rules: rule ? [rule] : regrown ?? base.rules, ...(line.note !== undefined ? { notes: line.note } : {}) };
    if (!row.notes) delete row.notes;
    const say = (r: PlanRow) => [line.rename ? r.name : "", r.basis.kind === "manual" && r.rules.length ? r.rules.map(ruleWords).join(" and ") : `from ${basisWords(r.basis)}`, followed(r), line.group ? `in ${doc.groups.find((g) => g.id === r.groupId)?.name ?? "no group"}` : "", line.note !== undefined ? `note "${r.notes ?? ""}"` : ""].filter(Boolean).join(", ");
    items.push(item(old ? `Row ${old.name}` : `New row ${line.row}`, old ? say(old) : null, `${old ? "" : `${SECTION_LABEL[section]}, `}${say(row)}`, ...steps, change(`row:${row.id}`, row)));
  }

  for (const line of input.amounts ?? []) {
    const row = rowNamed(line.row), first = inPlan(month(line.month)), last = line.until ? inPlan(month(line.until)) : first, months = monthRange(first, Math.max(0, monthsBetween(first, last)) + 1);
    const amount = line.amount === "clear" ? null : signed(line.amount), say = (r: PlanRow) => { const typed = months.map((m) => r.cells[m]); return typed.every((v) => v === typed[0]) ? (typed[0] === undefined ? "as forecast" : money(typed[0])) : "different amounts"; };
    const next = setCells(doc, months.map((m) => ({ rowId: row.id, month: m, amount }))).rows.find((r) => r.id === row.id)!;
    items.push(item(`${row.name}, ${monthLabel(first)}${last > first ? ` to ${monthLabel(last)}` : ""}`, say(row), say(next), change(`row:${row.id}`, next)));
  }
  for (const line of input.goals ?? []) {
    const old = line.do === "add" ? null : pick(doc.goals, line.goal, (g) => g.name, "goal");
    if (line.do === "remove") { items.push(item(`Goal ${old!.name}`, `${money(old!.amount)} by ${monthLabel(old!.month)}`, "removed", change(`goal:${old!.id}`, null))); continue; }
    if (!old && (!line.month || !line.amount)) throw new ToolError(`The goal "${line.goal}" needs month and amount.`);
    const goal = { id: old?.id ?? generateId(), name: old?.name ?? line.goal, month: line.month ? inPlan(month(line.month)) : old!.month, amount: line.amount ? signed(line.amount) : old!.amount, basis: line.counts ?? old?.basis ?? ("cash" as const) };
    const say = (g: typeof goal) => `${money(g.amount)} by ${monthLabel(g.month)}, ${{ cash: "cash", usable: "cash and savings", total: "cash and all savings" }[g.basis]}`;
    items.push(item(old ? `Goal ${old.name}` : `New goal ${line.goal}`, old ? say(old) : null, say(goal), change(`goal:${goal.id}`, goal)));
  }
  try { parsePlanDocument(doc); } catch (error) { throw new ToolError(error instanceof PlanDocumentError ? `${error.message}.` : "The plan would not be valid."); }
  return { title: items.length === 1 ? titleOf(items[0]) : `${plural(items.length, "change")} to the plan ${doc.name}`, items, warnings: [...warnings] };
}
