import { money } from "@/features/financial-insights/format";
import type { Comparison } from "@/lib/ai/statement";
import { fold, isUncategorized, listNames } from "@/lib/ai/tools/shared";
import { ToolError } from "@/lib/ai/tools/source";
import type { Account } from "@/types/entities";
import { isDay, item, plural, signed, type ChangeReader, type Directory } from "./directory";
import { entryOf } from "./state";
import type { ChangeInput } from "./tools";
import type { ChangeItem } from "./types";

type Settle = NonNullable<NonNullable<ChangeInput<"transactions">["add_missing"]>["settle"]>;

/**
 * What a statement needs besides the entries that are missing: what the bank has is cleared, amounts can be put right, and what is then
 * still apart from the bank's closing balance is said, or booked when that was asked for.
 */
export async function planSettle({ state }: ChangeReader, dir: Directory, account: Account, found: Comparison, asked: Settle, /** What the missing entries add up to. */ added: number, addedCleared: boolean, warnings: string[], /** The lines this change has before these. */ prior: readonly ChangeItem[]): Promise<{ before: ChangeItem[]; after: ChangeItem[]; corrected: Set<Comparison["unsure"][number]> }> {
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
  const end = asked.closing_date ?? found.to, steps = prior.flatMap((i) => i.steps);
  if (!isDay(end) || end < found.to) throw new ToolError(`closing_date has to be a day from ${found.to} on, the last one in the file.`);
  if (steps.some((s) => ((s.do === "deleteEntry" || s.do === "mergeEntries") && s.accountId === account.id) || (s.do === "editEntry" && s.accountId === account.id && (s.after.amount !== undefined || s.after.date || s.after.cleared !== undefined)))) throw new ToolError(`This also changes other entries of ${account.name}, so its balance cannot be worked out. Prepare that as a change of its own first, then settle.`);
  for (const s of steps) if (s.do === "addEntry" && s.accountId === account.id && s.values.cleared && s.values.date <= end) more += s.values.amount;
  // Entries cleared after the statement ends are the next one's. Matched entries can be booked some days later, and still belong to this one.
  const late = [...new Set([...found.matched.map((m) => m.id), ...fixes.filter((u) => corrected.has(u)).map((u) => u.maybe[0].id)])];
  const closing = signed(asked.closing_balance), then = (await state.clearedUpTo(account.id, end, late)) + more, apart = closing - then;
  // The file only tells its last entry, not the day the bank closed the statement.
  const unsaid = asked.closing_date ? "" : " That is the last day in the file: if the statement closes later, give its closing date too.";
  if (!apart) { warnings.push(`The account then agrees with the statement: ${money(closing)} on ${end}.${unsaid}`); return { before, after, corrected }; }
  const extra = found.notInFile.filter((t) => t.cleared);
  warnings.push(`The cleared balance on ${end} will be ${money(then)} and the statement says ${money(closing)}: ${money(Math.abs(apart))} apart.${extra.length ? ` Cleared in Actual but not in the file: ${listNames(extra.map((t) => `${t.date} ${money(t.amount)} ${t.payeeName ?? "no payee"}`), 5)}.` : ""}${undecided.length ? ` ${plural(undecided.length, "entry is", "entries are")} not decided yet.` : ""}${unsaid}`);
  if (asked.book_rest) {
    const none = isUncategorized(asked.book_rest) || fold(asked.book_rest) === "none", categoryId = none || account.offBudget ? null : dir.category(asked.book_rest).id;
    after.push(item(`Difference to the statement, ${end}, in ${account.name}`, null, `${money(apart)}${account.offBudget ? "" : `, ${dir.categoryName(categoryId)}`}`, { do: "addEntry", ref: dir.newRef(), accountId: account.id, values: { date: end, amount: apart, payeeId: null, categoryId, notes: "Difference to the bank statement", cleared: true }, cleared: { to: end, late, total: then } }));
    warnings.push("The rest is booked without knowing what it was.");
  }
  return { before, after, corrected };
}
