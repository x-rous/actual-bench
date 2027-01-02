import { rulePreview, type EntityMaps } from "@/features/rules/utils/rulePreview";
import { recurSummary } from "@/features/schedules/lib/recurSummary";
import { money } from "@/features/financial-insights/format";
import { notStarting } from "@/lib/financial-insights/reads";
import { shiftDate } from "@/lib/reconciliation/match/matcher";
import { toAccountNoteId } from "@/lib/api/noteIds";
import type { AccountGroup, BaseEntity, Schedule } from "@/types/entities";
import type { StagedMap } from "@/types/staged";
import { ArithmeticError, calculate } from "./arithmetic";
import { INPUT_MARK, SKILL_TOPIC, skillRequest } from "../skills/skill";
import type { AiToolInput, GuideTopic, ToolCell } from "./definitions";
import { daysPeriod } from "./periods";
import { fits, listed, pickCategory } from "./names";
import { amountBetween, chooseCategories, idIn, likeText, narrowEntries, splitNotes, type Narrowing } from "./narrow";
import { accountsNamed, cut, fold, isUncategorized, pickAccounts, shorten, weekStart, type Runner } from "./shared";
import { ToolError, type EntryCondition, type ToolSource } from "./source";

/** Single entries and lists: transactions, schedules, rules, names, free queries, sums and the guide. */

export const find: Runner<"find"> = async (source, input) => {
  const wanted = fold(input.text ?? "");
  if (!wanted && !input.kind) throw new ToolError("Give text to look for, or a kind to list.");
  const hit = (name: string) => fits(name, wanted);
  const asked = (kind: string) => !input.kind || input.kind === kind;
  const { categories } = await source.insights();
  const infos = [...categories.values()].sort((x, y) => (x.order ?? 0) - (y.order ?? 0));
  const rows: ToolCell[][] = [];
  if (asked("account")) rows.push(...(await source.accounts()).filter((a) => hit(a.name)).map((a) => ["account", a.name, a.closed ? "closed" : null]));
  if (asked("account-group")) rows.push(...[...new Set((await source.insights()).facts.accounts.flatMap((a) => a.groupName ?? []))].filter(hit).map((g) => ["account group", g, null]));
  if (asked("group") && (wanted || input.kind)) {
    const { groups, categories: all } = await source.categories();
    rows.push(...groups.filter((g) => hit(g.name)).map((g) => ["category group", g.name, `${all.filter((c) => c.groupId === g.id).length} categories${g.isIncome ? ", income" : ""}${g.hidden ? ", hidden" : ""}`]));
  }
  if (asked("category")) {
    rows.push(...infos.filter((c) => hit(c.name)).map((c) => [c.isIncome ? "income category" : "category", c.name, `in ${c.groupName}${c.hidden ? ", hidden" : ""}`]));
  }
  if (asked("payee")) {
    const named = (await source.payees()).filter((p) => !p.transferAccountId && hit(p.name));
    // The list of all of them starts with the ones that matter now.
    const uses = wanted ? null : new Map((await source.query<{ payee: string | null; count: number }>({ table: "transactions", options: { splits: "inline" }, filter: { $and: [{ date: { $gte: shiftDate(source.today, -90) } }, { date: { $lte: source.today } }] }, select: ["payee", { count: { $count: "$id" } }], groupBy: ["payee"] })).map((r) => [r.payee, r.count]));
    if (uses) named.sort((a, b) => (uses.get(b.id) ?? 0) - (uses.get(a.id) ?? 0));
    rows.push(...named.map((p) => ["payee", p.name, uses ? `${uses.get(p.id) ?? 0} in the last 90 days` : null]));
  }
  if (asked("tag")) rows.push(...(await source.tags()).filter((t) => hit(t.name) || (wanted && fold(t.description ?? "").includes(wanted))).map((t) => ["tag", `#${t.name}`, t.description ?? null]));
  if (input.kind === "note") {
    const { groups, categories: all } = await source.categories(), named = new Map([...(await source.accounts()).map((a) => [toAccountNoteId(a.id), `account ${a.name}`] as const), ...all.map((c) => [c.id, `category ${c.name}`] as const), ...groups.map((g) => [g.id, `group ${g.name}`] as const)]);
    for (const [id, text] of await source.notes()) {
      const owner = named.get(id) ?? (/^budget-\d{4}-\d{2}$/.test(id) ? `month ${id.slice(7)}` : null);
      if (owner && text.trim() && (fold(text).includes(wanted) || hit(owner))) rows.push(["note", owner, shorten(text.trim(), 300)]);
    }
  }
  const shown = cut(rows, input.kind === "category" || input.kind === "group" ? 300 : 40);
  return {
    title: wanted ? `Names containing "${input.text!.trim()}"` : input.kind === "category" ? "Categories" : `All ${input.kind!.replace("-", " ")}s`, columns: ["kind", "name", "detail"], ...shown,
    ...(rows.length === 0 ? { notes: ["Nothing matches."], hints: ["Try a shorter part of the word, or search transactions for the text."] } : {}),
  };
};

type FoundTransaction = { id: string; date: string; amount: number; notes: string | null; "payee.name": string | null; "category.name": string | null; "account.name": string | null; cleared?: boolean; reconciled?: boolean; is_child?: boolean };

const MAX_NAMED = 300;
/** Which transactions somebody means. A change to several of them is made with the same words as a search. */
export type EntryFilter = Partial<Pick<AiToolInput<"search_transactions">, "text" | "payee" | "category" | "tag" | "notes" | "state" | "account" | "period" | "min_amount" | "max_amount" | "direction" | "transfers" | "without">>;

/**
 * For a change nothing is widened: one account, a category name that means exactly one, and transfers stay out unless they were asked
 * for. A search takes several names and says how each was read.
 */
export async function transactionFilters(source: ToolSource, input: EntryFilter, { forChange = false } = {}) {
  const { categories, facts } = await source.insights();
  const filters: EntryCondition[] = [], leavingOut: EntryCondition[] = [];
  const said: string[] = [], without: string[] = [], readAs: string[] = [];
  const like = (text: string) => ({ $like: likeText(text) });
  if (input.text) { filters.push({ $or: [{ "payee.name": like(input.text) }, { imported_payee: like(input.text) }, { notes: like(input.text) }] }); said.push(`containing "${input.text}"`); }
  let transfers = input.transfers ?? "exclude", narrowing: Narrowing | null = null;
  if (forChange) { if (input.payee) { filters.push({ "payee.name": like(input.payee) }); said.push(`payee "${input.payee}"`); } }
  else {
    narrowing = await narrowEntries(source, input, { transfers: true });
    filters.push(...narrowing.conditions); leavingOut.push(...narrowing.leavingOut); readAs.push(...narrowing.notes); without.push(...narrowing.without);
    if (narrowing.payeeLabel) {
      said.push(`payee ${narrowing.payeeLabel}`);
      if (narrowing.payees!.size > 1) readAs.push(`Payees counted: ${listed([...narrowing.payees!.values()], 12)}.`);
      // The other side of a transfer is a payee too. Asked for by name, it is not hidden.
      const own = new Set((await source.payees()).filter((p) => p.transferAccountId).map((p) => p.id));
      if (transfers === "exclude" && [...narrowing.payees!.keys()].every((id) => own.has(id))) transfers = "include";
    }
    said.push(...narrowing.said);
  }
  // As Actual counts them: money moved to an off-budget account needs a category too, between own budget accounts it does not.
  const needsCategory: EntryCondition[] = [{ category: null }, { "account.offbudget": false }, { $or: [{ "payee.transfer_acct": null }, { "payee.transfer_acct.offbudget": true }] }];
  const needsNone: EntryCondition = { $or: [{ category: { $ne: null } }, { "account.offbudget": true }, { $and: [{ "payee.transfer_acct": { $ne: null } }, { "payee.transfer_acct.offbudget": false }] }] };
  if (input.category) {
    if (isUncategorized(input.category)) {
      filters.push(...(forChange ? needsCategory.slice(0, 2) : needsCategory)); said.push("uncategorized, in on-budget accounts");
      if (transfers === "exclude" && !forChange) transfers = "include";
    }
    else {
      const one = forChange ? pickCategory([...categories.values()], input.category) : null, choice = one ? { ids: new Set<string | null>([one.id]), label: one.name, notes: [] } : chooseCategories(categories, input.category, null, false)!;
      readAs.push(...choice.notes);
      // A transfer to an off-budget account can carry a category, and then belongs in the list.
      if (transfers === "exclude") transfers = "include";
      const ids = [...choice.ids].flatMap((id) => id ?? []), named = idIn("category", ids);
      filters.push(choice.ids.has(null) ? { $or: [named, { $and: needsCategory }] } : named); said.push(`in ${choice.label}`);
    }
  }
  const types = new Map(facts.accounts.map((a) => [a.id, a.accountClass]));
  if (forChange) {
    if (input.account) {
      const { accounts, label } = pickAccounts(await source.accounts(), input.account, (a) => types.get(a.id));
      filters.push(idIn("account", accounts.map((a) => a.id))); said.push(`in ${label}`);
    }
  } else if (input.account || input.without?.account) {
    const all = await source.accounts(), groups = new Map(facts.accounts.flatMap((a) => (a.groupId && a.groupName ? [[a.groupId, a.groupName] as const] : [])));
    const named = (text: string) => accountsNamed(all, text, (a) => types.get(a.id), (a) => (a.groupId ? groups.get(a.groupId) : null));
    if (input.account) {
      const { accounts, label } = named(input.account);
      filters.push(idIn("account", accounts.map((a) => a.id))); said.push(`in ${label}`);
      if (accounts.length > 1) readAs.push(`Accounts counted: ${listed(accounts.map((a) => a.name), 12)}.`);
    }
    if (input.without?.account) { const left = named(input.without.account); leavingOut.push(...left.accounts.map((a) => ({ account: { $ne: a.id } }))); without.push(left.label); }
  }
  if (input.without?.category) {
    const left = chooseCategories(categories, input.without.category, null, false)!;
    leavingOut.push(...[...left.ids].map((id) => (id === null ? needsNone : { category: { $ne: id } })));
    without.push(isUncategorized(input.without.category) ? "entries with no category" : left.label); readAs.push(...left.notes.map((n) => n.replace("counted", "left out")));
  }
  const days = input.period?.trim() ? daysPeriod(input.period, source.today, await weekStart(source, input.period)) : null;
  if (days) filters.push({ date: { $gte: days.from } }, { date: { $lte: days.to } });
  const amounts = amountBetween(input, input.direction === "in" ? "in" : input.direction ? "out" : undefined);
  filters.push(...amounts.conditions); said.push(...amounts.said);
  if (input.direction && input.direction !== "purchase") said.push(input.direction === "in" ? "money in" : "money out");
  if (input.direction === "purchase") {
    // What counts as spending: an opening balance or a change in value is money out of an account, but nothing was bought.
    transfers = "exclude";
    filters.push(notStarting, { $or: [{ category: { $ne: null } }, { "account.offbudget": false }] });
    // What Assets records as a change in value or a sale is no purchase either. Too many to name in one query are refused, not counted in.
    const inRange = facts.reclassified.filter((r) => !days || (r.month >= days.from.slice(0, 7) && r.month <= days.to.slice(0, 7)));
    if (inRange.length > MAX_NAMED) throw new ToolError("Your assets have too many value changes in this time to tell them apart from purchases. Ask for a shorter period.");
    filters.push(...inRange.map((r) => ({ id: { $ne: r.id } })));
  }
  if (transfers === "exclude") filters.push({ "payee.transfer_acct": null });
  if (transfers === "only") { filters.push({ "payee.transfer_acct": { $ne: null } }); said.push("transfers only"); }
  if (without.length) said.push(`without ${listed(without)}`);
  return { filters, leavingOut, said, without, days, transfers, readAs, narrowing };
}

export const searchTransactions: Runner<"search_transactions"> = async (source, input) => {
  const { filters: fits, leavingOut, said, without, days, transfers, readAs, narrowing } = await transactionFilters(source, input), skip = input.skip ?? 0;
  const filters = [...fits, ...leavingOut];
  const base = { table: "transactions", options: { splits: "inline" } };
  const where = (extra: Record<string, unknown>[] = []) => { const all = [...filters, ...extra]; return all.length ? { filter: { $and: all } } : {}; };
  const [totals] = await source.query<{ total: number | null; count: number }>({ ...base, ...where(), select: [{ total: { $sum: "$amount" } }, { count: { $count: "$id" } }] });
  const count = totals?.count ?? 0;
  // What was asked to be left out is told with its amount, so that a name that took out too much, or nothing, is seen.
  const [before] = leavingOut.length ? await source.query<{ total: number | null; count: number }>({ ...base, filter: { $and: fits.length ? fits : [{ id: { $ne: null } }] }, select: [{ total: { $sum: "$amount" } }, { count: { $count: "$id" } }] }) : [];
  if (before) readAs.push(`Left out: ${listed(without, 8)}, ${before.count - count} transactions, ${money((before.total ?? 0) - (totals?.total ?? 0))} together.`);
  if (narrowing?.marks.length) {
    const about = new Set([...narrowing.conditions, ...narrowing.leavingOut]);
    readAs.push(...await splitNotes(source, narrowing, days ? [{ date: { $gte: days.from } }, { date: { $lte: days.to } }] : [], filters.filter((f) => !about.has(f)), (part) => part.amount));
  }
  // The largest "money out" of a year may be what a car or a fund lost in value: nobody paid it.
  const asMoney = (input.direction === "in" || input.direction === "out") && count > 0;
  const [valued] = asMoney ? await source.query<{ total: number | null; count: number }>({ ...base, ...where([{ "account.offbudget": true }, { payee: null }]), select: [{ total: { $sum: "$amount" } }, { count: { $count: "$id" } }] }) : [];
  const select = ["id", "date", "amount", "notes", "payee.name", "category.name", "account.name", "cleared", "reconciled", "is_child"];
  const list = (orderBy: unknown[], extra?: Record<string, unknown>[]) => source.query<FoundTransaction>({ ...base, ...where(extra), select, orderBy, limit: input.limit + (input.sort === "largest" ? skip : 0), ...(skip && input.sort !== "largest" ? { offset: skip } : {}) });
  let rows: FoundTransaction[] = [];
  if (count > 0) {
    // The largest either way: the largest in and the largest out, put together.
    rows = input.sort === "largest"
      ? [...(await list([{ amount: "desc" }], [{ amount: { $gt: 0 } }])), ...(await list([{ amount: "asc" }], [{ amount: { $lt: 0 } }]))].sort((a, b) => Math.abs(b.amount) - Math.abs(a.amount)).slice(skip, skip + input.limit)
      : await list([{ date: input.sort === "oldest" ? "asc" : "desc" }, { sort_order: input.sort === "oldest" ? "asc" : "desc" }]);
  }
  // Both sides of a transfer add up to nothing, which says nothing about what was moved.
  const side = async (sign: Record<string, number>) => Math.abs((await source.query<{ total: number | null }>({ ...base, ...where([{ "payee.transfer_acct": { $ne: null } }, { amount: sign }]), select: [{ total: { $sum: "$amount" } }] }))[0]?.total ?? 0);
  const [movedOut, movedIn] = transfers === "exclude" || !count ? [0, 0] : await Promise.all([side({ $lt: 0 }), side({ $gt: 0 })]);
  const part = rows.length > 1 && rows.length < count;
  return {
    title: `${input.direction === "purchase" ? "Purchases" : "Transactions"}${said.length ? ` ${said.join(", ")}` : ""}`,
    ...(days ? { period: days } : {}),
    totals: { ...(part ? { [`total_of_the_${rows.length}_listed`]: money(rows.reduce((sum, r) => sum + r.amount, 0)) } : {}), matching_transactions: count, total_of_all_matches: money(totals?.total ?? 0), ...(movedOut || movedIn ? { transfers_out: money(movedOut), transfers_in: money(movedIn) } : {}) },
    columns: ["date", "payee", "amount", "category", "account", "notes", "state"],
    rows: rows.map((r) => [r.date, r["payee.name"], money(r.amount), r["category.name"], r["account.name"], shorten(r.notes), [r.reconciled ? "reconciled" : r.cleared === undefined || r.cleared ? null : "not cleared", r.is_child ? "part of a split" : null].filter(Boolean).join(", ") || null]),
    ...(rows.length < count ? { listed: { shown: rows.length, of: count } } : {}),
    notes: [
      ...readAs, ...(skip ? [`The first ${skip} are left out.`] : []),
      ...(input.sort === "largest" && !skip && rows.length > 1 ? [`Largest: ${rows.slice(0, 3).map((r) => `${money(Math.abs(r.amount))} on ${r.date}, ${r["payee.name"] || "no payee"}`).join("; ")}.`] : []),
      ...(input.direction === "purchase" ? ["Every payment that counts as spending is included, also bills and loan interest. Refunds are not taken off, so the total can be higher than what was spent."] : []),
      ...(valued?.count ? [`${valued.count} of the matches, ${money(valued.total ?? 0)} together, ${valued.count === 1 ? "is" : "are"} in off-budget accounts and ${valued.count === 1 ? "has" : "have"} no payee. That is usually a change in value, not money ${input.direction === "in" ? "received" : "paid"}. Without ${valued.count === 1 ? "it" : "them"}: ${money((totals?.total ?? 0) - (valued.total ?? 0))}.`] : []),
      ...(transfers === "exclude" ? ["Transfers between accounts are not included."] : []),
      ...(movedOut && movedIn ? ["A transfer is there once in each account: out of one and into the other. One between two accounts looked at is listed and counted twice, and adds nothing to the total. What was moved is in transfers out and transfers in."] : []),
      ...(rows.some((r) => r.is_child) ? ["The parts of a split are listed and counted one by one."] : []),
      ...(!days ? ["No period was set, so all dates are included, also any in the future."] : []),
    ],
    ...(!count && typeof input.notes === "string" && /\sor\s/i.test(input.notes) ? {
      hints: ["This searched for one literal phrase. If the user gave alternatives, retry with a notes array containing each phrase exactly as written before reporting no matches."],
    } : {}),
    ...(part ? { hints: [`${count} transactions match and ${rows.length} are listed. total_of_all_matches belongs to all ${count}: never give it as the total of the ones listed. ${count > skip + rows.length ? `For the next ones, call again with skip ${skip + rows.length}.` : "These are the last ones."}`] } : {}),
  };
};

function scheduleAmount(schedule: Schedule): ToolCell {
  const { amount } = schedule;
  if (amount == null) return null;
  if (typeof amount === "number") return `${schedule.amountOp === "isapprox" ? "about " : ""}${money(amount)}`;
  return `${money(amount.num1)} to ${money(amount.num2)}`;
}

export const listSchedules: Runner<"list_schedules"> = async (source, input) => {
  const [schedules, payees, accounts] = [await source.schedules(), await source.payees(), await source.accounts()];
  const payeeName = new Map(payees.map((p) => [p.id, p.name])), accountName = new Map(accounts.map((a) => [a.id, a.name]));
  const wantedOnes = schedules.filter((s) => !input.text || [s.name, s.payeeId && payeeName.get(s.payeeId), s.accountId && accountName.get(s.accountId)].some((n) => n && fits(n, input.text!)));
  const shown = wantedOnes.filter((s) => input.include_completed || !s.completed).sort((a, b) => (a.nextDate ?? "9999").localeCompare(b.nextDate ?? "9999"));
  const done = wantedOnes.length - shown.length;
  const kept = cut(shown, 100);
  return {
    title: input.text ? `Schedules with "${input.text}"` : "Schedules", columns: ["name", "amount", "next date", "repeats", "payee", "account"], ...kept,
    rows: kept.rows.map((s) => [s.name ?? null, scheduleAmount(s), s.completed ? "completed" : s.nextDate ?? null, recurSummary(s.date) || null, (s.payeeId && payeeName.get(s.payeeId)) || null, (s.accountId && accountName.get(s.accountId)) || null]),
    notes: [`Money out is negative. Today is ${source.today}; a next date before it has not been recorded yet.`, ...(done ? [`${done} completed schedules are not listed.`] : [])],
  };
};

/** Server rows in the shape the rule summary reads names from. */
function asMap<T extends BaseEntity>(items: readonly T[]): StagedMap<T> {
  return Object.fromEntries(items.map((entity) => [entity.id, { entity, original: entity, isNew: false, isUpdated: false, isDeleted: false, validationErrors: {} }]));
}

/** The groups of accounts; null where they could not be read, as on a server from before there were any. */
export const readAccountGroups = async (source: ToolSource) => { try { return await source.query<AccountGroup>({ table: "account_groups", select: ["id", "name"] }); } catch { return null; } };

/** The names behind the ids in the conditions of rules and filters. */
export async function entityMaps(source: ToolSource): Promise<EntityMaps> {
  const [payees, accounts, schedules, { groups, categories }, accountGroups] = await Promise.all([source.payees(), source.accounts(), source.schedules(), source.categories(),
    readAccountGroups(source)]);
  return {
    payees: asMap(payees), accounts: asMap(accounts), schedules: asMap(schedules), categories: asMap(categories), categoryGroups: asMap(groups), ...(accountGroups ? { accountGroups: asMap(accountGroups) } : {}),
  };
}

export const listRules: Runner<"list_rules"> = async (source, input) => {
  const maps = await entityMaps(source);
  const all = (await source.rules()).map((rule) => ({ stage: rule.stage, text: rulePreview(rule, maps) }));
  const found = input.text ? all.filter((r) => fold(r.text).includes(fold(input.text!))) : all;
  const shown = cut(found, input.limit);
  return { title: input.text ? `Rules mentioning "${input.text}"` : "Rules", totals: { rules: found.length }, columns: ["stage", "rule"], ...shown, rows: shown.rows.map((r) => [r.stage ?? "default", shorten(r.text, 400)]) };
};

export const calculateTool: Runner<"calculate"> = async (_source, input) => {
  try {
    const { value, rounded } = calculate(input.expression);
    return { title: input.label ? `${input.label}: ${input.expression}` : input.expression, totals: { result: value }, ...(rounded ? { notes: ["Rounded to two decimals."] } : {}) };
  } catch (error) {
    if (error instanceof ArithmeticError) throw new ToolError(error.message);
    throw error;
  }
};

export const readGuide: Runner<"read_guide"> = async (source, input) => {
  if (input.topic.startsWith(SKILL_TOPIC)) {
    const name = input.topic.slice(SKILL_TOPIC.length), on = ((await source.skills?.()) ?? []).filter((s) => s.on), all = on.filter((s) => s.auto), skill = all.find((s) => s.name === name);
    if (!skill && on.some((s) => s.name === name)) throw new ToolError(`This skill runs only when the user chooses it, with /${name}.`);
    if (!skill) throw new ToolError(`There is no such skill. ${all.length ? `There are: ${all.map((s) => SKILL_TOPIC + s.name).join(", ")}.` : "Answer without one."}`);
    return { title: `Skill: ${skill.title}`, text: skillRequest(skill, skill.text.includes(INPUT_MARK) ? "(what the user's question names)" : "", true, false) };
  }
  // Loaded when it is first asked for: the page and the server never need the texts otherwise.
  const [{ GUIDE_PAGES }, { GUIDE_LINKS }] = await Promise.all([import("../guide/pages"), import("../guide/links")]), topic = input.topic as GuideTopic, links = GUIDE_LINKS[topic];
  return { title: `Guide: ${topic.replaceAll("-", " ")}`, text: GUIDE_PAGES[topic], ...(links ? { links } : {}) };
};
