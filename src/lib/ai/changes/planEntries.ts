import { money } from "@/features/financial-insights/format";
import { fold, isUncategorized, shorten } from "@/lib/ai/tools/shared";
import { ToolError } from "@/lib/ai/tools/source";
import { shiftDate } from "@/lib/reconciliation/match/matcher";
import { inOrder, isScheduleRule, runRules, type RuleContext, type RuleEntry } from "@/lib/rules/runRules";
import type { Rule } from "@/types/entities";
import { isDay, item, payeeOrNew, plural, signed, type ChangeReader, type Directory } from "./directory";
import { findRule } from "./planRules";
import { entryOf, rowStateOf, type EntryNow } from "./state";
import type { ChangeInput } from "./tools";
import type { ChangeItem, EntryValues, Step } from "./types";

/** What is done with entries that are there already, other than editing them by hand: rules, transfers and merging; and putting a balance right. */

type Asked = ChangeInput<"transactions">;
const nameOf = (dir: Directory, { row }: EntryNow) => `${dir.payeeName(row.payeeId)}, ${row.date}, ${money(row.amount)}, in ${dir.accountName(row.accountId)}`;

export function rulesContext(dir: Directory): RuleContext {
  const groups = new Map(dir.categories.map((c) => [c.id, c.groupId]));
  return { groupOf: (id) => groups.get(id), accountGroupOf: (id) => dir.accounts.find((a) => a.id === id)?.groupId ?? null, offBudget: new Set(dir.accounts.filter((a) => a.offBudget).map((a) => a.id)) };
}

/** The budget's rules, ready to be run over entries. */
export async function readRules({ state }: ChangeReader, dir: Directory) {
  const rules = (await state.entities("rule")) as Rule[], context = rulesContext(dir);
  const ordered = inOrder(rules);
  return { rules, run: (entry: RuleEntry, only: readonly Rule[] = ordered) => runRules(only, entry, context) };
}
export type Rules = Awaited<ReturnType<typeof readRules>>;

/** What Actual's rules will make of a new entry: Actual runs them on everything that is added. Notes, date and amount are left to Actual, which would change them twice. */
export function withRules(rules: Rules, accountId: string, values: EntryValues, importedPayee: string | null) {
  const { after, stuck } = rules.run({ ...values, accountId, importedPayee, reconciled: false });
  return { payeeId: after.payeeId, categoryId: after.categoryId, notes: after.notes, stuck };
}

/** Why entries were left out, counted. */
function leftOut(reasons: Map<string, number>): string[] { return [...reasons].map(([why, n]) => `${plural(n, "transaction")} left out: ${why}.`); }

export function planRunRules(dir: Directory, rules: Rules, found: EntryNow[], which: string, warnings: string[]): ChangeItem[] {
  const one = fold(which) === "all" ? null : findRule(dir, rules.rules, which), items: ChangeItem[] = [], reasons = new Map<string, number>();
  if (!one && rules.rules.every(isScheduleRule)) throw new ToolError("The budget has no rules to run.");
  const out = (why: string) => void reasons.set(why, (reasons.get(why) ?? 0) + 1);
  let already = 0, replaced = 0;
  for (const entry of found) {
    const { row, parent } = entry, before = entryOf(entry);
    if (row.isParent || parent) { out("splits keep the lines they have"); continue; }
    if (row.transferId) { out("transfers belong to two accounts"); continue; }
    const { after, by, stuck } = rules.run({ ...before, accountId: row.accountId, importedPayee: row.importedPayee ?? null, reconciled: row.reconciled }, one ? [one] : undefined);
    if (stuck) { out(`${stuck}, which only Actual can do`); continue; }
    if (dir.accounts.find((a) => a.id === row.accountId)?.offBudget) after.categoryId = before.categoryId;
    if (row.reconciled && (after.date !== before.date || after.amount !== before.amount || after.cleared !== before.cleared)) { out("reconciled entries keep their date, amount and state"); continue; }
    const payee = dir.payees.find((p) => p.id === after.payeeId);
    if (after.payeeId !== before.payeeId && payee?.transferAccountId) { out("a rule makes it a transfer; use transfer_to for that"); continue; }
    if ((after.payeeId !== before.payeeId && after.payeeId && !payee) || (after.categoryId !== before.categoryId && after.categoryId && !dir.categories.some((c) => c.id === after.categoryId))) { out("a rule names something that is not in the budget any more"); continue; }
    const change: Partial<EntryValues> = {}, was: string[] = [], will: string[] = [];
    const set = <K extends keyof EntryValues>(key: K, value: EntryValues[K], text: (v: EntryValues[K]) => string) => { if (value !== before[key]) { change[key] = value; was.push(text(before[key])); will.push(text(value)); } };
    set("payeeId", after.payeeId, (id) => dir.payeeName(id)); set("categoryId", after.categoryId, (id) => dir.categoryName(id));
    set("notes", after.notes || null, (n) => (n ? `note "${shorten(n, 100)}"` : "no note")); set("cleared", after.cleared, (c) => (c ? "cleared" : "not cleared"));
    set("date", after.date, (d) => d); set("amount", after.amount, money);
    if (!will.length) { if (by.length) already += 1; continue; }
    if (before.categoryId && "categoryId" in change) replaced += 1;
    items.push(item(nameOf(dir, entry), was.join(", "), will.join(", "), { do: "editEntry", id: row.id, accountId: row.accountId, before, after: change }));
  }
  if (!items.length && !reasons.size) throw new ToolError(already ? `Nothing would change: ${plural(already, "transaction")} already ${already === 1 ? "is" : "are"} as the rules make them.` : `${one ? "The rule fits" : "The rules fit"} none of the ${plural(found.length, "transaction")}.`);
  if (items.some((i) => i.steps.some((s) => s.do === "editEntry" && s.after.notes))) warnings.push("A rule that adds to notes adds again each time it is run.");
  if (replaced) warnings.push(`${plural(replaced, "transaction")} had a category already, which a rule replaces. Look at those before you apply it; category "Uncategorized" in where leaves them alone.`);
  if (already) warnings.push(`${plural(already, "transaction")} already ${already === 1 ? "is" : "are"} as the rules make them.`);
  warnings.push(...leftOut(reasons));
  return items;
}

/** The most entries of the other account that are looked through for the other sides. */
const MOST = 2_000;
/** Days between the two sides of one transfer, as banks book them. */
const APART = 5;

/** Makes payments transfers to or from another own account. The other side is made by Actual, or is one that is there already. */
export async function planToTransfer({ source, state }: ChangeReader, dir: Directory, found: EntryNow[], name: string, warnings: string[], /** The other side a person chose, for a single entry. */ chosen?: string): Promise<ChangeItem[]> {
  const other = dir.openAccount(name), payee = dir.transferPayee(other), items: ChangeItem[] = [], reasons = new Map<string, number>(), used = new Set<string>();
  const out = (why: string) => void reasons.set(why, (reasons.get(why) ?? 0) + 1);
  const fits = found.filter(({ row, parent }) => {
    const why = row.accountId === other.id ? `they are in ${other.name} themselves` : row.reconciled ? "they are reconciled" : row.isParent || parent ? "they are split" : row.transferId ? "they are transfers already" : null;
    if (why) out(why);
    return !why;
  });
  const days = fits.map((e) => e.row.date).sort();
  const there = fits.length ? await source.query<{ id: string; date: string; amount: number; reconciled: boolean }>({
    table: "transactions", options: { splits: "all" }, select: ["id", "date", "amount", "reconciled"], limit: MOST,
    filter: { $and: [{ account: other.id }, { is_child: false }, { is_parent: false }, { "payee.transfer_acct": null }, { $or: [...new Set(fits.map((e) => 0 - e.row.amount))].map((amount) => ({ amount })) }, { date: { $gte: shiftDate(days[0], -APART) } }, { date: { $lte: shiftDate(days[days.length - 1], APART) } }] },
  }) : [];
  // With some left out, one that has two possible other sides could look as if it had one.
  if (there.length >= MOST) throw new ToolError(`${other.name} has too many entries of these amounts to look through. Take fewer transactions or a shorter time.`);
  if (there.length) await state.preload(there.map((t) => t.id));
  let joined = 0;
  for (const entry of fits) {
    const { row } = entry, sides = there.filter((t) => !used.has(t.id) && (!chosen || t.id === chosen) && t.amount === 0 - row.amount && t.date >= shiftDate(row.date, -APART) && t.date <= shiftDate(row.date, APART));
    // Which of them is the other side is for a person to say; a guess would join two payments that have nothing to do with each other.
    if (sides.length > 1) { out(`${other.name} has several entries that could be the other side. Merge or delete the wrong ones first`); continue; }
    const side = sides.length ? await state.entry(sides[0].id) : null;
    if ((sides.length || chosen) && (!side || side.row.transferId)) { out(`the other side in ${other.name} has just changed`); continue; }
    const ref = dir.newRef(), before = rowStateOf(row), step: Step = { do: "toTransfer", ref, id: row.id, accountId: row.accountId, to: other.id, payeeId: payee.id, before };
    const crosses = dir.accounts.find((a) => a.id === row.accountId)?.offBudget !== other.offBudget, kept = crosses ? dir.categoryName(row.categoryId) : "no category";
    if (side) { used.add(sides[0].id); joined += 1; }
    const comes = sides.length ? `the entry of ${sides[0].date} there becomes its other side` : `a new entry in ${other.name}`;
    items.push({ note: comes, ...item(nameOf(dir, entry), dir.categoryName(row.categoryId), `transfer ${row.amount < 0 ? "to" : "from"} ${other.name}, ${kept}; ${comes}`,
      step, ...(side ? [{ do: "mergeEntries", accountId: other.id, ids: [side.row.id, ref], before: [rowStateOf(side.row), null] } satisfies Step] : [])) });
  }
  if (joined) warnings.push(`${plural(joined, "entry", "entries")} in ${other.name} ${joined === 1 ? "is" : "are"} joined with the new transfer. Actual cannot take that apart again.`);
  if (items.length > joined) warnings.push(`Actual makes the other side in ${other.name}. If that account gets its entries from a bank, the bank's own may come on top.`);
  warnings.push(...leftOut(reasons));
  if (!items.length) throw new ToolError(`None of these can become a transfer. ${warnings.splice(0).join(" ")}`);
  return items;
}

/** Two entries that are the same payment, as one. Which stays is Actual's own rule: the one from the bank, or else the earlier one. */
export function planMerge(dir: Directory, found: EntryNow[]): ChangeItem {
  if (found.length !== 2) throw new ToolError(`${plural(found.length, "transaction")} match. Merging needs exactly two: narrow it down by date, amount or account.`);
  const [a, b] = found.map((e) => e.row);
  if (found.some((e) => e.parent)) throw new ToolError("A line of a split cannot be merged.");
  if (a.accountId !== b.accountId || a.amount !== b.amount) throw new ToolError("Only two transactions of the same account and the same amount can be merged.");
  if (a.transferId && b.transferId && a.payeeId !== b.payeeId) throw new ToolError("These are transfers to different accounts, so they are not the same payment.");
  const from = (["importedId", "importedPayee"] as const).map((key) => (a[key] && !b[key] ? a : b[key] && !a[key] ? b : null)).find(Boolean), keep = from ?? (a.date < b.date ? a : b), drop = keep === a ? b : a;
  const split = keep.isParent || drop.isParent, category = split ? "split" : dir.categoryName(keep.categoryId ?? drop.categoryId), notes = keep.notes || drop.notes;
  return item(`${dir.payeeName(a.payeeId)}, ${a.date} and ${dir.payeeName(b.payeeId)}, ${b.date}, ${money(a.amount)}, in ${dir.accountName(a.accountId)}`, "two transactions", `one: ${dir.payeeName(keep.payeeId ?? drop.payeeId)}, ${keep.date}, ${category}${notes ? `, note "${shorten(notes, 100)}"` : ""}`,
    { do: "mergeEntries", accountId: a.accountId, ids: [a.id, b.id], before: [rowStateOf(a), rowStateOf(b)] });
}

/** One entry for the difference between what an account holds in Actual and what it really holds. */
export async function planCorrection({ state, today }: ChangeReader, dir: Directory, asked: NonNullable<Asked["correct_balance"]>, warnings: string[]): Promise<ChangeItem> {
  const account = dir.openAccount(asked.account), balance = await state.balance(account.id), wanted = signed(asked.balance), amount = wanted - balance, date = asked.date ?? today;
  if (!isDay(date)) throw new ToolError(`${date} is not on the calendar.`);
  if (!amount) throw new ToolError(`${account.name} already holds ${money(balance)}, so there is nothing to correct.`);
  if (account.offBudget && asked.category) throw new ToolError(`"${account.name}" is off budget, so its transactions have no category.`);
  const categoryId = asked.category && !isUncategorized(asked.category) ? dir.category(asked.category).id : null, payee = asked.payee ? payeeOrNew(dir, asked.payee) : null;
  if (!categoryId && !account.offBudget) warnings.push("The correction has no category. Give one to have it counted as spending or income.");
  warnings.push(`${money(amount)} is booked without knowing what it was. If an entry is missing or there twice, put that right instead.`);
  return item(`Balance of ${account.name}`, money(balance), `${money(wanted)}, with an entry of ${money(amount)} on ${date}${account.offBudget ? "" : `, ${dir.categoryName(categoryId)}`}`,
    ...(payee?.steps ?? []), { do: "addEntry", ref: dir.newRef(), accountId: account.id, balance, values: { date, amount, payeeId: payee?.id ?? null, categoryId, notes: asked.notes || "Balance correction", cleared: true } });
}
