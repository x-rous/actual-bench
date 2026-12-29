import { notFound } from "./names";
import { ToolError } from "./source";

/**
 * The tables and fields of Actual that a query can use: one list, behind the fields a model is told, the check of the names it writes,
 * and which numbers are amounts. `queryFields.test.ts` compares it with Actual's own schema, so an update of Actual cannot leave it behind.
 */

export type FieldType = "id" | "text" | "yes/no" | "date" | "number" | "json" | "amount" | "month";
type Field = { type: FieldType; /** The table an id points to. */ ref?: string; /** What the name does not say. */ about?: string; /** Known, so that using it is no mistake, but not worth telling. */ quiet?: true };
type Table = { about: string; fields: Record<string, Field>; /** Queries worth copying. */ examples: string[] };

const id: Field = { type: "id" }, text: Field = { type: "text" }, flag: Field = { type: "yes/no" }, number: Field = { type: "number" }, json: Field = { type: "json" };
const to = (ref: string, about?: string): Field => ({ type: "id", ref, ...(about ? { about } : {}) }), told = (field: Field, about: string): Field => ({ ...field, about }), quiet = (field: Field): Field => ({ ...field, quiet: true });
/** Deleted rows are never in a result. */
const kept = { tombstone: quiet(flag) }, sorted = { ...kept, sort_order: quiet(number) };
const budget = (category: Field): Record<string, Field> => ({
  id: quiet(id), month: { type: "month", about: "such as 2026-05" }, category, amount: { type: "amount", about: "budgeted" }, carryover: told(number, "1 when overspending rolls over"), goal: { type: "amount", about: "target from a template" }, long_goal: told(number, "1 when the goal is for the balance"),
});

export const TABLES: Record<string, Table> = {
  transactions: {
    about: "Every entry. A split comes back as its parts. Money out is negative.",
    fields: {
      id, date: { type: "date" }, amount: { type: "amount" }, notes: text, account: to("accounts"), category: to("categories"), payee: to("payees"), imported_payee: told(text, "as the bank wrote it"), cleared: flag, reconciled: flag,
      schedule: to("schedules"), transfer_id: told(id, "the other side of a transfer"), is_parent: flag, is_child: told(flag, "a part of a split"), parent_id: told(id, "the whole split"), starting_balance_flag: flag, imported_id: text, error: quiet(json), ...sorted, raw_synced_data: quiet(text),
    },
    examples: ['{"table":"transactions","period":"this-year","filter":{"category.name":"Groceries"},"select":["payee.name",{"total":{"$sum":"$amount"}},{"times":{"$count":"$id"}}],"group_by":["payee.name"],"order_by":[{"$sum":"$amount"}]}', '{"table":"transactions","filter":{"notes":{"$like":"%warranty%"}},"select":["date","payee.name","amount","notes"],"order_by":[{"date":"desc"}]}'],
  },
  accounts: {
    about: "Bench adds the type of each account.",
    fields: { id, name: text, offbudget: flag, closed: flag, account_group_id: to("account_groups"), official_name: told(text, "at the bank"), account_sync_source: told(text, "the bank sync provider, when linked"), last_reconciled: text, last_sync: text, bank_sync_status: text, ...sorted, account_id: quiet(text) },
    examples: ['{"table":"accounts","filter":{"closed":false},"select":["name","account_group_id.name","offbudget"]}'],
  },
  account_groups: { about: "Groups of accounts.", fields: { id, name: text, ...sorted }, examples: ['{"table":"account_groups","select":["name"]}'] },
  categories: {
    about: "Categories. Money is in transactions, budgets in zero_budgets or reflect_budgets.",
    fields: { id, name: text, is_income: flag, hidden: flag, group: to("category_groups"), goal_def: told(text, "budget templates, as JSON"), cleanup_def: text, template_settings: json, ...sorted },
    examples: ['{"table":"categories","filter":{"hidden":true},"select":["name","group.name"]}'],
  },
  category_groups: { about: "Groups of categories.", fields: { id, name: text, is_income: flag, hidden: flag, ...sorted }, examples: ['{"table":"category_groups","select":["name","is_income","hidden"]}'] },
  payees: { about: "Payees, also the one of each account for transfers.", fields: { id, name: text, transfer_acct: to("accounts", "set on a payee for transfers"), favorite: flag, learn_categories: flag, ...kept }, examples: ['{"table":"payees","filter":{"transfer_acct":null,"favorite":true},"select":["id","name"]}'] },
  schedules: {
    about: "Bills and income that repeat.",
    fields: { id, name: text, next_date: { type: "date" }, completed: flag, posts_transaction: told(flag, "added by itself when due"), custom_upcoming_length: text, _payee: to("payees"), _account: to("accounts"), _amount: { type: "amount", about: "or a range" }, _amountOp: told(text, "is, isapprox or isbetween"), _date: told(json, "how it repeats"), rule: to("rules"), _conditions: json, _actions: json, _has_splits: flag, ...sorted },
    examples: ['{"table":"schedules","filter":{"completed":false},"select":["name","next_date","_payee.name","_amount"],"order_by":["next_date"]}'],
  },
  rules: { about: "Rules as Actual keeps them, with ids.", fields: { id, stage: told(text, "pre, post or empty"), conditions_op: told(text, "and, or"), conditions: json, actions: json, ...kept }, examples: ['{"table":"rules","filter":{"stage":"pre"},"select":["conditions_op","conditions","actions"]}'] },
  notes: { about: "Notes of accounts, categories, groups and budget months.", fields: { id: told(id, "of a category or group, account-<id>, or budget-2026-05"), note: text }, examples: ['{"table":"notes","filter":{"note":{"$like":"%warranty%"}},"select":["id","note"]}'] },
  zero_budgets: {
    about: "What is budgeted each month in an envelope budget. Months without a line have nothing budgeted. Spent and balance are not here.", fields: budget(to("categories")),
    examples: ['{"table":"zero_budgets","period":"this-year","select":["category.name",{"budgeted":{"$sum":"$amount"}}],"group_by":["category.name"],"order_by":[{"$sum":"$amount","$dir":"desc"}]}', '{"table":"zero_budgets","filter":{"month":"2026-05","goal":{"$gt":0}},"select":["category.name","amount","goal"]}'],
  },
  reflect_budgets: {
    about: "What is planned each month in a tracking budget. Months without a line have nothing planned. Spent and balance are not here.", fields: budget(told(id, "its name comes beside it; filter by id")),
    examples: ['{"table":"reflect_budgets","filter":{"month":"2026-05"},"select":["category","amount"]}', '{"table":"reflect_budgets","period":"this-year","select":["month",{"planned":{"$sum":"$amount"}}],"group_by":["month"]}'],
  },
  cleanup_groups: { about: "Groups for the end of month cleanup of a budget.", fields: { id, name: text, ...kept }, examples: ['{"table":"cleanup_groups","select":["name"]}'] },
  transaction_filters: { about: "Filters saved in Actual.", fields: { id, name: text, conditions_op: told(text, "and, or"), conditions: json, ...kept }, examples: ['{"table":"transaction_filters","select":["name","conditions_op","conditions"]}'] },
  custom_reports: {
    about: "Reports saved in Actual: their settings, not their figures.",
    fields: {
      id, name: text, start_date: text, end_date: text, date_static: number, date_range: text, mode: told(text, "total or time"), group_by: text, sort_by: text, balance_type: text, interval: text, graph_type: text, conditions: json, conditions_op: text,
      show_empty: number, show_offbudget: number, show_hidden: number, show_uncategorized: number, trim_intervals: number, show_trend_lines: number, include_current: number, metadata: quiet(json), color_scheme: quiet(json), ...kept,
    },
    examples: ['{"table":"custom_reports","select":["name","group_by","balance_type","date_range"]}'],
  },
  dashboard_pages: { about: "Dashboard pages in Actual's reports.", fields: { id, name: text, ...sorted }, examples: ['{"table":"dashboard_pages","select":["name"]}'] },
  dashboard: { about: "What stands on those pages: settings, not figures.", fields: { id, dashboard_page_id: to("dashboard_pages"), type: told(text, "the kind of report"), width: number, height: number, x: number, y: number, meta: told(json, "settings, with a name"), ...kept }, examples: ['{"table":"dashboard","select":["dashboard_page_id.name","type","meta"]}'] },
};
export const TABLE_NAMES = Object.keys(TABLES);
export const BUDGET_TABLES: ReadonlySet<string> = new Set(["zero_budgets", "reflect_budgets"]);

/** The table meant, or a refusal with the nearest names. */
export function tableNamed(name: string): string {
  const plain = name.trim().toLowerCase();
  if (Object.hasOwn(TABLES, plain)) return plain;
  throw notFound("table", name, TABLE_NAMES);
}

/** The field at the end of a path such as `category.group.name`; null where there is none. */
export function fieldAt(table: string, path: string): Field | null {
  const steps = path.split(".");
  let at: string | undefined = table, found: Field | null = null;
  for (const step of steps) {
    if (!at || !Object.hasOwn(TABLES[at].fields, step)) return null;
    found = TABLES[at].fields[step]; at = found.ref;
  }
  return found;
}

/** Words of SQL, other apps and habit for what Actual calls something else. */
const OTHER_WORDS: Record<string, string> = { memo: "notes", note: "notes", description: "notes", date_from: "date", merchant: "payee.name", vendor: "payee.name", type: "account_group_id.name", budgeted: "amount", balance: "amount", off_budget: "offbudget", is_closed: "closed", next: "next_date" };
const bare = (path: string) => path.toLowerCase().replace(/[^a-z]/g, "");

/** One letter too many, too few, wrong, or two swapped. */
function oneOff(a: string, b: string): boolean {
  if (Math.abs(a.length - b.length) > 1) return false;
  let i = 0; while (i < a.length && a[i] === b[i]) i += 1;
  const [x, y] = [a.slice(i), b.slice(i)];
  return x.slice(1) === y || x === y.slice(1) || x.slice(1) === y.slice(1) || (x.length > 1 && x[0] === y[1] && x[1] === y[0] && x.slice(2) === y.slice(2));
}

/** Fields that may have been meant: `payee_name` is payee.name and `category_group` is category.group.name. */
function nearest(table: string, path: string): string[] {
  const own = Object.entries(TABLES[table].fields).filter(([, f]) => !f.quiet);
  const reach = own.flatMap(([name, f]) => [name, ...(f.ref ? Object.entries(TABLES[f.ref].fields).filter(([, g]) => !g.quiet).flatMap(([inner, g]) => [`${name}.${inner}`, ...(g.ref ? [`${name}.${inner}.name`] : [])]) : [])]).filter((p) => fieldAt(table, p));
  const wanted = bare(path), last = path.toLowerCase().split(".").at(-1)!, other = OTHER_WORDS[last];
  return [...new Set([...reach.filter((p) => bare(p) === wanted), ...(other && reach.includes(other) ? [other] : []), ...reach.filter((p) => p.split(".").at(-1) === last), ...reach.filter((p) => wanted.length > 3 && (bare(p).startsWith(wanted) || wanted.startsWith(bare(p)))), ...reach.filter((p) => wanted.length > 3 && oneOff(bare(p), wanted))])].slice(0, 4);
}

function checkPath(table: string, path: string) {
  const all = /^(?:(.+)\.)?\*$/.exec(path);
  if (all ? !all[1] || fieldAt(table, all[1])?.ref : fieldAt(table, path)) return;
  if (table === "reflect_budgets" && path.startsWith("category.")) throw new ToolError('Actual cannot look up a category from reflect_budgets. Select "category", and Bench puts its name beside it; filter it by the id of the category, which a query on categories gives.');
  const near = nearest(table, path);
  throw new ToolError(`${table} has no field "${path}". ${near.length ? `Did you mean ${near.join(" or ")}? ` : ""}Its fields: ${Object.entries(TABLES[table].fields).filter(([, f]) => !f.quiet).map(([name]) => name).join(", ")}. A dot goes on to another table, such as payee.name. Correct it and call again now.`);
}

const FIELD = /^\$[a-z_][\w.]*$/i;
/** Checks what is written with a `$` before it, anywhere inside a function. */
function checkUses(table: string, value: unknown) {
  if (typeof value === "string") { if (FIELD.test(value)) checkPath(table, value.slice(1)); return; }
  if (Array.isArray(value)) { value.forEach((v) => checkUses(table, v)); return; }
  if (!value || typeof value !== "object") return;
  for (const [key, given] of Object.entries(value)) { if (key === "$condition") checkFilter(table, given); else if (key !== "$literal") checkUses(table, given); }
}

/** Refuses a filter on a field that is not there, before Actual does so in words about its own code. */
export function checkFilter(table: string, filter: unknown) {
  if (Array.isArray(filter)) { filter.forEach((f) => checkFilter(table, f)); return; }
  if (!filter || typeof filter !== "object") return;
  for (const [key, given] of Object.entries(filter)) { if (key === "$and" || key === "$or") checkFilter(table, given); else { checkPath(table, key); checkUses(table, given); } }
}

type Expression = string | Record<string, unknown>;
/** The same for what is selected, grouped and sorted by. */
export function checkFields(table: string, { select, groupBy, orderBy }: { select: readonly Expression[]; groupBy: readonly Expression[]; orderBy: readonly Expression[] }) {
  for (const item of select) for (const value of typeof item === "string" ? [item] : Object.values(item)) { if (typeof value === "string") checkPath(table, value); else checkUses(table, value); }
  for (const item of [...groupBy, ...orderBy]) {
    if (typeof item === "string") checkPath(table, item);
    else if (Object.keys(item)[0]?.startsWith("$")) checkUses(table, item);
    else Object.keys(item).forEach((path) => checkPath(table, path));
  }
}

/** Whether a field, or `$field`, is an amount in cents. */
export const isMoneyField = (table: string, path: string): boolean => fieldAt(table, path)?.type === "amount";

/** The field that names what an id stands for; null for other fields, and where there is no name. */
export function nameBeside(table: string, path: string): string | null {
  const field = fieldAt(table, path);
  if (field?.type !== "id") return null;
  const name = field.ref ? `${path}.name` : path === "id" ? "name" : path.endsWith(".id") ? `${path.slice(0, -3)}.name` : null;
  return name && fieldAt(table, name) ? name : null;
}

/** What a table holds, for a query that names only the table. */
export function describedTable(table: string): string {
  const { about, fields, examples } = TABLES[table];
  const lines = Object.entries(fields).filter(([, f]) => !f.quiet).map(([name, f]) => `- ${name}: ${f.ref ? `id, goes on to ${f.ref} (${name}.name)` : f.type}${f.about ? `, ${f.about}` : ""}`);
  return [about, "Amounts are whole cents in filters (12.50 is 1250) and come back written out.", "Fields", ...lines, `Example${examples.length > 1 ? "s" : ""}`, ...examples].join("\n").replaceAll("(rule.name)", "(rule.stage)");
}
