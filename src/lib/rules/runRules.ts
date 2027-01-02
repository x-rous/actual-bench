import type { ConditionOrAction, Rule, RuleStage } from "@/types/entities";

/**
 * What Actual's rules make of a transaction, worked out without writing anything and without asking Actual, so it is the same in both
 * connection modes. The order of the rules and what each condition means follow Actual (`server/rules`). What cannot be worked out here,
 * such as a formula or a rule that splits, is said and never guessed.
 */

export type RuleEntry = { accountId: string; date: string; amount: number; payeeId: string | null; categoryId: string | null; notes: string | null; importedPayee: string | null; cleared: boolean; reconciled: boolean };
/** `groupOf`: the group of a category. `accountGroupOf`: that of an account, null without one and undefined for an account that is not known; left out where the groups were not read. `offBudget`: the accounts that are off budget. */
export type RuleContext = { groupOf: (categoryId: string) => string | undefined; accountGroupOf?: (accountId: string) => string | null | undefined; offBudget: ReadonlySet<string> };
export type RuleRun = { after: RuleEntry; /** The rules that fitted, in the order they ran. */ by: Rule[]; /** Why the result is not certain: a rule that fits does something that only Actual can do. */ stuck: string | null };

const SCORE: Record<string, number> = { is: 10, isNot: 10, oneOf: 9, notOneOf: 9, isapprox: 5, isbetween: 5 };
const EXACT = ["is", "isNot", "isapprox", "oneOf", "notOneOf"];
const STAGES: RuleStage[] = ["pre", "default", "post"];
const score = ({ conditions }: Rule) => conditions.reduce((n, c) => n + (SCORE[c.op] ?? (["gt", "gte", "lt", "lte"].includes(c.op) ? 1 : 0)), 0) * (conditions.every((c) => EXACT.includes(c.op)) ? 2 : 1);

/** The order Actual runs them in: by stage, and the more exact a rule is, the later, so that it has the last word. */
export function inOrder(rules: readonly Rule[]): Rule[] {
  const at = (r: Rule) => Math.max(0, STAGES.indexOf(r.stage ?? "default"));
  return [...rules].sort((a, b) => at(a) - at(b) || score(a) - score(b) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

const FIELDS: Record<string, (e: RuleEntry, c: RuleContext) => string | number | boolean | null | undefined> = {
  account: (e) => e.accountId, date: (e) => e.date, amount: (e) => e.amount, payee: (e) => e.payeeId, category: (e) => e.categoryId, notes: (e) => e.notes ?? "", imported_payee: (e) => e.importedPayee ?? "",
  account_group: (e, c) => c.accountGroupOf?.(e.accountId), category_group: (e, c) => (e.categoryId ? c.groupOf(e.categoryId) : undefined), cleared: (e) => e.cleared, reconciled: (e) => e.reconciled,
};
const TEXT = ["notes", "imported_payee"];
const minor = (value: unknown) => Math.round(Number(value) * 100);
const dayFrom = (day: string, by: number) => new Date(Date.parse(`${day}T00:00:00Z`) + by * 86_400_000).toISOString().slice(0, 10);
const hasTag = (notes: string, tag: string) => new RegExp(`(?<!#)${tag.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}([\\s#]|$)`).test(notes);
const tagsIn = (value: unknown) => [...String(value).matchAll(/#*([^#\s]+)/g)].map((m) => `#${m[1]}`);

/** Whether one condition holds; null when it cannot be worked out here. */
export function holds(c: ConditionOrAction, e: RuleEntry, context: RuleContext): boolean | null {
  const read = c.field ? FIELDS[c.field] : undefined;
  if (!read || (c.field === "account_group" && !context.accountGroupOf)) return null;
  if (c.op === "onBudget" || c.op === "offBudget") return context.offBudget.has(e.accountId) === (c.op === "offBudget");
  let now = read(e, context);
  if (now === undefined) return c.field === "account_group" ? null : false;
  const isText = TEXT.includes(c.field!), isAmount = c.field === "amount", text = (v: unknown) => (isText ? String(v ?? "").toLowerCase() : v);
  // Actual lower-cases what the entry has, ids too, but not the id in the rule: one with capitals, as its first Income group has, never fits.
  if (typeof now === "string") now = now.toLowerCase();
  if (isAmount && c.options?.outflow) { if (Number(now) > 0) return false; now = 0 - Number(now); } else if (isAmount && c.options?.inflow && Number(now) < 0) return false;
  if (c.op === "isbetween") {
    const { num1, num2 } = (c.value ?? {}) as { num1: string | number; num2: string | number }, [a, b] = isAmount ? [minor(num1), minor(num2)] : [num1, num2];
    return now !== null && now >= (a < b ? a : b) && now <= (a < b ? b : a);
  }
  // A date that repeats belongs to a schedule.
  if (c.field === "date" && typeof c.value !== "string") return null;
  // Actual takes a month or a year for "is" only, and does not run a rule that has one elsewhere.
  if (c.field === "date" && c.op !== "is" && String(c.value).length < 10) return null;
  const wanted = isAmount ? minor(c.value) : text(c.value);
  switch (c.op) {
    case "is": return c.field === "date" ? String(now).startsWith(String(wanted)) : now === (wanted ?? null);
    case "isNot": return now !== (wanted ?? null);
    case "isapprox":
      if (isAmount) { const near = Math.round(Math.abs(Number(wanted)) * 0.075); return Number(now) >= Number(wanted) - near && Number(now) <= Number(wanted) + near; }
      return String(now) >= dayFrom(String(wanted), -2) && String(now) <= dayFrom(String(wanted), 2);
    case "oneOf": case "notOneOf": return now !== null && Array.isArray(c.value) && c.value.map(text).includes(now) === (c.op === "oneOf");
    case "contains": case "doesNotContain": return now !== null && String(now).includes(String(wanted)) === (c.op === "contains");
    case "matches": if (now === null) return false; try { return new RegExp(String(wanted)).test(String(now)); } catch { return false; }
    case "hasTags": return tagsIn(c.value).every((t) => hasTag(String(now), t));
    case "hasAnyTag": return tagsIn(c.value).some((t) => hasTag(String(now), t));
    // Without a tag Actual fits nothing, rather than everything.
    case "hasNoneOfTags": { const tags = tagsIn(c.value); return tags.length > 0 && !tags.some((t) => hasTag(String(now), t)); }
    case "gt": return now !== null && (now as number) > (wanted as number);
    case "gte": return now !== null && (now as number) >= (wanted as number);
    case "lt": return now !== null && (now as number) < (wanted as number);
    case "lte": return now !== null && (now as number) <= (wanted as number);
    default: return null;
  }
}

/** Whether a rule fits; null when that hangs on a condition that cannot be worked out here. */
export function fitsRule(rule: Rule, e: RuleEntry, context: RuleContext): boolean | null {
  if (!rule.conditions.length) return false;
  const any = rule.conditionsOp === "or", all = rule.conditions.map((c) => holds(c, e, context));
  return all.includes(any) ? any : all.includes(null) ? null : !any;
}

/** Changes the entry as one action does. Returns why not when it cannot. */
function act(a: ConditionOrAction, e: RuleEntry): string | null {
  if (a.op === "delete-transaction") return "a rule deletes it";
  if (a.op === "set-split-amount" || a.options?.splitIndex) return "a rule splits it";
  if (a.options?.formula || a.options?.template) return "a rule uses a formula";
  if (a.op === "prepend-notes") { e.notes = `${a.value ?? ""}${e.notes ?? ""}`; return null; }
  if (a.op === "append-notes") { e.notes = `${e.notes ?? ""}${a.value ?? ""}`; return null; }
  if (a.op !== "set") return "a rule does something Bench does not know";
  const id = a.value ? String(a.value) : null;
  switch (a.field) {
    case "category": e.categoryId = id; return null;
    case "payee": e.payeeId = id; return null;
    case "notes": e.notes = id; return null;
    case "cleared": e.cleared = a.value === true; return null;
    case "date": e.date = String(a.value); return null;
    case "amount": e.amount = minor(a.value); return null;
    default: return `a rule sets its ${a.field?.replace("_", " ")}`;
  }
}

/** A schedule's own rule is left to Actual, which knows whether the schedule still runs. */
export const isScheduleRule = (rule: Rule) => rule.actions.some((a) => a.op === "link-schedule");

/** Runs rules, which are `inOrder` already, over one transaction. Each sees what the ones before it left. */
export function runRules(rules: readonly Rule[], entry: RuleEntry, context: RuleContext): RuleRun {
  const after = { ...entry }, by: Rule[] = [];
  for (const rule of rules) {
    if (isScheduleRule(rule)) continue;
    const fits = fitsRule(rule, after, context);
    if (fits === null) return { after: entry, by, stuck: "a rule has a condition Bench cannot check" };
    if (!fits) continue;
    by.push(rule);
    for (const a of rule.actions) { const stuck = act(a, after); if (stuck) return { after: entry, by, stuck }; }
  }
  return { after, by, stuck: null };
}
