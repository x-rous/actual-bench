import { markOf, type KeptEntry } from "@/lib/period-close/model";
import { changesOf, countsOf, olderChanges } from "./watch";

const e = (id: string, amount: number, more: { date?: string; account?: string; category?: string | null } = {}): KeptEntry => [id, more.date ?? "2026-10-05", amount, more.account ?? "a", more.category === undefined ? "food" : more.category];

it("marks a month by its entries, so a date or two amounts that cancel out are noticed", () => {
  const mark = markOf([e("x", -500), e("y", 900, { category: null })]);
  expect(markOf([e("y", 900, { category: null }), e("x", -500)])).toBe(mark);
  for (const other of [[], [e("x", -500)], [e("x", -500, { date: "2026-10-06" }), e("y", 900, { category: null })], [e("x", -600), e("y", 1_000, { category: null })], [e("x", -500, { category: "fun" }), e("y", 900, { category: null })]]) expect(markOf(other)).not.toBe(mark);
});

it("tells what was added, removed, changed and moved to another month, with what it does to the month", () => {
  const moved = e("m", -300, { date: "2026-11-02" });
  const changes = changesOf([e("same", -100), e("c", -200), e("m", -300), e("gone", -400)], [e("same", -100), e("c", -250), e("new", -50)], new Map([["m", moved]]));
  expect(Object.fromEntries(changes.map((c) => [c.id, c.kind]))).toEqual({ c: "changed", new: "added", m: "moved", gone: "removed" });
  expect(countsOf(changes)).toEqual({ added: 1, removed: 2, changed: 1, netMinor: -50 - 50 + 300 + 400 });
});

it("finds a balance that an older entry changed, and not one the month itself explains", () => {
  const changes = changesOf([e("c", -200)], [e("c", -250)], new Map());
  expect(olderChanges([["a", 1_000]], new Map([["a", 950]]), changes)).toEqual([]);
  expect(olderChanges([["a", 1_000]], new Map([["a", 940]]), changes)).toEqual([{ account: "a", minor: -10 }]);
  // An entry that went to an earlier month is counted there now, one that went to a later month is not.
  // One that came from an earlier month is missing there now, though the closing balance is the same.
  expect(olderChanges([["a", 1_000]], new Map([["a", 1_000]]), changesOf([], [e("m", -300)], new Map()))).toEqual([{ account: "a", minor: 300 }]);
  const to = (date: string) => changesOf([e("m", -300)], [], new Map([["m", e("m", -300, { date })]]));
  expect(olderChanges([["a", 1_000]], new Map([["a", 1_000]]), to("2026-09-30"))).toEqual([{ account: "a", minor: -300 }]);
  expect(olderChanges([["a", 1_000]], new Map([["a", 1_050]]), to("2026-09-30"))).toEqual([{ account: "a", minor: -250 }]);
  expect(olderChanges([["a", 1_000]], new Map([["a", 1_300]]), to("2026-11-01"))).toEqual([]);
});
