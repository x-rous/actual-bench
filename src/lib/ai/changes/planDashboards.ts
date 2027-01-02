import { CARD_KINDS, cardName, cardPeriod, cardText, COLUMNS, kindOf, laidOut, type Box, type CardCondition, type CardKind, type CardMeta, type Dashboard, type DashboardCard } from "@/lib/ai/dashboard";
import { matching } from "@/lib/ai/tools/names";
import { fold, pick } from "@/lib/ai/tools/shared";
import { ToolError } from "@/lib/ai/tools/source";
import { addMonths } from "@/lib/financial-models/calendar/dates";
import { item, plural, readDirectory, type ChangeReader, type Directory } from "./directory";
import type { ChangeInput } from "./tools";
import type { ChangeItem, ChangePlan, Step } from "./types";

type Line = NonNullable<ChangeInput<"dashboards">["cards"]>[number];
const SIZES = { small: 3, medium: 4, half: 6, wide: 8, full: 12 } as const;
const SHOWS = { sum: "sum", "per-month": "avgPerMonth", "per-year": "avgPerYear", "per-entry": "avgPerTransact" } as const;
const NEW = "new:dashboard";

/** The filters of a card there is with those asked for in place of its own for the same thing; the rest stay. */
function merged(had: CardMeta | null, asked: CardCondition[], title: string): CardCondition[] {
  const now = Array.isArray(had?.conditions) ? (had.conditions as CardCondition[]) : [], about = (c: CardCondition) => (c.field === "category_group" ? "category" : c.field);
  if (now.length > 1 && had?.conditionsOp === "or") throw new ToolError(`The filters of "${title}" are joined with "or", which only Actual can change. Remove the card and add a new one, or leave its filters.`);
  // That a total counts accounts on budget is only a start: it gives way to nothing the card already says about accounts or categories.
  const fields = new Set(asked.map(about)), kept = now.filter((c) => !fields.has(about(c)) || (about(c) === "account" && asked.every((a) => a.field !== "account" || a.op === "onBudget")));
  const start = kept.some((c) => about(c) === "account" || about(c) === "category");
  return [...kept, ...asked.filter((c) => !(c.op === "onBudget" && start))];
}

/** What a card is narrowed to. A name of a category group stands for all that is in it, also later on. */
function conditionsOf(dir: Directory, line: Line, type: string): CardCondition[] {
  const some = (field: string, ids: string[]): CardCondition => (ids.length === 1 ? { field, op: "is", value: ids[0] } : { field, op: "oneOf", value: ids });
  const conditions: CardCondition[] = [], accounts = (line.accounts ?? []).map((a) => dir.account(a).id);
  if (accounts.length && type !== CARD_KINDS.forecast.type) conditions.push(some("account", accounts));
  if (line.categories?.length) {
    const asked = line.categories.map((name) => { const group = matching(dir.groups, name, (g) => g.name); return group.found.length === 1 && fold(group.found[0].name) === fold(name) ? { group: group.found[0].id } : { category: dir.category(name).id }; });
    const groups = asked.flatMap((a) => a.group ?? []), categories = asked.flatMap((a) => a.category ?? []);
    // Actual asks for all conditions at once, so groups beside single categories are given by what is in them.
    conditions.push(categories.length ? some("category", [...new Set([...categories, ...dir.categories.filter((c) => groups.includes(c.groupId)).map((c) => c.id)])]) : some("category_group", groups));
  }
  if (line.payees?.length) conditions.push(some("payee", line.payees.map((p) => dir.payee(p).id)));
  if (line.direction) {
    // As the cards Actual itself starts with: on budget, without transfers between own accounts.
    if (!accounts.length && !line.categories?.length) conditions.push({ field: "account", op: "onBudget", value: "" });
    conditions.push({ field: "transfer", op: "is", value: false }, { field: "amount", op: line.direction === "out" ? "lt" : "gt", value: 0 });
  }
  return conditions;
}

/** What Actual keeps of a card, with what was asked for on top of what it `had`. */
async function metaOf(reader: ChangeReader, dir: Directory, kind: CardKind, line: Line, title: string, had: CardMeta | null): Promise<CardMeta> {
  const { today, state } = reader, { type, period, narrows } = CARD_KINDS[kind], wrong = (what: string, only: string) => new ToolError(`"${line.card}": ${what} ${only}.`);
  if (line.text !== undefined && kind !== "text") throw wrong("text is", "only for the kind text");
  if (line.report !== undefined && kind !== "report") throw wrong("report is", "only for the kind report");
  if (line.compare && kind !== "spending") throw wrong("compare is", "only for the kind spending");
  if ((line.show || line.direction) && kind !== "total") throw wrong("show and direction are", "only for the kind total");
  if (!narrows && (line.accounts || line.categories || line.payees)) throw wrong(`a card of the kind ${kind}`, "cannot be narrowed");
  if (!period && line.period) throw wrong(`a card of the kind ${kind}`, kind === "spending" ? "always shows this month. Use compare" : "has no period");
  if (had && line.rename && (kind === "text" || kind === "report")) throw wrong("it cannot be renamed", kind === "text" ? "because a text card has no title. Change its text" : "here, because it has the name of its report");
  if (kind === "text") {
    if (!line.text?.trim()) { if (had) return had; throw wrong("a text card needs", "text"); }
    return { ...had, content: line.text.trim() };
  }
  if (kind === "report") {
    if (had && !line.report) return had;
    const reports = await state.reports();
    if (!reports.length) throw new ToolError("There are no custom reports in Actual. They can only be made there, under Reports; use another kind of card.");
    return { id: pick(reports, line.report ?? line.card, (r) => r.name, "custom report").id };
  }
  const meta: CardMeta = { ...had, name: title }, conditions = conditionsOf(dir, line, type);
  if (conditions.length) Object.assign(meta, { conditions: merged(had, conditions, title), conditionsOp: "and" });
  if (kind === "total" && (!had || line.show)) meta.content = JSON.stringify({ type: SHOWS[line.show ?? "sum"], fontSize: 32 });
  if (kind === "spending" && (!had || line.compare)) {
    for (const key of ["compare", "compareTo", "averageRange"]) delete meta[key];
    const how = line.compare ?? "last-month", month = today.slice(0, 7), average = /^average-(\d+)$/.exec(how);
    Object.assign(meta, how === "budget" ? { mode: "budget" } : average ? { mode: "average", averageRange: { mode: "last-n-months", months: Number(average[1]) } } : { mode: "single-month", compare: month, compareTo: addMonths(`${month}-01`, how === "last-year" ? -12 : -1).slice(0, 7) }, { isLive: true });
  }
  if (kind === "forecast") {
    if (line.accounts?.length) meta.accounts = line.accounts.map((a) => dir.account(a).id);
    if (!had || line.period) {
      const ahead = /^next-(\d{1,2})-months$/.exec(line.period ?? period!)?.[1];
      if (!ahead || Number(ahead) < 1) throw new ToolError(`"${line.card}": a forecast looks ahead, such as next-6-months.`);
      meta.monthsFromToday = Number(ahead); meta.source = "schedules"; delete meta.timeFrame;
    }
  } else if (period && (!had || line.period)) meta.timeFrame = cardPeriod(line.period ?? period, today, await state.firstMonth());
  return meta;
}

const sizeOf = (kind: CardKind, line: Line): { width: number; height: number } => {
  const { width, height, least } = CARD_KINDS[kind], asked = line.size ? SIZES[line.size] : width;
  // A longer text takes about a line for every 24 pixels.
  const text = kind === "text" ? Math.ceil((40 + (line.text ?? "").split("\n").reduce((n, l) => n + Math.max(1, Math.ceil(l.length / (asked * 14))), 0) * 24) / 100) : height;
  return { width: Math.max(asked, least[0]), height: Math.min(Math.max(text, least[1]), 8) };
};

/** A new dashboard on Actual's Reports page, or other cards on one there is. */
export async function planDashboards(reader: ChangeReader, input: ChangeInput<"dashboards">): Promise<ChangePlan> {
  const { state } = reader;
  if (!state.writesDashboards) throw new ToolError("Dashboards in Actual can only be changed over a Direct connection. This budget is connected through the HTTP API server, which has no way to do it. The user can connect to the same budget with Direct Actual Server.");
  const all = (await state.entities("dashboard")) as unknown as Dashboard[], lines = input.cards ?? [];
  const existing = input.create ? null : input.dashboard ? pick(all, input.dashboard, (d) => d.name, "dashboard") : all.length === 1 ? all[0] : null;
  if (!existing && !input.create) throw new ToolError(`Say which dashboard: ${all.map((d) => d.name).join("; ") || "there is none"}. For a new one give its name with create.`);
  const name = existing?.name ?? input.dashboard?.trim() ?? "", free = (wanted: string) => { if (all.some((d) => d !== existing && fold(d.name) === fold(wanted))) throw new ToolError(`There is already a dashboard called "${wanted}".`); };
  if (input.delete) {
    if (!existing || lines.length || input.rename || input.arrange) throw new ToolError("delete goes with the name of a dashboard, and nothing else.");
    if (all.length === 1) throw new ToolError("Actual keeps the last dashboard. Make another one first, or remove its cards.");
    const step: Step = { do: "delete", kind: "dashboard", id: existing.id, before: { name: existing.name, cards: existing.cards } };
    return { title: `Delete the dashboard ${name}`, items: [item(`Dashboard "${name}"`, plural(existing.cards.length, "card"), "deleted", step)], warnings: [] };
  }
  if (input.create) { if (!name) throw new ToolError("A new dashboard needs a name."); free(name); if (!lines.length) throw new ToolError("Give the cards of the new dashboard too."); }
  if (input.rename && input.rename.trim() !== name) { if (!existing) throw new ToolError("rename goes with a dashboard there is."); free(input.rename); }

  const dir = await readDirectory(reader), reports = new Map((await state.reports()).map((r) => [r.id, r.name]));
  const names = new Map([...dir.accounts, ...dir.groups, ...dir.categories, ...dir.payees].map((e) => [e.id, e.name]));
  const called = (card: Pick<DashboardCard, "type" | "meta">) => cardName(card, reports), wide = (box: { width: number }) => (box.width === COLUMNS ? "full width" : `${box.width} of ${COLUMNS} columns wide`);
  const notes = new Set<string>(), items: ChangeItem[] = [], added: { line: Line; kind: CardKind; meta: CardMeta; size: { width: number; height: number } }[] = [], gone = new Set<string>(), resized = new Map<string, { width: number; height: number }>(), changed = new Map<string, { meta: CardMeta; was: DashboardCard }>();
  /** What a card is called by now: a line before this one can have renamed it. */
  const nowCalled = (c: DashboardCard) => called({ ...c, meta: changed.get(c.id)?.meta ?? c.meta });
  const card = (line: Line): DashboardCard => {
    const here = (existing?.cards ?? []).filter((c) => !gone.has(c.id));
    if (!here.length) throw new ToolError(`There are no cards on "${name}".`);
    const same = [nowCalled, called].flatMap((by) => here.filter((c) => fold(by(c)) === fold(line.card)));
    // Cards can share a name: then the first is as good as any other, because they are told apart by nothing else.
    return same[0] ?? pick(here, line.card, called, "card");
  };

  for (const line of lines) {
    const act = line.do ?? "add";
    if (act === "add") {
      const kind = line.kind;
      if (!kind) throw new ToolError(`"${line.card}" needs a kind.`);
      const flag = kindOf(CARD_KINDS[kind].type)?.flag;
      const off = flag && !(await state.flags()).has(flag[0]);
      if (off && flag[2] && state.appBefore271 === null) notes.add(`In an Actual from ${flag[2]} a ${CARD_KINDS[kind].title} card stays empty until its experimental feature "${flag[1]}" is on, under Settings, Experimental features. Newer ones need nothing.`);
      else if (off && (!flag[2] || state.appBefore271)) throw new ToolError(`A card of the kind ${kind} stays empty in Actual until its experimental feature "${flag[1]}" is on, under Settings, Experimental features. Leave it out, or ask the user to switch that on first.`);
      added.push({ line, kind, meta: await metaOf(reader, dir, kind, line, line.card.trim(), null), size: sizeOf(kind, line) });
      continue;
    }
    const now = card(line);
    if (act === "remove") { gone.add(now.id); continue; }
    const kind = (Object.keys(CARD_KINDS) as CardKind[]).find((k) => CARD_KINDS[k].type === now.type);
    if (!kind) throw new ToolError(`"${called(now)}" is a kind of card only Actual can change.`);
    if (line.kind && line.kind !== kind) throw new ToolError(`"${called(now)}" is a card of the kind ${kind}. For another kind remove it and add a new one.`);
    const meta = await metaOf(reader, dir, kind, line, line.rename?.trim() ?? nowCalled(now), changed.get(now.id)?.meta ?? now.meta ?? {});
    if (JSON.stringify(meta) !== JSON.stringify({ ...now.meta, ...(kind === "text" || kind === "report" ? {} : { name: called(now) }) })) changed.set(now.id, { meta, was: now }); else changed.delete(now.id);
    if (line.size) resized.set(now.id, { width: Math.max(SIZES[line.size], CARD_KINDS[kind].least[0]), height: now.height });
  }

  if (!existing) items.push(item(`Dashboard "${name}"`, null, `new, with ${plural(added.length, "card")}`, { do: "create", kind: "dashboard", ref: NEW, values: { name } }));
  if (input.rename && existing && input.rename.trim() !== name) items.push(item(`Dashboard "${name}"`, name, input.rename.trim(), { do: "update", kind: "dashboard", id: existing.id, before: { name }, after: { name: input.rename.trim() } }));
  const kept = (existing?.cards ?? []).filter((c) => !gone.has(c.id));
  for (const c of existing?.cards ?? []) if (gone.has(c.id)) { const { id, ...before } = c; items.push(item(`Card "${called(c)}"`, cardText(c, names), "removed", { do: "delete", kind: "dashboardCard", id, before: before as unknown as Record<string, unknown> })); }

  // A card of another size moves the ones after it, so the whole page is laid out again.
  const again = (input.arrange || resized.size > 0) && kept.length > 0, places = again ? laidOut(kept.map((c) => resized.get(c.id) ?? c)) : kept.map(({ x, y, width, height }): Box => ({ x, y, width, height }));
  let moved = 0;
  const placing: Step[] = [];
  kept.forEach((c, i) => {
    const to = places[i], edit = changed.get(c.id), differs = (["x", "y", "width", "height"] as const).some((k) => c[k] !== to[k]);
    if (edit) items.push(item(`Card "${called(c)}"`, `${called(c)}: ${cardText(c, names)}`, `${called({ ...c, meta: edit.meta })}: ${cardText({ ...c, meta: edit.meta }, names)}`, { do: "update", kind: "dashboardCard", id: c.id, before: { meta: c.meta }, after: { meta: edit.meta } }));
    if (!differs) return;
    if (resized.has(c.id)) items.push(item(`Size of "${called(c)}"`, wide(c), wide(to), { do: "update", kind: "dashboardCard", id: c.id, before: { x: c.x, y: c.y, width: c.width, height: c.height }, after: { ...to } }));
    else { moved += 1; placing.push({ do: "update", kind: "dashboardCard", id: c.id, before: { x: c.x, y: c.y, width: c.width, height: c.height }, after: { ...to } }); }
  });
  if (placing.length) items.push(item("Places of the other cards", null, `${plural(moved, "card")} laid out again`, ...placing));

  const bottom = places.reduce((low, p) => Math.max(low, p.y + p.height), 0), boxes = laidOut(added.map((a) => a.size), bottom);
  added.forEach(({ kind, meta, line }, i) => {
    const values = { dashboardId: existing?.id ?? NEW, type: CARD_KINDS[kind].type, ...boxes[i], meta };
    items.push(item(`Card "${kind === "text" || kind === "report" ? called({ type: values.type, meta }) : line.card.trim()}"`, null, `${cardText({ type: values.type, meta }, names)}, ${wide(boxes[i])}`, { do: "create", kind: "dashboardCard", ref: `new:card-${i + 1}`, values }));
  });
  const running = [...added.map((a) => a.meta), ...[...changed.values()].map((c) => c.meta)].some((m) => /avgPer(Month|Year)/.test(String(m.content)) && /sliding-window|full|yearToDate|currentQuarter/.test(String((m.timeFrame as { mode?: unknown } | undefined)?.mode)));
  const figures = added.some((a) => a.kind === "total" || a.kind === "spending" || a.kind === "cash-flow") || changed.size > 0;
  return {
    title: input.create ? `New dashboard ${name}` : `Dashboard ${name}`, items,
    warnings: [...notes, ...(figures ? ["Actual works out the figures on its cards itself. Refunds, loan payments and starting balances can make them differ from Bench's.", ...(running ? ["An average there counts the month that is not over yet, so it is a little low until then."] : [])] : [])],
  };
}
