import { money } from "@/features/financial-insights/format";
import { accountClassLabel, isLiability } from "@/lib/account-class";
import { incomeBreakdown, monthlyFlows, payeeSpending, SPECIAL_ROW, spendingBreakdown, type CategoryInfo, type SpendingRow } from "@/lib/financial-insights/breakdowns";
import { percentChange } from "@/lib/financial-insights/compare";
import { buildLedger, positionsAt, type Ledger } from "@/lib/financial-insights/measures";
import { addMonths, lastDayOf, monthLabel, monthOf, type ResolvedPeriod } from "@/lib/financial-insights/period";
import type { AiToolInput, ToolCell, ToolResult } from "./definitions";
import { categoryScope } from "./names";
import { bothTotals, moneyOut, moneyOutTotals, putAwayTotals } from "./moneyOut";
import { anyPeriod, comparedPeriods, daysIn, monthsPeriod, periodLabel } from "./periods";
import { readableLabel } from "./readable";
import { fold, isUncategorized, ledgerFor, moneyOrNull, percent, periodNotes, range, readLedger, sum, weekStart, withOthers, type Runner } from "./shared";
import { ToolError, type InsightsSnapshot, type ToolSource } from "./source";

/** Balances, income, spending, net worth and the budget. All figures come from the calculators the Bench pages use. */

type Scope = { kind: "spending" | "income"; category?: string; group?: string };

function scopedRows(ledger: Ledger, period: ResolvedPeriod, snapshot: InsightsSnapshot, today: string, scope: Scope): { rows: (SpendingRow & { groupName: string })[]; label: string; /** The categories asked for; null for all of them. */ only: ReadonlySet<string> | null; notes: string[] } {
  const monthly = monthlyFlows(ledger, period, today, true);
  const breakdown = (scope.kind === "income" ? incomeBreakdown : spendingBreakdown)(ledger, period, snapshot.categories, monthly);
  // Income rows carry their own name as the group, for the charts; here the budget's group is wanted.
  let rows = breakdown.rows.map((r) => ({ ...r, groupName: (r.id !== null && snapshot.categories.get(r.id)?.groupName) || r.group }));
  const all = [...snapshot.categories.values()];
  let label = "";
  let only: Set<string> | null = null, notes: string[] = [];
  const kindOf = (c: CategoryInfo) => c.isIncome === (scope.kind === "income");
  // What Bench adds itself, such as loan interest, is no category of the budget.
  const special = rows.filter((r) => r.special && (scope.category ? fold(r.name) === fold(scope.category) : !!scope.group && fold(r.groupName) === fold(scope.group)));
  const named = (scope.kind === "income" ? [SPECIAL_ROW.offBudgetIncome] : [SPECIAL_ROW.loanInterest, SPECIAL_ROW.loanFees]).find((r) => (scope.category ? fold(r.name) === fold(scope.category) : !!scope.group && fold(r.group) === fold(scope.group)));
  // The budget can have a group of the same name; then both belong to it, as in the list by group.
  const ownGroup = !scope.category && all.some((c) => kindOf(c) && fold(c.groupName) === fold(scope.group ?? ""));
  if (isUncategorized(scope.category ?? scope.group ?? "")) { rows = rows.filter((r) => r.id === null); label = " with no category"; only = new Set(); }
  else if (special.length && !ownGroup) { rows = special; label = `: ${scope.category ? special[0].name : special[0].groupName}`; only = new Set(); }
  // Bench's own rows are only there in months that have them. Asked for by name, such a month has nothing, which is not a wrong name.
  else if (named && !ownGroup && !all.some((c) => kindOf(c) && fold(c.name) === fold(scope.category ?? ""))) { rows = []; label = `: ${scope.category ? named.name : named.group}`; only = new Set(); }
  else if (scope.category || scope.group) {
    // A name that also fits categories of the other kind means the ones of this kind.
    let found = categoryScope(all, scope)!;
    if (!found.items.some(kindOf)) throw wrongKind(found.label, scope.kind);
    if (!found.items.every(kindOf)) found = categoryScope(all.filter(kindOf), scope)!;
    only = new Set(found.items.map((c) => c.id));
    const wanted = only;
    rows = [...rows.filter((r) => r.id !== null && wanted.has(r.id)), ...special];
    label = ` ${scope.category ? "on" : "in"} ${found.label}`; notes = found.notes;
  }
  return { rows, label, only, notes };
}

const wrongKind = (name: string, kind: Scope["kind"]) => new ToolError(kind === "income" ? `${name} is for spending, not income. Use kind "spending".` : `${name} is for income, not spending. Use kind "income".`);

function byGroup<T extends { groupName: string; totalMinor: number }>(rows: readonly T[]): Map<string, number> {
  const totals = new Map<string, number>();
  for (const row of rows) totals.set(row.groupName, (totals.get(row.groupName) ?? 0) + row.totalMinor);
  return totals;
}

/**
 * Money moved between the user's own accounts with a spending category on it, such as a mortgage payment. Financial Insights leaves it
 * out and the budget counts it, so an answer that gives only one of the two looks wrong beside the other page.
 */
function budgetView(ledger: Ledger, period: ResolvedPeriod, snapshot: InsightsSnapshot, only: ReadonlySet<string> | null): { transfersMinor: number; budgetMinor: number; main: string } {
  const months = new Set(period.months), { facts } = ledger;
  const moved = new Map<string, number>();
  let budgetMinor = 0;
  for (const row of facts.movement) {
    if (row.categoryId === null || !months.has(row.month) || facts.incomeCategories.has(row.categoryId) || (only && !only.has(row.categoryId)) || ledger.account.get(row.accountId)?.offBudget !== false) continue;
    budgetMinor -= row.amountMinor;
    if (row.transferAccountId) moved.set(row.categoryId, (moved.get(row.categoryId) ?? 0) - row.amountMinor);
  }
  const list = [...moved].filter(([, v]) => v !== 0).sort((a, b) => Math.abs(b[1]) - Math.abs(a[1]));
  return { transfersMinor: sum(list.map(([, v]) => v)), budgetMinor, main: list.slice(0, 4).map(([id, v]) => `${snapshot.categories.get(id)?.name ?? "Unknown category"} ${money(v)}`).join("; ") };
}

/** The same rows, told apart by the account they were paid from. What belongs to no single account is the last row, so the rows always reach the total. */
function byAccount(ledger: Ledger, period: ResolvedPeriod, snapshot: InsightsSnapshot, today: string, kind: Scope["kind"], rows: readonly SpendingRow[]): { name: string; type: string | null; totalMinor: number; byMonth: number[] }[] {
  const wanted = new Set(rows.map((r) => r.id));
  const list = [...ledger.account.values()].flatMap((a) => {
    const own = scopedRows(buildLedger({ ...ledger.facts, accounts: [a] }), period, snapshot, today, { kind }).rows.filter((r) => wanted.has(r.id));
    const byMonth = period.months.map((_, i) => sum(own.map((r) => r.byMonth[i])));
    return byMonth.some((v) => v !== 0) ? [{ name: a.name, type: accountClassLabel(a.accountClass) as string | null, totalMinor: sum(byMonth), byMonth }] : [];
  }).sort((a, b) => b.totalMinor - a.totalMinor);
  const rest = period.months.map((_, i) => sum(rows.map((r) => r.byMonth[i])) - sum(list.map((l) => l.byMonth[i])));
  return rest.some((v) => v !== 0) ? [...list, { name: "Not tied to one account", type: null, totalMinor: sum(rest), byMonth: rest }] : list;
}

/** Columns beside the months: more than this cannot be read, on screen or as a chart. The rest is one more column. */
const MAX_SPLIT = 6;
function splitByMonth(period: ResolvedPeriod, parts: readonly { name: string; groupName?: string; byMonth: number[] }[]): { columns: string[]; rows: ToolCell[][] } {
  const own = parts.length <= MAX_SPLIT + 1 ? parts : parts.slice(0, MAX_SPLIT), left = parts.slice(own.length);
  const shown = left.length ? [...own, { name: `All ${left.length} others`, byMonth: period.months.map((_, i) => sum(left.map((p) => p.byMonth[i]))) }] : own;
  // Categories in two groups can have one name, and every column needs its own: a chart finds its figures by it.
  const names: string[] = [];
  for (const p of shown) {
    const taken = (name: string) => name === "month" || name === "total" || names.includes(name);
    const twice = taken(p.name) || shown.filter((o) => o.name === p.name).length > 1, base = twice && p.groupName ? `${p.name} (${p.groupName})` : p.name;
    let name = base;
    for (let n = 2; taken(name); n += 1) name = `${base} (${n})`;
    names.push(name);
  }
  return { columns: ["month", ...names, "total"], rows: period.months.map((m, i) => [m, ...shown.map((p) => money(p.byMonth[i])), money(sum(shown.map((p) => p.byMonth[i])))]) };
}

/** What stands out in a split by month, worked out here: a small model finds neither the largest part nor the highest month by itself. */
function standsOut(period: ResolvedPeriod, parts: readonly { name: string; byMonth: number[] }[], kind: Scope["kind"]): string[] {
  const totals = parts.map((p) => ({ name: p.name, total: sum(p.byMonth) })).sort((a, b) => b.total - a.total);
  const all = sum(totals.map((t) => t.total)), months = period.months.map((m, i) => ({ month: m, total: sum(parts.map((p) => p.byMonth[i])) })).sort((a, b) => b.total - a.total);
  if (all <= 0 || totals.length < 2 || months.length < 2) return [];
  const share = (t: { name: string; total: number }) => `${t.name} ${money(t.total)} (${percent(t.total, all)})`;
  const last = period.partial && months[0].month === period.endMonth ? ", although that month is not over yet" : "";
  return [`Largest: ${totals.slice(0, 3).filter((t) => t.total > 0).map(share).join("; ")}.`, `The month with the highest ${kind === "income" ? "income" : "spending"} was ${months[0].month}, with ${money(months[0].total)}${last}.`];
}

/** Reading one payee month by month takes a read for each month. */
const MAX_PAYEE_MONTHS = 24;

/** Spending at (or income from) one payee. A name that fits several, such as the branches of a shop, counts them all and lists them. */
async function atPayee(source: ToolSource, input: AiToolInput<"get_spending"> & { payee: string }, ledger: Ledger, period: ResolvedPeriod, snapshot: InsightsSnapshot, only: ReadonlySet<string> | null): Promise<{ name: string; /** The rows as amounts. */ parts: { name: string; amount: number }[]; totals: Record<string, ToolCell>; columns: string[]; rows: ToolCell[][]; notes: string[] }> {
  const all = (await source.payees()).filter((p) => !p.transferAccountId), wanted = fold(input.payee);
  const partly = all.filter((p) => fold(p.name).includes(wanted)), exact = partly.filter((p) => fold(p.name) === wanted);
  const payees = new Map((exact.length ? exact : partly).map((p) => [p.id, p.name]));
  if (!payees.size) throw new ToolError(`There is no payee with "${input.payee}" in its name. Try a shorter part of it, or search_transactions with text, which also looks in notes.`);
  const { facts } = ledger;
  const counts = (r: { payeeId: string | null; categoryId: string | null; accountId: string }) => r.payeeId !== null && payees.has(r.payeeId) && r.categoryId !== null && ledger.account.has(r.accountId)
    && facts.incomeCategories.has(r.categoryId) === (input.kind === "income") && (!only || only.has(r.categoryId));
  const sign = input.kind === "income" ? 1 : -1;
  const monthly = input.group_by === "month";
  if (monthly && period.months.length > MAX_PAYEE_MONTHS) throw new ToolError(`One payee can be read by month for at most ${MAX_PAYEE_MONTHS} months. Use a shorter period, or another group_by.`);
  const parts = monthly ? period.months.map((m) => ({ month: m, from: m === period.startMonth ? period.startDate : `${m}-01`, to: m === period.endMonth ? period.endDate : lastDayOf(m) })) : [{ month: "", from: period.startDate, to: period.endDate }];
  const groupOf = (payeeId: string, categoryId: string | null, month: string, accountId: string) => (monthly ? month : input.group_by === "account" ? ledger.account.get(accountId)?.name ?? "Unknown account" : input.group_by === "payee" ? payees.get(payeeId)! : categoryId === null ? "Uncategorized" : (input.group_by === "group" ? snapshot.categories.get(categoryId)?.groupName : snapshot.categories.get(categoryId)?.name) ?? "Unknown category");
  const groups = new Map<string, { amount: number; count: number }>(monthly ? period.months.map((m) => [m, { amount: 0, count: 0 }]) : []);
  const byPayeeTotal = new Map<string, number>();
  const add = (payeeId: string, categoryId: string | null, month: string, amount: number, count: number, accountId: string) => {
    const name = groupOf(payeeId, categoryId, month, accountId), g = groups.get(name) ?? { amount: 0, count: 0 };
    groups.set(name, { amount: g.amount + amount, count: g.count + count });
    byPayeeTotal.set(payeeId, (byPayeeTotal.get(payeeId) ?? 0) + amount);
  };
  // As everywhere on Financial Insights, an on-budget entry with no category counts by its sign.
  const onBudget = [...ledger.account.values()].filter((a) => !a.offBudget).map((a) => a.id);
  const withLoose = onBudget.length > 0 && (!only || (!!input.category && isUncategorized(input.category)));
  for (const part of parts) {
    for (const r of await source.payeeRows(part.from, part.to)) if (counts(r)) add(r.payeeId!, r.categoryId, part.month, sign * r.amountMinor, r.count, r.accountId);
    if (!withLoose) continue;
    const loose = await source.query<{ payee: string; account: string; total: number | null; count: number }>({
      table: "transactions", options: { splits: "inline" }, groupBy: ["payee", "account"], select: ["payee", "account", { total: { $sum: "$amount" } }, { count: { $count: "$id" } }],
      filter: { $and: [{ payee: { $oneof: [...payees.keys()] } }, { category: null }, { account: { $oneof: onBudget } }, { amount: input.kind === "income" ? { $gt: 0 } : { $lt: 0 } }, { date: { $gte: part.from } }, { date: { $lte: part.to } }] },
    });
    for (const r of loose) if (r.count) add(r.payee, null, part.month, sign * (r.total ?? 0), r.count, r.account);
  }
  // Entries that Assets records as something other than spending are taken out again, as on Financial Insights.
  for (const r of facts.reclassified) if (r.month >= period.startMonth && r.month <= period.endMonth && counts(r)) add(r.payeeId!, r.categoryId!, monthly ? r.month : "", -sign * r.amountMinor, -1, r.accountId);
  // The same for those with no category, which were counted by their sign.
  if (withLoose) for (const r of facts.reclassified) if (r.categoryId === null && r.payeeId !== null && payees.has(r.payeeId) && onBudget.includes(r.accountId) && r.month >= period.startMonth && r.month <= period.endMonth && sign * r.amountMinor > 0) add(r.payeeId, null, monthly ? r.month : "", -sign * r.amountMinor, -1, r.accountId);
  const list = [...groups].map(([name, g]) => ({ name, ...g })), total = sum(list.map((g) => g.amount));
  if (!monthly) list.sort((a, b) => b.amount - a.amount);

  const notes: string[] = [];
  if (payees.size > 1) {
    const used = [...byPayeeTotal].filter(([, v]) => v !== 0).sort((a, b) => b[1] - a[1]);
    notes.push(`${payees.size} payees have "${input.payee}" in their name and are counted together${used.length ? `: ${used.slice(0, 8).map(([id, v]) => `${payees.get(id)} ${money(v)}`).join("; ")}${used.length > 8 ? "; and others" : ""}` : ""}.`);
  } else if (partly.length > 1 && exact.length) notes.push(`Not counted, with a similar name: ${partly.filter((p) => !payees.has(p.id)).slice(0, 6).map((p) => p.name).join("; ")}.`);
  return {
    name: payees.size === 1 ? [...payees.values()][0] : `"${input.payee}"`, notes, parts: list,
    totals: { total: money(total), transactions: sum(list.map((g) => g.count)) }, columns: [input.group_by, "amount", "transactions"],
    rows: monthly ? list.map((g) => [g.name, money(g.amount), g.count]) : withOthers(list, input.limit, (g) => [g.name, money(g.amount), g.count], (left, name) => [name, money(sum(left.map((g) => g.amount))), sum(left.map((g) => g.count))]),
  };
}

// ─── Tools ───────────────────────────────────────────────────────────────────

export const listAccounts: Runner<"list_accounts"> = async (source, input): Promise<ToolResult> => {
  const snapshot = await source.insights();
  const all = await source.accounts();
  const ledger = buildLedger(snapshot.facts);
  const left = new Set(snapshot.excluded.map((a) => a.id));
  // The same rows as every other figure, so the balances and the net worth always agree.
  const balances = new Map<string, number>();
  for (const row of [...snapshot.facts.movement, ...snapshot.facts.startingBalances]) balances.set(row.accountId, (balances.get(row.accountId) ?? 0) + row.amountMinor);
  const balanceOf = (id: string) => balances.get(id) ?? 0;
  const shown = all.filter((a) => (!a.closed || balanceOf(a.id) !== 0) && (!input.type || ledger.account.get(a.id)?.accountClass === input.type));
  const { assets, debts } = netWorthAt(ledger, monthOf(source.today));
  return {
    title: input.type ? `${accountClassLabel(input.type)} accounts` : "Accounts and balances",
    totals: input.type ? { accounts: shown.length, total_balance: money(sum(shown.map((a) => balanceOf(a.id)))) } : { assets: money(assets), debts: money(debts), net_worth: money(assets - debts) },
    columns: ["account", "type", "balance", "placement"],
    rows: shown.map((a) => {
      const fact = ledger.account.get(a.id);
      return [a.name, left.has(a.id) ? "left out of reports" : fact ? accountClassLabel(fact.accountClass) : null, money(balanceOf(a.id)), `${a.offBudget ? "off budget" : "on budget"}${a.closed ? ", closed" : ""}`];
    }),
    notes: ["Balances are up to today. Debts are negative.", ...snapshot.notes],
  };
};

export const getSpending: Runner<"get_spending"> = async (source, input): Promise<ToolResult> => {
  const { snapshot, ledger: whole, notes, accountLabel } = await readLedger(source, input.account);
  const period = anyPeriod(input.period, source.today, whole.firstMonth, undefined, await weekStart(source, input.period)), ledger = await ledgerFor(source, whole, period);
  const { rows, label, only, notes: scopeNotes } = scopedRows(ledger, period, snapshot, source.today, input);
  const total = sum(rows.map((r) => r.totalMinor));
  const title = `${input.kind === "income" ? "Income" : "Spending"}${label}${accountLabel ? ` from ${accountLabel}` : ""} by ${input.group_by}, ${periodLabel(period)}`;
  const head = { title, period: range(period), totals: { total: money(total) } as Record<string, ToolCell> };
  const allNotes = [...scopeNotes, ...periodNotes(ledger, period), ...notes];
  // Income has no such second total, and part of the budget or one account cannot have one.
  const everything = input.kind === "spending" && !input.category && !input.group && !input.payee && !accountLabel;
  if (input.monthly && (input.payee || input.group_by === "payee")) throw new ToolError("Payees cannot also be split by month. Use group_by month with one payee, or leave out monthly.");
  if (input.count === "money-out" && (input.monthly || input.group_by === "account")) throw new ToolError("Money out cannot be split by account. Use group_by category, group or month without monthly.");
  if (input.count === "money-out" && !everything) throw new ToolError("Money out is known for the whole budget only. Leave out count, or leave out category, group, payee, account and kind.");
  if (input.payee) {
    const { name, notes: payeeNotes, totals, columns, rows: found } = await atPayee(source, { ...input, payee: input.payee }, ledger, period, snapshot, only);
    return { ...head, totals, columns, rows: found, title: title.replace(" by ", ` ${input.kind === "income" ? "from" : "at"} ${name} by `), notes: [...allNotes, ...payeeNotes] };
  }
  const hints: string[] = [];
  const out = everything ? moneyOut(ledger, period, snapshot.categories, whole) : null;
  if (out) { head.totals = moneyOutTotals(total, out); allNotes.push(...out.notes); }
  if (out?.debts.length) hints.push(bothTotals(total, out));
  const loose = everything ? sum(rows.filter((r) => r.id === null && !r.special).map((r) => r.totalMinor)) : 0;
  if (loose > 0 && loose * 10 >= total) {
    allNotes.push(`${money(loose)} (${percent(loose, total)} of what was spent) has no category, so the split by category is not complete.`);
    hints.push("Tell the user how much has no category: it is a large part.");
  }
  const budget = input.kind === "spending" ? budgetView(ledger, period, snapshot, only) : null;
  // The budget has whole months only, so for some days there is no figure of its own to name.
  if (budget?.main && period.days) allNotes.push(`Not counted: ${money(budget.transfersMinor)} moved with a category to other accounts of yours: ${budget.main}. The budget counts it.`);
  else if (budget && budget.main) {
    const others = total + budget.transfersMinor - budget.budgetMinor;
    allNotes.push(`The budget shows ${money(budget.budgetMinor)} spent. It also counts ${money(budget.transfersMinor)} moved with a category to other accounts of yours: ${budget.main}.${others > 0 ? ` It leaves out ${money(others)} that is counted in spent here, such as entries with no category.` : others < 0 ? ` It also counts ${money(-others)} of other entries that are not counted here.` : ""}`);
  }

  // With money out, each loan repaid is a row beside the categories, and shares are of everything.
  const repaid = input.count === "money-out" && out ? out.debts.filter((d) => d.totalMinor !== 0) : [];
  const all = total + sum(repaid.map((d) => d.totalMinor));
  if (repaid.length) head.title = title.replace("Spending", "Money out");
  // "My cards by month" means each card, so accounts of one type are told apart without being asked.
  const each = input.group_by === "account" || (input.group_by === "month" && ledger.account.size > 1 && !!accountLabel);
  if (each || (input.monthly && input.group_by !== "month")) {
    const what = each ? "account" : input.group_by;
    const accounts = each ? byAccount(ledger, period, snapshot, source.today, input.kind, rows) : [];
    const groupTotals = [...byGroup(rows).keys()].map((name) => { const own = rows.filter((r) => r.groupName === name); return { name, totalMinor: sum(own.map((r) => r.totalMinor)), byMonth: period.months.map((_, i) => sum(own.map((r) => r.byMonth[i]))) }; });
    const parts = each ? accounts : input.group_by === "group" ? groupTotals.sort((a, b) => b.totalMinor - a.totalMinor) : rows;
    if (each) hints.push("An account's figure is what was paid from it. A card counts on the day of purchase.", ...(accountLabel ? [] : ["This is every account. If only cards or another type were asked about, call again with account, such as credit-card."]));
    if (input.monthly || input.group_by === "month") hints.push(ALL_MONTHS);
    if (input.monthly || input.group_by === "month") return { ...head, title: title.replace(` by ${input.group_by},`, ` by ${what} and month,`), ...splitByMonth(period, parts), notes: [...standsOut(period, parts, input.kind), ...allNotes], hints: [...hints, `Say which ${what} was the largest and which month the highest, from the first two notes.`] };
    return { ...head, columns: ["account", "amount", "share", "type"], rows: withOthers(accounts, input.limit, (a) => [a.name, money(a.totalMinor), percent(a.totalMinor, total), a.type], (left, name) => { const amount = sum(left.map((a) => a.totalMinor)); return [name, money(amount), percent(amount, total), null]; }), notes: allNotes, hints };
  }
  if (input.group_by === "month") {
    const spent = period.months.map((_, i) => sum(rows.map((r) => r.byMonth[i])));
    if (!out?.debts.length) return { ...head, columns: ["month", "amount"], rows: period.months.map((m, i) => [m, money(spent[i])]), notes: allNotes, hints };
    const debt = period.months.map((_, i) => sum(out.debts.map((d) => d.byMonth[i])));
    return { ...head, title: `Spent and money out by month, ${periodLabel(period)}`, columns: ["month", "spent", out.label, "money out"], rows: period.months.map((m, i) => [m, money(spent[i]), money(debt[i]), money(spent[i] + debt[i])]), notes: allNotes, hints };
  }
  if (input.group_by === "group") {
    const line = (name: string, amount: number) => [name, money(amount), percent(amount, all)];
    const groups = byGroup(rows);
    if (repaid.length) groups.set(readableLabel(out!.label), sum(repaid.map((d) => d.totalMinor)));
    return { ...head, columns: ["group", "amount", "share"], rows: withOthers([...groups].sort((a, b) => b[1] - a[1]), input.limit, ([name, amount]) => line(name, amount), (left, name) => line(name, sum(left.map((g) => g[1])))), notes: allNotes, hints };
  }
  if (input.group_by === "category") {
    // The category comes first: a model that copies one name per row takes the first column.
    const line = (name: string, amount: number, group: string | null) => [name, money(amount), percent(amount, all), group];
    const list = [...rows.map((r) => ({ name: r.name, totalMinor: r.totalMinor, groupName: r.groupName })), ...repaid.map((d) => ({ name: d.name, totalMinor: d.totalMinor, groupName: readableLabel(out!.label) }))];
    if (repaid.length) list.sort((a, b) => b.totalMinor - a.totalMinor);
    return { ...head, columns: ["category", "amount", "share", "group"], rows: withOthers(list, input.limit, (r) => line(r.name, r.totalMinor, r.groupName), (left, name) => line(name, sum(left.map((r) => r.totalMinor)), null)), notes: allNotes, hints };
  }

  if (repaid.length) throw new ToolError("Money out cannot be split by payee. Use group_by category, group or month, or leave out count.");
  const wanted = new Set(rows.flatMap((r) => (r.id && !r.special ? [r.id] : [])));
  const names = new Map((await source.payees()).map((p) => [p.id, p.name]));
  const payeeRows = (await source.payeeRows(period.startDate, period.endDate)).filter((r) => wanted.has(r.categoryId));
  const scoped: Ledger = { ...ledger, facts: { ...ledger.facts, reclassified: ledger.facts.reclassified.filter((r) => r.categoryId !== null && wanted.has(r.categoryId)) } };
  const ranking = payeeSpending(payeeRows, scoped, period, snapshot.categories, names, Number.MAX_SAFE_INTEGER, input.kind);
  const payees = [...ranking.payees, ...(ranking.noPayee ? [ranking.noPayee] : [])];
  const rest = total - sum(payees.map((p) => p.totalMinor));
  if (rest !== 0) {
    head.totals.not_attributed_to_a_payee = money(rest);
    allNotes.push("Entries with no category, loan charges, and payees whose refunds match or exceed what they were paid are not listed by payee; the total includes them.");
  }
  return { ...head, columns: ["payee", "amount", "transactions", "main category"], rows: withOthers(payees, input.limit, (p) => [p.name, money(p.totalMinor), p.count, p.topCategory], (left, name) => [name, money(sum(left.map((p) => p.totalMinor))), sum(left.map((p) => p.count)), null]), notes: ["Each row adds up every transaction with that payee.", ...allNotes], hints: [...hints, "These are totals, not single purchases. If the user asked for purchases or transactions, use search_transactions with direction purchase and sort largest instead, and answer from that."] };
};

export const getIncomeAndSpending: Runner<"get_income_and_spending"> = async (source, input): Promise<ToolResult> => {
  const { snapshot, ledger: whole, notes, accountLabel } = await readLedger(source, input.account);
  const period = anyPeriod(input.period, source.today, whole.firstMonth, undefined, await weekStart(source, input.period)), ledger = await ledgerFor(source, whole, period);
  const months = monthlyFlows(ledger, period, source.today, true);
  const received = sum(months.map((m) => m.received)), spent = sum(months.map((m) => m.spent));
  const complete = months.filter((m) => m.hasData && !m.partial && (!period.days || (`${m.month}-01` >= period.startDate && lastDayOf(m.month) <= period.endDate)));
  const out = accountLabel ? null : moneyOut(ledger, period, snapshot.categories, whole), withDebts = !!out?.debts.length;
  const at = new Map(period.months.map((m, i) => [m, i])), repaidIn = (month: string) => sum(out!.debts.map((d) => d.byMonth[at.get(month)!]));
  const average = (pickValue: (m: (typeof months)[number]) => number) => (complete.length ? money(Math.round(sum(complete.map(pickValue)) / complete.length)) : null);
  return {
    title: `Income and spending${accountLabel ? ` in ${accountLabel}` : ""}, ${periodLabel(period)}`, period: range(period),
    totals: {
      received: money(received), spent: money(spent), kept: money(received - spent), kept_as_share_of_received: received > 0 ? `${(Math.round(((received - spent) * 1000) / received) / 10).toFixed(1)}%` : null,
      average_received_per_month: average((m) => m.received), average_spent_per_month: average((m) => m.spent), average_kept_per_month: average((m) => m.received - m.spent), months_in_average: complete.length,
      ...(withDebts ? { [out!.label.replace(" ", "_")]: money(out!.debtMinor), money_out: money(spent + out!.debtMinor), left_after_money_out: money(received - spent - out!.debtMinor), average_money_out_per_month: average((m) => m.spent + repaidIn(m.month)), average_left_after_money_out_per_month: average((m) => m.received - m.spent - repaidIn(m.month)) } : {}),
      ...(out ? putAwayTotals(out) : {}),
    },
    columns: ["month", "received", "spent", ...(withDebts ? [out!.label, "money out"] : []), "kept"],
    rows: months.filter((m) => m.hasData).map((m) => [m.month, money(m.received), money(m.spent), ...(withDebts ? [money(repaidIn(m.month)), money(m.spent + repaidIn(m.month))] : []), money(m.received - m.spent)]),
    notes: [...periodNotes(ledger, period), ...(period.partial || period.days ? ["Averages count complete months only."] : []), "Kept is received less spent. Transfers between your own accounts are not income or spending.", ...(out?.notes ?? []), ...notes],
    hints: ["What is kept or saved a month is average_kept_per_month, which counts complete months only. Money moved to savings is a part of what was kept, not more of it.", ...(withDebts ? [bothTotals(spent, out!)] : [])],
  };
};

const ALL_MONTHS = "The totals are for all the months together, not for each month.";

function netWorthAt(ledger: Ledger, month: string): { assets: number; debts: number } {
  let assets = 0, debts = 0;
  for (const account of ledger.account.values()) {
    const balance = ledger.balanceAt(account.id, month);
    if (isLiability(account.accountClass)) debts -= balance; else assets += balance;
  }
  return { assets, debts };
}

export const getNetWorth: Runner<"get_net_worth"> = async (source, input): Promise<ToolResult> => {
  const { ledger, notes } = await readLedger(source);
  const period = monthsPeriod(input.period, source.today, ledger.firstMonth);
  const months = period.months.filter((m) => ledger.firstMonth !== null && m >= ledger.firstMonth).map((month) => ({ month, ...netWorthAt(ledger, month) }));
  const before = netWorthAt(ledger, addMonths(period.startMonth, -1)), after = netWorthAt(ledger, period.endMonth);
  const positions = positionsAt(ledger, period.endMonth);
  // What moved it: the change of each kind of account, so a large purchase with a loan is seen on both sides.
  const byType = new Map<string, number>(), byAccount: { name: string; change: number; debt: boolean }[] = [], debtTypes = new Set<string>();
  // In words: a model reads a debt with a minus as one that got smaller.
  const told = (name: string, change: number, debt: boolean) => (debt ? `${name}: ${money(Math.abs(change))} ${change < 0 ? "more" : "less"} owed` : `${name} ${change > 0 ? "+" : ""}${money(change)}`);
  for (const a of ledger.account.values()) {
    const change = ledger.balanceAt(a.id, period.endMonth) - ledger.balanceAt(a.id, addMonths(period.startMonth, -1));
    if (change !== 0) { byAccount.push({ name: a.name, change, debt: isLiability(a.accountClass) }); if (isLiability(a.accountClass)) debtTypes.add(accountClassLabel(a.accountClass)); }
    if (change !== 0) byType.set(accountClassLabel(a.accountClass), (byType.get(accountClassLabel(a.accountClass)) ?? 0) + change);
  }
  const moved = [...byType].sort((a, b) => Math.abs(b[1]) - Math.abs(a[1])).slice(0, 6).map(([type, change]) => told(type, change, debtTypes.has(type)));
  // "What is my net worth" means now, whatever months were looked up.
  const current = monthOf(source.today), today = period.endMonth < current ? netWorthAt(ledger, current) : null;
  const accounts = byAccount.sort((a, b) => Math.abs(b.change) - Math.abs(a.change)).slice(0, 5).map((a) => told(a.name, a.change, a.debt));
  return {
    title: `Net worth, ${periodLabel(period)}`, period: range(period),
    totals: {
      ...(today ? { net_worth_today: money(today.assets - today.debts), assets_today: money(today.assets), debts_today: money(today.debts) } : {}),
      net_worth_before: money(before.assets - before.debts), net_worth_at_end: money(after.assets - after.debts), change: money(after.assets - after.debts - before.assets + before.debts),
      assets_at_end: money(after.assets), debts_at_end: money(after.debts), cash_and_checking_at_end: money(positions.eligibleCash), savings_at_end: money(positions.savings + positions.fixedDeposits), investments_at_end: money(positions.investments),
    },
    columns: ["end of month", "assets", "debts", "net worth"], rows: months.map((m) => [m.month, money(m.assets), money(m.debts), money(m.assets - m.debts)]),
    notes: [...(moved.length ? [`What changed, by type of account: ${moved.join("; ")}. More owed makes net worth smaller.`, `Accounts that changed most: ${accounts.join("; ")}.`] : []), ...periodNotes(ledger, period), ...notes],
    ...(today ? { hints: ["If the user asked what their net worth is, start with net_worth_today, assets_today and debts_today, then say what changed it in the period."] } : {}),
  };
};

export const comparePeriods: Runner<"compare_periods"> = async (source, input): Promise<ToolResult> => {
  const { snapshot, ledger, notes, accountLabel } = await readLedger(source, input.account);
  const startsOn = await weekStart(source, input.period, input.compare_to), asked = anyPeriod(input.period, source.today, ledger.firstMonth, "last-month", startsOn);
  const { later, earlier, leftOut } = comparedPeriods(input.compare_to, asked, source.today, ledger.firstMonth, input.period, startsOn), exact = !!(later.days || earlier.days);
  const nowLedger = await ledgerFor(source, ledger, later), wasLedger = await ledgerFor(source, ledger, earlier);
  const { category, group, payee, kind } = input, scoped = !!(category || group || payee);
  /** The part that was asked about: its rows by name, and month by month. */
  const read = async (period: ResolvedPeriod, rowsOf = ledger) => {
    const { rows, label, only, notes: said } = scopedRows(rowsOf, period, snapshot, source.today, { kind, category, group });
    if (!payee) return { totals: input.group_by === "group" ? byGroup(rows) : byName(rows), byMonth: period.months.map((_, i) => sum(rows.map((r) => r.byMonth[i]))), label, said };
    const at = await atPayee(source, { payee, kind, category, group, group_by: "month", limit: 100 }, rowsOf, period, snapshot, only), byMonth = at.parts.map((p) => p.amount);
    return { totals: new Map([[at.name, sum(byMonth)]]), byMonth, label: ` ${kind === "income" ? "from" : "at"} ${at.name}${label}`, said: [...said, ...at.notes] };
  };
  // Two categories may have the same name in the same group.
  function byName(rows: { id: string | null; groupName: string; name: string; totalMinor: number }[]) {
    const totals = new Map<string, number>();
    for (const r of rows) { const name = r.id === null ? "Uncategorized" : `${r.groupName} > ${r.name}`; totals.set(name, (totals.get(name) ?? 0) + r.totalMinor); }
    return totals;
  }
  const nowRead = await read(later, nowLedger), wasRead = await read(earlier, wasLedger), now = nowRead.totals, was = wasRead.totals;
  const lines = [...new Set([...now.keys(), ...was.keys()])].map((name) => ({ name, now: now.get(name) ?? 0, was: was.get(name) ?? 0 })).sort((a, b) => Math.abs(b.now - b.was) - Math.abs(a.now - a.was));
  const change = (a: number, b: number): ToolCell => { const p = percentChange(a, b); return p === null ? null : `${p.toFixed(1)}%`; };
  const totalNow = sum(lines.map((l) => l.now)), totalWas = sum(lines.map((l) => l.was));
  const warnings: string[] = [];
  if (leftOut) warnings.push(`${monthLabel(leftOut)} is not over, so it is left out of both sides. So far it holds ${money(sum((await read(monthsPeriod(leftOut, source.today, ledger.firstMonth))).byMonth))}.`);
  if (exact ? daysIn(later) !== daysIn(earlier) : later.months.length !== earlier.months.length) warnings.push(`The periods differ in length: ${exact ? `${daysIn(later)} and ${daysIn(earlier)} days` : `${later.months.length} and ${earlier.months.length} months`}.`);
  for (const p of exact ? [] : [later, earlier]) if (p.partial) warnings.push(`${periodLabel(p)} is not over, so it covers fewer days.`);
  if (ledger.firstMonth && ledger.firstMonth > earlier.startMonth) warnings.push(`The first transactions are in ${monthLabel(ledger.firstMonth)}, so ${periodLabel(earlier)} is not complete.`);
  const hints = leftOut ? [`Say that ${monthLabel(leftOut)} is left out of both sides, because it is not over.`] : [];
  if (!scoped) hints.push("This is everything together. If one category, group, shop or person was asked about, these totals are not the answer: call again with category, group or payee.");
  const both: Record<string, ToolCell> = {};
  if (input.kind === "spending" && !accountLabel && !scoped) {
    const outNow = moneyOut(nowLedger, later, snapshot.categories, ledger), outWas = moneyOut(wasLedger, earlier, snapshot.categories, ledger);
    if (outNow.debtMinor || outWas.debtMinor) {
      const x = totalNow + outNow.debtMinor, y = totalWas + outWas.debtMinor;
      Object.assign(both, { [`money out ${periodLabel(later)}`]: money(x), [`money out ${periodLabel(earlier)}`]: money(y), change_of_money_out: money(x - y) });
      hints.push(`After the change in spending, say in one sentence how money out changed: from ${money(y)} to ${money(x)}.`);
      warnings.push(`Money out is what was spent plus what was repaid on debts: ${money(outNow.debtMinor)} and ${money(outWas.debtMinor)}. The rows are what was spent.`);
    }
    const a = budgetView(nowLedger, later, snapshot, null), b = budgetView(wasLedger, earlier, snapshot, null);
    if (exact) { if (a.main || b.main) warnings.push(`Money moved between your own accounts is not spending, even with a category: ${money(a.transfersMinor)} and ${money(b.transfersMinor)} are not counted.`); }
    else if (a.main || b.main) warnings.push(`Money moved between your own accounts is not spending, even with a category. The budget counts it, and so shows ${money(a.budgetMinor)} spent in ${periodLabel(later)} and ${money(b.budgetMinor)} in ${periodLabel(earlier)}.`);
  }
  // Of one thing there is nothing to rank, so its months are put side by side instead.
  const byMonth = !exact && scoped && lines.length < 3 && later.months.length > 1 && later.months.length === earlier.months.length;
  const told = [...new Set([...nowRead.said, ...wasRead.said])], what = `${input.kind === "income" ? "Income" : "Spending"}${nowRead.label}${accountLabel ? ` from ${accountLabel}` : ""}`;
  const head = {
    title: `${what}${byMonth || payee ? "" : ` by ${input.group_by}`}, ${periodLabel(later)} compared with ${periodLabel(earlier)}`,
    totals: { [`total ${periodLabel(later)}`]: money(totalNow), [`total ${periodLabel(earlier)}`]: money(totalWas), change: money(totalNow - totalWas), change_percent: change(totalNow, totalWas), ...both },
  };
  if (byMonth) return {
    ...head, columns: ["month", periodLabel(later), periodLabel(earlier), "change", "change %"],
    rows: later.months.map((m, i) => [m, money(nowRead.byMonth[i]), money(wasRead.byMonth[i]), money(nowRead.byMonth[i] - wasRead.byMonth[i]), change(nowRead.byMonth[i], wasRead.byMonth[i])]),
    notes: [...told, "Each month stands beside the matching month of the earlier period.", ...warnings, ...notes], hints,
  };
  return {
    ...head, columns: [input.group_by, periodLabel(later), periodLabel(earlier), "change", "change %"],
    rows: withOthers(lines, input.limit, (l) => [l.name, money(l.now), money(l.was), money(l.now - l.was), change(l.now, l.was)], (left, name) => { const a = sum(left.map((l) => l.now)), b = sum(left.map((l) => l.was)); return [name, money(a), money(b), money(a - b), change(a, b)]; }), notes: [...told, ...warnings, ...notes], hints,
  };
};

export const getCashBuffer: Runner<"get_cash_buffer"> = async (source): Promise<ToolResult> => {
  const { buffer, settings } = await source.cashBuffer();
  if (buffer.state !== "ready") return { title: "Cash buffer", notes: [`It cannot be worked out now: ${buffer.reason}.`] };
  const b = buffer.value;
  return {
    title: "Cash buffer",
    totals: {
      months_of_cover: b.months.toFixed(1), goal_in_months: settings.goalMonths, cash: money(b.grossCashMinor), owed_on_credit_cards: money(b.cardsOwedMinor), cash_after_cards: money(b.cashMinor),
      a_typical_month_needs: money(b.monthlyNeedMinor), of_which_spending: money(b.spendingMinor), of_which_loan_repayments: money(sum(b.loans.map((l) => l.monthlyMinor))),
      ...(b.monthsWithAccessible === undefined ? {} : { other_money_available_now: moneyOrNull(b.accessibleMinor), months_with_that_money: b.monthsWithAccessible.toFixed(1) }),
    },
    ...(b.loans.length ? { columns: ["loan", "average a month"], rows: b.loans.map((l) => [l.name, money(l.monthlyMinor)]) } : {}),
    notes: [`A typical month is the ${settings.method} of the last ${b.spendingMonths} complete months. Cash means ${settings.cashBasis === "cash" ? "checking and cash accounts" : "checking, cash and savings that can be used now"}. Both are your settings on Financial Insights.`, ...(b.loans.length ? ["Loans are averages of what is scheduled for the next 12 months, or of what was recorded, so they can differ a little from the next payment."] : []), ...(buffer.warning ? [buffer.warning] : [])],
  };
};
