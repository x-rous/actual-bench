import { getValidOps, isValidOp, needsActual271 } from "@/features/rules/utils/ruleFields";
import { rulePreview, type EntityMaps } from "@/features/rules/utils/rulePreview";
import { fold } from "@/lib/ai/tools/shared";
import { ToolError } from "@/lib/ai/tools/source";
import type { BaseEntity, ConditionOrAction, Rule } from "@/types/entities";
import type { StagedMap } from "@/types/staged";
import { item, payeeOrNew, plural, titleOf, readDirectory, type ChangeReader, type Directory } from "./directory";
import { tryRules } from "./planTry";
import type { ChangeInput } from "./tools";
import type { ChangeItem, ChangePlan, RuleValues, Step, Values } from "./types";

type Line = ChangeInput<"rules">["items"][number];
type When = NonNullable<Line["when"]>[number];
type Then = NonNullable<Line["then"]>[number];

const asMap = <T extends BaseEntity>(all: readonly T[]) => Object.fromEntries(all.map((e) => [e.id, { entity: e }])) as unknown as StagedMap<T>;
const mapsOf = (dir: Directory): EntityMaps => ({ payees: asMap(dir.payees), categories: asMap(dir.categories), accounts: asMap(dir.accounts), categoryGroups: asMap(dir.groups), accountGroups: asMap(dir.accountGroups) });

const number = (value: unknown, field: string): number => { const n = typeof value === "string" ? Number(value.replace(/,/g, "")) : value; if (typeof n !== "number" || !Number.isFinite(n)) throw new ToolError(`${field} needs a plain number, such as 12.50.`); return n; };
const yes = (value: unknown, field: string): boolean => { if (value === true || value === "true") return true; if (value === false || value === "false") return false; throw new ToolError(`${field} is true or false.`); };
const text = (value: unknown, field: string): string => { if (typeof value !== "string" || !value.trim()) throw new ToolError(`${field} needs a value.`); return value.trim(); };
const TAG_OPS = ["hasTags", "hasAnyTag", "hasNoneOfTags"], TEXT_OPS = ["contains", "doesNotContain", "matches", ...TAG_OPS];

function idOf(dir: Directory, field: string, name: string, steps: Step[]): string {
  if (field === "account") return dir.account(name).id;
  if (field === "category") return dir.category(name).id;
  if (field === "category_group") return dir.group(name).id;
  if (field === "account_group") return dir.accountGroup(name).id;
  const payee = payeeOrNew(dir, name); steps.push(...payee.steps); return payee.id;
}

/** `old`: the conditions the rule has already, which an older server can keep. */
function condition(dir: Directory, when: When, steps: Step[], takesNew: boolean | null, old: readonly ConditionOrAction[]): ConditionOrAction {
  const field = when.field.startsWith("amount") ? "amount" : when.field, options = when.field === "amount-inflow" ? { inflow: true } : when.field === "amount-outflow" ? { outflow: true } : null;
  if (!isValidOp(field, when.op)) throw new ToolError(`${field} does not take "${when.op}". It takes ${getValidOps(field).join(", ")}.`);
  if (takesNew === false && needsActual271({ field, op: when.op }) && !old.some((c) => c.field === field && c.op === when.op)) throw new ToolError(`${field === "account_group" ? field : when.op} needs Actual 27.1.0, and the HTTP API server of this budget runs an older one. It has to be updated first.`);
  const isEntity = ["account", "account_group", "category", "category_group", "payee"].includes(field);
  // Actual compares these with the id of the thing, not its name, so such a rule would never match.
  if (isEntity && TEXT_OPS.includes(when.op)) throw new ToolError(`${when.op} does not look at the name of a ${field.replace("_", " ")}. Use is or oneOf with exact names, or imported_payee ${when.op} for the bank's text.`);
  const of = `${field} ${when.op}`;
  const made = (value: ConditionOrAction["value"], type: string): ConditionOrAction => ({ field, op: when.op, value, type, ...(options ? { options } : {}) });
  if (when.op === "onBudget" || when.op === "offBudget") return made("", "id");
  if (field === "amount") {
    if (when.op !== "isbetween") return made(number(when.value, of), "number");
    if (!Array.isArray(when.value) || when.value.length !== 2) throw new ToolError("isbetween needs two amounts, such as [\"10\", \"20\"].");
    const [a, b] = when.value.map((v) => number(v, of)); return made({ num1: Math.min(a, b), num2: Math.max(a, b) }, "number");
  }
  if (field === "cleared") return made(yes(when.value, of), "boolean");
  if (field === "date") { const day = text(when.value, of); if (!/^\d{4}(-\d{2}){0,2}$/.test(day)) throw new ToolError("A date is YYYY-MM-DD, YYYY-MM or YYYY."); if (when.op !== "is" && day.length < 10) throw new ToolError(`${of} needs a whole day, YYYY-MM-DD.`); return made(day, "date"); }
  const type = isEntity ? "id" : "string";
  const one = (value: unknown) => (isEntity ? idOf(dir, field, text(value, of), steps) : text(value, of));
  if (when.op === "oneOf" || when.op === "notOneOf") return made((Array.isArray(when.value) ? when.value : [when.value]).map(one), type);
  const value = one(Array.isArray(when.value) ? (TAG_OPS.includes(when.op) ? when.value.join(" ") : when.value[0]) : when.value);
  if (when.op === "matches") { try { new RegExp(value); } catch { throw new ToolError(`"${value}" is not a valid regular expression.`); } }
  return made(value, type);
}

function action(dir: Directory, then: Then, steps: Step[]): ConditionOrAction {
  const { set, to } = then;
  if (set === "delete_transaction") return { op: "delete-transaction", value: "" };
  if (set === "add_before_notes" || set === "add_after_notes") return { op: set === "add_before_notes" ? "prepend-notes" : "append-notes", value: text(to, set), type: "string" };
  if (set === "notes") return { op: "set", field: set, value: text(to, set), type: "string" };
  if (set === "cleared") return { op: "set", field: set, value: yes(to, set), type: "boolean" };
  if (set === "amount") return { op: "set", field: set, value: number(to, set), type: "number" };
  if (set === "date") { const day = text(to, set); if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) throw new ToolError("A date is YYYY-MM-DD."); return { op: "set", field: set, value: day, type: "date" }; }
  return { op: "set", field: set, value: idOf(dir, set, text(to, set), steps), type: "id" };
}

const valuesOf = ({ stage, conditionsOp, conditions, actions }: Rule): RuleValues => ({ stage, conditionsOp, conditions, actions });

/** The one rule somebody means by its words. `anyTwin`: of rules that say exactly the same, any will do. */
export function findRule(dir: Directory, rules: readonly Rule[], asked: string, anyTwin = false): Rule {
  const words = (rule: Rule) => rulePreview(rule, mapsOf(dir)), wanted = fold(asked).replace(/…$/, ""), all = rules.map((r) => ({ r, words: fold(words(r)) })), exact = all.filter((x) => x.words === wanted), found = exact.length ? exact : all.filter((x) => x.words.includes(wanted));
  if (!found.length) throw new ToolError(`No rule has the words "${asked}". Use list_rules to see them.`);
  if (found.length > 1 && !(exact.length > 1 && anyTwin)) throw new ToolError(`${found.length} rules have those words: ${found.slice(0, 5).map((x) => words(x.r)).join(" | ")}. Give more of the one you mean.`);
  // Actual itself runs a schedule's rule; changing one here would break the schedule.
  if (found[0].r.actions.some((a) => a.op === "link-schedule")) throw new ToolError("This rule belongs to a schedule. Change the schedule instead.");
  return found[0].r;
}

export async function planRules(reader: ChangeReader, input: ChangeInput<"rules">): Promise<ChangePlan> {
  const dir = await readDirectory(reader), rules = [...((await reader.state.entities("rule")) as Rule[])], items: ChangeItem[] = [], warnings = new Set<string>(), tried: Parameters<typeof tryRules>[2][number][] = [];
  const words = (rule: Rule) => rulePreview(rule, mapsOf(dir)), kindOf = (rule: Rule) => (rule.stage && rule.stage !== "default" ? ` (${rule.stage})` : "");
  const find = (line: Line): Rule => {
    if (!line.rule) throw new ToolError(`${line.do} needs rule: the words of the rule as list_rules gives them.`);
    return findRule(dir, rules, line.rule, line.do === "delete");
  };
  for (const line of input.items) {
    const old = line.do === "create" ? null : find(line);
    if (old && line.do === "delete") { items.push(item("Rule", words(old), "deleted", { do: "delete", kind: "rule", id: old.id, before: valuesOf(old) as unknown as Values })); rules.splice(rules.indexOf(old), 1); continue; }
    if (!old && (!line.when?.length || !line.then?.length)) throw new ToolError("A new rule needs when and then.");
    if (old && old.actions.some((a) => a.options?.splitIndex) && line.then) throw new ToolError("This rule makes splits. Change what it does on the Rules page.");
    const steps: Step[] = [], after: RuleValues = {
      stage: line.stage ?? old?.stage ?? "default", conditionsOp: line.match ? (line.match === "any" ? "or" : "and") : old?.conditionsOp ?? "and",
      conditions: line.when?.length ? line.when.map((w) => condition(dir, w, steps, reader.state.takesNewConditions, old?.conditions ?? [])) : old!.conditions, actions: line.then?.length ? line.then.map((t) => action(dir, t, steps)) : old!.actions,
    };
    const rule: Rule = { id: old?.id ?? dir.newRef(), ...after }, next = words(rule);
    if (reader.state.takesNewConditions === null && line.when?.length && after.conditions.some(needsActual271)) warnings.add("This needs Actual 27.1.0 on the HTTP API server of this budget, and Bench could not read its version. An older server refuses the rule.");
    if (after.actions.some((a) => a.op === "delete-transaction")) warnings.add("This rule deletes transactions by itself, also ones that come from your bank.");
    if (old) {
      const before = valuesOf(old), was = words(old);
      if (JSON.stringify(before) === JSON.stringify(after)) continue;
      tried.push({ rule, words: next, was: { ...old } });
      items.push(item("Rule", `${was}${kindOf(old)}`, `${next}${kindOf(rule)}`, ...steps, { do: "update", kind: "rule", id: old.id, before: before as unknown as Values, after: after as unknown as Values })); Object.assign(old, after);
    } else {
      if (rules.some((r) => fold(words(r)) === fold(next) && r.stage === rule.stage)) throw new ToolError(`This rule is there already: ${next}`);
      items.push(item("New rule", null, `${next}${kindOf(rule)}`, ...steps, { do: "create", kind: "rule", ref: rule.id, values: after as unknown as Values })); rules.push(rule); tried.push({ rule, words: next });
    }
  }
  if (items.some((i) => i.what === "New rule")) warnings.add("A rule works on new transactions. The ones already there stay as they are until it is run over them, with run_rules in change_transactions.");
  for (const line of await tryRules(reader, dir, tried)) warnings.add(line);
  return { title: items.length === 1 ? titleOf(items[0]) : plural(items.length, "rule change"), items, warnings: [...warnings] };
}
