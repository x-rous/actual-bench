import { formatAmount } from "@/features/assets-debt/lib/money";
import type { ChangeItem, EntryValues, Step } from "@/lib/ai/changes/types";
import type { Account, Category, Payee } from "@/types/entities";
import { tagsOf } from "./conditions";
import type { LedgerRow } from "./ledger";

/** Turns what the user asks for into checked steps, and says which entries it leaves alone and why. It writes nothing. */

export type Names = { accounts: ReadonlyMap<string, Account>; categories: ReadonlyMap<string, Category>; payees: ReadonlyMap<string, Payee> };

/** What to change. A field that is not there stays as it is. */
export type Patch = Partial<Omit<EntryValues, "notes">> & { notes?: string | null; /** Put after the notes there are. */ addNote?: string; addTags?: string[]; removeTags?: string[]; /** A payee that is made first. */ newPayee?: string };
export type Left = { row: LedgerRow; why: string };
export type EditPlan = { items: ChangeItem[]; /** Entries that are like this already. */ unchanged: LedgerRow[]; blocked: Left[] };

export const valuesOf = (r: LedgerRow): EntryValues => ({ date: r.date, amount: r.amountMinor, payeeId: r.payeeId, categoryId: r.categoryId, notes: r.notes, cleared: r.cleared });
const show = (minor: number) => formatAmount(minor, 2);
export const payeeLabel = (names: Names, id: string | null): string => {
  const payee = id ? names.payees.get(id) : null;
  if (!payee) return id ? "Unknown payee" : "No payee";
  return payee.transferAccountId ? `Transfer: ${names.accounts.get(payee.transferAccountId)?.name ?? payee.name}` : payee.name;
};
export const categoryLabel = (names: Names, id: string | null): string => (id ? names.categories.get(id)?.name ?? "Unknown category" : "No category");
export const entryLabel = (names: Names, r: LedgerRow) => `${payeeLabel(names, r.payeeId)}, ${r.date}, ${show(r.amountMinor)}`;

const cleanTag = (tag: string) => `#${tag.trim().replace(/^#+/, "")}`;
/** Notes with tags put on and taken off; every other word, space and tag stays where it is. */
export function editTags(notes: string | null, add: readonly string[] = [], remove: readonly string[] = []): string | null {
  let text = notes ?? "";
  for (const tag of remove.map(cleanTag)) text = text.replace(new RegExp(`(\\s?)(?<![\\p{L}\\p{N}_#])${tag.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\p{L}\\p{N}_-])`, "giu"), (_all, before: string) => (before === "\n" ? before : ""));
  const have = new Set(tagsOf(text));
  for (const tag of add.map(cleanTag)) if (tag.length > 1 && !have.has(tag.toLocaleLowerCase())) { text = text ? `${text.trimEnd()} ${tag}` : tag; have.add(tag.toLocaleLowerCase()); }
  return remove.length && text !== notes ? text.trim() || null : text || null;
}

/** Whether an entry takes a category: off-budget accounts and transfers inside the budget do not. */
export function takesCategory(names: Names, r: Pick<LedgerRow, "accountId" | "payeeId" | "isParent">): string | null {
  if (r.isParent) return "A split has its categories in its lines.";
  const account = names.accounts.get(r.accountId), other = r.payeeId ? names.payees.get(r.payeeId)?.transferAccountId : null;
  // Without its account nothing is known, and "Uncategorized" would be a guess.
  if (!account || (r.payeeId && !names.payees.size)) return "The names of this budget are still being read.";
  if (account.offBudget) return `${account.name} is off budget, so its entries have no category.`;
  if (other && !names.accounts.get(other)?.offBudget) return "A transfer between two budget accounts has no category.";
  return null;
}

/** Why a field of an entry cannot be changed; null when it can. `other` is the other side of a transfer. */
export function whyNot(names: Names, r: LedgerRow, field: keyof EntryValues, other?: LedgerRow | null): string | null {
  const account = names.accounts.get(r.accountId), locked = field === "date" || field === "amount" || field === "cleared";
  if (account?.closed) return `${account.name} is closed.`;
  if (r.parentId && locked) return field === "amount" ? "Change the amounts of a split together, in the split editor." : "This belongs to the whole split.";
  if (r.isParent && field === "amount") return "Change the amount of a split in the split editor.";
  if (r.reconciled && locked) return "It is reconciled, so its date, amount and state stay.";
  if (r.transferId && field === "payeeId") return "It is a transfer. Undo the transfer first to give it another payee.";
  if (r.transferId && (field === "date" || field === "amount")) {
    if (other === null) return "The other side of this transfer is missing. Check it in Actual.";
    // Actual gives a new amount to both sides, but leaves the other one its own date.
    if (field === "date") return null;
    if (other?.reconciled) return `The other side, in ${other.accountName}, is reconciled.`;
    if (other && names.accounts.get(other.accountId)?.closed) return `The other side is in ${other.accountName}, which is closed.`;
    if (other?.parentId) return "The other side is a line of a split. Change the split instead.";
  }
  if (field === "categoryId") return takesCategory(names, r);
  return null;
}

/** `others`: the other sides of the transfers among the rows, by the id of the row; null for one that is not there. */
export function planEdit(names: Names, rows: readonly LedgerRow[], patch: Patch, others: ReadonlyMap<string, LedgerRow | null> = new Map()): EditPlan {
  const plan: EditPlan = { items: [], unchanged: [], blocked: [] };
  const ref = patch.newPayee ? "new:payee" : null;
  for (const row of rows) {
    const before = valuesOf(row), wanted: Partial<EntryValues> = {}, was: string[] = [], will: string[] = [];
    const set = <K extends keyof EntryValues>(key: K, value: EntryValues[K], name: (v: EntryValues[K]) => string) => { if (value !== before[key]) { wanted[key] = value; was.push(name(before[key])); will.push(name(value)); } };
    if (ref) set("payeeId", ref, (id) => (id === ref ? `${patch.newPayee} (new payee)` : payeeLabel(names, id))); else if (patch.payeeId !== undefined) set("payeeId", patch.payeeId, (id) => payeeLabel(names, id));
    if (patch.categoryId !== undefined) set("categoryId", patch.categoryId, (id) => categoryLabel(names, id));
    let notes = patch.notes !== undefined ? patch.notes || null : before.notes;
    if (patch.addNote && !(notes ?? "").includes(patch.addNote)) notes = notes ? `${notes} ${patch.addNote}` : patch.addNote;
    if (patch.addTags?.length || patch.removeTags?.length) notes = editTags(notes, patch.addTags, patch.removeTags);
    set("notes", notes, (n) => n || "No notes");
    if (patch.cleared !== undefined) set("cleared", patch.cleared, (c) => (c ? "Cleared" : "Not cleared"));
    if (patch.date !== undefined) set("date", patch.date, (d) => d);
    if (patch.amount !== undefined) set("amount", patch.amount, show);
    const keys = Object.keys(wanted) as (keyof EntryValues)[];
    if (!keys.length) { plan.unchanged.push(row); continue; }
    const why = keys.map((key) => whyNot(names, row, key, others.get(row.id))).find(Boolean);
    if (why) { plan.blocked.push({ row, why }); continue; }
    // The first entry that gets a new payee makes it, so an entry that is left out makes none.
    const steps: Step[] = ref && !plan.items.length ? [{ do: "create", kind: "payee", ref, values: { name: patch.newPayee!.trim() } }] : [];
    plan.items.push({ what: `${entryLabel(names, row)}, ${row.accountName}`, now: was.join(", "), next: will.join(", "), steps: [...steps, { do: "editEntry", id: row.id, accountId: row.accountId, before, after: wanted }] });
  }
  return plan;
}

/** Signed minor units from what a person types: `12`, `-12.50`, `1,234.5`. Null when it is not an amount. */
export function typedAmount(text: string): number | null {
  const plain = text.trim().replace(/\s/g, ""), inBrackets = /^\(([^()+*/-]*)\)$/.exec(plain), negative = !!inBrackets || plain.startsWith("-"), digits = inBrackets ? inBrackets[1] : plain.replace(/^[-+]/, "");
  if (!/^(\d+|\d{1,3}(,\d{3})+)(\.\d{0,2})?$|^\.\d{1,2}$/.test(digits)) return isSum(text) ? sumOf(plain) : null;
  const [whole, part = ""] = digits.replace(/,/g, "").split("."), minor = Number(whole || "0") * 100 + Number(part.padEnd(2, "0"));
  return Number.isSafeInteger(minor) ? (negative ? 0 - minor : minor) : null;
}
/** Whether something is to be worked out in it, as in 12.50+3. */
export const isSum = (text: string) => /[\d.)]\s*[-+*/]/.test(text);
/** Whether an amount says itself which way the money goes: with a sign in front, or in brackets as banks write it. */
export const hasSign = (text: string) => /^\s*([-+]|\([^()+*/-]*\)\s*$)/.test(text);
/** A sum with + - * / and brackets, rounded to hundredths once at the end. */
function sumOf(plain: string): number | null {
  const parts = plain.match(/(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d*)?|\.\d+|[-+*/()]/g) ?? [];
  if (parts.join("") !== plain) return null;
  let at = 0;
  // Divided by nothing, or too large: no number, also when more is worked out with it.
  const sure = (v: number) => (Number.isFinite(v) ? v : NaN);
  const one = (): number => {
    const p = parts[at++];
    if (p === "-") return 0 - one();
    if (p === "+") return one();
    if (p === "(") { const v = sum(); return parts[at++] === ")" ? v : NaN; }
    return p && /[\d.]/.test(p) ? sure(Number(p.replace(/,/g, ""))) : NaN;
  };
  const product = (): number => { let v = one(); while (parts[at] === "*" || parts[at] === "/") v = sure(parts[at++] === "*" ? v * one() : v / one()); return v; };
  const sum = (): number => { let v = product(); while (parts[at] === "+" || parts[at] === "-") v = parts[at++] === "+" ? v + product() : v - product(); return v; };
  // 1.005 is held as a little less than that: only so much is made up for.
  const value = sum(), size = Math.abs(value) * 100, cents = Math.sign(value) * Math.round(size + Math.min(1e-7, size * Number.EPSILON * 8));
  return at === parts.length && Number.isSafeInteger(cents) ? cents || 0 : null;
}
