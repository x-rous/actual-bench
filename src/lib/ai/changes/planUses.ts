import { listNames } from "@/lib/ai/tools/shared";
import type { Account, Rule, Schedule } from "@/types/entities";
import { plural, type ChangeReader } from "./directory";

/** What still points at something that is to be deleted: Actual lets it go without a word, and the rule, plan or card is then broken. */

type Thing = { id: string; name: string; /** Its category goes to another one. Actual then follows in rules, and Bench's own pages do not. */ movedOn?: boolean };

export async function usesOf({ state, bench }: ChangeReader, things: readonly Thing[]): Promise<string[]> {
  if (!things.length) return [];
  const rules = (await state.entities("rule")) as Rule[], schedules = (await state.entities("schedule")) as Schedule[], said: string[] = [];
  const accounts = new Map(((await state.entities("account")) as Account[]).map((a) => [a.id, a.name]));
  let pages: { what: string; name: string; text: string }[] = [], unread = false;
  if (bench) {
    try {
      const { cards } = await bench.cards(), plans = await bench.plans(), { assets } = await bench.registry(), debts = await bench.debts();
      pages = [
        ...cards.map((c) => ({ what: "credit card", name: accounts.get(c.accountId) ?? "without a name", text: JSON.stringify(c) })), ...plans.map((p) => ({ what: "cashflow plan", name: p.document.name, text: JSON.stringify(p.document) })),
        ...assets.map((a) => ({ what: "asset", name: a.name, text: JSON.stringify(a) })), ...(await Promise.all(debts.map(async (d) => ({ what: "loan", name: d.name, text: JSON.stringify([d, (await bench.loan(d.id))?.tracking ?? null]) })))),
      ];
    } catch { unread = true; }
  }
  for (const { id, name, movedOn } of things) {
    // Ids are unique across the budget, so where one is found it is this one.
    const has = (value: unknown) => JSON.stringify(value).includes(`"${id}"`), inRules = movedOn ? [] : rules.filter((r) => has([r.conditions, r.actions]) && !r.actions.some((a) => a.op === "link-schedule")), due = schedules.filter((s) => !s.completed && (s.accountId === id || s.payeeId === id)), onPages = pages.filter((p) => p.text.includes(`"${id}"`));
    const parts = [inRules.length ? plural(inRules.length, "rule") : null, due.length ? `${plural(due.length, "schedule")} (${listNames(due.map((s) => s.name?.trim() || "without a name"), 5)})` : null, ...onPages.map((p) => `the ${p.what} ${p.name}`)].filter((p) => p !== null);
    if (parts.length) said.push(`"${name}" is still used by ${listNames(parts, 12)}. ${parts.length === 1 && inRules.length !== 1 && !due.length ? "It" : "They"} will no longer work as before.`);
  }
  return [...said, ...(unread ? ["Whether Bench's own pages still use it could not be read."] : [])];
}
