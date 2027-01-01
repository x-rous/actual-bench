import type { ChangeCounts, KeptEntry } from "@/lib/period-close/model";

export type Change = { id: string; kind: "added" | "removed" | "moved" | "changed"; was: KeptEntry | null; now: KeptEntry | null };
/** What is different in the month, entry by entry. `elsewhere` are entries that left the month and are still in Actual. */
export function changesOf(before: readonly KeptEntry[], now: readonly KeptEntry[], elsewhere: ReadonlyMap<string, KeptEntry>): Change[] {
  const was = new Map(before.map((e) => [e[0], e])), is = new Map(now.map((e) => [e[0], e])), found: Change[] = [];
  for (const e of now) { const old = was.get(e[0]); if (!old) found.push({ id: e[0], kind: "added", was: null, now: e }); else if (old.some((v, i) => v !== e[i])) found.push({ id: e[0], kind: "changed", was: old, now: e }); }
  for (const e of before) if (!is.has(e[0])) { const at = elsewhere.get(e[0]) ?? null; found.push({ id: e[0], kind: at ? "moved" : "removed", was: e, now: at }); }
  const dayOf = (c: Change) => (c.was ?? c.now)![1];
  return found.sort((a, b) => dayOf(b).localeCompare(dayOf(a)) || a.id.localeCompare(b.id));
}
/** What a change does to the month: an entry that went to another one counts here no more. */
export const effectOf = (c: Change) => (c.kind === "moved" ? 0 : c.now?.[2] ?? 0) - (c.was?.[2] ?? 0);
export const countsOf = (changes: readonly Change[]): ChangeCounts => ({
  added: changes.filter((c) => c.kind === "added").length, removed: changes.filter((c) => c.kind === "removed" || c.kind === "moved").length, changed: changes.filter((c) => c.kind === "changed").length, netMinor: changes.reduce((n, c) => n + effectOf(c), 0),
});
/** By how much the entries from before the month differ, by account: what the change of the closing balance leaves beside the entries of the month. An entry that came into the month from an earlier one is missing there, also where the closing balance is the same. */
export function olderChanges(before: readonly (readonly [string, number])[], now: ReadonlyMap<string, number>, changes: readonly Change[]): { account: string; minor: number }[] {
  const explained = new Map<string, number>(), add = (e: KeptEntry, sign: number) => explained.set(e[3], (explained.get(e[3]) ?? 0) + sign * e[2]);
  for (const c of changes) { if (c.was) add(c.was, -1); if (c.now && c.kind !== "moved") add(c.now, 1); }
  return before.map(([account, minor]) => ({ account, minor: (now.get(account) ?? 0) - minor - (explained.get(account) ?? 0) })).filter((d) => d.minor !== 0);
}
export const changeWords = ({ added, removed, changed }: ChangeCounts) => [added && `${added} added`, removed && `${removed} removed`, changed && `${changed} changed`].filter(Boolean).join(", ");
