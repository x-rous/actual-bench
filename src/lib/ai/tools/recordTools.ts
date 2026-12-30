import { money } from "@/features/financial-insights/format";
import { recurSummary } from "@/features/schedules/lib/recurSummary";
import { accountClassLabel, isLiability } from "@/lib/account-class";
import { toAccountNoteId, toBudgetNoteId } from "@/lib/api/noteIds";
import { monthLabel, monthOf } from "@/lib/financial-insights/period";
import { shiftDate } from "@/lib/reconciliation/match/matcher";
import { cardName, cardText, COLUMNS, readDashboards, readReports } from "../dashboard";
import type { ToolCell, ToolResult } from "./definitions";
import { tagPattern } from "./narrow";
import { matching, notFound, pick, pickCategory } from "./names";
import { daysPeriod, oneMonth } from "./periods";
import { budgetKind, cut, dayOfStamp, isLinked, listNames, pickAccounts, shorten, sum, weekStart, type Runner } from "./shared";
import { ToolError, type ToolSource } from "./source";

/** What Actual keeps about one thing, and what an account holds on a day. Read from the entries themselves, not from a report. */

type Sum = { total: number | null; count: number };
const ENTRIES = { table: "transactions", options: { splits: "inline" } };
/** How many transactions there are, a split counted once. */
const counted = async (source: ToolSource, filter: Record<string, unknown>) => (await source.query<{ count: number }>({ table: "transactions", options: { splits: "all" }, filter: { $and: [filter, { is_child: false }, { tombstone: false }] }, select: [{ count: { $count: "$id" } }] }))[0]?.count ?? 0;
const SUM = [{ total: { $sum: "$amount" } }, { count: { $count: "$id" } }];

// ─── Balances ────────────────────────────────────────────────────────────────

const minorOf = (text: string) => { const minor = Math.round(Number(text.replace("-", "")) * 100); return text.startsWith("-") ? 0 - minor : minor; };
type Entry = { id: string; date: string; amount: number; cleared: boolean; "payee.name": string | null; notes: string | null };
const LOOK_BACK_DAYS = 90, LOOK_AHEAD_DAYS = 14, MAX_READ = 5_000;

/** What may explain why the bank shows another balance, the most telling first. */
async function explained(source: ToolSource, accountId: string, on: string, difference: number, uncleared: number): Promise<{ rows: ToolCell[][]; notes: string[] }> {
  const entries = await source.query<Entry>({ ...ENTRIES, options: { splits: "grouped" }, filter: { $and: [{ account: accountId }, { date: { $gte: shiftDate(on, -LOOK_BACK_DAYS) } }, { date: { $lte: shiftDate(on, LOOK_AHEAD_DAYS) } }] }, select: ["id", "date", "amount", "cleared", "payee.name", "notes"], orderBy: [{ date: "desc" }], limit: MAX_READ });
  const until = entries.filter((e) => e.date <= on), after = entries.filter((e) => e.date > on);
  const rows: ToolCell[][] = [], used = new Set<string>();
  const add = (why: string, list: readonly Entry[]) => { for (const e of list) if (!used.has(e.id) && rows.length < 30) { used.add(e.id); rows.push([why, e.date, e["payee.name"], money(e.amount), e.cleared ? "cleared" : "not cleared", shorten(e.notes, 80)]); } };
  // The bank has more than Actual by `difference`: an entry of the opposite sign too many, or one of this sign missing.
  const twice = until.filter((e, i) => e.amount === -difference && until.some((o, j) => j !== i && o.amount === e.amount && Math.abs(Date.parse(o.date) - Date.parse(e.date)) <= 3 * 86_400_000 && o["payee.name"] === e["payee.name"]));
  add("possibly entered twice", twice);
  add("exactly the difference; the bank may not have it yet", until.filter((e) => e.amount === -difference));
  add("dated later, exactly the difference; the bank may have it already", after.filter((e) => e.amount === difference));
  if (difference % 2 === 0) add("half the difference; money in and out may be swapped", until.filter((e) => e.amount === -difference / 2));
  add("not cleared yet", until.filter((e) => !e.cleared));
  return { rows, notes: [
    ...(uncleared !== 0 && uncleared === -difference ? ["The entries that are not cleared add up to exactly the difference: the bank has not booked them yet."] : []),
    `Looked at ${LOOK_BACK_DAYS} days before. An entry that is missing in Actual cannot be seen from here: comparing the bank statement finds it, here or in Bank Reconciliation.`,
  ] };
}

export const getAccountBalance: Runner<"get_account_balance"> = async (source, input): Promise<ToolResult> => {
  const types = new Map((await source.insights()).facts.accounts.map((a) => [a.id, a.accountClass])), all = await source.accounts();
  const { accounts, label } = pickAccounts(all, input.account, (a) => types.get(a.id));
  if (input.period && (input.on || input.bank_says)) throw new ToolError("Give period for the balance over time, or on for one day.");
  const mine = accounts.length === 1 ? { account: accounts[0].id } : { account: { $oneof: accounts.map((a) => a.id) } };
  const read = (more: Record<string, unknown>[]) => source.query<Sum>({ ...ENTRIES, filter: { $and: [mine, ...more] }, select: SUM });

  if (input.by && !input.period) throw new ToolError("by goes with period.");
  if (input.period) {
    const firstDay = await weekStart(source, input.period, input.by);
    const days = daysPeriod(input.period, source.today, firstDay), end = days?.to ?? source.today;
    // A few weeks are told by day, longer times by month.
    const by = input.by ?? (days && Date.parse(days.to) - Date.parse(days.from) <= 45 * 86_400_000 ? "day" : "month"), unit = by === "month" ? { $month: "$date" } : { $day: "$date" };
    const within = [mine, { date: { $lte: end } }, ...(days ? [{ date: { $gte: days.from } }] : [])];
    const flow = (sign: Record<string, number>) => source.query<{ at: string; total: number }>({ ...ENTRIES, filter: { $and: [...within, { amount: sign }] }, select: [{ at: unit }, { total: { $sum: "$amount" } }], groupBy: [unit], orderBy: [unit] });
    const spot = (day: string) => (by === "week" ? shiftDate(day, -((new Date(`${day}T00:00:00Z`).getUTCDay() - firstDay + 7) % 7)) : day);
    const added = (rows: { at: string; total: number }[]) => { const sums = new Map<string, number>(); for (const r of rows) sums.set(spot(r.at), (sums.get(spot(r.at)) ?? 0) + r.total); return sums; };
    const before = days ? (await read([{ date: { $lt: days.from } }]))[0]?.total ?? 0 : 0, came = added(await flow({ $gt: 0 })), went = added(await flow({ $lt: 0 }));
    // Money that only moved between own accounts is told apart, or a card payment would look like a cost.
    const moved = async (sign: Record<string, number>) => (await source.query<Sum>({ ...ENTRIES, filter: { $and: [...within, { amount: sign }, { "payee.transfer_acct": { $ne: null } }] }, select: SUM }))[0]?.total ?? 0, movedIn = await moved({ $gt: 0 }), movedOut = await moved({ $lt: 0 });
    let balance = before;
    const at = [...new Set([...came.keys(), ...went.keys()])].sort(), lines = at.map((x) => { balance += (came.get(x) ?? 0) + (went.get(x) ?? 0); return { at: x, came: came.get(x) ?? 0, went: went.get(x) ?? 0, balance }; });
    const low = lines.reduce<(typeof lines)[number] | null>((a, b) => (!a || b.balance < a.balance ? b : a), null), high = lines.reduce<(typeof lines)[number] | null>((a, b) => (!a || b.balance > a.balance ? b : a), null);
    return {
      title: `Balance of ${label} by ${by}`, period: { from: days?.from ?? lines[0]?.at ?? end, to: end },
      totals: { balance_before: money(before), money_in: money(sum(lines.map((l) => l.came))), money_out: money(-sum(lines.map((l) => l.went))), of_that_from_own_accounts: money(movedIn), of_that_to_own_accounts: money(-movedOut), change: money(balance - before), balance_at_end: money(balance) },
      columns: [by === "week" ? "week from" : by, "balance at end", "money in", "money out"], rows: lines.map((l) => [l.at, money(l.balance), money(l.came), money(-l.went)]),
      notes: [...(low && high && lines.length > 1 ? [`Lowest at the end of a ${by}: ${money(low.balance)} (${low.at}). Highest: ${money(high.balance)} (${high.at}).`] : []), `Only ${by}s with entries are listed; in between the balance stays the same. Transfers are included.`, ...(accounts.length > 1 ? [`Counted: ${listNames(accounts.map((a) => a.name), 12)}.`] : [])],
    };
  }

  const on = input.on ?? source.today, until = { date: { $lte: on } };
  type Part = { account: string; cleared: boolean; total: number; count: number };
  const parts = await source.query<Part>({ ...ENTRIES, filter: { $and: [mine, until] }, select: ["account", "cleared", ...SUM], groupBy: ["account", "cleared"] });
  const of = (id: string | null, cleared: boolean | null) => parts.filter((p) => (id === null || p.account === id) && (cleared === null || !!p.cleared === cleared));
  const total = (list: readonly Part[]) => sum(list.map((p) => p.total)), balance = total(parts), cleared = total(of(null, true)), open = total(of(null, false));
  const [later] = await read([{ date: { $gt: on } }]);
  const result: ToolResult = {
    title: `Balance of ${label} on ${on}`,
    totals: { balance: money(balance), cleared: money(cleared), not_cleared: money(open), entries_not_cleared: of(null, false).length ? await counted(source, { $and: [mine, until, { cleared: false }] }) : 0, ...(later?.count ? { entries_after_this_day: await counted(source, { $and: [mine, { date: { $gt: on } }] }), total_after_this_day: money(later.total ?? 0) } : {}) },
    notes: ["Cleared means marked as seen by the bank. Debts are negative.", ...(accounts.length === 1 && accounts[0].closed ? ["This account is closed."] : [])],
    ...(accounts.length > 1 ? { columns: ["account", "balance", "cleared", "not cleared"], rows: accounts.map((a) => [a.name, money(total(of(a.id, null))), money(total(of(a.id, true))), money(total(of(a.id, false)))]) } : {}),
  };
  if (input.bank_says === undefined) return result;
  if (accounts.length !== 1) throw new ToolError(`Ask about one account: ${accounts.map((a) => a.name).join("; ")}.`);
  // A card's statement writes what is owed without a minus sign, and Actual with one.
  const given = minorOf(input.bank_says), type = types.get(accounts[0].id), owed = !!type && isLiability(type) && given > 0 && balance < 0, bank = owed ? -given : given, difference = bank - balance;
  const found = difference === 0 ? null : await explained(source, accounts[0].id, on, difference, open);
  return {
    ...result, title: `${label} beside the bank on ${on}`,
    totals: { bank: money(bank), ...result.totals, difference: money(difference), ...(bank === cleared && difference !== 0 ? { bank_less_cleared: money(0) } : {}) },
    ...(found?.rows.length ? { columns: ["why", "date", "payee", "amount", "state", "notes"], rows: found.rows } : {}),
    notes: [
      difference === 0 ? "The bank and Actual agree." : bank === cleared ? "The bank agrees with the cleared entries, so the difference is what is not cleared yet." : `The bank has ${money(Math.abs(difference))} ${difference > 0 ? "more" : "less"} than Actual.`,
      ...(owed ? ["What is owed was read as a negative balance."] : []), ...(found?.notes ?? []), ...(result.notes ?? []),
    ],
  };
};

// ─── Everything about one thing ──────────────────────────────────────────────

/** Entries of one thing. A split is one transaction of its account, as Actual lists it, and its parts are what a category or payee holds. */
const usage = async (source: ToolSource, filter: Record<string, unknown>, whole = false) => {
  const [all] = await source.query<Sum>({ ...ENTRIES, filter, select: SUM });
  if (all?.count && whole) all.count = await counted(source, filter);
  if (!all?.count) return { totals: { transactions: 0 } as Record<string, ToolCell>, count: 0 };
  const edge = async (way: "asc" | "desc") => (await source.query<{ date: string }>({ ...ENTRIES, filter, select: ["date"], orderBy: [{ date: way }], limit: 1 }))[0]?.date ?? null;
  return { totals: { transactions: all.count, total: money(all.total ?? 0), first_date: await edge("asc"), last_date: await edge("desc") } as Record<string, ToolCell>, count: all.count };
};
const noteOf = (text: string | undefined) => (text?.trim() ? [`Note: ${shorten(text.trim(), 1_500)}`] : ["It has no note."]);

/** Rules and schedules that use it. */
async function users(source: ToolSource, id: string, field: "payeeId" | "accountId" | null): Promise<ToolCell[][]> {
  const rules = (await source.rules()).filter((r) => JSON.stringify(r).includes(`"${id}"`)), schedules = field ? (await source.schedules()).filter((s) => s[field] === id) : [];
  return [["rules that use it", rules.length], ...(field ? [["schedules", schedules.length ? listNames(schedules.map((s) => `${s.name ?? "without a name"}${s.completed ? " (completed)" : ` (${recurSummary(s.date) || "once"}, next ${s.nextDate ?? "unknown"})`}`), 8) : "none"] as ToolCell[]] : [])];
}

export const getDetails: Runner<"get_details"> = async (source, { kind, name }): Promise<ToolResult> => {
  const about = (title: string, totals: Record<string, ToolCell>, rows: ToolCell[][], notes: string[]): ToolResult => ({ title, totals, columns: ["about", "value"], rows, notes });
  if (kind === "dashboard") {
    const query = <T>(asked: Record<string, unknown>) => source.query<T>(asked as never), [pages, reports, { categories, groups }, accounts, payees] = await Promise.all([readDashboards(query), readReports(query), source.categories(), source.accounts(), source.payees()]);
    const page = pages.length === 1 && !matching(pages, name, (p) => p.name).found.length ? pages[0] : pick(pages, name, (p) => p.name, "dashboard"), names = new Map([...accounts, ...payees, ...groups, ...categories].map((e) => [e.id, e.name])), called = new Map(reports.map((r) => [r.id, r.name]));
    return {
      title: `Dashboard ${page.name} in Actual`, totals: { cards: page.cards.length }, columns: ["card", "shows", "columns wide", "row"], rows: page.cards.map((c) => [cardName(c, called), cardText(c, names), `${c.width} of ${COLUMNS}`, c.y]),
      notes: [`Dashboards: ${pages.map((p) => p.name).join("; ")}.`, `Custom reports: ${reports.length ? listNames(reports.map((r) => r.name), 30) : "none"}.`, "The figures on the cards are worked out by Actual and are not read here."],
    };
  }
  if (kind === "month") {
    const month = oneMonth(name, source.today);
    if (!(await source.budgetMonths()).includes(month)) throw new ToolError(`There is no budget for ${monthLabel(month)}.`);
    const b = await source.budgetMonth(month), type = await source.budgetType();
    return about(`Budget month ${monthLabel(month)}`, { income: money(b.totalIncome), budgeted: money(Math.abs(b.totalBudgeted)), spent: money(0 - b.totalSpent), ...(type === "envelope" ? { to_budget: money(b.toBudget), held_for_next_month: money(b.forNextMonth), from_last_month: money(b.fromLastMonth), overspent_last_month: money(Math.abs(b.lastMonthOverspent)) } : month <= monthOf(source.today) ? { [month < monthOf(source.today) ? "saved" : "saved_so_far"]: money(b.totalIncome + b.totalSpent) } : {}) }, [["type of budget", type]], [budgetKind(type), ...noteOf((await source.notes()).get(toBudgetNoteId(month)))]);
  }
  if (kind === "tag") {
    const tag = pick(await source.tags(), name.replace(/^#/, ""), (t) => t.name, "tag");
    const used = await usage(source, { notes: { $regexp: tagPattern(tag.name) } });
    return about(`Tag #${tag.name}`, used.totals, [["description", tag.description ?? "none"], ["colour", tag.color ?? "none"]], ["Money out is negative."]);
  }
  if (kind === "account") {
    const account = pick(await source.accounts(), name, (a) => a.name, "account"), { facts } = await source.insights(), fact = facts.accounts.find((a) => a.id === account.id);
    const balance = await getAccountBalance(source, { account: account.name }), used = await usage(source, { account: account.id }, true);
    const [row] = await source.query<{ last_reconciled: string | null; last_sync?: string | null; account_sync_source?: string | null; account_id?: string | null }>({ table: "accounts", filter: { id: account.id }, select: ["last_reconciled", "last_sync", "account_sync_source", "account_id"] });
    const dayOf = (at: string | null | undefined) => dayOfStamp(at) ?? "never";
    return about(account.name, { ...balance.totals, transactions: used.count, last_date: used.totals.last_date ?? null }, [["type", fact ? accountClassLabel(fact.accountClass) : "not set"], ["placement", account.offBudget ? "off budget" : "on budget"], ["account group", fact?.groupName ?? "none"], ["open", account.closed ? "closed" : "open"], ["last reconciled in Actual", dayOf(row?.last_reconciled)], ["bank link", row && isLinked(row) ? `linked, last synced ${dayOf(row.last_sync)}` : "none"], ...(await users(source, account.id, "accountId"))], noteOf((await source.notes()).get(toAccountNoteId(account.id))));
  }
  if (kind === "payee") {
    const payees = (await source.payees()).filter((p) => !p.transferAccountId), payee = pick(payees, name, (p) => p.name, "payee"), used = await usage(source, { payee: payee.id });
    const by = used.count ? await source.query<{ "category.name": string | null; count: number; total: number }>({ ...ENTRIES, filter: { payee: payee.id }, select: ["category.name", ...SUM], groupBy: ["category.name"] }) : [];
    return about(payee.name, used.totals, [["usual categories", by.length ? by.sort((a, b) => b.count - a.count).slice(0, 5).map((c) => `${c["category.name"] ?? "no category"} (${c.count})`).join("; ") : "none"], ...(await users(source, payee.id, "payeeId"))], ["Money out is negative."]);
  }
  // A category or its group; a name given as the wrong one of the two is still found.
  const { categories, groups } = await source.categories(), groupName = new Map(groups.map((g) => [g.id, g.name])), named = categories.map((c) => ({ ...c, groupName: groupName.get(c.groupId) ?? "" }));
  const asGroup = matching(groups, name, (g) => g.name), asCategory = matching(named, name, (c) => c.name);
  if (!asGroup.found.length && !asCategory.found.length && !name.includes(">")) throw notFound(kind, name, [...named.map((c) => c.name), ...groups.map((g) => g.name)]);
  if (!name.includes(">") && (asGroup.level < asCategory.level || (asGroup.level === asCategory.level && kind === "group"))) {
    const group = pick(groups, name, (g) => g.name, "category group"), own = named.filter((c) => c.groupId === group.id);
    return about(`Category group ${group.name}`, { categories: own.length }, [["for", group.isIncome ? "income" : "spending"], ["shown", group.hidden ? "hidden" : "shown"], ["categories", own.length ? cut(own.map((c) => `${c.name}${c.hidden ? " (hidden)" : ""}`), 60).rows.join("; ") : "none"]], noteOf((await source.notes()).get(group.id)));
  }
  const category = pickCategory(named, name), used = await usage(source, { category: category.id }), month = monthOf(source.today), months = await source.budgetMonths();
  const cell = months.includes(month) ? (await source.budgetMonth(month)).categoryGroups.flatMap((g) => g.categories).find((c) => c.id === category.id) : undefined, note = (await source.notes()).get(category.id);
  return about(`Category ${category.name}`, used.totals, [
    ["group", category.groupName], ["for", category.isIncome ? "income" : "spending"], ["shown", category.hidden || groups.find((g) => g.id === category.groupId)?.hidden ? "hidden" : "shown"],
    ...(cell ? [[`budget for ${monthLabel(month)}`, category.isIncome ? `received ${money(cell.received ?? 0)}` : `budgeted ${money(cell.budgeted ?? 0)}, spent ${money(0 - (cell.spent ?? 0))}, balance ${money(cell.balance ?? 0)}`], ...(category.isIncome ? [] : [["rollover of overspending", cell.carryover ? "on" : "off"]])] as ToolCell[][] : []), ...(await users(source, category.id, null)),
  ], [...noteOf(note), ...(/#(template|goal|cleanup)/i.test(note ?? "") ? ["The note holds a budget template, which Actual itself applies."] : [])]);
};
