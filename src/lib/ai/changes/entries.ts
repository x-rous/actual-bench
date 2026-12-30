import { plural } from "./directory";
import type { ChangeItem, ChangePlan, ChangeRecord, EntryValues, SplitLine, Step } from "./types";

/**
 * The lines of a change that are about one transaction each: what they show, which of them the user takes, and whether a later change is
 * another version of an earlier one. Everything is read from the steps, so what is shown is what is written.
 */

type EntryStep = Extract<Step, { do: "addEntry" | "editEntry" | "deleteEntry" | "split" | "toTransfer" }>;
const makesPayee = (s: Step): s is Extract<Step, { do: "create" }> => s.do === "create" && s.kind === "payee";

/** The one transaction a line is about; null for any other line, and for one whose amount was worked out from a balance, which says more than its transaction. */
export function entryStepOf({ steps }: ChangeItem): EntryStep | null {
  const [step, joined, ...more] = steps.filter((s) => !makesPayee(s));
  if (!step || more.length || (joined && !(step.do === "toTransfer" && joined.do === "mergeEntries"))) return null;
  if (step.do === "addEntry") return step.balance === undefined && !step.cleared ? step : null;
  return step.do === "editEntry" || step.do === "deleteEntry" || step.do === "split" || step.do === "toTransfer" ? step : null;
}

export type EntryKind = "add" | "edit" | "delete";
export type EntryLine = {
  kind: EntryKind; accountId: string;
  /** The whole transaction as it is, or as it will be when it is new. */
  values: EntryValues;
  /** What an edit makes different. */
  after: Partial<EntryValues>;
  /** The lines of a split: those it has, or those it gets. */
  lines?: SplitLine[]; /** It is split by this change. */ splits?: true; /** The account it becomes a transfer with. */ transferWith?: string;
  /** What the bank calls it. */
  bank?: string; imported?: true; /** It cannot be made again. */ forGood?: true; note?: string;
};

export function entryLineOf(item: ChangeItem): EntryLine | null {
  const step = entryStepOf(item), note = item.note ? { note: item.note } : {};
  if (!step) return null;
  if (step.do === "addEntry") return { kind: "add", accountId: step.accountId, values: step.values, after: {}, ...(step.split ? { lines: step.split } : {}), ...(step.bank?.text ? { bank: step.bank.text } : {}), ...note };
  if (step.do === "editEntry") return { kind: "edit", accountId: step.accountId, values: step.before, after: step.after, ...note };
  if (step.do === "deleteEntry") return { kind: "delete", accountId: step.accountId, values: step.before, after: {}, ...(step.lines ? { lines: step.lines } : {}), ...(step.imported ? { imported: true } : {}), ...(step.again ? {} : { forGood: true }), ...note };
  const { date, amount, payeeId, categoryId, notes, cleared } = step.before, values = { date, amount, payeeId, categoryId, notes: notes || null, cleared };
  return step.do === "split" ? { kind: "edit", accountId: step.accountId, values, after: {}, lines: step.lines, splits: true, ...note } : { kind: "edit", accountId: step.accountId, values, after: { payeeId: step.payeeId }, transferWith: step.to, ...note };
}

/** The payees a change makes, by what stands for them until then. */
export const payeesMade = (items: readonly ChangeItem[]): Map<string, string> => new Map(items.flatMap((i) => i.steps.flatMap((s) => (makesPayee(s) ? [[s.ref, String(s.values.name ?? "")] as const] : []))));

/** Another category or payee for one line, with the texts the line has from then on. */
export type EntryPick = { at: number; categoryId?: string | null; payeeId?: string | null; what: string; now: string | null; next: string | null };
/** What the user makes of a change before it is applied: lines by their place in it. */
export type Choice = { /** Lines that are not to be done. */ left?: number[]; picks?: EntryPick[] };
export class NotPossible extends Error {}

/** Which of its values can be chosen anew: those of a new entry, and those an edit sets. A split and a transfer keep what belongs together. */
export function canPick(item: ChangeItem, key: "categoryId" | "payeeId"): boolean {
  const step = entryStepOf(item);
  return step?.do === "addEntry" ? !step.split : step?.do === "editEntry" && step.after[key] !== undefined;
}

const names = (step: Step, ref: string) => !(makesPayee(step) && step.ref === ref) && JSON.stringify(step).includes(JSON.stringify(ref));

/** The change with only the lines the user takes, as they want them. What is left out stays with it, to be shown. */
export function chosen(plan: ChangePlan, { left = [], picks = [] }: Choice): ChangePlan {
  const out = new Set(left), items = structuredClone(plan.items), loose = new Set([...out, ...picks.map((p) => p.at)]);
  if ([...loose].some((at) => !items[at] || !entryStepOf(items[at]))) throw new NotPossible("Only lines about one transaction can be left out or changed.");
  if (out.size >= items.length) throw new NotPossible("Every line is left out. Decline the change instead.");
  for (const { at, what, now, next, ...set } of picks) {
    const step = entryStepOf(items[at])!;
    for (const key of ["categoryId", "payeeId"] as const) {
      const value = set[key];
      if (value === undefined) continue;
      if (!canPick(items[at], key)) throw new NotPossible("This cannot be changed here. Leave the line out, or ask for another change.");
      if (step.do === "addEntry") step.values[key] = value;
      else if (step.do === "editEntry") { if (value === step.before[key]) delete step.after[key]; else step.after[key] = value; }
    }
    if (step.do === "editEntry" && !Object.keys(step.after).length) throw new NotPossible("A line would not change anything any more. Leave it out instead.");
    // Why this category was suggested says nothing about another one.
    delete items[at].note;
    Object.assign(items[at], { what, now, next });
  }
  // The line that makes a new payee can be one that is left out, while others need the payee: then the first of those makes it.
  for (const at of [...loose].sort((a, b) => a - b)) for (const made of items[at].steps.filter(makesPayee)) {
    if (!out.has(at) && items[at].steps.some((s) => names(s, made.ref))) continue;
    const heir = items.find((i, n) => !out.has(n) && i.steps.some((s) => names(s, made.ref)));
    if (heir) heir.steps.unshift(structuredClone(made));
    if (!out.has(at)) items[at].steps = items[at].steps.filter((s) => s !== made);
  }
  const kept = items.filter((_, at) => !out.has(at)), accounts = new Set([...out].map((at) => entryStepOf(items[at])!.accountId));
  if (kept.some((i) => i.steps.some((s) => s.do === "addEntry" && s.cleared && accounts.has(s.accountId)))) throw new NotPossible("The difference to the statement was worked out with every line, so none of them can be left out. Ask to settle the statement without booking the rest.");
  // Kept as they were, so that a change that is not begun can be offered again just as it was prepared.
  const other = items.flatMap((item, at) => (!out.has(at) && JSON.stringify(item) !== JSON.stringify(plan.items[at]) ? [{ at, item: plan.items[at] }] : [])), was = other.length ? { was: other } : {};
  if (!out.size) return { ...plan, items: kept, ...was };
  const all = items.filter((i) => entryStepOf(i)).length, title = plan.title.replace(plural(all, "transaction"), plural(all - out.size, "transaction"));
  return { ...plan, title, items: kept, ...was, left: { title: plan.title, items: [...out].sort((a, b) => a - b).map((at) => ({ at, item: plan.items[at] })) } };
}

/** The change as it was prepared, for one that was not begun after all. */
export function whole({ left, was, ...plan }: ChangePlan): ChangePlan {
  const items = [...plan.items];
  for (const { at, item } of left?.items ?? []) items.splice(at, 0, item);
  for (const { at, item } of was ?? []) items[at] = item;
  return { ...plan, title: left?.title ?? plan.title, items };
}

/** Whether two lines are the same transaction: a new one by its day, amount and account, any other by its id. */
function sameEntry(a: EntryStep, b: EntryStep): boolean {
  if (a.do === "addEntry" && b.do === "addEntry") return a.accountId === b.accountId && a.values.date === b.values.date && a.values.amount === b.values.amount;
  return a.do !== "addEntry" && b.do !== "addEntry" && a.id === b.id;
}
/** Whether the later line does what the earlier one was for. */
const sameWork = (was: EntryStep, now: EntryStep) => was.do === now.do && (was.do !== "editEntry" || now.do !== "editEntry" || Object.keys(was.after).every((key) => key in now.after));

function inBoth(older: readonly EntryStep[], newer: readonly EntryStep[], fits: (a: EntryStep, b: EntryStep) => boolean): number {
  const rest = [...newer];
  return older.filter((a) => { const at = rest.findIndex((b) => fits(a, b)); if (at >= 0) rest.splice(at, 1); return at >= 0; }).length;
}
const stepsOf = (items: readonly ChangeItem[]) => items.flatMap((i) => entryStepOf(i) ?? []);

/** Whether a later change of the same conversation takes the place of an earlier one: nearly all of the one is in the other, so it is a correction and nothing gets lost. */
export function replaces(newer: ChangePlan, older: ChangePlan): boolean {
  const was = stepsOf(older.items), now = stepsOf(newer.items), both = inBoth(was, now, (a, b) => sameEntry(a, b) && sameWork(a, b));
  if (!both || was.length !== older.items.length) return false;
  // Two things can cost the same on one day. Where most of the lines name another payee and share no note, it is another purchase.
  const says = (plan: ChangePlan) => { const made = payeesMade(plan.items); return (s: EntryStep) => (s.do === "addEntry" ? { payee: made.get(s.values.payeeId ?? "") ?? s.values.payeeId, notes: s.values.notes } : null); }, before = says(older), after = says(newer);
  const other = (a: EntryStep, b: EntryStep) => { const x = before(a), y = after(b); return !!x?.payee && !!y?.payee && x.payee !== y.payee && !(x.notes && x.notes === y.notes); };
  if (inBoth(was, now, (a, b) => sameEntry(a, b) && sameWork(a, b) && !other(a, b)) * 2 < both) return false;
  return both === was.length || (both === now.length && both * 2 >= was.length) || both * 4 >= Math.max(was.length, now.length) * 3;
}

/** What to know about an earlier change of the same conversation that has some of the same transactions; null when it has none. */
export function sharedNote(newer: ChangePlan, { plan, state, outcome }: Pick<ChangeRecord, "plan" | "state" | "outcome">): string | null {
  const now = stepsOf(newer.items), are = (n: number) => `${n.toLocaleString("en-US")} of these ${n === 1 ? "transactions is" : "transactions are"}`;
  if (state === "waiting") { const n = inBoth(stepsOf(plan.items), now, sameEntry); return n ? `${are(n)} also in "${plan.title}", which still waits, or have the same date and amount. Look at both before you apply either.` : null; }
  if (state !== "applied" && state !== "partly") return null;
  // What was edited can be edited again; what was added would be there twice.
  const n = inBoth(stepsOf(plan.items.filter((_, i) => outcome?.items[i]?.ok)).filter((s) => s.do === "addEntry"), now, sameEntry);
  return n ? `${are(n)} in the budget already, from "${plan.title}". Applying this adds ${n === 1 ? "it" : "them"} a second time.` : null;
}

/** How many new transactions have a category and a payee, so nobody has to count the lines. */
export function addedCounts(items: readonly ChangeItem[]): Record<string, number> {
  const added = items.flatMap((i) => { const step = entryStepOf(i); return step?.do === "addEntry" ? [step] : []; });
  if (!added.length) return {};
  const takes = added.filter((s) => !s.noCategory), without = takes.filter((s) => (s.split ? s.split.some((l) => !l.categoryId) : !s.values.categoryId)).length;
  return { new_transactions: added.length, with_a_category: takes.length - without, without_a_category: without, without_a_payee: added.filter((s) => !s.values.payeeId).length };
}
