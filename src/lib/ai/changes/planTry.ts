import { money } from "@/features/financial-insights/format";
import { shorten } from "@/lib/ai/tools/shared";
import { fitsRule, runRules, type RuleEntry } from "@/lib/rules/runRules";
import { shiftDate } from "@/lib/reconciliation/match/matcher";
import type { Rule } from "@/types/entities";
import { plural, type ChangeReader, type Directory } from "./directory";
import { rulesContext } from "./planEntries";

/** What a rule would have made of the entries of the last year, so nobody finds out from the next bank sync. Reads only. */

const DAYS = 365, MOST = 20_000, AT_ONCE = 8;
type Row = { id: string; date: string; amount: number; account: string; payee: string | null; category: string | null; notes: string | null; imported_payee: string | null; cleared: boolean; reconciled: boolean; is_parent: boolean; transfer_id: string | null };

export async function tryRules({ source, today }: ChangeReader, dir: Directory, rules: readonly { rule: Rule; words: string; was?: Rule }[]): Promise<string[]> {
  if (!rules.length) return [];
  let rows: Row[];
  try {
    rows = await source.query<Row>({ table: "transactions", options: { splits: "all" }, filter: { $and: [{ is_child: false }, { date: { $gte: shiftDate(today, -DAYS) } }, { date: { $lte: today } }] }, select: ["id", "date", "amount", "account", "payee", "category", "notes", "imported_payee", "cleared", "reconciled", "is_parent", "transfer_id"], orderBy: [{ date: "desc" }], limit: MOST });
  } catch { return ["What it would have done to past transactions could not be worked out."]; }
  const context = rulesContext(dir), entries = rows.filter((r) => !r.transfer_id && !r.is_parent).map((r) => ({ r, e: { accountId: r.account, date: r.date, amount: r.amount, payeeId: r.payee, categoryId: r.category, notes: r.notes, importedPayee: r.imported_payee, cleared: !!r.cleared, reconciled: !!r.reconciled } satisfies RuleEntry }));
  const said = rules.slice(0, AT_ONCE).map(({ rule, words, was }) => {
    const name = rules.length > 1 ? `"${shorten(words, 80)}"` : "It", fits: typeof entries = [];
    for (const x of entries) { const yes = fitsRule(rule, x.e, context); if (yes === null) return `${name} has a condition only Actual can check, so what it would have done is not known.`; if (yes) fits.push(x); }
    const before = was ? ` The rule as it is now fits ${entries.filter((x) => fitsRule(was, x.e, context)).length}.` : "";
    if (!fits.length) return `${name} fits no transaction of the last 12 months, so check what it looks for.${before}`;
    let stuckAt = 0, why = "";
    const differs = fits.flatMap(({ r, e }) => {
      const { after, stuck } = runRules([rule], e, context);
      if (stuck) { stuckAt += 1; why = stuck.replace("a rule ", ""); return []; }
      const parts = [after.categoryId !== e.categoryId && !context.offBudget.has(e.accountId) ? `${dir.categoryName(e.categoryId)} to ${dir.categoryName(after.categoryId)}` : null, after.payeeId !== e.payeeId ? `payee ${dir.payeeName(e.payeeId)} to ${after.payeeId?.startsWith("new:") ? "the new one" : dir.payeeName(after.payeeId)}` : null].filter(Boolean);
      return parts.length ? [`${r.date} ${dir.payeeName(e.payeeId)} ${money(e.amount)}: ${parts.join(", ")}`] : [];
    });
    const open = stuckAt ? ` What it would have done to ${stuckAt === fits.length ? "them" : `${stuckAt} of them`} is not known, because it ${why}.` : "";
    if (stuckAt === fits.length) return `${name} fits ${plural(fits.length, "transaction")} of the last 12 months.${open}${before}`;
    return `${name} fits ${plural(fits.length, "transaction")} of the last 12 months${differs.length ? `. ${differs.length} would have got another category or payee than now, such as ${differs.slice(0, 3).join("; ")}` : `, and gives none of ${stuckAt ? "the others" : "them"} another category or payee than now`}.${open}${before}`;
  });
  return [...said, ...(rules.length > AT_ONCE ? [`Only the first ${AT_ONCE} were tried on past transactions.`] : []), ...(rows.length === MOST ? [`Tried on the latest ${MOST.toLocaleString("en-US")} transactions.`] : [])];
}
