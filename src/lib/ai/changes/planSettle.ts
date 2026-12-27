import { money } from "@/features/financial-insights/format";
import type { Comparison } from "@/lib/ai/statement";
import { fold, isUncategorized, listNames, sum } from "@/lib/ai/tools/shared";
import { ToolError } from "@/lib/ai/tools/source";
import type { Account } from "@/types/entities";
import { item, plural, signed, type ChangeReader, type Directory } from "./directory";
import { entryOf } from "./state";
import type { ChangeInput } from "./tools";
import type { ChangeItem } from "./types";

type Settle = NonNullable<NonNullable<ChangeInput<"transactions">["add_missing"]>["settle"]>;

/**
 * What a statement needs besides the entries that are missing: what the bank has is cleared, amounts can be put right, and what is then
 * still apart from the bank's closing balance is said, or booked when that was asked for.
 */
export async function planSettle({ source, state }: ChangeReader, dir: Directory, account: Account, found: Comparison, asked: Settle, /** What the missing entries add up to. */ added: number, addedCleared: boolean, warnings: string[]): Promise<{ before: ChangeItem[]; after: ChangeItem[]; corrected: Set<Comparison["unsure"][number]> }> {
  const fixes = asked.correct_amounts ? found.unsure.filter((u) => u.amountDiffers && u.maybe.length === 1) : [], used = new Set<string>(), before: ChangeItem[] = [], after: ChangeItem[] = [], corrected = new Set<Comparison["unsure"][number]>();
  await state.preload([...found.matched.map((m) => m.id), ...fixes.map((u) => u.maybe[0].id)]);
  /** How much more is cleared than now, up to the last day of the statement. */
  let more = addedCleared ? added : 0;
  for (const u of fixes) {
    const now = await state.entry(u.maybe[0].id);
    // The two sides of a transfer and the lines of a split have to keep adding up.
    if (!now || used.has(now.row.id) || now.row.reconciled || now.row.transferId || now.row.isParent || now.parent) continue;
    used.add(now.row.id); corrected.add(u);
    more += u.entry.minor - (now.row.cleared ? now.row.amount : 0);
    before.push(item(`${dir.payeeName(now.row.payeeId)}, ${now.row.date}, in ${account.name}`, money(now.row.amount), `${money(u.entry.minor)}, as the bank has it`, { do: "editEntry", id: now.row.id, accountId: account.id, before: entryOf(now), after: { amount: u.entry.minor, ...(now.row.cleared ? {} : { cleared: true }) } }));
  }
  for (const { id } of found.matched) {
    const now = await state.entry(id);
    if (!now || now.row.cleared || now.row.reconciled || now.parent) continue;
    more += now.row.amount;
    before.push(item(`${dir.payeeName(now.row.payeeId)}, ${now.row.date}, ${money(now.row.amount)}, in ${account.name}`, "not cleared", "cleared", { do: "editEntry", id, accountId: account.id, before: entryOf(now), after: { cleared: true } }));
  }
  const undecided = found.unsure.filter((u) => !corrected.has(u));
  if (asked.correct_amounts && undecided.length) warnings.push("An amount is only corrected where one entry has the same text, about the same day and nearly the same amount, and is no transfer, split or reconciled entry.");
  // What is undecided may well be the whole difference, and would then be booked twice.
  if (asked.book_rest && undecided.length) throw new ToolError(`${plural(undecided.length, "entry of the statement is", "entries of the statement are")} not decided yet, so the rest cannot be booked: ${listNames(undecided.map((u) => `${u.entry.date} ${money(u.entry.minor)} ${u.entry.text}`.trim()), 5)}. Settle without book_rest, and let the user decide on ${undecided.length === 1 ? "it" : "them"} first.`);
  if (corrected.size) warnings.push(`${plural(corrected.size, "amount")} ${corrected.size === 1 ? "is" : "are"} changed to what the bank has. Look at ${corrected.size === 1 ? "it" : "each"}: another purchase at the same shop can look like this.`);
  if (asked.closing_balance === undefined) {
    if (asked.book_rest) throw new ToolError("book_rest needs closing_balance: without it nobody knows what is still apart.");
    warnings.push("Give the closing balance on the statement to see whether the account then agrees with it.");
    return { before, after, corrected };
  }
  // Entries cleared after the statement ends are the next one's. Matched entries can be booked some days later, and still belong to this one.
  const late = new Set([...found.matched.map((m) => m.id), ...fixes.filter((u) => corrected.has(u)).map((u) => u.maybe[0].id)]);
  const rows = await source.query<{ id: string; amount: number; date: string }>({ table: "transactions", options: { splits: "all" }, filter: { $and: [{ account: account.id }, { is_child: false }, { cleared: true }, { date: { $gt: found.to } }] }, select: ["id", "amount", "date"], limit: 5_000 });
  const [all] = await source.query<{ total: number | null }>({ table: "transactions", options: { splits: "all" }, filter: { $and: [{ account: account.id }, { is_child: false }, { cleared: true }] }, select: [{ total: { $sum: "$amount" } }] });
  const closing = signed(asked.closing_balance), then = (all?.total ?? 0) - sum(rows.filter((r) => !late.has(r.id)).map((r) => r.amount)) + more, apart = closing - then;
  if (!apart) { warnings.push(`The account then agrees with the statement: ${money(closing)} on ${found.to}.`); return { before, after, corrected }; }
  const extra = found.notInFile.filter((t) => t.cleared);
  warnings.push(`The cleared balance on ${found.to} will be ${money(then)} and the statement says ${money(closing)}: ${money(Math.abs(apart))} apart.${extra.length ? ` Cleared in Actual but not in the file: ${listNames(extra.map((t) => `${t.date} ${money(t.amount)} ${t.payeeName ?? "no payee"}`), 5)}.` : ""}${undecided.length ? ` ${plural(undecided.length, "entry is", "entries are")} not decided yet.` : ""}`);
  if (asked.book_rest) {
    const none = isUncategorized(asked.book_rest) || fold(asked.book_rest) === "none", categoryId = none || account.offBudget ? null : dir.category(asked.book_rest).id;
    after.push(item(`Difference to the statement, ${found.to}, in ${account.name}`, null, `${money(apart)}${account.offBudget ? "" : `, ${dir.categoryName(categoryId)}`}`, { do: "addEntry", ref: dir.newRef(), accountId: account.id, values: { date: found.to, amount: apart, payeeId: null, categoryId, notes: "Difference to the bank statement", cleared: true } }));
    warnings.push("The rest is booked without knowing what it was.");
  }
  return { before, after, corrected };
}
