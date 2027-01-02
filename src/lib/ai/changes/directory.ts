import type { CategoryInfo } from "@/lib/financial-insights/breakdowns";
import { fold, pick, pickCategory } from "@/lib/ai/tools/shared";
import { ToolError, type ToolSource } from "@/lib/ai/tools/source";
import type { Account, AccountGroup, Category, CategoryGroup, Payee, Tag } from "@/types/entities";
import type { Bench } from "./bench";
import type { BudgetState } from "./state";
import type { ChangeItem, Step } from "./types";

/** What a planner can reach. Both can only read, so preparing a change cannot make one. */
export type ChangeReader = { today: string; /** Of the user, where this does not run in their browser. */ timeZone?: string; source: ToolSource; state: BudgetState; /** What Bench itself keeps. */ bench?: Bench | null };

export function benchOf({ bench }: ChangeReader): Bench { if (!bench) throw new ToolError("Bench's own data cannot be changed here."); return bench; }

/** Hundredths of a plain amount, with its sign. */
export const signed = (text: string): number => {
  const [whole, decimals = ""] = text.replace("-", "").split(".");
  const minor = Number(whole) * 100 + Number(decimals.padEnd(2, "0"));
  return text.startsWith("-") ? 0 - minor : minor;
};

/** Whether a day is on the calendar. */
export const isDay = (day: string) => { const d = new Date(`${day}T00:00:00Z`); return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === day; };
export const item = (what: string, now: string | null, next: string | null, ...steps: Step[]): ChangeItem => ({ what, now, next, steps });
export const isNew = (id: string) => id.startsWith("new:");
/** One line says what happens to it; more are counted. */
export const titleOf = ({ what, next }: { what: string; next: string | null }) => (next && what.length + next.length <= 90 ? `${what}: ${next}` : what);

export const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString("en-US")} ${n === 1 ? one : many}`;

/** Everything with a name, as it is now and as the change being prepared adds to it: a category can go in a group made one line earlier. */
export async function readDirectory({ state }: ChangeReader) {
  const accounts = [...((await state.entities("account")) as Account[])];
  const groups = [...((await state.entities("categoryGroup")) as CategoryGroup[])];
  const categories = [...((await state.entities("category")) as Category[])];
  const payees = [...((await state.entities("payee")) as Payee[])];
  const info = (c: Category): CategoryInfo => ({ id: c.id, name: c.name, groupId: c.groupId, groupName: groups.find((g) => g.id === c.groupId)?.name ?? "", hidden: c.hidden, isIncome: c.isIncome });
  // A server from before account groups has none.
  const accountGroups = (await state.entities("accountGroup").catch(() => [])) as AccountGroup[];
  let made = 0;
  return {
    accounts, accountGroups, groups, categories, payees, info,
    newRef: () => `new:${(made += 1)}`,
    account: (name: string) => pick(accounts, name, (a) => a.name, "account"),
    openAccount(name: string) { const account = pick(accounts, name, (a) => a.name, "account"); if (account.closed) throw new ToolError(`The account "${account.name}" is closed.`); return account; },
    group: (name: string) => pick(groups, name, (g) => g.name, "category group"),
    accountGroup: (name: string) => pick(accountGroups, name, (g) => g.name, "account group"),
    category: (name: string): CategoryInfo => pickCategory(categories.map(info), name),
    /** A payee as people see it: a transfer payee is only reached through its account. */
    payee: (name: string) => pick(payees.filter((p) => !p.transferAccountId), name, (p) => p.name, "payee"),
    /** The payee called exactly this; a part of a name must not decide who was paid. */
    exactPayee: (name: string) => payees.find((p) => !p.transferAccountId && fold(p.name) === fold(name)) ?? null,
    transferPayee(account: Account) { const payee = payees.find((p) => p.transferAccountId === account.id); if (!payee) throw new ToolError(`Actual has no transfer payee for "${account.name}".`); return payee; },
    categoryName: (id: string | null | undefined) => { const c = id ? categories.find((x) => x.id === id) : null; return c ? c.name : id ? "a category that is gone" : "no category"; },
    payeeName(id: string | null | undefined) { const p = id ? payees.find((x) => x.id === id) : null; return p ? (p.transferAccountId ? `transfer: ${accounts.find((a) => a.id === p.transferAccountId)?.name ?? p.name}` : p.name) : "no payee"; },
    accountName: (id: string | null | undefined) => accounts.find((a) => a.id === id)?.name ?? "an account that is gone",
  };
}
export type Directory = Awaited<ReturnType<typeof readDirectory>>;

export async function readTags({ state }: ChangeReader) { return (await state.entities("tag")) as Tag[]; }
export async function readAccountGroups({ state }: ChangeReader) { return (await state.entities("accountGroup")) as AccountGroup[]; }

/** The payee to use, and the step that makes it when there is none of that name yet. */
export function payeeOrNew(dir: Directory, name: string): { id: string; steps: Step[] } {
  const known = dir.exactPayee(name);
  if (known) return { id: known.id, steps: [] };
  const ref = dir.newRef(), values = { name: name.trim() };
  dir.payees.push({ id: ref, ...values });
  return { id: ref, steps: [{ do: "create", kind: "payee", ref, values }] };
}
