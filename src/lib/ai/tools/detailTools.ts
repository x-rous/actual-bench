import { rulePreview, type EntityMaps } from "@/features/rules/utils/rulePreview";
import { recurSummary } from "@/features/schedules/lib/recurSummary";
import { money } from "@/features/financial-insights/format";
import { accountClassLabel } from "@/lib/account-class";
import { notStarting } from "@/lib/financial-insights/reads";
import { shiftDate } from "@/lib/reconciliation/match/matcher";
import { toAccountNoteId } from "@/lib/api/noteIds";
import type { BaseEntity, Schedule } from "@/types/entities";
import type { StagedMap } from "@/types/staged";
import { ArithmeticError, calculate } from "./arithmetic";
import type { AiToolInput, ToolCell } from "./definitions";
import { daysPeriod } from "./periods";
import { lastDayOf } from "@/lib/financial-insights/period";
import { failureOf } from "../failure";
import { fits, listed, pickCategory } from "./names";
import { amountBetween, chooseCategories, idIn, likeText, narrowEntries, splitNotes, type Narrowing } from "./narrow";
import { BUDGET_TABLES, checkFields, checkFilter, describedTable, isMoneyField, tableNamed, TABLES } from "./queryFields";
import { safeFilter, safeParts, safeRows, type Expression } from "./querySafety";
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
  if (input.category) {
    if (isUncategorized(input.category)) {
      // As Actual counts them: money moved to an off-budget account needs a category too, between own budget accounts it does not.
      filters.push({ category: null }, { "account.offbudget": false }); said.push("uncategorized, in on-budget accounts");
      if (transfers === "exclude" && !forChange) { transfers = "include"; filters.push({ $or: [{ "payee.transfer_acct": null }, { "payee.transfer_acct.offbudget": true }] }); }
    }
    else {
      const one = forChange ? pickCategory([...categories.values()], input.category) : null, choice = one ? { ids: new Set<string | null>([one.id]), label: one.name, notes: [] } : chooseCategories(categories, input.category, null, false)!;
      readAs.push(...choice.notes);
      // A transfer to an off-budget account can carry a category, and then belongs in the list.
      if (transfers === "exclude") transfers = "include";
      const ids = [...choice.ids].flatMap((id) => id ?? []), named = idIn("category", ids);
      filters.push(choice.ids.has(null) ? { $or: [named, { $and: [{ category: null }, { "account.offbudget": false }, { "payee.transfer_acct": null }] }] } : named); said.push(`in ${choice.label}`);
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
    leavingOut.push(...[...left.ids].map((id) => (id === null ? { $or: [{ category: { $ne: null } }, { "account.offbudget": true }, { "payee.transfer_acct": { $ne: null } }] } : { category: { $ne: id } })));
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
  const part = rows.length > 1 && rows.length < count;
  return {
    title: `${input.direction === "purchase" ? "Purchases" : "Transactions"}${said.length ? ` ${said.join(", ")}` : ""}`,
    ...(days ? { period: days } : {}),
    totals: { ...(part ? { [`total_of_the_${rows.length}_listed`]: money(rows.reduce((sum, r) => sum + r.amount, 0)) } : {}), matching_transactions: count, total_of_all_matches: money(totals?.total ?? 0) },
    columns: ["date", "payee", "amount", "category", "account", "notes", "state"],
    rows: rows.map((r) => [r.date, r["payee.name"], money(r.amount), r["category.name"], r["account.name"], shorten(r.notes), [r.reconciled ? "reconciled" : r.cleared === undefined || r.cleared ? null : "not cleared", r.is_child ? "part of a split" : null].filter(Boolean).join(", ") || null]),
    ...(rows.length < count ? { listed: { shown: rows.length, of: count } } : {}),
    notes: [
      ...readAs, ...(skip ? [`The first ${skip} are left out.`] : []),
      ...(input.sort === "largest" && !skip && rows.length > 1 ? [`Largest: ${rows.slice(0, 3).map((r) => `${money(Math.abs(r.amount))} on ${r.date}, ${r["payee.name"] || "no payee"}`).join("; ")}.`] : []),
      ...(input.direction === "purchase" ? ["Every payment that counts as spending is included, also bills and loan interest. Refunds are not taken off, so the total can be higher than what was spent."] : []),
      ...(valued?.count ? [`${valued.count} of the matches, ${money(valued.total ?? 0)} together, ${valued.count === 1 ? "is" : "are"} in off-budget accounts and ${valued.count === 1 ? "has" : "have"} no payee. That is usually a change in value, not money ${input.direction === "in" ? "received" : "paid"}. Without ${valued.count === 1 ? "it" : "them"}: ${money((totals?.total ?? 0) - (valued.total ?? 0))}.`] : []),
      ...(transfers === "exclude" ? ["Transfers between accounts are not included."] : []),
      ...(rows.some((r) => r.is_child) ? ["The parts of a split are listed and counted one by one."] : []),
      ...(!days ? ["No period was set, so all dates are included, also any in the future."] : []),
    ],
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

export const listRules: Runner<"list_rules"> = async (source, input) => {
  const { categories } = await source.insights();
  const infos = [...categories.values()];
  const maps: EntityMaps = {
    payees: asMap(await source.payees()), accounts: asMap(await source.accounts()), schedules: asMap(await source.schedules()),
    categories: asMap(infos.map((c) => ({ id: c.id, name: c.name, groupId: c.groupId ?? "", isIncome: c.isIncome, hidden: c.hidden }))),
    categoryGroups: asMap([...new Map(infos.map((c) => [c.groupId ?? "", c])).values()].map((c) => ({ id: c.groupId ?? "", name: c.groupName, isIncome: c.isIncome, hidden: false, categoryIds: [] }))),
  };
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

/** Whether a selected column holds money in cents: the amount itself, a sum of it, or either divided by a count. Not a count, and not an amount the query itself turned into whole units. */
function isAmountColumn(table: string, expression: unknown): boolean {
  if (typeof expression === "string") return isMoneyField(table, expression);
  return holdsCents(table, expression);
}
function holdsCents(table: string, expression: unknown): boolean {
  if (typeof expression === "string") return expression.startsWith("$") && isMoneyField(table, expression.slice(1));
  if (Array.isArray(expression)) return expression.some((e) => holdsCents(table, e));
  if (!expression || typeof expression !== "object") return false;
  const [[fn, given] = ["", null]] = Object.entries(expression);
  if (fn === "$count") return false;
  if (fn !== "$idiv" && fn !== "$div" && fn !== "$mul") return holdsCents(table, given);
  const [a, b] = Array.isArray(given) ? given : [];
  if (fn === "$mul") return holdsCents(table, a) !== holdsCents(table, b);
  return holdsCents(table, a) && !holdsCents(table, b) && Math.abs(Number(b)) !== 100;
}

const AGGREGATES = ["$sum", "$count"];
const isFunction = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value) && Object.keys(value)[0]?.startsWith("$") === true;
const addsUp = (value: unknown): boolean => Array.isArray(value) ? value.some(addsUp) : isFunction(value) && Object.entries(value).some(([k, v]) => AGGREGATES.includes(k) || addsUp(v));
/** A field a function works on: `$amount`, also when it was written as `amount`, and the id where every row is meant. */
const operand = (value: unknown): unknown => (value === "*" || value === "$*" || value === 1 ? "$id" : typeof value === "string" && /^[a-z_]+(\.[a-z_]+)*$/.test(value) ? `$${value}` : value);
/** `count`, `count(*)` or `sum(amount)`, as in SQL. */
function writtenFunction(text: string): Record<string, unknown> | null {
  const m = /^\$?(count|sum)(?:\s*\(\s*(\*|\$?[\w.]+)?\s*\))?$/i.exec(text.trim());
  if (!m) return null;
  const name = m[1].toLowerCase();
  return name === "count" ? { $count: operand(m[2] ?? "*") } : m[2] && m[2] !== "*" ? { $sum: operand(m[2]) } : null;
}
const repaired = (value: Record<string, unknown>) => Object.fromEntries(Object.entries(value).map(([k, v]) => [k, AGGREGATES.includes(k) ? operand(v) : v]));

/**
 * The parts of a query as Actual takes them. Models know SQL better than ActualQL: they write `count(*)`, group or sort by the name they
 * gave a column, which Actual does not know, leave a field out of the grouping, which Actual answers with a wrong single row, or forget the count.
 */
export function readyQuery({ table, select, group_by, order_by }: { table: string; select: Expression[]; group_by?: Expression[]; order_by?: Expression[] }) {
  const named = new Map<string, Record<string, unknown>>(), /** Fields that got another name, which Actual cannot group or sort by. */ aliases = new Map<string, string>();
  const ready = select.flatMap((item): Expression[] => {
    if (typeof item === "string") {
      const [, text, alias] = /^(.*?)(?:\s+as\s+(\w+))?$/i.exec(item.trim())!, fn = writtenFunction(text);
      if (!fn) return [item];
      const name = alias ?? Object.keys(fn)[0].slice(1);
      named.set(name, fn);
      return [{ [name]: fn }];
    }
    if (isFunction(item)) { const name = Object.keys(item)[0].slice(1), fn = repaired(item); named.set(name, fn); return [{ [name]: fn }]; }
    return Object.entries(item).map(([name, given]) => {
      // A field under another name is written without the sign that it has inside a function.
      const value = typeof given === "string" && /^\$[a-z_][\w.]*$/i.test(given) && !writtenFunction(given) ? given.slice(1) : given;
      if (typeof value === "string" && !writtenFunction(value)) aliases.set(name, value);
      const fn = typeof value === "string" ? writtenFunction(value) : isFunction(value) ? repaired(value) : null;
      if (fn) named.set(name, fn);
      return { [name]: fn ?? value };
    });
  });
  // Grouped with nothing added up is a count that was forgotten; without it, a model makes the numbers up.
  if (group_by?.length && ![...named.values()].some(addsUp)) { named.set("count", { $count: "$id" }); ready.push({ count: { $count: "$id" } }); }
  const adds = [...named.values()].some(addsUp);
  const known = (item: Expression): Expression => (typeof item === "string" ? named.get(item) ?? aliases.get(item) ?? item : isFunction(item) ? repaired(item) : item);
  const groups = (group_by ?? []).map(known).filter((g) => !addsUp(g));
  if (adds) for (const item of ready) {
    const part = typeof item === "string" ? item : Object.values(item)[0];
    const group = typeof part === "string" ? part.replace(/^\$/, "") : (part as Record<string, unknown>);
    if (!addsUp(group) && !groups.some((g) => JSON.stringify(g) === JSON.stringify(group))) groups.push(group);
  }
  // Grouped by the entry itself, shown by its name: an id means nothing to a person. Asked for beside the name, it is the id that is wanted.
  const link = (item: Expression) => table === "transactions" && (item === "account" || item === "category" || item === "payee") && !ready.includes(`${item}.name`);
  const shown = ready.map((item) => (link(item) ? `${item as string}.name` : item)).filter((item, i, all) => typeof item !== "string" || all.indexOf(item) === i);
  if (groups.length) for (const item of shown) if (typeof item === "string" && !groups.includes(item)) groups.push(item);
  const orders = (order_by ?? []).map((item): Expression => {
    if (typeof item !== "string" && isFunction(item)) return repaired(item);
    const [name, dir] = typeof item === "string" ? item.trim().split(/\s+/) : (Object.entries(item)[0] as [string, unknown]);
    const fn = named.get(name) ?? writtenFunction(name), way = typeof dir === "string" ? dir.toLowerCase() : undefined;
    return fn ? { ...fn, ...(way ? { $dir: way } : {}) } : way ? { [aliases.get(name) ?? name]: way } : aliases.get(name) ?? name;
  });
  return { select: shown, groupBy: groups, orderBy: orders };
}

const DATE_FIELDS = new Set(["date", "next_date"]);
/** One condition on a date, with periods as people and models write them ("this-year", "2026", "2026-03%") turned into days. */
function dateConditions(value: unknown, today: string, firstDayOfWeek: number): unknown[] {
  if (Array.isArray(value)) return value.flatMap((v) => dateConditions(v, today, firstDayOfWeek));
  if (typeof value === "string") return dateConditions({ $eq: value }, today, firstDayOfWeek);
  if (!value || typeof value !== "object" || "$transform" in value) return [value];
  return Object.entries(value as Record<string, unknown>).flatMap(([operator, given]): unknown[] => {
    const text = typeof given === "number" ? String(given) : given;
    if (typeof text !== "string" || !["$eq", "$gte", "$gt", "$lte", "$lt", "$like"].includes(operator)) return [{ [operator]: given }];
    const days = daysPeriod(text.replace(/[-%]+$/, ""), today, firstDayOfWeek);
    if (!days) return [];
    if (operator === "$gte") return [{ $gte: days.from }];
    if (operator === "$gt") return [{ $gt: days.to }];
    if (operator === "$lte") return [{ $lte: days.to }];
    if (operator === "$lt") return [{ $lt: days.from }];
    return days.from === days.to ? [{ $eq: days.from }] : [{ $gte: days.from }, { $lte: days.to }];
  });
}

export function readyFilter(filter: Record<string, unknown>, today: string, firstDayOfWeek = 0): Record<string, unknown> {
  // Actual compares the values of $oneof as text, so a list of numbers would silently match nothing.
  const lists: Record<string, unknown>[] = [];
  const rest = Object.fromEntries(Object.entries(filter).flatMap(([key, value]): [string, unknown][] => {
    const list = value && typeof value === "object" ? (value as { $oneof?: unknown }).$oneof : null;
    const isDate = DATE_FIELDS.has(key);
    if (Array.isArray(list) && list.length && (isDate || list.some((v) => typeof v === "number"))) {
      const { $transform } = value as { $transform?: unknown };
      lists.push({ $or: list.map((v) => { const wanted = isDate && typeof v === "number" ? String(v) : v; return readyFilter({ [key]: $transform ? { $transform, $eq: wanted } : wanted }, today, firstDayOfWeek); }) });
      return [];
    }
    if ((key === "$and" || key === "$or") && Array.isArray(value)) return [[key, value.map((v) => (v && typeof v === "object" && !Array.isArray(v) ? readyFilter(v as Record<string, unknown>, today, firstDayOfWeek) : v))]];
    if (!DATE_FIELDS.has(key) || value === null) return [[key, value]];
    const conditions = dateConditions(value, today, firstDayOfWeek);
    return conditions.length ? [[key, conditions.length === 1 ? conditions[0] : conditions]] : [];
  }));
  return lists.length ? { $and: [...(Object.keys(rest).length ? [rest] : []), ...lists] } : rest;
}

/** In Actual's budget tables a month is a number: 2026-05 is 202605. */
const monthNumber = (day: string) => Number(day.slice(0, 7).replace("-", ""));
/** Conditions on a month as people write them: "2026-05", "this-year" or 202605. What cannot be read is refused: left out, it would count every month. */
function budgetMonths(filter: unknown, today: string): Record<string, unknown> {
  const refused = (given: unknown) => new ToolError(`${JSON.stringify(given)} is not a month condition. Write {"month":"2026-05"}, {"month":{"$gte":"2026-01","$lte":"2026-06"}} or {"month":{"$oneof":["2026-05","2026-06"]}}, or use period.`);
  const monthsOf = (given: unknown): { from: number; to: number } => {
    const text = String(given).trim().replace(/[-%]+$/, "").replace(/^(\d{4})(\d{2})$/, "$1-$2");
    const days = text && ["string", "number"].includes(typeof given) ? daysPeriod(text, today) : null;
    if (!days) throw refused(given);
    return { from: monthNumber(days.from), to: monthNumber(days.to) };
  };
  const eachMonth = (given: unknown): number[] => {
    const { from, to } = monthsOf(given), all: number[] = [];
    for (let month = from; month <= to; month += month % 100 === 12 ? 89 : 1) all.push(month);
    return all;
  };
  const conditions = (value: unknown): Record<string, unknown>[] => {
    if (Array.isArray(value)) return value.flatMap(conditions);
    if (value === null) throw refused(value);
    return Object.entries(typeof value === "object" ? value as Record<string, unknown> : { $eq: value }).flatMap(([operator, given]): Record<string, unknown>[] => {
      if (operator === "$oneof" && Array.isArray(given)) return [{ $oneof: given.flatMap(eachMonth) }];
      if (!["$eq", "$like", "$ne", "$gt", "$gte", "$lt", "$lte"].includes(operator)) throw refused(value);
      const { from, to } = monthsOf(given);
      if (operator === "$gte" || operator === "$lt") return [{ [operator]: from }];
      if (operator === "$gt" || operator === "$lte") return [{ [operator]: to }];
      if (operator === "$ne") { if (from !== to) throw refused(value); return [{ $ne: from }]; }
      return from === to ? [{ $eq: from }] : [{ $gte: from }, { $lte: to }];
    });
  };
  return Object.fromEntries(Object.entries(filter as Record<string, unknown>).map(([key, value]): [string, unknown] => {
    if (key === "$and" || key === "$or") return [key, Array.isArray(value) ? value.map((v) => budgetMonths(v, today)) : budgetMonths(value, today)];
    return [key, key === "month" ? conditions(value) : value];
  }));
}
/** The columns of a result that show one field, whatever they are called. */
const columnsOf = (select: readonly Expression[], field: string): string[] => select.flatMap((item) => (typeof item === "string" ? (item === field || item === "*" ? [field] : []) : Object.entries(item).filter(([, v]) => v === field).map(([name]) => name)));

export const runQuery: Runner<"run_query"> = async (source, input) => {
  const table = tableNamed(input.table);
  if (!input.select?.length) {
    if (input.filter || input.group_by || input.order_by || input.period?.trim() || input.account_types) throw new ToolError(`Say in select what to show, such as ${TABLES[table].examples[0]}. With only a table, its fields are given.`);
    return { title: `Fields of ${table}`, text: describedTable(table) };
  }
  const { select, groupBy, orderBy } = readyQuery({ ...input, table, select: input.select }), safe = safeParts({ select, groupBy, orderBy });
  const amounts = new Set<string>();
  for (const item of select) {
    if (typeof item === "string") { if (isAmountColumn(table, item)) amounts.add(item); }
    else for (const [alias, expression] of Object.entries(item)) if (isAmountColumn(table, typeof expression === "string" ? expression.replace(/^\$/, "") : expression)) amounts.add(alias);
  }
  const isTransactions = table === "transactions", isBudget = BUDGET_TABLES.has(table);
  if (input.account_types && !isTransactions) throw new ToolError("account_types works with the transactions table only. list_accounts lists accounts by type.");
  // Account types are Bench's own, so Actual cannot filter on them: they become the accounts that have them.
  const typed = input.account_types ? (await source.insights()).facts.accounts.filter((a) => input.account_types!.includes(a.accountClass)) : null;
  if (typed && typed.length === 0) throw new ToolError(`No account has the type ${input.account_types!.join(" or ")}. list_accounts shows the types in use.`);
  if (input.period?.trim() && !isTransactions && !isBudget) throw new ToolError("period works with transactions and the two budget tables only.");
  const asked = input.period?.trim() ? daysPeriod(input.period, source.today, await weekStart(source, input.period)) : null;
  // A budget is for whole months, and the period shown says so.
  const days = asked && isBudget ? { from: `${asked.from.slice(0, 7)}-01`, to: lastDayOf(asked.to.slice(0, 7)) } : asked;
  const filter = input.filter ? safeFilter(readyFilter(isBudget ? budgetMonths(input.filter, source.today) : input.filter, source.today, await weekStart(source, JSON.stringify(input.filter)))) : {};
  checkFilter(table, filter); checkFields(table, { select, groupBy, orderBy });
  const conditions = [...(Object.keys(filter).length ? [filter] : []), ...(days ? [isBudget ? { month: [{ $gte: monthNumber(days.from) }, { $lte: monthNumber(days.to) }] } : { date: [{ $gte: days.from }, { $lte: days.to }] }] : []), ...(typed ? [{ account: { $oneof: typed.map((a) => a.id) } }] : []),
    // Actual keeps the lines of deleted categories, which its budget page does not count.
    ...(isBudget ? [{ category: { $oneof: (await source.categories()).categories.map((c) => c.id) } }] : [])];
  let rows: Record<string, unknown>[];
  try {
    rows = safeRows(await source.query<Record<string, unknown>>({
      table, ...(isTransactions ? { options: { splits: "inline" } } : {}), ...(conditions.length ? { filter: conditions.length === 1 ? conditions[0] : { $and: conditions } } : {}), select: safe.select,
      ...(safe.groupBy.length ? { groupBy: safe.groupBy } : {}), ...(safe.orderBy.length ? { orderBy: safe.orderBy } : {}), limit: input.limit + 1,
    }), safe.names);
  } catch (error) {
    // Not the query's fault, so nothing about it is there to correct.
    if (failureOf(error).kind === "connection") throw error;
    throw new ToolError(`Actual could not run this query: ${shorten(error instanceof Error ? error.message.replace(/^Direct ActualQL query failed: /, "").replace(/\.$/, "") : "unknown error", 300)}. This is not a limit of Bench: correct the query and call again now, do not give up. Counting looks like this: {"table":"transactions","select":["account.name",{"count":{"$count":"$id"}}],"group_by":["account.name"]}. A query with only a table gives its fields.`);
  }
  const shown = rows.slice(0, input.limit);
  const read = shown.length ? Object.keys(shown[0]) : [];
  const starred = select.filter((item): item is string => typeof item === "string" && item.endsWith("*")).map((item) => item.slice(0, -1));
  for (const column of read) if (isAmountColumn(table, column) && starred.some((path) => column.startsWith(path))) amounts.add(column);
  // Actual adds the id to every row that is not grouped; it is only listed when it was asked for.
  const columns = select.includes("id") ? read : read.filter((c) => c !== "id");
  const months = new Set(isBudget ? columnsOf(select, "month") : []), byId = new Set(table === "reflect_budgets" ? columnsOf(select, "category") : []);
  const categories = byId.size ? (await source.insights()).categories : null;
  const cell = (column: string, value: unknown): ToolCell => {
    if (value === null || value === undefined) return null;
    if (months.has(column) && typeof value === "number") return `${Math.floor(value / 100)}-${String(value % 100).padStart(2, "0")}`;
    if (byId.has(column)) return categories?.get(String(value))?.name ?? String(value);
    // A schedule can have a range instead of one amount.
    if (amounts.has(column) && typeof value === "object" && "num1" in value && "num2" in value) return `${money(Number(value.num1))} to ${money(Number(value.num2))}`;
    if (typeof value === "number") return amounts.has(column) ? money(Math.round(value)) : value;
    return typeof value === "string" ? shorten(value) : shorten(JSON.stringify(value));
  };
  // Listed accounts get their type beside them, by id where there is one: two accounts can share a name.
  const accountColumn = isTransactions ? columns.find((c) => c === "account") ?? columns.find((c) => c === "account.name") : table === "accounts" ? read.find((c) => c === "id") ?? read.find((c) => c === "name") : undefined;
  const types = accountColumn ? new Map((await source.insights()).facts.accounts.map((a) => [accountColumn === "account" || accountColumn === "id" ? a.id : a.name, accountClassLabel(a.accountClass)])) : null;
  return {
    title: `Query on ${table}${input.account_types ? ` in ${input.account_types.join(", ")} accounts` : ""}`, ...(days ? { period: days } : {}), columns: types ? [...columns, "account type"] : columns,
    rows: shown.map((r) => [...columns.map((c) => cell(c, r[c])), ...(types ? [types.get(String(r[accountColumn!])) ?? null] : [])]),
    notes: [
      ...(rows.length > shown.length ? [`Only the first ${shown.length} rows are listed; there are more, so they do not add up to a total.`] : []),
      ...(isBudget && (await source.budgetType() === "envelope") !== (table === "zero_budgets") ? [`This budget is ${table === "zero_budgets" ? "a tracking" : "an envelope"} budget, and this table belongs to the other kind: what is here is not in use. The one in use is ${table === "zero_budgets" ? "reflect_budgets" : "zero_budgets"}.`] : []),
      ...(isTransactions ? ["Includes transfers, off-budget accounts and starting balances unless the filter leaves them out. Money out is negative."] : []),
    ],
  };
};


export const readGuide: Runner<"read_guide"> = async (_source, input) => {
  // Loaded when it is first asked for: the page and the server never need the texts otherwise.
  const { GUIDE_PAGES } = await import("../guide/pages");
  return { title: `Guide: ${input.topic.replaceAll("-", " ")}`, text: GUIDE_PAGES[input.topic] };
};
