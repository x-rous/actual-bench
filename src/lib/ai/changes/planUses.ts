import { listNames } from "@/lib/ai/tools/shared";
import type { Account, Rule, Schedule } from "@/types/entities";
import { plural, type ChangeReader } from "./directory";

/** What still points at something that is to be deleted: Actual lets it go without a word, and the rule, plan or card is then broken. */

type Thing = { id: string; name: string; /** Another one takes its place. Actual then follows in rules and schedules, and Bench's own pages do not. */ movedOn?: boolean };
type Page = { what: string; name: string; text: string };
/** What Bench's own pages keep, as text to look for ids in. `unread`: what could not be read, so nobody can say what it uses. */
export type BenchPages = { pages: Page[]; unread: string[] };

export async function benchPages({ state, bench }: ChangeReader): Promise<BenchPages> {
  const pages: Page[] = [], unread: string[] = [];
  if (!bench) return { pages, unread };
  const page = (what: string, name: string, kept: unknown) => pages.push({ what, name, text: JSON.stringify(kept) });
  /** One that cannot be read takes nothing away from the others. */
  const read = async (what: string, work: () => Promise<void>) => { try { await work(); } catch { unread.push(what); } };
  await read("the credit cards", async () => { const { cards } = await bench.cards(), names = new Map(((await state.entities("account")) as Account[]).map((a) => [a.id, a.name])); for (const c of cards) page("credit card", names.get(c.accountId) ?? "without a name", c); });
  await read("the cashflow plans", async () => { const { plans, unreadable } = await bench.allPlans(); for (const p of plans) page("cashflow plan", p.document.name, p.document); for (const p of unreadable) unread.push(`the cashflow plan ${p.name}`); });
  await read("the assets", async () => { for (const a of (await bench.registry()).assets) page("asset", a.name, a); });
  await read("the loans", async () => { for (const d of await bench.debts()) await read(`the loan ${d.name}`, async () => { page("loan", d.name, [d, (await bench.loan(d.id))?.tracking ?? null, (await bench.paymentRules(d.id)).map((r) => r.conditions)]); }); });
  return { pages, unread };
}

export async function usesOf(reader: ChangeReader, things: readonly Thing[], known?: BenchPages): Promise<string[]> {
  if (!things.length) return [];
  const { state } = reader, rules = (await state.entities("rule")) as Rule[], schedules = (await state.entities("schedule")) as Schedule[], said: string[] = [], { pages, unread } = known ?? (await benchPages(reader));
  for (const { id, name, movedOn } of things) {
    // Ids are unique across the budget, so where one is found it is this one.
    const has = (value: unknown) => JSON.stringify(value).includes(`"${id}"`), inRules = movedOn ? [] : rules.filter((r) => has([r.conditions, r.actions]) && !r.actions.some((a) => a.op === "link-schedule")), due = movedOn ? [] : schedules.filter((s) => !s.completed && (s.accountId === id || s.payeeId === id)), onPages = pages.filter((p) => p.text.includes(`"${id}"`));
    const parts = [inRules.length ? plural(inRules.length, "rule") : null, due.length ? `${plural(due.length, "schedule")} (${listNames(due.map((s) => s.name?.trim() || "without a name"), 5)})` : null, ...onPages.map((p) => `the ${p.what} ${p.name}`)].filter((p) => p !== null);
    if (parts.length) said.push(`"${name}" is still used by ${listNames(parts, 12)}. ${parts.length === 1 && inRules.length !== 1 && !due.length ? "It" : "They"} will no longer work as before.`);
  }
  return [...said, ...(unread.length ? [`Not everything could be checked: ${listNames(unread, 8)} could not be read, and may still use ${things.length === 1 ? "it" : "one of them"}.`] : [])];
}
