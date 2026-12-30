import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { money } from "@/features/financial-insights/format";
import { getTransport } from "@/lib/actual";
import { canPick, entryLineOf, payeesMade, type EntryPick } from "@/lib/ai/changes/entries";
import type { ChangeItem } from "@/lib/ai/changes/types";
import type { ConnectionInstance } from "@/store/connection";
import type { Account, Category, CategoryGroup, Payee } from "@/types/entities";

/** What the lines of a change about transactions are called: a change keeps ids, and people know names. */

/** What the user chose for a line in place of what was suggested. */
export type Picked = { categoryId?: string | null; payeeId?: string | null };
export type EntryNames = { account: (id: string) => string; payee: (id: string | null) => string | null; category: (id: string | null) => string | null; /** The payee is made by this change. */ isNewPayee: (id: string | null) => boolean; /** The other account of a transfer. */ transfer: (payeeId: string | null) => string | null; /** Off budget, and between two accounts on budget, there is none to give. */ takesCategory: (accountId: string, payeeId: string | null) => boolean; canPick: (item: ChangeItem, key: "categoryId" | "payeeId") => boolean };
export type Entities = { accounts: Account[]; payees: Payee[]; categories: Category[]; groups: CategoryGroup[] };

export function namesOf({ accounts, payees, categories }: Entities, items: readonly ChangeItem[]): EntryNames {
  const made = payeesMade(items), by = <T extends { id: string }>(all: readonly T[]) => new Map(all.map((one) => [one.id, one])), account = by(accounts), payee = by(payees), category = by(categories);
  const accountName = (id: string) => account.get(id)?.name ?? "An account that is gone";
  return {
    account: accountName, isNewPayee: (id) => !!id && made.has(id),
    payee: (id) => { if (!id) return null; const p = payee.get(id); return p ? (p.transferAccountId ? `Transfer: ${accountName(p.transferAccountId)}` : p.name) : made.get(id) ?? "A payee that is gone"; },
    transfer: (id) => (id ? payee.get(id)?.transferAccountId ?? null : null),
    takesCategory: (accountId, payeeId) => { const other = payeeId ? payee.get(payeeId)?.transferAccountId : null; return !account.get(accountId)?.offBudget && (!other || !!account.get(other)?.offBudget); },
    category: (id) => (id ? category.get(id)?.name ?? "A category that is gone" : null),
    canPick: (item, key) => {
      const line = entryLineOf(item);
      if (!line || !canPick(item, key)) return false;
      // A transfer has its payee from the other account, and entries off budget have no category.
      const transfer = !!payee.get(line.after.payeeId ?? line.values.payeeId ?? "")?.transferAccountId;
      return !transfer && (key === "payeeId" || !account.get(line.accountId)?.offBudget);
    },
  };
}

/** The names a change needs, from the same store of answers as every page. */
export function useEntryNames(connection: ConnectionInstance, enabled: boolean, items: readonly ChangeItem[]): { names: EntryNames | null; entities: Entities | null; failed: boolean } {
  const accounts = useQuery({ queryKey: ["accounts", connection.id], queryFn: () => getTransport(connection).getAccounts(), enabled });
  const payees = useQuery({ queryKey: ["payees", connection.id], queryFn: () => getTransport(connection).getPayees(), enabled });
  const categories = useQuery({ queryKey: ["categoryGroups", connection.id], queryFn: () => getTransport(connection).getCategoryGroups(), enabled });
  const entities = useMemo(() => (accounts.data && payees.data && categories.data ? { accounts: accounts.data, payees: payees.data, ...categories.data } : null), [accounts.data, payees.data, categories.data]);
  return { names: entities && enabled ? namesOf(entities, items) : null, entities, failed: !entities && (accounts.isError || payees.isError || categories.isError) };
}

/** A choice for one line, with the texts that lists and other apps show of it. */
export function linePick(item: ChangeItem, at: number, set: Picked, names: EntryNames): EntryPick {
  const line = entryLineOf(item)!, { values } = line, after = { ...line.after, ...set }, payee = (id: string | null) => names.payee(id) ?? "no payee", category = (id: string | null) => names.category(id) ?? "no category", inAccount = `in ${names.account(line.accountId)}`;
  const cut = (text: string) => (text.length > 120 ? `${text.slice(0, 119)}…` : text), note = (text: string | null) => (text ? `note "${cut(text)}"` : "no note");
  if (line.kind === "add") {
    const now = { ...values, ...set };
    return { at, ...set, what: `${names.payee(now.payeeId) ?? "New transaction"}, ${values.date}, ${inAccount}`, now: null, next: [money(values.amount), category(now.categoryId), names.isNewPayee(now.payeeId) ? "new payee" : null, now.notes ? cut(now.notes) : null].filter(Boolean).join(", ") };
  }
  const text = { payeeId: payee, categoryId: category, notes: note, cleared: (c: boolean) => (c ? "cleared" : "not cleared"), date: (d: string) => d, amount: money } as Record<string, (value: never) => string>;
  const changed = Object.keys(text).filter((key) => key in after && after[key as keyof typeof after] !== values[key as keyof typeof values]), say = (from: object) => changed.map((key) => text[key]((from as Record<string, never>)[key])).join(", ");
  return { at, ...set, what: `${payee(values.payeeId)}, ${values.date}, ${money(values.amount)}, ${inAccount}`, now: say(values), next: say(after) };
}
