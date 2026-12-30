import type { QueryClient } from "@tanstack/react-query";
import { createBudgetSource } from "@/features/ai-assistant/lib/budgetSource";
import { getTransport } from "@/lib/actual";
import { otherAccounts } from "@/lib/ai/changes/apply";
import { readDirectory } from "@/lib/ai/changes/directory";
import { planMerge, planRunRules, planToTransfer, readRules } from "@/lib/ai/changes/planEntries";
import { planDelete } from "@/lib/ai/changes/planTransactions";
import { createState, entryOf, rowStateOf, same, splitStateOf } from "@/lib/ai/changes/state";
import type { ChangeItem, EntryValues, SplitLine } from "@/lib/ai/changes/types";
import type { RowState } from "@/lib/actual/transactionStructure";
import { fetchEntries, type LedgerEntry, type LedgerRow } from "@/lib/transactions/ledger";
import { entryLabel, payeeLabel, planEdit, valuesOf, type Left, type Names, type Patch } from "@/lib/transactions/planEdit";
import type { ConnectionInstance } from "@/store/connection";

/** What is asked for from the page, turned into steps that are shown before they are written, or written at once for a single entry. */

export type Job = { title: string; items: ChangeItem[]; warnings: string[]; /** Entries that are like this already. */ unchanged: number; blocked: { label: string; why: string }[] };
export type Context = { connection: ConnectionInstance; client: QueryClient; names: Names; today: string };
/** Makes the plan again from what is there now; with ids, for these alone. */
export type JobMaker = (only?: ReadonlySet<string>) => Promise<Job>;

export const count = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString("en-US")} ${n === 1 ? one : many}`;
const entries = (n: number) => count(n, "entry", "entries");
const label = (names: Names, r: LedgerRow) => `${entryLabel(names, r)}, ${r.accountName}`;
const said = (names: Names, left: Left[]) => left.map(({ row, why }) => ({ label: label(names, row), why }));

/** Entries and lines by their own ids, as they are now. */
export async function readRows(connection: ConnectionInstance, ids: readonly string[]): Promise<LedgerRow[]> {
  const found = new Map((await fetchEntries(connection, ids)).flatMap((e) => [e, ...e.lines]).map((r) => [r.id, r]));
  return ids.flatMap((id) => found.get(id) ?? []);
}
/** The other sides of the transfers among the rows, by the id of the row. */
export async function otherSides(connection: ConnectionInstance, rows: readonly LedgerRow[]): Promise<Map<string, LedgerRow | null>> {
  const transfers = rows.filter((r) => r.transferId);
  if (!transfers.length) return new Map();
  const there = new Map((await readRows(connection, transfers.map((r) => r.transferId!))).map((r) => [r.id, r]));
  return new Map(transfers.map((r) => [r.id, there.get(r.transferId!) ?? null]));
}

/** Items for one entry as the page shows it, so that what was changed elsewhere meanwhile is noticed. */
export async function editOne({ connection, names: known }: Context, row: LedgerRow, patch: Patch) {
  const names = await namesNow(connection, known, patch.newPayee);
  const others = row.transferId && (patch.date !== undefined || patch.amount !== undefined) ? await otherSides(connection, [row]) : undefined;
  return planEdit(names, [row], knownPayee(names, patch), others);
}
/** The names with the payees there are now, for a change that makes one: a try before may have made it already. */
export async function namesNow(connection: ConnectionInstance, names: Names, newPayee: string | undefined): Promise<Names> {
  return newPayee ? { ...names, payees: new Map((await getTransport(connection).getPayees()).map((p) => [p.id, p])) } : names;
}
/** A payee that was made meanwhile is not made twice. */
export function knownPayee(names: Names, patch: Patch): Patch {
  if (!patch.newPayee) return patch;
  const wanted = patch.newPayee.trim().toLocaleLowerCase(), there = [...names.payees.values()].find((p) => !p.transferAccountId && p.name.trim().toLocaleLowerCase() === wanted);
  return there ? { ...patch, newPayee: undefined, payeeId: there.id } : patch;
}

const pick = (ids: readonly string[], only?: ReadonlySet<string>) => (only ? ids.filter((id) => only.has(id)) : ids);
const whatIn = (names: Names, p: Patch) => p.categoryId !== undefined ? "the category" : p.payeeId !== undefined || p.newPayee ? "the payee" : p.cleared !== undefined ? "the cleared state" : "the notes";

export const editJob = (context: Context, ids: readonly string[], patch: Patch): JobMaker => async (only) => {
  const { connection } = context, names = await namesNow(connection, context.names, patch.newPayee), wanted = knownPayee(names, patch), to = wanted.payeeId ? names.payees.get(wanted.payeeId)?.transferAccountId : null;
  // A transfer payee makes a transfer, which has another side.
  if (to) return transferJob(context, ids, to)(only);
  const rows = await readRows(connection, pick(ids, only)), others = patch.date !== undefined || patch.amount !== undefined ? await otherSides(connection, rows) : undefined;
  const plan = planEdit(names, rows, wanted, others), reconciled = rows.filter((r) => r.reconciled && plan.items.some((i) => i.steps.some((s) => "id" in s && s.id === r.id))).length;
  return { title: `Change ${whatIn(names, patch)} of ${entries(plan.items.length)}`, items: plan.items, unchanged: plan.unchanged.length, blocked: said(names, plan.blocked), warnings: reconciled ? [`${entries(reconciled)} of these ${reconciled === 1 ? "is" : "are"} reconciled. The date, amount and state stay as they are.`] : [] };
};

/** What can only be worked out by the planners shared with the AI Assistant's changes. */
async function planner({ connection, client, today }: Context, ids: readonly string[]) {
  const reader = { today, source: createBudgetSource(connection, today, client), state: createState(getTransport(connection)), bench: null };
  await reader.state.preload(ids);
  const found = (await Promise.all(ids.map((id) => reader.state.entry(id)))).flatMap((e) => (e ? [e] : []));
  return { reader, found, dir: await readDirectory(reader) };
}
/** Leaves out what must stay, with the reason, before a planner sees it. */
async function allowed({ connection, names }: Context, ids: readonly string[], why: (row: LedgerRow, other: LedgerRow | null | undefined) => string | null) {
  const rows = await readRows(connection, ids), others = await otherSides(connection, rows), blocked: Left[] = [], keep: string[] = [];
  for (const row of rows) { const reason = names.accounts.get(row.accountId)?.closed ? `${row.accountName} is closed.` : why(row, others.get(row.id)); if (reason) blocked.push({ row, why: reason }); else keep.push(row.id); }
  return { keep, blocked: said(names, blocked) };
}

export const deleteJob = (context: Context, ids: readonly string[]): JobMaker => async (only) => {
  const { keep, blocked } = await allowed(context, pick(ids, only), (r, other) => r.parentId ? "It is a line of a split. Change the split instead." : r.reconciled ? "It is reconciled." : other?.reconciled ? `Its other side, in ${other.accountName}, is reconciled.` : other?.parentId ? "Its other side is a line of a split. Change the split instead." : null);
  if (!keep.length) return { title: "Delete", items: [], warnings: [], unchanged: 0, blocked };
  const { found, dir } = await planner(context, keep), warnings: string[] = [], items = planDelete(dir, found, warnings);
  return { title: `Delete ${entries(items.length)}`, items, warnings, unchanged: 0, blocked };
};

export const mergeJob = (context: Context, ids: readonly string[]): JobMaker => async () => {
  const { keep, blocked } = await allowed(context, ids, (r) => (r.reconciled ? "It is reconciled. Actual would change it when the two are merged." : null));
  if (blocked.length) return { title: "Merge two entries", items: [], warnings: [], unchanged: 0, blocked };
  const { found, dir } = await planner(context, keep);
  return { title: "Merge two entries", items: [planMerge(dir, found)], warnings: ["Actual cannot take merged entries apart again."], unchanged: 0, blocked };
};

export const transferJob = (context: Context, ids: readonly string[], accountId: string, /** The entry there that a person chose as the other side. */ side?: string): JobMaker => async (only) => {
  const { keep, blocked } = await allowed(context, pick(ids, only), () => null), account = context.names.accounts.get(accountId);
  if (!account || !keep.length) return { title: "Make a transfer", items: [], warnings: [], unchanged: 0, blocked };
  const { found, dir, reader } = await planner(context, keep), warnings: string[] = [], items = await planToTransfer(reader, dir, found, account.name, warnings, side);
  return { title: `Make ${entries(items.length)} a transfer with ${account.name}`, items, warnings, unchanged: 0, blocked };
};

/** The planners speak to an assistant that can ask again; here a person reads it. */
const forPage = (text: string) => text.replace("; use transfer_to for that", "").replace(/ Look at those before you apply it;.*$/, " Look at those before you go on.");

export const rulesJob = (context: Context, ids: readonly string[]): JobMaker => async (only) => {
  const { keep, blocked } = await allowed(context, pick(ids, only), () => null);
  if (!keep.length) return { title: "Run rules", items: [], warnings: [], unchanged: 0, blocked };
  const { found, dir, reader } = await planner(context, keep), warnings: string[] = [], items = planRunRules(dir, await readRules(reader, dir), found, "all", warnings);
  return { title: `Run rules over ${entries(found.length)}`, items, warnings: warnings.map(forPage), unchanged: 0, blocked };
};

/** Takes a transfer apart: this side stays as an ordinary entry, and Actual removes the other one. */
export const unlinkJob = (context: Context, id: string): JobMaker => async () => {
  const { connection, names } = context, [row] = await readRows(connection, [id]), other = row && (await otherSides(connection, [row])).get(id);
  const why = !row?.transferId || !other ? "It is not a transfer any more, or its other side is missing." : row.reconciled || other.reconciled ? "One of its sides is reconciled." : row.parentId || other.parentId ? "One of its sides is a line of a split. Change the split instead." : [row, other].some((r) => names.accounts.get(r.accountId)?.closed) ? "One of its accounts is closed." : null;
  if (why) return { title: "Undo the transfer", items: [], warnings: [], unchanged: 0, blocked: [{ label: row ? label(names, row) : "This entry", why }] };
  const { reader } = await planner(context, [id, other!.id]), [mine, theirs] = await Promise.all([reader.state.entry(id), reader.state.entry(other!.id)]), before = rowStateOf(mine!.row);
  return {
    title: "Undo the transfer", unchanged: 0, blocked: [], warnings: [`The entry in ${other!.accountName} is deleted. If your bank sent it, it is gone from there too.`, "This cannot be undone from here. Making it a transfer again adds a new entry in the other account."],
    items: [{ what: label(names, row), now: payeeLabel(names, row.payeeId), next: `an ordinary entry without a payee; the one in ${other!.accountName} is deleted`, steps: [{ do: "fromTransfer", id, accountId: row.accountId, before, other: rowStateOf(theirs!.row), restoreTo: { ...before, payeeId: null, transferId: null } }] }],
  };
};

/** A line as it is edited: one that is there already has its id. */
export type DraftLine = { id?: string; amount: number; categoryId: string | null; notes: string | null; payeeId?: string | null };
const lineText = (names: Names, lines: readonly DraftLine[]) => lines.map((l) => `${(l.amount / 100).toFixed(2)} ${l.payeeId && names.payees.get(l.payeeId)?.transferAccountId ? payeeLabel(names, l.payeeId) : names.categories.get(l.categoryId ?? "")?.name ?? "No category"}`).join("; ");

/** A line as it was compared with the page. A second read must not put a later change in its place. */
function asCompared(now: Parameters<typeof entryOf>[0] | null, was: LedgerRow): EntryValues {
  if (!now) throw new Error("A line of this split is not in the budget any more.");
  return { ...entryOf(now), amount: was.amountMinor, categoryId: was.categoryId, payeeId: was.payeeId, notes: was.notes };
}
/** Splits an entry, changes the split it is, or puts it together again with one category. Refuses when it is not what the page shows. */
export async function splitItems({ connection, names }: Context, entry: LedgerEntry, wanted: DraftLine[] | { categoryId: string | null }): Promise<ChangeItem[]> {
  const state = createState(getTransport(connection)), found = await state.entry(entry.id);
  if (!found) throw new Error("This entry is not in the budget any more.");
  const { row } = found, now = splitStateOf(row), shown = [...entry.lines].sort((a, b) => a.id.localeCompare(b.id));
  if (!same(entryOf(found), valuesOf(entry)) || !same(now.children.map((c) => [c.id, c.amount, c.categoryId, c.payeeId, c.notes || null]), shown.map((l) => [l.id, l.amountMinor, l.categoryId, l.payeeId, l.notes]))) throw new Error("This entry was changed meanwhile. Your lines are still here: compare them with the entry as it is now.");
  if (row.reconciled) throw new Error("This entry is reconciled, so its lines stay.");
  const lines = Array.isArray(wanted) ? wanted : null, what = label(names, entry), before = row.isParent ? lineText(names, shown.map((l) => ({ ...l, amount: l.amountMinor }))) : names.categories.get(entry.categoryId ?? "")?.name ?? "No category";
  if (lines && (lines.length < 2 || lines.reduce((s, l) => s + l.amount, 0) !== entry.amountMinor)) throw new Error("The lines have to add up to the amount of the entry.");
  if (row.isParent && lines && lines.length === shown.length && lines.every((l) => shown.some((s) => s.id === l.id && s.amountMinor === l.amount && (l.payeeId === undefined || l.payeeId === s.payeeId)))) {
    // Only categories and notes: the lines stay the ones they are.
    return Promise.all(lines.flatMap((l) => { const was = shown.find((s) => s.id === l.id)!, after: Partial<EntryValues> = { ...(l.categoryId !== was.categoryId ? { categoryId: l.categoryId } : {}), ...(l.notes !== was.notes ? { notes: l.notes } : {}) }; return Object.keys(after).length ? [state.entry(l.id!).then((e): ChangeItem => ({ what: `${what}, line of ${(l.amount / 100).toFixed(2)}`, now: names.categories.get(was.categoryId ?? "")?.name ?? "No category", next: names.categories.get(l.categoryId ?? "")?.name ?? "No category", steps: [{ do: "editEntry", id: l.id!, accountId: entry.accountId, before: asCompared(e, was), after }] }))] : []; }));
  }
  const sides = row.isParent ? await otherSides(connection, entry.lines) : new Map<string, LedgerRow | null>(), cleared = [...sides].flatMap(([id, side]) => (side?.cleared ? [id] : []));
  const next: SplitLine[] | null = lines?.map(({ id, amount, categoryId, notes, payeeId }) => ({ amount, categoryId, notes, payeeId: payeeId === undefined ? row.payeeId : payeeId, ...(id && cleared.includes(id) ? { cleared: true as const } : {}) })) ?? null;
  if (!row.isParent) return next ? [{ what, now: before, next: lineText(names, lines!), steps: [{ do: "split", id: row.id, accountId: row.accountId, before: rowStateOf(row), lines: next }] }] : [];
  if ([...sides.values()].some((o) => o?.reconciled)) throw new Error("A line is a transfer whose other side is reconciled, so this split stays.");
  const plain: RowState = { ...rowStateOf(row), isParent: false, childCount: 0, categoryId: Array.isArray(wanted) ? null : wanted.categoryId }, counterparts = await otherAccounts(state, now.children);
  return [{ what, now: before, next: next ? lineText(names, lines!) : names.categories.get(plain.categoryId ?? "")?.name ?? "No category", steps: [{ do: "unsplit", id: row.id, accountId: row.accountId, before: now, restoreTo: plain, ...(counterparts.length ? { counterparts } : {}), again: true, ...(cleared.length ? { cleared } : {}) }, ...(next ? [{ do: "split" as const, id: row.id, accountId: row.accountId, before: plain, lines: next }] : [])] }];
}

/** An entry that is being typed in. */
export type NewEntry = { accountId: string; values: EntryValues; newPayee?: string; lines?: DraftLine[] };
export function addItems(names: Names, entry: NewEntry): ChangeItem[] {
  const account = names.accounts.get(entry.accountId), { payeeId, newPayee } = knownPayee(names, { payeeId: entry.values.payeeId, newPayee: entry.newPayee }), to = payeeId ? names.payees.get(payeeId)?.transferAccountId : null;
  const noCategory = !!account?.offBudget || (!!to && !names.accounts.get(to)?.offBudget), values: EntryValues = { ...entry.values, payeeId: newPayee ? "new:payee" : payeeId ?? null, categoryId: noCategory || entry.lines ? null : entry.values.categoryId };
  return [{ what: `${newPayee ?? payeeLabel(names, values.payeeId)}, ${values.date}, ${account?.name ?? "an account"}`, now: null, next: `${(values.amount / 100).toFixed(2)}${entry.lines ? `: ${lineText(names, entry.lines)}` : ""}`,
    steps: [...(newPayee ? [{ do: "create" as const, kind: "payee" as const, ref: "new:payee", values: { name: newPayee.trim() } }] : []), { do: "addEntry", ref: "new:entry", accountId: entry.accountId, values, ...(entry.lines ? { split: entry.lines.map(({ amount, categoryId, notes, payeeId: p }) => ({ amount, categoryId, notes, ...(p ? { payeeId: p } : {}) })) } : {}), ...(noCategory ? { noCategory: true as const } : {}) }] }];
}
/** What Actual made of a new entry, where that is not what was typed: its rules run on everything that is added. */
export function madeOtherwise(names: Names, wanted: ChangeItem, undo: readonly ChangeItem[]): string[] {
  const asked = wanted.steps.find((s) => s.do === "addEntry"), made = undo.flatMap((i) => i.steps).find((s) => s.do === "deleteEntry");
  if (asked?.do !== "addEntry" || made?.do !== "deleteEntry" || asked.split) return [];
  const a = asked.values, b = made.before, out: string[] = [];
  if (a.categoryId !== b.categoryId) out.push(`the category is ${names.categories.get(b.categoryId ?? "")?.name ?? "empty"}`);
  if (a.payeeId !== b.payeeId && !a.payeeId?.startsWith("new:")) out.push(`the payee is ${payeeLabel(names, b.payeeId)}`);
  if ((a.notes || null) !== (b.notes || null)) out.push(`the notes are "${b.notes ?? ""}"`);
  if (a.amount !== b.amount) out.push(`the amount is ${(b.amount / 100).toFixed(2)}`);
  if (a.date !== b.date) out.push(`the date is ${b.date}`);
  return out;
}
