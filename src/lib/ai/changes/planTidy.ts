import { money } from "@/features/financial-insights/format";
import { listNames, pick } from "@/lib/ai/tools/shared";
import { ToolError } from "@/lib/ai/tools/source";
import { diagnoseRules, scanPayees } from "@/lib/ai/tools/upkeepTools";
import { shiftDate } from "@/lib/reconciliation/match/matcher";
import { isScheduleRule } from "@/lib/rules/runRules";
import type { Rule } from "@/types/entities";
import { item, plural, readDirectory, type ChangeReader, type Directory } from "./directory";
import { readRules } from "./planEntries";
import { entryOf } from "./state";
import type { ChangeInput } from "./tools";
import { MAX_ITEMS, type ChangeItem, type ChangePlan, type Values } from "./types";

/** What check_upkeep finds, as one change: only what is certain enough that a person can say yes to it as a list. The rest is named. */

/** A payee "always" has a category when it had it this often, of at least so many. */
const SURE = 0.8, AT_LEAST = 3, LOOK_BACK = 730;

export async function planTidy(reader: ChangeReader, input: ChangeInput<"tidy">): Promise<ChangePlan> {
  const { categories, payees, unused_payees, rules, leave = [] } = input, items: ChangeItem[] = [], warnings: string[] = [];
  if (!categories && !payees && !unused_payees && !rules) throw new ToolError("Say what to tidy: categories, payees, unused_payees or rules.");
  const dir = await readDirectory(reader), left = new Set(leave.map((n) => pick(dir.payees.filter((p) => !p.transferAccountId), n, (p) => p.name, "payee").id));
  // Categories come first: once a payee is merged, an entry no longer is what it was when this was prepared.
  if (categories) items.push(...(await categorise(reader, dir, left, warnings)));
  const merged = new Set<string>();
  if (payees || unused_payees) {
    const scan = await scanPayees(reader.source), clusters = scan.suggestions.filter((s) => s.confidence.band !== "hidden");
    if (payees) {
      const sure = clusters.filter((s) => s.confidence.band === "high"), names = new Map(dir.payees.map((p) => [p.id, p.name]));
      for (const s of sure) {
        const into = s.target.targetId, gone = s.membersToMerge.filter((m) => m.id !== into && !left.has(m.id) && !merged.has(m.id));
        if (!into || left.has(into) || merged.has(into) || !gone.length) continue;
        for (const id of [into, ...gone.map((m) => m.id)]) merged.add(id);
        items.push(item(`Payees ${listNames(gone.map((m) => m.name), 8)}`, plural(gone.reduce((n, m) => n + (scan.uses.get(m.id) ?? 0), 0), "transaction"), `merged into ${names.get(into) ?? "the payee kept"}`, { do: "merge", into, ids: gone.map((m) => m.id) }));
      }
      if (merged.size) warnings.push("Merging payees cannot be undone. Look at each line: two shops can have nearly the same name.");
      if (clusters.length > sure.length) warnings.push(`${plural(clusters.length - sure.length, "group")} of payees may also be the same and ${clusters.length - sure.length === 1 ? "is" : "are"} left for Payee Cleanup to decide.`);
    }
    if (unused_payees) {
      const inGroup = new Set(clusters.flatMap((s) => s.cluster.members.map((m) => m.id))), gone = scan.orphans.filter((o) => !left.has(o.payee.id) && !merged.has(o.payee.id) && !(payees && inGroup.has(o.payee.id)));
      for (const { payee } of gone) items.push(item(`Payee ${payee.name}`, "in no transaction and no rule", "deleted", { do: "delete", kind: "payee", id: payee.id, before: { name: payee.name }, uses: 0 }));
      if (gone.length) warnings.push("Deleting a payee cannot be undone. A new transaction makes it again by its name.");
    }
  }
  if (rules) items.push(...(await deadRules(reader, dir, warnings)));
  if (!items.length) throw new ToolError(`There is nothing here that is certain enough to tidy by itself. ${warnings.join(" ")}`.trim());
  if (items.length > MAX_ITEMS) { warnings.push(`${items.length - MAX_ITEMS} more are left for a next time: one change takes up to ${MAX_ITEMS}.`); items.length = MAX_ITEMS; }
  return { title: "Tidy up the budget", items, warnings };
}

/** Gives entries without a category the one the budget's rules say, or else the one their payee nearly always has. */
async function categorise(reader: ChangeReader, dir: Directory, left: ReadonlySet<string>, warnings: string[]): Promise<ChangeItem[]> {
  const { source, state, today } = reader, items: ChangeItem[] = [], counts = new Map<string, Map<string, number>>();
  const open = await source.query<{ id: string; payee: string | null }>({ table: "transactions", options: { splits: "inline" }, filter: { $and: [{ category: null }, { "account.offbudget": false }, { "account.closed": false }, { is_child: false }, { "payee.transfer_acct": null }] }, select: ["id", "payee"], orderBy: [{ date: "desc" }], limit: MAX_ITEMS });
  if (!open.length) { warnings.push("Every transaction has a category."); return items; }
  const known = await source.query<{ payee: string; category: string; count: number }>({ table: "transactions", options: { splits: "inline" }, filter: { $and: [{ category: { $ne: null } }, { payee: { $ne: null } }, { "account.offbudget": false }, { date: { $gte: shiftDate(today, -LOOK_BACK) } }] }, select: ["payee", "category", { count: { $count: "$id" } }], groupBy: ["payee", "category"] });
  for (const r of known) counts.set(r.payee, (counts.get(r.payee) ?? new Map()).set(r.category, r.count));
  const usual = (payeeId: string | null) => {
    const by = [...((payeeId && counts.get(payeeId)) || [])].sort((a, b) => b[1] - a[1]), all = by.reduce((n, [, c]) => n + c, 0);
    return by.length && by[0][1] >= AT_LEAST && by[0][1] / all >= SURE ? { id: by[0][0], why: `${by[0][1]} of ${all} times before` } : null;
  };
  const rules = await readRules(reader, dir), usable = (id: string | null) => !!id && dir.categories.some((c) => c.id === id);
  await state.preload(open.map((r) => r.id));
  let unknown = 0;
  for (const { id } of open) {
    const now = await state.entry(id);
    if (!now || now.row.isParent || now.parent || now.row.transferId || now.row.categoryId) continue;
    if (now.row.payeeId && left.has(now.row.payeeId)) continue;
    const before = entryOf(now), { after, stuck } = rules.run({ ...before, accountId: now.row.accountId, importedPayee: now.row.importedPayee ?? null, reconciled: now.row.reconciled });
    const found = !stuck && usable(after.categoryId) ? { id: after.categoryId!, why: "by your rules" } : usual(now.row.payeeId);
    if (!found || !usable(found.id)) { unknown += 1; continue; }
    items.push(item(`${dir.payeeName(now.row.payeeId)}, ${now.row.date}, ${money(now.row.amount)}, in ${dir.accountName(now.row.accountId)}`, "no category", `${dir.categoryName(found.id)} (${found.why})`, { do: "editEntry", id, accountId: now.row.accountId, before, after: { categoryId: found.id } }));
  }
  if (unknown) warnings.push(`${plural(unknown, "transaction")} without a category ${unknown === 1 ? "has" : "have"} no payee with a usual one, and ${unknown === 1 ? "is" : "are"} left for you.`);
  if (open.length === MAX_ITEMS) warnings.push(`Only the latest ${MAX_ITEMS} transactions without a category were looked at.`);
  return items;
}

const CAN_NEVER_WORK = ["RULE_EMPTY_ACTIONS", "RULE_NOOP_ACTIONS", "RULE_IMPOSSIBLE_CONDITIONS"], LISTS = { payee: "payees", category: "categories", account: "accounts", category_group: "groups" } as const;

/** Deletes rules that do nothing, whatever comes: a copy of another, no action, or a condition that nothing can meet. */
async function deadRules({ source, state }: ChangeReader, dir: Directory, warnings: string[]): Promise<ChangeItem[]> {
  const { visible, words } = await diagnoseRules(source), all = new Map(((await state.entities("rule")) as Rule[]).map((r) => [r.id, r])), gone = new Map<string, string>(), handled = new Set<object>();
  /** All conditions have to hold, and one of them is about something that is not there any more. */
  const neverFits = (r: Rule) => r.conditionsOp === "and" && r.conditions.some((c) => { const list = LISTS[c.field as keyof typeof LISTS]; return !!list && c.op === "is" && typeof c.value === "string" && !dir[list].some((x) => x.id === c.value); });
  for (const f of visible) {
    const refs = f.affected.map((r) => all.get(r.id)).filter((r): r is Rule => !!r && !isScheduleRule(r));
    if (f.code === "RULE_DUPLICATE_GROUP") { handled.add(f); for (const r of refs.slice(1)) gone.set(r.id, "the same as another rule"); }
    else if (CAN_NEVER_WORK.includes(f.code)) { handled.add(f); for (const r of refs) gone.set(r.id, f.code === "RULE_IMPOSSIBLE_CONDITIONS" ? "its conditions contradict each other" : "it does nothing"); }
    else if (f.code.startsWith("RULE_MISSING_") && refs.length && refs.every(neverFits)) { handled.add(f); for (const r of refs) gone.set(r.id, "it looks for something that was deleted"); }
  }
  const rest = visible.filter((f) => !handled.has(f)).length;
  if (rest) warnings.push(`${plural(rest, "more finding")} about rules ${rest === 1 ? "needs" : "need"} a decision: check_upkeep of rules lists them.`);
  return [...gone].map(([id, why]) => { const { stage, conditionsOp, conditions, actions } = all.get(id)!; return item(`Rule: ${words(id)}`, why, "deleted", { do: "delete", kind: "rule", id, before: { stage, conditionsOp, conditions, actions } as unknown as Values }); });
}
