/** What was left of a month when its page was last open, for the home page, which does not run the checks itself. Only numbers, kept in this browser. */
type LastLook = { month: string; left: number; at: number };
const keyOf = (budget: string, what: "look" | "later") => `actual-bench:monthly-close:${what}:${budget}`;
const read = (key: string): unknown => { try { return JSON.parse(localStorage.getItem(key) ?? "null"); } catch { return null; } };
// Without a place to keep it, the home page only says less.
const write = (key: string, value: unknown) => { try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* nothing to do */ } };

export function lastLook(budget: string, month: string): LastLook | null {
  const kept = read(keyOf(budget, "look")) as Partial<LastLook> | null;
  return kept?.month === month && typeof kept.left === "number" && typeof kept.at === "number" ? (kept as LastLook) : null;
}
export const keepLook = (budget: string, look: LastLook | null) => write(keyOf(budget, "look"), look);
/** The user does not want to be reminded of this month. */
export const isPutOff = (budget: string, month: string) => read(keyOf(budget, "later")) === month;
export const putOff = (budget: string, month: string) => write(keyOf(budget, "later"), month);
