import { money } from "@/features/financial-insights/format";
import { accountClassLabel, isLiability } from "@/lib/account-class";
import { incomeBreakdown, monthlyFlows, payeeSpending, SPECIAL_ROW_ID, spendingBreakdown, type SpendingRow } from "@/lib/financial-insights/breakdowns";
import { percentChange } from "@/lib/financial-insights/compare";
import { buildLedger, isLoanCostInSpent, offBudgetIncomeOf, positionsAt, type Ledger } from "@/lib/financial-insights/measures";
import { notStarting } from "@/lib/financial-insights/reads";
import { addMonths, lastDayOf, monthLabel, monthOf, type ResolvedPeriod } from "@/lib/financial-insights/period";
import type { ToolCell, ToolResult } from "./definitions";
import { listed } from "./names";
import { amountBetween, anyTag, chooseCategories, idIn, isNarrowed, narrowEntries, splitNotes, tagsIn, type EntryOptions, type EntryRow, type Kind } from "./narrow";
import { bothTotals, moneyOut, moneyOutTotals, putAwayTotals } from "./moneyOut";
import { anyPeriod, comparedPeriods, daysIn, monthsPeriod, periodLabel } from "./periods";
import { readableLabel } from "./readable";
import { dayOfStamp, isLinked, ledgerFor, moneyOrNull, percent, periodNotes, range, readLedger, sum, weekStart, withOthers, type Runner } from "./shared";
import { bufferIf, investmentsOver } from "./wealthTools";
import { ToolError, type InsightsSnapshot, type ToolSource } from "./source";

/** Balances, income, spending, net worth and the budget. All figures come from the calculators the Bench pages use. */

type Row = SpendingRow & { groupName: string };

/** The rows of a breakdown, of all categories or of the ones that `wants` takes. `settled`: also those that came to nothing, to count their entries. */
function rowsOf(ledger: Ledger, period: ResolvedPeriod, snapshot: InsightsSnapshot, today: string, kind: Kind, wants: Wants | null, settled = false): Row[] {
  const monthly = monthlyFlows(ledger, period, today, true);
  const breakdown = (kind === "income" ? incomeBreakdown : spendingBreakdown)(ledger, period, snapshot.categories, monthly);
  // Income rows carry their own name as the group, for the charts; here the budget's group is wanted.
  return [...breakdown.rows, ...(settled ? breakdown.settled ?? [] : [])].filter((r) => !wants || wants(r.id)).map((r) => ({ ...r, counts: r.id === null ? looseCounts(ledger, period, kind) : r.counts, groupName: (r.id !== null && snapshot.categories.get(r.id)?.groupName) || r.group }));
}

/** How many entries without a category there are by month: the breakdowns know only their amount. */
function looseCounts(ledger: Ledger, period: ResolvedPeriod, kind: Kind): number[] {
  const at = new Map(period.months.map((m, i) => [m, i])), all = period.months.map(() => 0), incoming = [...all], { facts } = ledger;
  const counts = (r: { accountId: string; month: string }) => ledger.account.get(r.accountId)?.offBudget === false && at.has(r.month);
  for (const r of facts.movement) if (r.categoryId === null && !r.transferAccountId && counts(r)) all[at.get(r.month)!] += r.count;
  for (const r of facts.uncategorizedIn) if (counts(r)) incoming[at.get(r.month)!] += r.count ?? 0;
  for (const r of facts.reclassified) if (r.categoryId === null && counts(r)) { all[at.get(r.month)!] -= 1; if (r.amountMinor > 0) incoming[at.get(r.month)!] -= 1; }
  return kind === "income" ? incoming : all.map((n, i) => n - incoming[i]);
}

type Wants = (id: string | null) => boolean;

/** What one entry adds to spending or income, by the rules the breakdowns follow; null when it is not in it. */
function valueOf(ledger: Ledger, kind: Kind, wants: Wants | null, row: EntryRow): number | null {
  const { facts } = ledger, account = ledger.account.get(row.account), income = kind === "income";
  if (!account || row["payee.transfer_acct"] || facts.reclassified.some((r) => r.id === row.id)) return null;
  const counts = (id: string | null, isThisKind: boolean) => (isThisKind && (!wants || wants(id)) ? (income ? row.amount : 0 - row.amount) : null);
  if (row.category !== null) return counts(row.category, facts.incomeCategories.has(row.category) === income);
  if (!account.offBudget) return counts(null, income ? row.amount > 0 : row.amount < 0);
  const charge = facts.loanCosts.find((r) => r.id === row.id && r.charged);
  if (charge) return counts(charge.kind === "fee" ? SPECIAL_ROW_ID.loanFees : SPECIAL_ROW_ID.loanInterest, !income && isLoanCostInSpent(ledger, charge));
  return counts(SPECIAL_ROW_ID.offBudgetIncome, income && offBudgetIncomeOf(account) && row.amount > 0);
}

/**
 * What was spent under each tag. An entry with two tags is under both, and in the total once, so what has no tag is what is left when
 * every tagged entry is taken off the total.
 */
async function byTag(source: ToolSource, { entries, wants }: Part, ledger: Ledger, period: ResolvedPeriod, kind: Kind) {
  const only = entries.marks.flatMap((m) => (m.wanted ? m.tags ?? [] : [])), tags = new Map<string, { name: string; amount: number; count: number }>();
  const rows = await source.query<EntryRow & { notes: string | null }>({
    table: "transactions", options: { splits: "inline" }, select: ["id", "category", "account", "amount", "payee.transfer_acct", "notes"],
    filter: { $and: [{ date: { $gte: period.startDate } }, { date: { $lte: period.endDate } }, notStarting, anyTag.has, ...entries.conditions, ...entries.leavingOut] },
  });
  let tagged = 0, count = 0, several = 0;
  for (const row of rows) {
    const amount = valueOf(ledger, kind, wants, row), own = tagsIn(row.notes).filter((t) => !only.length || only.includes(t));
    if (amount === null || !own.length) continue;
    tagged += amount; count += 1; if (own.length > 1) several += 1;
    for (const tag of own) { const seen = tags.get(tag) ?? { name: `#${tag}`, amount: 0, count: 0 }; tags.set(tag, { ...seen, amount: seen.amount + amount, count: seen.count + 1 }); }
  }
  return { tags: [...tags.values()].sort((a, b) => b.amount - a.amount), tagged, count, several };
}

/**
 * What a question is about, read once for all its periods: which accounts and categories, which single entries, and what is left out.
 * `ledgers` gives a period with it, and the same with what was left out still in, so that an answer can say how much that was.
 */
async function readPart(source: ToolSource, input: EntryOptions, kind: Kind | null) {
  const read = await readLedger(source, input.account, input.without?.account), { snapshot, ledger, whole } = read;
  const entries = await narrowEntries(source, input), amounts = amountBetween(input);
  entries.conditions.push(...amounts.conditions); entries.said.push(...amounts.said);
  const chosen = chooseCategories(snapshot.categories, input.category, kind), left = chooseCategories(snapshot.categories, input.without?.category, kind);
  const within: Wants = (id) => !chosen || chosen.ids.has(id), wants: Wants | null = chosen || left ? (id) => within(id) && !left?.ids.has(id) : null;
  const without = [...(left ? [left.label === "no category" ? "entries with no category" : left.label] : []), ...(read.withoutLabel ? [read.withoutLabel] : []), ...entries.without];
  const label = `${entries.payeeLabel ? ` ${kind === "income" ? "from" : "at"} ${entries.payeeLabel}` : ""}${!chosen ? "" : chosen.label === "no category" ? " with no category" : ` on ${chosen.label}`}${entries.said.length ? ` (${entries.said.join(", ")})` : ""}${without.length ? ` without ${listed(without)}` : ""}${read.accountLabel ? ` from ${read.accountLabel}` : ""}`;
  return {
    snapshot, ledger, entries, wants, within, without, label, accountLabel: read.accountLabel, /** Single entries are told apart. */ narrowed: isNarrowed(entries),
    /** Everything there is, of every account. */ everything: !label,
    notes: [...(chosen?.notes ?? []), ...(left?.notes ?? []).map((n) => n.replace("counted", "left out")), ...entries.notes, ...read.notes],
    ledgers: async (period: ResolvedPeriod) => ({
      ledger: await ledgerFor(source, ledger, period, [...entries.conditions, ...entries.leavingOut]),
      before: without.length ? await ledgerFor(source, whole, period, entries.conditions) : null,
    }),
    /** Receipts where only the whole carries the tag or note that was asked about. */
    splits: (period: ResolvedPeriod, of: Kind | null, marks = entries.marks) => (marks.length ? splitNotes(source, { ...entries, marks }, [{ date: { $gte: period.startDate } }, { date: { $lte: period.endDate } }, idIn("account", [...ledger.account.keys()])], [], (row) => (
      of ? valueOf(ledger, of, wants, row) : valueOf(ledger, "income", wants, row) ?? ((spent) => (spent === null ? null : 0 - spent))(valueOf(ledger, "spending", wants, row))
    )) : Promise.resolve([] as string[])),
  };
}
type Part = Awaited<ReturnType<typeof readPart>>;
const totalOf = (rows: readonly SpendingRow[]) => sum(rows.map((r) => r.totalMinor));

function byGroup<T extends { groupName: string; totalMinor: number }>(rows: readonly T[]): Map<string, number> {
  const totals = new Map<string, number>();
  for (const row of rows) totals.set(row.groupName, (totals.get(row.groupName) ?? 0) + row.totalMinor);
  return totals;
}

/**
 * Money moved between the user's own accounts with a spending category on it, such as a mortgage payment. Financial Insights leaves it
 * out and the budget counts it, so an answer that gives only one of the two looks wrong beside the other page.
 */
function budgetView(ledger: Ledger, period: ResolvedPeriod, snapshot: InsightsSnapshot, wants: Wants | null): { transfersMinor: number; budgetMinor: number; main: string } {
  const months = new Set(period.months), { facts } = ledger;
  const moved = new Map<string, number>();
  let budgetMinor = 0;
  for (const row of facts.movement) {
    if (row.categoryId === null || !months.has(row.month) || facts.incomeCategories.has(row.categoryId) || (wants && !wants(row.categoryId)) || ledger.account.get(row.accountId)?.offBudget !== false) continue;
    budgetMinor -= row.amountMinor;
    if (row.transferAccountId) moved.set(row.categoryId, (moved.get(row.categoryId) ?? 0) - row.amountMinor);
  }
  const list = [...moved].filter(([, v]) => v !== 0).sort((a, b) => Math.abs(b[1]) - Math.abs(a[1]));
  return { transfersMinor: sum(list.map(([, v]) => v)), budgetMinor, main: list.slice(0, 4).map(([id, v]) => `${snapshot.categories.get(id)?.name ?? "Unknown category"} ${money(v)}`).join("; ") };
}

const countOf = (rows: readonly SpendingRow[]) => sum(rows.flatMap((r) => r.counts));

/** The same rows, told apart by the account they were paid from. What belongs to no single account is the last row, so the rows always reach the total. */
function byAccount(ledger: Ledger, period: ResolvedPeriod, snapshot: InsightsSnapshot, today: string, kind: Kind, rows: readonly SpendingRow[]): { name: string; type: string | null; totalMinor: number; byMonth: number[]; count: number }[] {
  const wanted = new Set(rows.map((r) => r.id));
  const list = [...ledger.account.values()].flatMap((a) => {
    const own = rowsOf(buildLedger({ ...ledger.facts, accounts: [a] }), period, snapshot, today, kind, (id) => wanted.has(id), true);
    const byMonth = period.months.map((_, i) => sum(own.map((r) => r.byMonth[i])));
    return byMonth.some((v) => v !== 0) ? [{ name: a.name, type: accountClassLabel(a.accountClass) as string | null, totalMinor: sum(byMonth), byMonth, count: countOf(own) }] : [];
  }).sort((a, b) => b.totalMinor - a.totalMinor);
  const rest = period.months.map((_, i) => sum(rows.map((r) => r.byMonth[i])) - sum(list.map((l) => l.byMonth[i])));
  return rest.some((v) => v !== 0) ? [...list, { name: "Not tied to one account", type: null, totalMinor: sum(rest), byMonth: rest, count: 0 }] : list;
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
function standsOut(period: ResolvedPeriod, parts: readonly { name: string; byMonth: number[] }[], kind: Kind): string[] {
  const totals = parts.map((p) => ({ name: p.name, total: sum(p.byMonth) })).sort((a, b) => b.total - a.total);
  const all = sum(totals.map((t) => t.total)), months = period.months.map((m, i) => ({ month: m, total: sum(parts.map((p) => p.byMonth[i])) })).sort((a, b) => b.total - a.total);
  if (all <= 0 || totals.length < 2 || months.length < 2) return [];
  const share = (t: { name: string; total: number }) => `${t.name} ${money(t.total)} (${percent(t.total, all)})`;
  const last = period.partial && months[0].month === period.endMonth ? ", although that month is not over yet" : "";
  return [`Largest: ${totals.slice(0, 3).filter((t) => t.total > 0).map(share).join("; ")}.`, `The month with the highest ${kind === "income" ? "income" : "spending"} was ${months[0].month}, with ${money(months[0].total)}${last}.`];
}

/** What was paid to each payee, or to each one asked for, or received from it, with or without a category. Adds up to the total of the same part. */
async function byPayee(source: ToolSource, { entries, wants }: Part, ledger: Ledger, period: ResolvedPeriod, kind: Kind): Promise<{ name: string; amount: number; count: number }[]> {
  const { facts } = ledger, where = [...entries.conditions, ...entries.leavingOut], sign = kind === "income" ? 1 : -1;
  const names = entries.payees ?? new Map((await source.payees()).map((p) => [p.id, p.name]));
  const totals = new Map<string | null, { amount: number; count: number }>();
  const add = (payeeId: string | null, amount: number, count: number) => { const t = totals.get(payeeId) ?? { amount: 0, count: 0 }; totals.set(payeeId, { amount: t.amount + sign * amount, count: t.count + count }); };
  const counts = (r: { categoryId: string | null; accountId: string }) => r.categoryId !== null && ledger.account.has(r.accountId) && facts.incomeCategories.has(r.categoryId) === (kind === "income") && (!wants || wants(r.categoryId));
  for (const r of await source.payeeRows(period.startDate, period.endDate, where)) if (counts(r)) add(r.payeeId, r.amountMinor, r.count);
  // As everywhere on Financial Insights, an on-budget entry with no category counts by its sign, and in savings off budget what came in is income.
  const takes = (id: string | null) => !wants || wants(id);
  const loose = new Set([...ledger.account.values()].filter((a) => (a.offBudget ? kind === "income" && offBudgetIncomeOf(a) && takes(SPECIAL_ROW_ID.offBudgetIncome) : takes(null))).map((a) => a.id));
  if (loose.size) {
    const rows = await source.query<{ payee: string | null; total: number | null; count: number }>({
      table: "transactions", options: { splits: "inline" }, groupBy: ["payee"], select: ["payee", { total: { $sum: "$amount" } }, { count: { $count: "$id" } }],
      filter: { $and: [...where, notStarting, { "payee.transfer_acct": null }, { category: null }, idIn("account", [...loose]), { amount: kind === "income" ? { $gt: 0 } : { $lt: 0 } }, { date: { $gte: period.startDate } }, { date: { $lte: period.endDate } }] },
    });
    for (const r of rows) if (r.count) add(r.payee, r.total ?? 0, r.count);
  }
  // What a lender charged to a tracked loan, which has no category either.
  if (kind === "spending") for (const r of facts.loanCosts) {
    if (!r.charged || r.categoryId !== null || r.month < period.startMonth || r.month > period.endMonth || !isLoanCostInSpent(ledger, r)) continue;
    if (takes(r.kind === "fee" ? SPECIAL_ROW_ID.loanFees : SPECIAL_ROW_ID.loanInterest)) add(r.payeeId ?? null, r.amountMinor, 1);
  }
  // Entries that Assets records as something other than spending are taken out again, as on Financial Insights.
  for (const r of facts.reclassified) {
    if (r.month < period.startMonth || r.month > period.endMonth) continue;
    if (counts(r) || (r.categoryId === null && loose.has(r.accountId) && sign * r.amountMinor > 0)) add(r.payeeId, -r.amountMinor, -1);
  }
  return [...totals].map(([id, v]) => ({ name: id === null ? "No payee" : names.get(id) ?? "Unknown payee", ...v })).sort((a, b) => b.amount - a.amount);
}

/** Of several payees, how much each is: that shows a branch or a shop that was not meant. */
const payeeNote = (payees: ReadonlyMap<string, string>, each: readonly { name: string; amount: number }[]): string[] => {
  const used = each.filter((p) => p.amount !== 0);
  return payees.size < 2 ? [] : [`${payees.size} payees are counted together${used.length ? `: ${used.slice(0, 8).map((p) => `${p.name} ${money(p.amount)}`).join("; ")}${used.length > 8 ? "; and others" : ""}` : `: ${listed([...payees.values()], 8)}`}.`];
};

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
  type Kept = { id: string; last_reconciled: string | null; last_sync?: string | null; account_sync_source?: string | null; account_id?: string | null };
  // The balances are the answer; without these two dates they still are.
  const kept = await source.query<Kept>({ table: "accounts", select: ["id", "last_reconciled", "last_sync", "account_sync_source", "account_id"] }).then((rows) => new Map(rows.map((r) => [r.id, r])), () => null);
  const reconciled = shown.some((a) => kept?.get(a.id)?.last_reconciled), linked = shown.some((a) => { const own = kept?.get(a.id); return own && isLinked(own); });
  const dates = (id: string): ToolCell[] => { const own = kept?.get(id); return [...(reconciled ? [dayOfStamp(own?.last_reconciled)] : []), ...(linked ? [own && isLinked(own) ? dayOfStamp(own.last_sync) ?? "never" : null] : [])]; };
  return {
    title: input.type ? `${accountClassLabel(input.type)} accounts` : "Accounts and balances",
    totals: input.type ? { accounts: shown.length, total_balance: money(sum(shown.map((a) => balanceOf(a.id)))) } : { assets: money(assets), debts: money(debts), net_worth: money(assets - debts) },
    columns: ["account", "type", "balance", "placement", ...(reconciled ? ["last reconciled"] : []), ...(linked ? ["last bank sync"] : [])],
    rows: shown.map((a) => {
      const fact = ledger.account.get(a.id);
      return [a.name, left.has(a.id) ? "left out of reports" : fact ? accountClassLabel(fact.accountClass) : null, money(balanceOf(a.id)), `${a.offBudget ? "off budget" : "on budget"}${a.closed ? ", closed" : ""}`, ...dates(a.id)];
    }),
    notes: ["Balances are up to today. Debts are negative.", ...(kept ? [...(reconciled ? [] : ["No account here was ever reconciled in Actual."]), ...(linked ? ["With no date under last bank sync, an account is not linked to a bank."] : [])] : ["When the accounts were last reconciled or synced could not be read."]), ...snapshot.notes],
  };
};

/** What is normal: the average and the middle month of what was asked for. Only of whole months, and only when there are enough to say so. */
function usualMonth(ledger: Ledger, period: ResolvedPeriod, today: string, rows: readonly Row[]): Record<string, ToolCell> {
  const amounts = monthlyFlows(ledger, period, today, true).flatMap((m, i) => (m.hasData && !m.partial && (!period.days || (`${m.month}-01` >= period.startDate && lastDayOf(m.month) <= period.endDate)) ? [sum(rows.map((r) => r.byMonth[i]))] : []));
  if (amounts.length < 2) return {};
  const sorted = [...amounts].sort((a, b) => a - b), half = sorted.length >> 1, middle = sorted.length % 2 ? sorted[half] : Math.round((sorted[half - 1] + sorted[half]) / 2);
  return { average_a_month: money(Math.round(sum(amounts) / amounts.length)), ...(amounts.length > 2 ? { median_a_month: money(middle) } : {}), months_in_average: amounts.length };
}

export const getSpending: Runner<"get_spending"> = async (source, input): Promise<ToolResult> => {
  const { kind } = input, part = await readPart(source, input, kind), { snapshot, wants, accountLabel, narrowed, without } = part;
  const period = anyPeriod(input.period, source.today, part.ledger.firstMonth, undefined, await weekStart(source, input.period)), { ledger, before } = await part.ledgers(period);
  const rows = rowsOf(ledger, period, snapshot, source.today, kind, wants), total = totalOf(rows);
  // Wherever entries are counted, those of a category that came to nothing count too.
  const everyRow = narrowed || input.group_by === "tag" ? rowsOf(ledger, period, snapshot, source.today, kind, wants, true) : rows;
  const title = `${kind === "income" ? "Income" : "Spending"}${part.label} by ${input.group_by}, ${periodLabel(period)}`;
  const head = { title, period: range(period), totals: { total: money(total) } as Record<string, ToolCell> };
  const usual = usualMonth(ledger, period, source.today, rows);
  Object.assign(head.totals, usual);
  const allNotes = [...periodNotes(ledger, period), ...part.notes, ...(usual.months_in_average ? [`Average and median are of the ${usual.months_in_average} complete months, also those with nothing.`] : [])];
  // Income has no such second total, and part of the budget or one account cannot have one.
  const everything = kind === "spending" && part.everything;
  if (input.group_by === "tag" && (input.monthly || input.count === "money-out")) throw new ToolError("Tags cannot be split by month, and money out has none. Leave out monthly and count, or use group_by month with one tag.");
  if (input.monthly && input.group_by === "payee") throw new ToolError("Payees cannot also be split by month. Use group_by month with one payee, or leave out monthly.");
  if (input.count === "money-out" && kind === "income") throw new ToolError("Money out is about spending. Leave out count or kind.");
  if (input.count === "money-out" && (input.monthly || input.group_by === "account")) throw new ToolError("Money out cannot be split by account. Use group_by category, group or month without monthly.");
  if (kind === "spending" && !everything && (input.count === "money-out" || (without.length > 0 && part.label === ` without ${listed(without)}`))) allNotes.unshift("This is what was spent. Money out, which adds what was repaid on loans, is known for the whole budget only.");
  if (before) {
    const left = totalOf(rowsOf(before, period, snapshot, source.today, kind, part.within)) - total;
    head.totals.left_out = money(left);
    allNotes.unshift(`Left out: ${listed(without, 8)}, ${money(left)} together. With it the total would be ${money(total + left)}.`);
  }
  if (narrowed) head.totals.transactions = countOf(everyRow);
  allNotes.push(...await part.splits(period, kind, input.group_by === "tag" && !part.entries.marks.length ? [anyTag] : undefined));
  const payees = part.entries.payees, perPayee = payees && (payees.size > 1 || input.group_by === "payee") ? await byPayee(source, part, ledger, period, kind) : null;
  if (payees && perPayee) {
    if (input.group_by === "payee") return { ...head, columns: ["payee", "amount", "transactions"], rows: withOthers(perPayee, input.limit, (p) => [p.name, money(p.amount), p.count], (left, name) => [name, money(sum(left.map((p) => p.amount))), sum(left.map((p) => p.count))]), notes: allNotes };
    allNotes.unshift(...payeeNote(payees, perPayee));
  }
  if (input.group_by === "tag") {
    const { tags, tagged, count, several } = await byTag(source, part, ledger, period, kind), line = (name: string, amount: number, n: number) => [name, money(amount), percent(amount, total), n], untagged = countOf(everyRow) - count;
    if (several) allNotes.unshift(`${several} ${several === 1 ? "entry has" : "entries have"} more than one tag and ${several === 1 ? "is" : "are"} under each of them, so the rows add up to more than the total, which counts every entry once.`);
    if (!tags.length) allNotes.unshift("No entry here has a tag.");
    return { ...head, columns: ["tag", "amount", "share", "transactions"], rows: [...withOthers(tags, input.limit, (r) => line(r.name, r.amount, r.count), (left, name) => line(name, sum(left.map((r) => r.amount)), sum(left.map((r) => r.count)))), ...(untagged || total !== tagged ? [line("No tag", total - tagged, untagged)] : [])], notes: allNotes };
  }
  const hints: string[] = [];
  const out = everything ? moneyOut(ledger, period, snapshot.categories, part.ledger) : null;
  if (out) { head.totals = { ...moneyOutTotals(total, out), ...usual }; allNotes.push(...out.notes); }
  if (out?.debts.length) hints.push(bothTotals(total, out));
  const loose = everything ? sum(rows.filter((r) => r.id === null && !r.special).map((r) => r.totalMinor)) : 0;
  if (loose > 0 && loose * 10 >= total) {
    allNotes.push(`${money(loose)} (${percent(loose, total)} of what was spent) has no category, so the split by category is not complete.`);
    hints.push("Tell the user how much has no category: it is a large part.");
  }
  const budget = kind === "spending" ? budgetView(ledger, period, snapshot, wants) : null;
  // The budget has whole months and all entries only, so for some days or some entries there is no figure of its own to name.
  if (budget?.main && (period.days || narrowed || without.length)) allNotes.push(`Not counted: ${money(budget.transfersMinor)} moved with a category to other accounts of yours: ${budget.main}. The budget counts it.`);
  else if (budget && budget.main) {
    const others = total + budget.transfersMinor - budget.budgetMinor;
    allNotes.push(`The budget shows ${money(budget.budgetMinor)} spent. It also counts ${money(budget.transfersMinor)} moved with a category to other accounts of yours: ${budget.main}.${others > 0 ? ` It leaves out ${money(others)} that is counted in spent here, such as entries with no category.` : others < 0 ? ` It also counts ${money(-others)} of other entries that are not counted here.` : ""}`);
  }

  // How many entries there were is worth a column when they were picked out one by one.
  const counted = narrowed ? ["transactions"] : [], many = (n: number): ToolCell[] => (narrowed ? [n] : []);
  // With money out, each loan repaid is a row beside the categories, and shares are of everything.
  const repaid = input.count === "money-out" && out ? out.debts.filter((d) => d.totalMinor !== 0) : [];
  const all = total + sum(repaid.map((d) => d.totalMinor));
  if (repaid.length) head.title = title.replace("Spending", "Money out");
  // "My cards by month" means each card, so accounts of one type are told apart without being asked.
  const each = input.group_by === "account" || (input.group_by === "month" && ledger.account.size > 1 && !!accountLabel && !narrowed);
  if (each || (input.monthly && input.group_by !== "month")) {
    const what = each ? "account" : input.group_by;
    const accounts = each ? byAccount(ledger, period, snapshot, source.today, kind, everyRow) : [];
    const groupTotals = [...byGroup(rows).keys()].map((name) => { const own = rows.filter((r) => r.groupName === name); return { name, totalMinor: sum(own.map((r) => r.totalMinor)), byMonth: period.months.map((_, i) => sum(own.map((r) => r.byMonth[i]))) }; });
    const parts = each ? accounts : input.group_by === "group" ? groupTotals.sort((a, b) => b.totalMinor - a.totalMinor) : rows;
    if (each) hints.push("An account's figure is what was paid from it. A card counts on the day of purchase.", ...(accountLabel ? [] : ["This is every account. If only cards or another type were asked about, call again with account, such as credit-card."]));
    if (input.monthly || input.group_by === "month") hints.push(ALL_MONTHS);
    if (input.monthly || input.group_by === "month") return { ...head, title: title.replace(` by ${input.group_by},`, ` by ${what} and month,`), ...splitByMonth(period, parts), notes: [...standsOut(period, parts, input.kind), ...allNotes], hints: [...hints, `Say which ${what} was the largest and which month the highest, from the first two notes.`] };
    return { ...head, columns: ["account", "amount", "share", "type", ...counted], rows: withOthers(accounts, input.limit, (a) => [a.name, money(a.totalMinor), percent(a.totalMinor, total), a.type, ...many(a.count)], (left, name) => { const amount = sum(left.map((a) => a.totalMinor)); return [name, money(amount), percent(amount, total), null, ...many(sum(left.map((a) => a.count)))]; }), notes: allNotes, hints };
  }
  if (input.group_by === "month") {
    const spent = period.months.map((_, i) => sum(rows.map((r) => r.byMonth[i])));
    if (!out?.debts.length) return { ...head, columns: ["month", "amount", ...counted], rows: period.months.map((m, i) => [m, money(spent[i]), ...many(sum(everyRow.map((r) => r.counts[i])))]), notes: allNotes, hints };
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
    const line = (name: string, amount: number, group: string | null, count: number) => [name, money(amount), percent(amount, all), group, ...many(count)];
    const list = [...rows.map((r) => ({ name: r.name, totalMinor: r.totalMinor, groupName: r.groupName, count: countOf([r]) })), ...repaid.map((d) => ({ name: d.name, totalMinor: d.totalMinor, groupName: readableLabel(out!.label), count: 0 }))];
    if (repaid.length) list.sort((a, b) => b.totalMinor - a.totalMinor);
    return { ...head, columns: ["category", "amount", "share", "group", ...counted], rows: withOthers(list, input.limit, (r) => line(r.name, r.totalMinor, r.groupName, r.count), (left, name) => line(name, sum(left.map((r) => r.totalMinor)), null, sum(left.map((r) => r.count)))), notes: allNotes, hints };
  }

  if (repaid.length) throw new ToolError("Money out cannot be split by payee. Use group_by category, group or month, or leave out count.");
  const wanted = new Set(rows.flatMap((r) => (r.id && !r.special ? [r.id] : [])));
  const names = new Map((await source.payees()).map((p) => [p.id, p.name]));
  const payeeRows = (await source.payeeRows(period.startDate, period.endDate, [...part.entries.conditions, ...part.entries.leavingOut])).filter((r) => wanted.has(r.categoryId));
  const scoped: Ledger = { ...ledger, facts: { ...ledger.facts, reclassified: ledger.facts.reclassified.filter((r) => r.categoryId !== null && wanted.has(r.categoryId)) } };
  const ranking = payeeSpending(payeeRows, scoped, period, snapshot.categories, names, Number.MAX_SAFE_INTEGER, input.kind);
  const ranked = [...ranking.payees, ...(ranking.noPayee ? [ranking.noPayee] : [])];
  const rest = total - sum(ranked.map((p) => p.totalMinor));
  if (rest !== 0) {
    head.totals.not_attributed_to_a_payee = money(rest);
    allNotes.push("Entries with no category, loan charges, and payees whose refunds match or exceed what they were paid are not listed by payee; the total includes them.");
  }
  return { ...head, columns: ["payee", "amount", "transactions", "main category"], rows: withOthers(ranked, input.limit, (p) => [p.name, money(p.totalMinor), p.count, p.topCategory], (left, name) => [name, money(sum(left.map((p) => p.totalMinor))), sum(left.map((p) => p.count)), null]), notes: ["Each row adds up every transaction with that payee.", ...allNotes], hints: [...hints, "These are totals, not single purchases. If the user asked for purchases or transactions, use search_transactions with direction purchase and sort largest instead, and answer from that."] };
};

export const getIncomeAndSpending: Runner<"get_income_and_spending"> = async (source, input): Promise<ToolResult> => {
  const part = await readPart(source, input, null), { snapshot, wants } = part;
  const period = anyPeriod(input.period, source.today, part.ledger.firstMonth, undefined, await weekStart(source, input.period)), { ledger, before } = await part.ledgers(period);
  /** Of some categories, their rows are added up; of all, this is what the Summary shows. */
  const flows = (of: Ledger, only: Wants | null) => {
    const months = monthlyFlows(of, period, source.today, true);
    if (!only) return months;
    const [ins, outs] = (["income", "spending"] as const).map((kind) => rowsOf(of, period, snapshot, source.today, kind, only)), at = (rows: Row[], i: number) => sum(rows.map((r) => r.byMonth[i]));
    return months.map((m, i) => ({ ...m, received: at(ins, i), spent: at(outs, i) }));
  };
  const months = flows(ledger, wants);
  const received = sum(months.map((m) => m.received)), spent = sum(months.map((m) => m.spent));
  const complete = months.filter((m) => m.hasData && !m.partial && (!period.days || (`${m.month}-01` >= period.startDate && lastDayOf(m.month) <= period.endDate)));
  const out = part.everything ? moneyOut(ledger, period, snapshot.categories, part.ledger) : null, withDebts = !!out?.debts.length;
  const at = new Map(period.months.map((m, i) => [m, i])), repaidIn = (month: string) => sum(out!.debts.map((d) => d.byMonth[at.get(month)!]));
  const average = (pickValue: (m: (typeof months)[number]) => number) => (complete.length ? money(Math.round(sum(complete.map(pickValue)) / complete.length)) : null);
  const left: string[] = [];
  if (before) {
    const all = flows(before, input.category ? part.within : null), more = (of: "received" | "spent", now: number) => money(sum(all.map((m) => m[of])) - now);
    left.push(`Left out: ${listed(part.without, 8)}, ${more("received", received)} received and ${more("spent", spent)} spent.`);
  }
  if (part.entries.payees && part.entries.payees.size > 1) left.push(`Payees counted: ${listed([...part.entries.payees.values()], 12)}.`);
  return {
    title: `Income and spending${part.label}, ${periodLabel(period)}`, period: range(period),
    totals: {
      received: money(received), spent: money(spent), kept: money(received - spent), kept_as_share_of_received: received > 0 ? `${(Math.round(((received - spent) * 1000) / received) / 10).toFixed(1)}%` : null,
      average_received_per_month: average((m) => m.received), average_spent_per_month: average((m) => m.spent), average_kept_per_month: average((m) => m.received - m.spent), months_in_average: complete.length,
      ...(withDebts ? { [out!.label.replace(" ", "_")]: money(out!.debtMinor), money_out: money(spent + out!.debtMinor), left_after_money_out: money(received - spent - out!.debtMinor), average_money_out_per_month: average((m) => m.spent + repaidIn(m.month)), average_left_after_money_out_per_month: average((m) => m.received - m.spent - repaidIn(m.month)) } : {}),
      ...(out ? putAwayTotals(out) : {}),
    },
    columns: ["month", "received", "spent", ...(withDebts ? [out!.label, "money out"] : []), "kept"],
    rows: months.filter((m) => m.hasData).map((m) => [m.month, money(m.received), money(m.spent), ...(withDebts ? [money(repaidIn(m.month)), money(m.spent + repaidIn(m.month))] : []), money(m.received - m.spent)]),
    notes: [...left, ...await part.splits(period, null), ...periodNotes(ledger, period), ...(period.partial || period.days ? ["Averages count complete months only."] : []), "Kept is received less spent. Transfers between your own accounts are not income or spending.", ...(out?.notes ?? []), ...part.notes],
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
  if (input.investments) return investmentsOver(ledger, period, notes);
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
  const { kind, payee } = input, part = await readPart(source, input, kind), { snapshot, accountLabel, notes, without } = part, { ledger } = part;
  const startsOn = await weekStart(source, input.period, input.compare_to), asked = anyPeriod(input.period, source.today, ledger.firstMonth, "last-month", startsOn);
  const { later, earlier, leftOut } = comparedPeriods(input.compare_to, asked, source.today, ledger.firstMonth, input.period, startsOn), exact = !!(later.days || earlier.days);
  const scoped = !!(input.category || payee || input.tag || without.length);
  /** The part that was asked about: its rows by name, and month by month. */
  const read = async (period: ResolvedPeriod) => {
    const { ledger: own, before } = await part.ledgers(period), rows = rowsOf(own, period, snapshot, source.today, kind, part.wants), total = totalOf(rows);
    const each = input.group_by === "payee" || (payee && part.entries.payees!.size > 1) ? await byPayee(source, part, own, period, kind) : [];
    // What belongs to no payee, such as interest a lender charged, is a row of its own, so the rows always reach the total.
    const untied = total - sum(each.map((p) => p.amount)), all = input.group_by === "payee" ? [...each, ...(untied ? [{ name: "Not tied to a payee", amount: untied }] : [])] : byAccount(own, period, snapshot, source.today, kind, rows).map((a) => ({ name: a.name, amount: a.totalMinor }));
    return {
      own, each: payee && part.entries.payees!.size > 1 ? each : [],
      totals: input.group_by === "payee" || input.group_by === "account" ? addedUp(all) : payee ? new Map([[part.entries.payeeLabel!, total]]) : input.group_by === "group" ? byGroup(rows) : byName(rows), byMonth: period.months.map((_, i) => sum(rows.map((r) => r.byMonth[i]))),
      left: before ? totalOf(rowsOf(before, period, snapshot, source.today, kind, part.within)) - total : 0,
    };
  };
  /** Two payees or accounts can have one name. */
  function addedUp(list: readonly { name: string; amount: number }[]) {
    const totals = new Map<string, number>();
    for (const { name, amount } of list) totals.set(name, (totals.get(name) ?? 0) + amount);
    return totals;
  }
  // Two categories may have the same name in the same group.
  function byName(rows: { id: string | null; groupName: string; name: string; totalMinor: number }[]) {
    const totals = new Map<string, number>();
    for (const r of rows) { const name = r.id === null ? "Uncategorized" : `${r.groupName} > ${r.name}`; totals.set(name, (totals.get(name) ?? 0) + r.totalMinor); }
    return totals;
  }
  const nowRead = await read(later), wasRead = await read(earlier), nowLedger = nowRead.own, wasLedger = wasRead.own, now = nowRead.totals, was = wasRead.totals;
  const lines = [...new Set([...now.keys(), ...was.keys()])].map((name) => ({ name, now: now.get(name) ?? 0, was: was.get(name) ?? 0 })).sort((a, b) => Math.abs(b.now - b.was) - Math.abs(a.now - a.was));
  const change = (a: number, b: number): ToolCell => { const p = percentChange(a, b); return p === null ? null : `${p.toFixed(1)}%`; };
  const totalNow = sum(lines.map((l) => l.now)), totalWas = sum(lines.map((l) => l.was));
  const warnings: string[] = [];
  if (without.length) warnings.push(`Left out: ${listed(without, 8)}, ${money(nowRead.left)} in ${periodLabel(later)} and ${money(wasRead.left)} in ${periodLabel(earlier)}.`);
  if (nowRead.each.length || wasRead.each.length) for (const [p, r] of [[later, nowRead], [earlier, wasRead]] as const) warnings.push(`${periodLabel(p)}: ${payeeNote(part.entries.payees!, r.each)[0]}`);
  for (const p of part.entries.marks.length ? [later, earlier] : []) warnings.push(...(await part.splits(p, kind)).map((n) => `${periodLabel(p)}: ${n}`));
  if (leftOut) warnings.push(`${monthLabel(leftOut)} is not over, so it is left out of both sides. So far it holds ${money(sum((await read(monthsPeriod(leftOut, source.today, ledger.firstMonth))).byMonth))}.`);
  if (exact ? daysIn(later) !== daysIn(earlier) : later.months.length !== earlier.months.length) warnings.push(`The periods differ in length: ${exact ? `${daysIn(later)} and ${daysIn(earlier)} days` : `${later.months.length} and ${earlier.months.length} months`}.`);
  for (const p of exact ? [] : [later, earlier]) if (p.partial) warnings.push(`${periodLabel(p)} is not over, so it covers fewer days.`);
  if (ledger.firstMonth && ledger.firstMonth > earlier.startMonth) warnings.push(`The first transactions are in ${monthLabel(ledger.firstMonth)}, so ${periodLabel(earlier)} is not complete.`);
  const hints = leftOut ? [`Say that ${monthLabel(leftOut)} is left out of both sides, because it is not over.`] : [];
  if (!scoped) hints.push("This is everything together. If one category, group, shop or person was asked about, these totals are not the answer: call again with category, payee or tag.");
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
  const single = !!payee && (input.group_by === "category" || input.group_by === "group");
  const byMonth = !exact && scoped && input.group_by !== "payee" && input.group_by !== "account" && lines.length < 3 && later.months.length > 1 && later.months.length === earlier.months.length;
  const what = `${kind === "income" ? "Income" : "Spending"}${part.label}`;
  const head = {
    title: `${what}${byMonth || single ? "" : ` by ${input.group_by}`}, ${periodLabel(later)} compared with ${periodLabel(earlier)}`,
    totals: { [`total ${periodLabel(later)}`]: money(totalNow), [`total ${periodLabel(earlier)}`]: money(totalWas), change: money(totalNow - totalWas), change_percent: change(totalNow, totalWas), ...both },
    compared: [later, earlier].map((p) => ({ label: periodLabel(p), from: p.startDate, to: p.endDate })),
  };
  if (byMonth) return {
    ...head, columns: ["month", periodLabel(later), periodLabel(earlier), "change", "change %"],
    rows: later.months.map((m, i) => [m, money(nowRead.byMonth[i]), money(wasRead.byMonth[i]), money(nowRead.byMonth[i] - wasRead.byMonth[i]), change(nowRead.byMonth[i], wasRead.byMonth[i])]),
    notes: ["Each month stands beside the matching month of the earlier period.", ...warnings, ...notes], hints,
  };
  return {
    ...head, columns: [input.group_by, periodLabel(later), periodLabel(earlier), "change", "change %"],
    rows: withOthers(lines, input.limit, (l) => [l.name, money(l.now), money(l.was), money(l.now - l.was), change(l.now, l.was)], (left, name) => { const a = sum(left.map((l) => l.now)), b = sum(left.map((l) => l.was)); return [name, money(a), money(b), money(a - b), change(a, b)]; }), notes: [...warnings, ...notes], hints,
  };
};

export const getCashBuffer: Runner<"get_cash_buffer"> = async (source, input): Promise<ToolResult> => {
  const { buffer, settings, categories } = await source.cashBuffer();
  if (buffer.state !== "ready") return { title: "Cash buffer", notes: [`It cannot be worked out now: ${buffer.reason}.`] };
  const b = buffer.value;
  if (input.leave_out?.trim() || Object.keys(input.amounts ?? {}).length) return bufferIf(b, categories ?? [], settings, input);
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
