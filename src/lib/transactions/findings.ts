import { formatAmount } from "@/features/assets-debt/lib/money";
import type { Account, Schedule } from "@/types/entities";
import type { LedgerEntry } from "./ledger";

/**
 * What in the ledger deserves a look. Worked out from the entries alone, without a model and without knowing about any page, so other
 * features can show the same findings with the same keys. Nothing here changes anything.
 */

export const DETECTORS = ["duplicate", "transfer", "uncleared", "split", "amount", "price", "schedule"] as const;
export type Detector = (typeof DETECTORS)[number];
export const DETECTOR_LABEL: Record<Detector, string> = { duplicate: "Possible duplicates", transfer: "Unlinked transfers", uncleared: "Not cleared for long", split: "Splits that do not add up", amount: "Unusual amounts", price: "Price changes", schedule: "Missed schedules" };

export type Finding = {
  /** The same as long as it is about the same entries, so what was decided about it is found again. */ key: string;
  detector: Detector; title: string; /** What it rests on, in one sentence. */ evidence: string;
  /** The entries it is about, the one to look at first. */ entryIds: string[]; accountIds: string[]; date: string; amountMinor: number;
  /** What it was decided on: when this changes, a finding that was put away comes back. Notes and categories are not in it. */ fingerprint: string;
  scheduleId?: string;
  /** The amounts and days behind the evidence, to draw it: `usual` and `highest` of what came before, `was` the last time, `lines` what a split adds up to. */ facts?: { usual?: number; highest?: number; was?: number; lines?: number; days?: number };
  /** The same thing seen from the other account of a transfer. What is decided about one is decided about both. */ twin?: { key: string; fingerprint: string };
};
/** How far back the entries that are checked go. */
export const CHECKED_DAYS = 365;
/** Days and counts the checks go by. */
export const LIMITS = { apartDays: 3, unclearedDays: 30, unusualDays: 60, unusualTimes: 3, sample: 5, unusualMinor: 2_000, graceDays: 3, /** From so many of one amount a year on, a payee simply takes it often. */ often: 3 };

const DAY = 86_400_000;
const daysBetween = (a: string, b: string) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / DAY);
const show = (minor: number) => formatAmount(minor, 2);
/** Of values in order. */
const median = (s: readonly number[]) => { const at = Math.floor(s.length / 2); return s.length % 2 ? s[at] : Math.round((s[at - 1] + s[at]) / 2); };
/** Where a value belongs, or is, in values that are in order. */
function placeOf(sorted: readonly number[], value: number): number {
  let low = 0, high = sorted.length;
  while (low < high) { const mid = (low + high) >> 1; if (sorted[mid] < value) low = mid + 1; else high = mid; }
  return low;
}
/** A long list in a few letters, to see whether it changed. */
function digest(text: string): string {
  let a = 0x811c9dc5, b = 0x9e3779b9;
  for (let i = 0; i < text.length; i++) { const c = text.charCodeAt(i); a = Math.imul(a ^ c, 0x01000193); b = Math.imul(b ^ c, 0x5bd1e995); b ^= b >>> 15; }
  return (a >>> 0).toString(36) + (b >>> 0).toString(36);
}
function push<K>(groups: Map<K, LedgerEntry[]>, key: K, e: LedgerEntry): void { const group = groups.get(key); if (group) group.push(e); else groups.set(key, [e]); }
const words = (text: string | null | undefined) => (text ?? "").toLocaleLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
const finding = (detector: Detector, entries: LedgerEntry[], title: string, evidence: string, /** Other amounts it rests on. */ basis: readonly number[] = []): Finding => ({
  key: `${detector}:${entries.map((e) => e.id).sort().join("+")}`, detector, title, evidence, entryIds: entries.map((e) => e.id), accountIds: [...new Set(entries.map((e) => e.accountId))],
  date: entries.map((e) => e.date).sort().at(-1)!, amountMinor: entries[0].amountMinor, fingerprint: entries.map((e) => [e.id, e.date, e.amountMinor, e.accountId, e.cleared, ...e.lines.map((l) => l.amountMinor).sort((a, b) => a - b)].join("|")).sort().join(";") + (basis.length ? `;${digest(basis.join(","))}` : ""),
});
const nameOf = (e: LedgerEntry) => e.payeeName || e.importedPayee || "No payee";

function duplicates(entries: readonly LedgerEntry[]): Finding[] {
  const groups = new Map<string, LedgerEntry[]>(), found: Finding[] = [];
  for (const e of entries) if (e.amountMinor && !e.scheduleId) push(groups, `${e.accountId}|${e.amountMinor}`, e);
  for (const group of groups.values()) {
    const rows = [...group].sort((a, b) => a.date.localeCompare(b.date)), used = new Set<string>(), whoOf = (e: LedgerEntry) => e.payeeId ?? words(e.importedPayee), times = new Map<string, number>();
    for (const e of rows) times.set(whoOf(e), (times.get(whoOf(e)) ?? 0) + 1);
    rows.forEach((a, i) => {
      if (used.has(a.id)) return;
      const b = rows.slice(i + 1).find((x) => !used.has(x.id) && daysBetween(a.date, x.date) <= LIMITS.apartDays && !(a.transferId && x.transferId && a.payeeId !== x.payeeId) &&
        // Two entries the bank itself sent are two payments.
        !(a.imported && x.imported) &&
        // The same coffee every other day is not a mistake. One typed by hand next to one from the bank still can be.
        (a.imported !== x.imported || times.get(whoOf(a))! < LIMITS.often) && ((a.payeeId && a.payeeId === x.payeeId) || (words(a.importedPayee) && words(a.importedPayee) === words(x.importedPayee))));
      if (!b) return;
      used.add(a.id); used.add(b.id);
      const apart = daysBetween(a.date, b.date);
      found.push(finding("duplicate", [a, b], nameOf(a), `Two entries of ${show(a.amountMinor)} in ${a.accountName}, ${apart ? `${apart} ${apart === 1 ? "day" : "days"} apart` : "on the same day"}, with the same ${a.payeeId && a.payeeId === b.payeeId ? "payee" : "text from the bank"}.`));
    });
  }
  return onceEach(found, entries);
}
/** A transfer that was entered twice is there twice in both accounts. It is said once, for the account the money left. */
function onceEach(found: Finding[], entries: readonly LedgerEntry[]): Finding[] {
  const byId = new Map(entries.map((e) => [e.id, e])), key = (ids: readonly string[]) => [...ids].sort().join("+"), by = new Map(found.map((f) => [key(f.entryIds), f]));
  return found.flatMap((f) => {
    const others = f.entryIds.map((id) => byId.get(id)?.transferId ?? ""), twin = others.every(Boolean) ? by.get(key(others)) : undefined;
    return !twin || twin === f ? [f] : f.amountMinor < 0 ? [{ ...f, twin: { key: twin.key, fingerprint: twin.fingerprint } }] : [];
  });
}

function transfers(entries: readonly LedgerEntry[], accounts: ReadonlyMap<string, Account>): Finding[] {
  const free = entries.filter((e) => !e.transferId && !e.isParent && e.amountMinor && !accounts.get(e.accountId)?.closed), into = new Map<number, LedgerEntry[]>(), found: Finding[] = [];
  for (const e of free) if (e.amountMinor > 0) push(into, e.amountMinor, e);
  const named = (e: LedgerEntry, other: LedgerEntry) => { const text = words(`${e.payeeName ?? ""} ${e.importedPayee ?? ""} ${e.notes ?? ""}`), account = words(accounts.get(other.accountId)?.name ?? other.accountName); return /\b(transfer|xfer|trf|card payment|repayment|top up)\b/.test(text) || (account.length > 2 && ` ${text} `.includes(` ${account} `)); };
  const fits = (out: LedgerEntry) => (into.get(0 - out.amountMinor) ?? []).filter((e) => e.accountId !== out.accountId && Math.abs(daysBetween(out.date, e.date)) <= LIMITS.apartDays && (named(out, e) || named(e, out)));
  for (const out of free) {
    if (out.amountMinor >= 0) continue;
    const sides = fits(out);
    if (!sides.length) continue;
    const [side] = [...sides].sort((a, b) => Math.abs(daysBetween(out.date, a.date)) - Math.abs(daysBetween(out.date, b.date)));
    found.push(finding("transfer", [out, side], `${out.accountName} to ${side.accountName}`, `${show(0 - out.amountMinor)} left ${out.accountName} on ${out.date} and came into ${side.accountName} on ${side.date}, and the two are not linked.${sides.length > 1 ? ` ${sides.length} entries could be the other side, so compare them first.` : ""}`));
  }
  const seen = new Set<string>();
  return found.filter((f) => !f.entryIds.some((id) => seen.has(id)) && (f.entryIds.forEach((id) => seen.add(id)), true));
}

function uncleared(entries: readonly LedgerEntry[], today: string): Finding[] {
  // An account in which nothing later is cleared is one where nobody clears.
  const last = new Map<string, string>();
  for (const e of entries) if (e.cleared && e.date > (last.get(e.accountId) ?? "")) last.set(e.accountId, e.date);
  return entries.filter((e) => !e.cleared && e.date <= today && daysBetween(e.date, today) > LIMITS.unclearedDays && (last.get(e.accountId) ?? "") > e.date)
    .map((e) => ({ ...finding("uncleared", [e], nameOf(e), `Not cleared for ${daysBetween(e.date, today)} days, while later entries in ${e.accountName} are.`), facts: { days: daysBetween(e.date, today) } }));
}

const splits = (entries: readonly LedgerEntry[]) => entries.filter((e) => e.isParent && e.lines.reduce((s, l) => s + l.amountMinor, 0) !== e.amountMinor)
  .map((e) => { const sum = e.lines.reduce((s, l) => s + l.amountMinor, 0); return { ...finding("split", [e], nameOf(e), `The lines add up to ${show(sum)}, and the entry is ${show(e.amountMinor)}: ${show(e.amountMinor - sum)} is not in any line.`), facts: { lines: sum } }; });

/** Amounts out of line with what the same payee took before, and regular ones that took another amount. */
function amounts(entries: readonly LedgerEntry[], today: string): Finding[] {
  const byPayee = new Map<string, LedgerEntry[]>(), found: Finding[] = [];
  for (const e of entries) if (e.payeeId && !e.transferId && e.amountMinor < 0) push(byPayee, e.payeeId, e);
  for (const group of byPayee.values()) {
    const rows = [...group].sort((a, b) => a.date.localeCompare(b.date)), before: number[] = [];
    let first = 0;
    rows.forEach((e, i) => {
      if (i) { const value = 0 - rows[i - 1].amountMinor; before.splice(placeOf(before, value), 0, value); }
      // Always as far back from the entry itself, so that a day going by changes nothing about it.
      for (; first < i && daysBetween(rows[first].date, e.date) > CHECKED_DAYS - LIMITS.unusualDays; first++) before.splice(placeOf(before, 0 - rows[first].amountMinor), 1);
      if (daysBetween(e.date, today) > LIMITS.unusualDays || e.date > today) return;
      const now = 0 - e.amountMinor, last = rows.slice(Math.max(0, i - 3), i);
      const monthly = last.length === 3 && [...last, e].every((r, n, all) => { if (!n) return true; const gap = daysBetween(all[n - 1].date, r.date); return gap >= 25 && gap <= 35; }), was = i ? 0 - rows[i - 1].amountMinor : 0;
      if (monthly && last.every((r) => 0 - r.amountMinor === was) && now !== was) {
        found.push({ facts: { was }, ...finding("price", [e], nameOf(e), `It was ${show(was)} the last ${last.length} times and is ${show(now)} now: ${show(Math.abs(now - was))} ${now > was ? "more" : "less"}, about ${((Math.abs(now - was) / was) * 100).toFixed(1)}%.`, last.map((r) => r.amountMinor)) }); return;
      }
      if (before.length < LIMITS.sample) return;
      const usual = median(before), highest = before[before.length - 1];
      if (now >= usual * LIMITS.unusualTimes && now - usual >= LIMITS.unusualMinor && now > highest) found.push({ facts: { usual, highest }, ...finding("amount", [e], nameOf(e), `${show(now)}, where the ${before.length} entries before it are usually around ${show(usual)}, at most ${show(highest)}.`, before) });
    });
  }
  return found;
}

const schedules = (list: readonly Schedule[], names: { payee: (id: string) => string }, today: string): Finding[] => list.flatMap((s) => {
  if (s.completed || !s.nextDate || daysBetween(s.nextDate, today) <= LIMITS.graceDays) return [];
  const name = s.name?.trim() || (s.payeeId ? names.payee(s.payeeId) : "A schedule without a name");
  // There is no entry to point at: the schedule and the day it was due stand for it.
  return [{ key: `schedule:${s.id}:${s.nextDate}`, detector: "schedule" as const, title: name, evidence: `Due on ${s.nextDate}, ${daysBetween(s.nextDate, today)} days ago, and no entry has been linked to it.`, entryIds: [], accountIds: s.accountId ? [s.accountId] : [], date: s.nextDate, amountMinor: 0, fingerprint: s.nextDate, scheduleId: s.id, facts: { days: daysBetween(s.nextDate, today) } }];
});

export function findFindings({ entries, accounts, schedules: list, payeeName, today }: { /** All entries of the time looked at, splits whole. */ entries: readonly LedgerEntry[]; accounts: ReadonlyMap<string, Account>; schedules: readonly Schedule[]; payeeName: (id: string) => string; today: string }): Finding[] {
  return [...splits(entries), ...duplicates(entries), ...transfers(entries, accounts), ...schedules(list, { payee: payeeName }, today), ...amounts(entries, today), ...uncleared(entries, today)];
}

/** What was decided about a finding. */
export type Decision = { key: string; state: "dismissed" | "deferred"; fingerprint: string; until: string | null };
/** Those that are open: never decided about, put off until a day that has come, or changed since. */
export function openFindings(findings: readonly Finding[], decisions: readonly Decision[], today: string): Finding[] {
  const by = new Map(decisions.map((d) => [d.key, d]));
  const holds = (f: { key: string; fingerprint: string }) => { const d = by.get(f.key); return !!d && d.fingerprint === f.fingerprint && !(d.state === "deferred" && !!d.until && d.until <= today); };
  // Decided about in one of the two accounts of a transfer is enough, unless what was decided about in the other has changed since.
  const changed = (f: { key: string; fingerprint: string }) => { const d = by.get(f.key); return !!d && d.fingerprint !== f.fingerprint; };
  return findings.filter((f) => { const sides = f.twin ? [f, f.twin] : [f]; return sides.some(changed) || !sides.some(holds); });
}

/** Whether a finding is one of those asked for by key, or has taken the place of one: without A, the pair A and B can become B and C. */
export function findingsFor(keys: readonly string[]): (f: Pick<Finding, "key" | "detector" | "entryIds">) => boolean {
  const asked = new Set(keys), entries = new Set(keys.flatMap((key) => { const at = key.indexOf(":"); return key.slice(at + 1).split("+").map((id) => `${key.slice(0, at)}:${id}`); }));
  return (f) => asked.has(f.key) || f.entryIds.some((id) => entries.has(`${f.detector}:${id}`));
}
