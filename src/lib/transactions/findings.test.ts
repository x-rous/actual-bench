import type { Account, Schedule } from "@/types/entities";
import { findFindings, findingsFor, openFindings, type Finding } from "./findings";
import type { LedgerEntry } from "./ledger";

const accounts = new Map([["bank", "Bank"], ["savings", "Savings"]].map(([id, name]) => [id, { id, name, offBudget: false, closed: false } as unknown as Account]));
let n = 0;
const entry = (date: string, amountMinor: number, more: Partial<LedgerEntry> = {}): LedgerEntry => { const accountId = more.accountId ?? "bank"; return { id: `t${(n += 1)}`, accountId, accountName: accounts.get(accountId)!.name, date, amountMinor, payeeId: "shop", payeeName: "Shop", categoryId: "food", categoryName: "Food", notes: null, transferId: null, cleared: true, reconciled: false, scheduleId: null, importedPayee: null, imported: false, isParent: false, parentId: null, matched: true, lines: [], ...more }; };
const find = (entries: LedgerEntry[], schedules: Schedule[] = []) => findFindings({ entries, accounts, schedules, payeeName: () => "Rent", today: "2026-12-10" });
const kinds = (found: Finding[]) => found.map((f) => f.detector);

describe("findings", () => {
  it("finds a pair once, and leaves two payments the bank sent alone", () => {
    const [found, ...more] = find([entry("2026-12-01", -1200, { imported: true }), entry("2026-12-03", -1200)]);
    expect(more).toEqual([]);
    expect([found.detector, found.entryIds.length]).toEqual(["duplicate", 2]);
    expect(find([entry("2026-12-01", -1200, { imported: true }), entry("2026-12-03", -1200, { imported: true })])).toEqual([]);
    expect(find([entry("2026-12-01", -1200), entry("2026-12-05", -1200)])).toEqual([]);
    expect(find([entry("2026-12-01", -1200), entry("2026-12-01", -1200, { payeeId: "other", payeeName: "Other" })])).toEqual([]);
  });
  it("leaves a payee alone that takes the same amount often, unless one was typed next to one from the bank", () => {
    const coffee = [entry("2026-11-01", -450), entry("2026-11-20", -450), entry("2026-12-01", -450), entry("2026-12-02", -450)];
    expect(find(coffee)).toEqual([]);
    expect(kinds(find([...coffee.slice(0, 3), entry("2026-12-02", -450, { imported: true })]))).toEqual(["duplicate"]);
  });
  it("says once that a transfer was entered twice, and decides about both accounts together", () => {
    const side = (id: string, transferId: string, date: string, amountMinor: number, accountId: string, payeeId: string) => entry(date, amountMinor, { id, transferId, accountId, payeeId });
    const [found, ...more] = find([side("a1", "b1", "2026-12-01", -500, "bank", "to-savings"), side("a2", "b2", "2026-12-02", -500, "bank", "to-savings"), side("b1", "a1", "2026-12-01", 500, "savings", "to-bank"), side("b2", "a2", "2026-12-02", 500, "savings", "to-bank")]);
    expect(more).toEqual([]); expect(found.entryIds).toEqual(["a1", "a2"]); expect(found.twin?.key).toBe("duplicate:b1+b2");
    // What was put away in the other account before stays away.
    expect(openFindings([found], [{ ...found.twin!, state: "dismissed", until: null }], "2026-12-10")).toEqual([]);
    // Decided about in both, it is open again as soon as one side is another.
    const both = [found, found.twin!].map(({ key, fingerprint }) => ({ key, fingerprint, state: "dismissed" as const, until: null })); expect(openFindings([found], both, "2026-12-10")).toEqual([]);
    expect(openFindings([{ ...found, fingerprint: "new" }], both, "2026-12-10")).toHaveLength(1); expect(openFindings([{ ...found, twin: { ...found.twin!, fingerprint: "new" } }], both, "2026-12-10")).toHaveLength(1);
  });
  it("finds the two sides of a transfer only with something to go by", () => {
    const out = entry("2026-12-01", -50000, { payeeId: "a", payeeName: "To savings" }), into = entry("2026-12-02", 50000, { accountId: "savings", payeeId: "b", payeeName: "Incoming" });
    expect(kinds(find([out, into]))).toEqual(["transfer"]);
    expect(find([{ ...out, payeeName: "Laptop" }, into])).toEqual([]);
    expect(find([{ ...out, transferId: into.id }, { ...into, transferId: out.id }])).toEqual([]);
  });
  it("tells a price change from an unusual amount", () => {
    const monthly = ["2026-08-30", "2026-09-30", "2026-10-30"].map((d) => entry(d, -3999));
    const [price] = find([...monthly, entry("2026-11-29", -4999)]);
    expect([price.detector, price.evidence]).toEqual(["price", expect.stringContaining("10.00 more, about 25.0%")]);
    const often = ["2026-10-01", "2026-10-04", "2026-10-09", "2026-10-15", "2026-10-20"].map((d, i) => entry(d, -2000 - i));
    expect(kinds(find([...often, entry("2026-11-20", -9000)]))).toEqual(["amount"]);
    expect(find([...often.slice(1), entry("2026-11-20", -9000)])).toEqual([]);
  });
  it("finds a split that does not add up, a schedule that was missed and what was never cleared", () => {
    const split = entry("2026-12-01", -10000, { isParent: true }), line = (amountMinor: number) => ({ ...entry("2026-12-01", amountMinor), parentId: split.id });
    expect(find([{ ...split, lines: [line(-7000), line(-3000)] }])).toEqual([]);
    expect(find([{ ...split, lines: [line(-7000), line(-2999)] }])[0].evidence).toContain("-0.01 is not in any line");
    expect(kinds(find([], [{ id: "s", nextDate: "2026-12-01", completed: false } as unknown as Schedule, { id: "s2", nextDate: "2026-12-08", completed: false } as unknown as Schedule]))).toEqual(["schedule"]);
    expect(kinds(find([entry("2026-10-01", -100, { cleared: false }), entry("2026-10-20", -200, { payeeId: "x" })]))).toEqual(["uncleared"]);
    expect(find([entry("2026-10-01", -100, { cleared: false }), entry("2026-10-20", -200, { cleared: false, payeeId: "x" })])).toEqual([]);
  });
  it("opens a finding again when an amount it rests on changes, not for a note", () => {
    const monthly = ["2026-08-30", "2026-09-30", "2026-10-30"].map((d) => entry(d, -3999)), rise = entry("2026-11-29", -4999), of = (earlier: number) => find([...monthly.map((e) => ({ ...e, amountMinor: earlier })), rise])[0].fingerprint;
    expect(of(-3999)).not.toBe(of(-3000));
    const often = ["2026-10-01", "2026-10-04", "2026-10-09", "2026-10-15", "2026-10-20"].map((d) => entry(d, -2000)), big = entry("2026-11-20", -9000), kept = (earlier: LedgerEntry[]) => { const found = find([...earlier, big]).filter((f) => f.detector === "amount"); expect(found).toHaveLength(1); return found[0].fingerprint; };
    expect(kept([{ ...often[0], amountMinor: -2100 }, ...often.slice(1)])).not.toBe(kept(often));
    // One that is about to leave the year that is looked at has no part in it.
    expect(kept([entry("2025-12-20", -2000), ...often])).toBe(kept(often));
    const whole = entry("2026-12-01", -10000, { isParent: true }), line = { ...entry("2026-12-01", -7000), parentId: whole.id }, sum = (l: object) => find([{ ...whole, lines: [{ ...line, ...l }] }])[0].fingerprint;
    expect(sum({ amountMinor: -6000 })).not.toBe(sum({})); expect(sum({ notes: "x", categoryId: null })).toBe(sum({}));
  });
  it("keeps what was put away until its day comes or what it rests on changes", () => {
    const pair = [entry("2026-12-01", -1200), entry("2026-12-03", -1200)], [f] = find(pair);
    const dismissed = { key: f.key, state: "dismissed" as const, fingerprint: f.fingerprint, until: null };
    expect(openFindings([f], [dismissed], "2026-12-10")).toEqual([]);
    expect(openFindings(find([{ ...pair[0], notes: "looked at", categoryId: "fun" }, pair[1]]), [dismissed], "2026-12-10")).toEqual([]);
    expect(openFindings(find([{ ...pair[0], date: "2026-12-02" }, pair[1]]), [dismissed], "2026-12-10")).toHaveLength(1);
    const later = { ...dismissed, state: "deferred" as const, until: "2026-12-15" };
    expect([openFindings([f], [later], "2026-12-14").length, openFindings([f], [later], "2026-12-15").length]).toEqual([0, 1]);
  });
});

it("keeps what takes the place of a finding that was asked for", () => {
  const asked = findingsFor(["duplicate:a+b"]), of = (detector: Finding["detector"], ...entryIds: string[]) => asked({ detector, entryIds, key: `${detector}:${entryIds.join("+")}` });
  expect([of("duplicate", "a", "b"), of("duplicate", "b", "c"), of("duplicate", "c", "d"), of("transfer", "b", "c")]).toEqual([true, true, false, false]);
});
