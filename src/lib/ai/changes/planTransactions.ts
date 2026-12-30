import { money } from "@/features/financial-insights/format";
import { transactionFilters } from "@/lib/ai/tools/detailTools";
import { fold, isUncategorized, shorten } from "@/lib/ai/tools/shared";
import { DAYS_APART, tooManyUnsure } from "@/lib/ai/statement";
import { ToolError } from "@/lib/ai/tools/source";
import { shiftDate } from "@/lib/reconciliation/match/matcher";
import { safeFilter } from "@/lib/ai/tools/querySafety";
import { comparedStatement, readingNotes } from "@/lib/ai/tools/statementTools";
import { isDay, item, payeeOrNew, plural, readDirectory, signed, type ChangeReader, type Directory } from "./directory";
import { bankMarker, entryOf, linesToKeep, rowStateOf, type EntryNow } from "./state";
import { planCorrection, planMerge, planRunRules, planToTransfer, readRules, withRules, type Rules } from "./planEntries";
import { planSettle } from "./planSettle";
import type { ChangeInput } from "./tools";
import { MAX_ITEMS, type ChangeItem, type ChangePlan, type EntryValues, type SplitLine, type Step } from "./types";

type Lines = NonNullable<ChangeInput<"transactions">["split"]>;

/** The lines of a split. One line may leave its amount out, and gets the rest. */
function splitLines(dir: Directory, lines: Lines, total: number): SplitLine[] {
  const open = lines.filter((l) => l.amount === undefined);
  if (open.length > 1) throw new ToolError("Only one line of a split can be without an amount.");
  const given = lines.reduce((s, l) => s + (l.amount === undefined ? 0 : signed(l.amount)), 0);
  if (!open.length && given !== total) throw new ToolError(`The lines add up to ${money(given)}, but the transaction is ${money(total)}. Money out is negative in the lines too.`);
  return lines.map((l) => ({ amount: l.amount === undefined ? total - given : signed(l.amount), categoryId: l.category ? dir.category(l.category).id : null, notes: l.notes || null }));
}
const splitText = (dir: Directory, lines: SplitLine[]) => lines.map((l) => `${money(l.amount)} ${dir.categoryName(l.categoryId)}${l.notes ? ` (${shorten(l.notes, 60)})` : ""}`).join("; ");



export async function planTransactions(reader: ChangeReader, input: ChangeInput<"transactions">): Promise<ChangePlan> {
  const jobs = [input.set, input.split, input.delete || undefined, input.run_rules, input.transfer_to, input.merge || undefined].filter((j) => j !== undefined).length;
  if (jobs > 1) throw new ToolError("Give only one of set, split, delete, run_rules, transfer_to and merge at a time.");
  if (!!input.where !== (jobs === 1)) throw new ToolError("where and one of set, split, delete, run_rules, transfer_to or merge belong together.");
  if (!jobs && !input.add?.length && !input.add_missing && !input.bank_sync && !input.correct_balance) throw new ToolError("Give where with what to do with them, or add, or add_missing, or correct_balance, or bank_sync.");
  const dir = await readDirectory(reader), items: ChangeItem[] = [], warnings: string[] = [];
  const titles: string[] = [];

  if (input.where) {
    if (!Object.keys(input.where).length) throw new ToolError("Say which transactions: an empty where would be all of them.");
    const found = await matching(reader, input.where);
    titles.push(input.run_rules ? `Run rules over ${plural(found.length, "transaction")}` : input.transfer_to ? `Make ${plural(found.length, "transaction")} a transfer` : `${input.delete ? "Delete" : input.split ? "Split" : input.merge ? "Merge" : "Change"} ${plural(found.length, "transaction")}`);
    if (input.run_rules) items.push(...planRunRules(dir, await readRules(reader, dir), found, input.run_rules, warnings));
    else if (input.transfer_to) items.push(...(await planToTransfer(reader, dir, found, input.transfer_to, warnings)));
    else if (input.merge) { items.push(planMerge(dir, found)); warnings.push("Actual cannot take merged transactions apart again."); }
    else if (input.split) items.push(await planSplit(dir, found, input.split));
    else if (input.delete) items.push(...planDelete(dir, found, warnings));
    else items.push(...planEdit(dir, found, input.set!, warnings));
  }

  const rules = input.add?.length || input.add_missing ? await readRules(reader, dir) : null;
  let ruled = 0, stuck = 0;
  for (const line of input.add ?? []) {
    if (!isDay(line.date)) throw new ToolError(`${line.date} is not on the calendar.`);
    const account = dir.openAccount(line.account), amount = signed(line.amount), other = line.transfer_to ? dir.openAccount(line.transfer_to) : null;
    if (other && (line.payee || line.split)) throw new ToolError("A transfer has no payee and no split of its own.");
    if (other?.id === account.id) throw new ToolError("A transfer needs two different accounts.");
    if (other && line.category && account.offBudget === other.offBudget) throw new ToolError("A transfer between two on-budget or two off-budget accounts has no category.");
    if (line.split && line.category) throw new ToolError("A split has its categories in its lines.");
    if (account.offBudget && (line.category || line.split?.some((l) => l.category)) && !other) throw new ToolError(`"${account.name}" is off budget, so its transactions have no category.`);
    const categoryId = line.category && !isUncategorized(line.category) ? dir.category(line.category).id : null, split = line.split && splitLines(dir, line.split, amount);
    const payee = other ? { id: dir.transferPayee(other).id, steps: [] } : line.payee ? payeeOrNew(dir, line.payee) : null;
    const values: EntryValues = { date: line.date, amount, payeeId: payee?.id ?? null, categoryId, notes: line.notes || null, cleared: line.cleared ?? false };
    // Actual runs the rules on what is added, so what they do to it is shown before.
    if (!other && !split) {
      const made = withRules(rules!, account.id, values, null);
      if (made.stuck) stuck += 1;
      else if (made.categoryId !== values.categoryId && !account.offBudget && (!made.categoryId || dir.categories.some((c) => c.id === made.categoryId))) { values.categoryId = made.categoryId; ruled += 1; }
    }
    items.push(item(
      `${other ? `Transfer ${amount < 0 ? "to" : "from"} ${other.name}` : line.payee ?? "New transaction"}, ${line.date}, in ${account.name}`, null,
      [money(amount), split ? splitText(dir, split) : other && !categoryId ? null : dir.categoryName(values.categoryId), payee?.steps.length ? "new payee" : null, line.notes ? shorten(line.notes, 80) : null].filter(Boolean).join(", "),
      ...(payee?.steps ?? []), { do: "addEntry", ref: dir.newRef(), accountId: account.id, values, ...(split ? { split } : {}), ...(account.offBudget || (other && !other.offBudget) ? { noCategory: true as const } : {}) },
    ));
  }
  if (input.add?.length) {
    titles.push(`Add ${plural(input.add.length, "transaction")}`);
    if (ruled) warnings.push(`A rule of the budget sets the category of ${plural(ruled, "of these", "of these")}.`);
    if (stuck) warnings.push(`A rule that only Actual can work out also changes ${plural(stuck, "of these", "of these")} when added.`);
    if (input.add.some((l) => l.date > reader.today)) warnings.push("Some of these are dated in the future. A schedule is the usual way to plan a payment.");
  }

  if (input.add_missing) {
    const made = await planMissing(reader, dir, rules!, input.add_missing, warnings, items);
    items.push(...made.items); titles.push(input.add_missing.settle ? `Settle ${made.from}` : `Add ${plural(made.items.length, "transaction")} from ${made.from}`);
  }

  if (input.correct_balance) { items.push(await planCorrection(reader, dir, input.correct_balance, warnings)); titles.push("Correct a balance"); }

  if (input.bank_sync) {
    const all = fold(input.bank_sync) === "all", account = all ? null : dir.openAccount(input.bank_sync);
    items.push(item(all ? "Bank sync of all linked accounts" : `Bank sync of ${account!.name}`, null, "new transactions from the bank", { do: "bankSync", accountId: account?.id ?? null }));
    titles.push("Bank sync"); warnings.push("What a bank sync brings in cannot be undone from here.");
  }
  return { title: titles.join(", "), items, warnings, ...(input.add_missing ? { statement: true as const } : {}) };
}

/** Several entries left out go in one warning, which stays short enough to keep. */
const IN_ONE = 8;

/** What the statement has and the account does not. Dates and amounts come from the file, never from the model. */
async function planMissing(reader: ChangeReader, dir: Directory, rules: Rules, asked: NonNullable<ChangeInput<"transactions">["add_missing"]>, warnings: string[], /** The lines this change has already. */ prior: readonly ChangeItem[]): Promise<{ items: ChangeItem[]; /** What they were read from, for the title. */ from: string }> {
  const { source } = reader, account = dir.openAccount(asked.account), { file, typed, found } = await comparedStatement(source, { ...asked, account: account.name }), used = new Set<number>();
  if (found.signsUnclear) throw new ToolError("It is not clear which amounts of this file are money out, because nothing in the account bears it out. Make sure it is the right account, or use Bank Reconciliation for this file.");
  const tooMany = tooManyUnsure(found);
  if (tooMany) throw new ToolError(tooMany);
  const said = (text: string) => { const i = (asked.as ?? []).findIndex((a) => fold(text).includes(fold(a.text))); if (i >= 0) used.add(i); return i < 0 ? null : asked.as![i]; };
  const wanted = found.missing.map((e) => ({ e, words: e.text || e.notes || "", as: said([e.text, e.notes].filter(Boolean).join(" ")) })), rows = wanted.filter((w) => !w.as?.skip);
  const unused = (asked.as ?? []).filter((_a, i) => !used.has(i));
  if (unused.length) throw new ToolError(`No missing entry has the text ${unused.slice(0, 5).map((a) => `"${a.text}"`).join(", ")}. Use a part of the bank's text as check_statement shows it.`);
  if (!rows.length && !asked.settle) throw new ToolError(found.missing.length ? "All missing entries are to be skipped, so there is nothing to add." : "Nothing is missing: every entry of the file is in the account, or needs a look in Bank Reconciliation.");
  if (rows.length > MAX_ITEMS) throw new ToolError(`${rows.length} entries are missing, and one change takes up to ${MAX_ITEMS}. Use Bank Reconciliation for this file.`);
  const before = await knownTexts(source, [...new Set(rows.map((r) => r.e.text).filter(Boolean))]), items: ChangeItem[] = [];
  let bare = 0, stuck = 0, ruled = 0;
  for (const { e, words, as } of rows) {
    const known = before.get(fold(e.text)), knownPayee = known && dir.payees.find((p) => p.id === known.payeeId && !p.transferAccountId);
    // The budget's rules come first: one that names the payee of this text keeps a new payee from being made. Actual runs them again when it is added.
    const base = { date: e.date, amount: e.minor, notes: e.notes || null, cleared: asked.cleared ?? true }, inBudget = (id: string | null) => (id && dir.categories.some((c) => c.id === id) ? id : null);
    const first = withRules(rules, account.id, { ...base, payeeId: null, categoryId: null }, e.text || null), rulePayee = first.payeeId && dir.payees.find((p) => p.id === first.payeeId && !p.transferAccountId);
    const taken = as?.payee ? null : rulePayee || knownPayee || null, name = as?.payee ?? taken?.name ?? words, payee = taken ? { id: taken.id, steps: [] } : name ? payeeOrNew(dir, name) : null;
    const wanted = account.offBudget ? null : as?.category ? (isUncategorized(as.category) ? null : dir.category(as.category).id) : inBudget(known?.categoryId ?? null);
    const last = withRules(rules, account.id, { ...base, payeeId: payee?.id ?? null, categoryId: wanted }, e.text || null), categoryId = account.offBudget ? null : last.stuck ? wanted : inBudget(last.categoryId);
    if (last.stuck) stuck += 1;
    if (as?.category && categoryId !== wanted) ruled += 1;
    if (!categoryId && !account.offBudget) bare += 1;
    const from = shiftDate(e.date, -DAYS_APART), to = shiftDate(e.date, DAYS_APART);
    items.push(item(`${name || "No payee"}, ${e.date}, in ${account.name}`, null, [money(e.minor), account.offBudget ? null : dir.categoryName(categoryId), payee?.steps.length ? "new payee" : null, name !== words ? `bank: ${shorten(words, 60)}` : null].filter(Boolean).join(", "), ...(payee?.steps ?? []), {
      do: "addEntry", ref: dir.newRef(), accountId: account.id, ...(account.offBudget ? { noCategory: true as const } : {}), bank: { text: e.text, from, to, seen: found.there.filter((t) => t.amount === e.minor && t.date >= from && t.date <= to).map((t) => t.id), ...(e.id ? { id: e.id } : {}) },
      values: { ...base, payeeId: payee?.id ?? null, categoryId },
    }));
  }
  if (ruled) warnings.push(`A rule of the budget gives ${plural(ruled, "of these", "of these")} another category than asked for.`);
  if (bare) warnings.push(`${plural(bare, "entry has", "entries have")} no category.`);
  if (stuck) warnings.push(`A rule that only Actual can work out also changes ${plural(stuck, "of these", "of these")} when added.`);
  const settled = asked.settle ? await planSettle(reader, dir, account, found, asked.settle, rows.reduce((s, r) => s + r.e.minor, 0), asked.cleared ?? true, warnings, prior) : null, open = found.unsure.filter((u) => !settled?.corrected.has(u));
  if (settled) { items.unshift(...settled.before); items.push(...settled.after); if (!items.length && !prior.length) throw new ToolError(`Nothing is left to add or to clear. ${warnings.join(" ")}`.trim()); }
  if (open.length) warnings.push(`${plural(open.length, "entry", "entries")} of the file may be in the account already, with another date or amount, and ${open.length === 1 ? "is" : "are"} left out. Bank Reconciliation lets you decide.`);
  const named = open.map(({ entry: u }) => `row ${u.n}: ${u.date} ${money(u.minor)} ${shorten(u.text || u.notes, 60) ?? ""}`.trim());
  for (let i = 0; i < named.length; i += IN_ONE) warnings.push(`${i ? "Also left out" : "Left out"}: ${named.slice(i, i + IN_ONE).join("; ")}.`);
  if (typed) warnings.push("These rows were passed on as text, not read from a file by Bench. Compare the dates and amounts with your statement.");
  warnings.push(...readingNotes(file, found));
  return { items, from: typed ? "the statement" : `${shorten(file.name, 80)} (${plural(file.entries.length, "entry", "entries")}, ${found.from} to ${found.to})` };
}

/** The payee and category an entry with the same text from the bank had last time. */
async function knownTexts(source: ChangeReader["source"], texts: string[]): Promise<Map<string, { payeeId: string | null; categoryId: string | null }>> {
  const known = new Map<string, { payeeId: string | null; categoryId: string | null }>();
  if (!texts.length) return known;
  const rows = await source.query<{ imported_payee: string; payee: string | null; category: string | null }>({ table: "transactions", options: { splits: "all" }, filter: { $and: [safeFilter({ imported_payee: { $oneof: texts } }), { is_child: false }, { is_parent: false }, { "payee.transfer_acct": null }] }, select: ["imported_payee", "payee", "category"], orderBy: [{ date: "desc" }], limit: 2_000 });
  for (const r of rows) if (r.payee && !known.has(fold(r.imported_payee))) known.set(fold(r.imported_payee), { payeeId: r.payee, categoryId: r.category });
  return known;
}

async function matching({ source, state }: ChangeReader, where: NonNullable<ChangeInput<"transactions">["where"]>): Promise<EntryNow[]> {
  // A name that is only nearly an account must not decide what is changed: the search refuses it with the names there are.
  const { filters } = await transactionFilters(source, where, { forChange: true });
  if (!filters.length) throw new ToolError("Say which transactions: this would be all of them.");
  const rows = await source.query<{ id: string }>({ table: "transactions", options: { splits: "inline" }, filter: { $and: filters }, select: ["id"], orderBy: [{ date: "desc" }], limit: MAX_ITEMS + 1 });
  if (!rows.length) throw new ToolError("No transaction matches. Search with the same words to see what there is; transfers are left out unless transfers says include.");
  if (rows.length > MAX_ITEMS) throw new ToolError(`More than ${MAX_ITEMS} transactions match. Do it in parts, such as one period after another.`);
  await state.preload(rows.map((r) => r.id));
  const found = await Promise.all(rows.map((r) => state.entry(r.id)));
  return found.flatMap((e) => (e ? [e] : []));
}

const nameOf = (dir: Directory, { row }: EntryNow) => `${dir.payeeName(row.payeeId)}, ${row.date}, ${money(row.amount)}, in ${dir.accountName(row.accountId)}`;

function planSplit(dir: Directory, found: EntryNow[], lines: Lines): ChangeItem {
  if (found.length !== 1) throw new ToolError(`${plural(found.length, "transaction")} match. A split needs exactly one: narrow it down by date or amount.`);
  const [entry] = found, { row } = entry;
  if (row.reconciled) throw new ToolError("This transaction is reconciled, so it cannot be split.");
  if (row.isParent || row.isChild) throw new ToolError("This transaction is split already.");
  if (row.transferId) throw new ToolError("A transfer cannot be split here.");
  const split = splitLines(dir, lines, row.amount);
  return item(nameOf(dir, entry), dir.categoryName(row.categoryId), splitText(dir, split), { do: "split", id: row.id, accountId: row.accountId, before: rowStateOf(row), lines: split });
}

export function planDelete(dir: Directory, found: EntryNow[], warnings: string[]): ChangeItem[] {
  if (found.some((e) => e.parent)) throw new ToolError("Some of these are lines of a split. Delete the whole transaction, by its date and full amount.");
  if (found.some((e) => e.row.reconciled)) throw new ToolError("Some of these are reconciled. Those cannot be deleted here.");
  const pairs = new Set<string>();
  const items = found.filter((e) => {
    // Both sides of one transfer: deleting either removes both.
    if (e.row.transferId && pairs.has(e.row.id)) return false;
    if (e.row.transferId) pairs.add(e.row.transferId);
    return true;
  }).map((e) => item(nameOf(dir, e), dir.categoryName(e.row.categoryId), "deleted", {
    do: "deleteEntry", id: e.row.id, accountId: e.row.accountId, before: entryOf(e),
    // A line that is a transfer has another side, which would not come back with it.
    again: !e.row.splitLines.some((l) => l.transferId), ...(e.row.isParent ? { lines: linesToKeep(e.row) } : {}), ...(e.row.importedId && (!e.row.importedId.startsWith("actual-bench:") || e.row.importedId.startsWith(bankMarker(""))) ? { imported: true as const } : {}),
  }));
  if (items.some((i) => i.steps.some((s) => s.do === "deleteEntry" && !s.again))) warnings.push("Deleting a split with a transfer in it cannot be undone.");
  if (found.some((e) => e.row.transferId)) warnings.push("A transfer is deleted in both accounts.");
  if (items.some((i) => i.steps.some((s) => s.do === "deleteEntry" && s.imported))) warnings.push("Some of these came from a bank or a file. Undoing makes them again, without the bank's own number.");
  return items;
}

function planEdit(dir: Directory, found: EntryNow[], set: NonNullable<ChangeInput<"transactions">["set"]>, warnings: string[]): ChangeItem[] {
  if (!Object.keys(set).length) throw new ToolError("set is empty: say what should be different.");
  if (set.notes !== undefined && set.add_note !== undefined) throw new ToolError("Give notes or add_note, not both.");
  if ((set.date || set.amount !== undefined) && found.length !== 1) throw new ToolError(`${plural(found.length, "transaction")} match. A date or an amount is changed one at a time: narrow it down.`);
  if (set.date && !isDay(set.date)) throw new ToolError(`${set.date} is not on the calendar.`);
  const categoryId = set.category === undefined ? undefined : isUncategorized(set.category) || fold(set.category) === "none" ? null : dir.category(set.category).id;
  const payee = set.payee === undefined ? undefined : dir.exactPayee(set.payee);
  let made: ReturnType<typeof payeeOrNew> | null = null;
  const offBudget = new Set(dir.accounts.filter((a) => a.offBudget).map((a) => a.id));
  const items: ChangeItem[] = [];
  let skipped = 0, already = 0;
  for (const entry of found) {
    const { row, parent } = entry, before = entryOf(entry);
    // Actual keeps a transfer's payee, amount and date the same on both sides, and a split's in its parent.
    const fixed = (row.transferId && set.payee !== undefined) || (row.isParent && (categoryId !== undefined || set.amount !== undefined)) || (parent && (set.date || set.amount !== undefined || set.cleared !== undefined)) || (categoryId && offBudget.has(row.accountId)) || (row.reconciled && (set.date || set.amount !== undefined || set.cleared !== undefined));
    if (fixed) { skipped += 1; continue; }
    const after: Partial<EntryValues> = {}, steps: Step[] = [], was: string[] = [], will: string[] = [];
    const say = (from: string, to: string) => { was.push(from); will.push(to); };
    if (categoryId !== undefined && categoryId !== before.categoryId) { after.categoryId = categoryId; say(dir.categoryName(before.categoryId), dir.categoryName(categoryId)); }
    if (set.payee !== undefined && (payee?.id ?? "") !== before.payeeId) {
      // The first entry that gets a new payee makes it, and is the last to be taken back.
      if (!payee && !made) { made = payeeOrNew(dir, set.payee); steps.push(...made.steps); }
      after.payeeId = payee?.id ?? made!.id; say(dir.payeeName(before.payeeId), payee ? payee.name : `${set.payee} (new payee)`);
    }
    const notes = set.notes !== undefined ? set.notes || null : set.add_note && !(before.notes ?? "").includes(set.add_note) ? [before.notes, set.add_note].filter(Boolean).join(" ") : before.notes;
    if (notes !== before.notes) { after.notes = notes; say(before.notes ? `note "${shorten(before.notes, 80)}"` : "no note", notes ? `note "${shorten(notes, 120)}"` : "no note"); }
    if (set.cleared !== undefined && set.cleared !== before.cleared) { after.cleared = set.cleared; say(before.cleared ? "cleared" : "not cleared", set.cleared ? "cleared" : "not cleared"); }
    if (set.date && set.date !== before.date) { after.date = set.date; say(before.date, set.date); }
    if (set.amount !== undefined && signed(set.amount) !== before.amount) { after.amount = signed(set.amount); say(money(before.amount), money(after.amount)); }
    if (!will.length) { already += 1; continue; }
    items.push(item(nameOf(dir, entry), was.join(", "), will.join(", "), ...steps, { do: "editEntry", id: row.id, accountId: row.accountId, before, after }));
  }
  if (already) warnings.push(`${plural(already, "transaction")} already ${already === 1 ? "is" : "are"} like this.`);
  if (skipped) warnings.push(`${plural(skipped, "transaction")} ${skipped === 1 ? "is" : "are"} left out: transfers, splits, reconciled entries or off-budget accounts where this cannot be changed.`);
  if (found.some((e) => e.row.reconciled) && items.length) warnings.push("Some of these are reconciled.");
  return items;
}
