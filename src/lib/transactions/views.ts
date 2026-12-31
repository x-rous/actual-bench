import { z } from "zod";
import type { ChangeItem } from "@/lib/ai/changes/types";
import { ruleConditionSchema } from "./conditions";
import type { LedgerFilter, LedgerSort } from "./ledger";

/** What Bench keeps for the Transactions page: saved views, what was decided about findings, and what was changed from it. */

export const BANK_STATES = ["any", "cleared", "uncleared", "reconciled", "unreconciled"] as const;
export const SORT_KEYS = ["date", "account", "payee", "category", "notes", "amount"] as const;
export const COLUMNS = ["date", "account", "payee", "category", "notes", "amount", "cleared"] as const;
export type ColumnKey = (typeof COLUMNS)[number];
export const DENSITIES = ["compact", "comfortable"] as const;
export type Density = (typeof DENSITIES)[number];

const id = z.string().min(1).max(200), ids = z.array(id).max(2_000), idFilter = z.object({ ids, not: z.boolean() });
const amount = z.number().int().optional();
const filter = z.object({
  base: z.object({
    search: z.string().max(200), date: z.object({ preset: z.enum(["30d", "90d", "this-year", "last-year", "all", "custom"]), from: z.string().max(10).optional(), to: z.string().max(10).optional() }),
    amount: z.object({ mode: z.enum(["any", "equals", "between", "more", "less"]), a: amount, b: amount }), type: z.enum(["all", "expenses", "income"]), transfers: z.enum(["include", "exclude", "only"]),
    accounts: idFilter, categories: idFilter.extend({ uncategorized: z.boolean() }), payees: idFilter.extend({ none: z.boolean() }),
    tags: z.object({ names: z.array(z.string().max(100)).max(100), match: z.enum(["any", "all"]), none: z.boolean(), not: z.boolean() }),
    advanced: z.object({ match: z.enum(["all", "any"]), conditions: z.array(ruleConditionSchema).max(30) }).nullable(),
  }),
  picks: z.object({ categories: ids, uncategorized: z.boolean(), accounts: ids, payees: ids, noPayee: z.boolean(), months: z.array(z.string().max(10)).max(600), weeks: z.array(z.string().max(10)).max(600) }),
  bank: z.enum(BANK_STATES), scope: z.enum(["all", "on", "off"]), closed: z.boolean(), uncategorized: z.boolean(), scheduled: z.boolean(),
});
export const viewDefinition = z.object({
  filter, sort: z.object({ key: z.enum(SORT_KEYS), direction: z.enum(["asc", "desc"]) }),
  columns: z.array(z.enum(COLUMNS)).min(1).max(COLUMNS.length), density: z.enum(DENSITIES),
});
export type ViewDefinition = { filter: LedgerFilter; sort: LedgerSort; columns: ColumnKey[]; density: Density };
export type SavedView = { id: string; name: string; pinned: boolean; definition: ViewDefinition };
export const viewRequest = z.object({ name: z.string().trim().min(1).max(60), pinned: z.boolean(), definition: viewDefinition });
export type ViewRequest = z.infer<typeof viewRequest>;
export const MAX_VIEWS = 50;

const conditionsOf = (def: ViewDefinition) => def.filter.base.advanced?.conditions ?? [];
/** What a saved view names that is not in the budget any more. Leaving such a part out would show more than was meant. */
export function missingIn(def: ViewDefinition, there: { accounts: ReadonlySet<string>; categories: ReadonlySet<string>; payees: ReadonlySet<string> }): string[] {
  const { base, picks } = def.filter, gone: string[] = [];
  const look = (what: string, wanted: readonly string[], known: ReadonlySet<string>) => { const n = new Set(wanted.filter((x) => !known.has(x))).size; if (n) gone.push(`${n} ${n === 1 ? what : what === "category" ? "categories" : `${what}s`}`); };
  const named = (field: string) => conditionsOf(def).filter((c) => c.field === field && (c.operator === "equals" || c.operator === "notEquals")).map((c) => c.value);
  look("account", [...base.accounts.ids, ...picks.accounts, ...named("account")], there.accounts);
  look("category", [...base.categories.ids, ...picks.categories, ...named("category")], there.categories);
  look("payee", [...base.payees.ids, ...picks.payees, ...named("payee")], there.payees);
  return gone;
}
/** A condition that is still being typed is not valid yet, and is compared as it is. */
const plain = (def: ViewDefinition) => { const read = viewDefinition.safeParse(def); return JSON.stringify(read.success ? read.data : def); };
export const sameView = (a: ViewDefinition, b: ViewDefinition) => plain(a) === plain(b);

export const decisionRequest = z.object({ key: z.string().min(1).max(2_000), state: z.enum(["dismissed", "deferred"]), fingerprint: z.string().max(4_000), until: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable() }).refine((d) => (d.state === "deferred") === !!d.until);

/** One line of what was done from the page. */
export type HistoryLine = { what: string; now: string | null; next: string | null; ok: boolean; reason?: string };
/** `claim`: begun by the window with this token. Until it is `done` nobody knows whether Actual has it, so no other one begins it. */
export type UndoItem = ChangeItem & { done?: true; claim?: string };
export type HistoryRecord = { id: string; at: string; title: string; lines: HistoryLine[]; /** The way back, empty when there is none. `done`: taken back already. */ undo: UndoItem[]; undoneAt: string | null };
export const historyRequest = z.object({
  title: z.string().min(1).max(300), lines: z.array(z.object({ what: z.string().max(1_000), now: z.string().max(4_000).nullable(), next: z.string().max(4_000).nullable(), ok: z.boolean(), reason: z.string().max(1_000).optional() })).max(1_000),
  undo: z.array(z.object({ what: z.string(), now: z.string().nullable(), next: z.string().nullable(), steps: z.array(z.looseObject({ do: z.string() })).max(20) })).max(1_000),
  entryIds: z.array(id).max(5_000),
});
export type HistoryRequest = Omit<z.infer<typeof historyRequest>, "undo"> & { undo: ChangeItem[] };
/** `claim` before a step is written, then `done`, or `release` when nothing was written. Each can be sent again when its answer got lost. */
export const undoStepRequest = z.object({ at: z.number().int().min(0), what: z.enum(["claim", "release", "done"]), token: z.string().min(1).max(100) });
export type UndoStepRequest = z.infer<typeof undoStepRequest>;
/** Changes kept for a budget; the oldest go first. */
export const MAX_HISTORY = 500;
