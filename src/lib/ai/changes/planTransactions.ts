import { money } from "@/features/financial-insights/format";
import { transactionFilters } from "@/lib/ai/tools/detailTools";
import { fold, isUncategorized, shorten } from "@/lib/ai/tools/shared";
import { ToolError } from "@/lib/ai/tools/source";
import { item, payeeOrNew, plural, readDirectory, signed, type ChangeReader, type Directory } from "./directory";
import { entryOf, linesToKeep, rowStateOf, type EntryNow } from "./state";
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

const isDay = (day: string) => { const d = new Date(`${day}T00:00:00Z`); return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === day; };

export async function planTransactions(reader: ChangeReader, input: ChangeInput<"transactions">): Promise<ChangePlan> {
  const jobs = [input.set, input.split, input.delete || undefined].filter((j) => j !== undefined).length;
  if (jobs > 1) throw new ToolError("Give only one of set, split and delete at a time.");
  if (!!input.where !== (jobs === 1)) throw new ToolError("where and one of set, split or delete belong together.");
  if (!jobs && !input.add?.length && !input.bank_sync) throw new ToolError("Give where with set, split or delete, or add, or bank_sync.");
  const dir = await readDirectory(reader), items: ChangeItem[] = [], warnings: string[] = [];
  const titles: string[] = [];

  if (input.where) {
    if (!Object.keys(input.where).length) throw new ToolError("Say which transactions: an empty where would be all of them.");
    const found = await matching(reader, input.where);
    titles.push(`${input.delete ? "Delete" : input.split ? "Split" : "Change"} ${plural(found.length, "transaction")}`);
    if (input.split) items.push(await planSplit(dir, found, input.split));
    else if (input.delete) items.push(...planDelete(dir, found, warnings));
    else items.push(...planEdit(dir, found, input.set!, warnings));
  }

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
    items.push(item(
      `${other ? `Transfer ${amount < 0 ? "to" : "from"} ${other.name}` : line.payee ?? "New transaction"}, ${line.date}, in ${account.name}`, null,
      [money(amount), split ? splitText(dir, split) : other && !categoryId ? null : dir.categoryName(categoryId), payee?.steps.length ? "new payee" : null, line.notes ? shorten(line.notes, 80) : null].filter(Boolean).join(", "),
      ...(payee?.steps ?? []), { do: "addEntry", ref: dir.newRef(), accountId: account.id, values, ...(split ? { split } : {}) },
    ));
  }
  if (input.add?.length) {
    titles.push(`Add ${plural(input.add.length, "transaction")}`);
    if (input.add.some((l) => l.date > reader.today)) warnings.push("Some of these are dated in the future. A schedule is the usual way to plan a payment.");
  }

  if (input.bank_sync) {
    const all = fold(input.bank_sync) === "all", account = all ? null : dir.openAccount(input.bank_sync);
    items.push(item(all ? "Bank sync of all linked accounts" : `Bank sync of ${account!.name}`, null, "new transactions from the bank", { do: "bankSync", accountId: account?.id ?? null }));
    titles.push("Bank sync"); warnings.push("What a bank sync brings in cannot be undone from here.");
  }
  return { title: titles.join(", "), items, warnings };
}

async function matching({ source, state }: ChangeReader, where: NonNullable<ChangeInput<"transactions">["where"]>): Promise<EntryNow[]> {
  // A name that is only nearly an account must not decide what is changed: the search refuses it with the names there are.
  const { filters } = await transactionFilters(source, where);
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

function planDelete(dir: Directory, found: EntryNow[], warnings: string[]): ChangeItem[] {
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
    again: !e.row.splitLines.some((l) => l.transferId), ...(e.row.isParent ? { lines: linesToKeep(e.row) } : {}),
  }));
  if (items.some((i) => i.steps.some((s) => s.do === "deleteEntry" && !s.again))) warnings.push("Deleting a split with a transfer in it cannot be undone.");
  if (found.some((e) => e.row.transferId)) warnings.push("A transfer is deleted in both accounts.");
  if (found.some((e) => e.row.importedId)) warnings.push("Some of these came from a bank or a file. Undoing makes them again, without the bank's own number.");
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
