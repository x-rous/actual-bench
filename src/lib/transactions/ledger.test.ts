import { buildSearchFilter, emptyFilterState, emptyPicks, UNCATEGORIZED } from "@/components/transactions/transactionPickerQuery";
import { runQuery } from "@/lib/api/query";
import type { ConnectionInstance } from "@/store/connection";
import { fetchEntries, fetchLedgerPage, fetchLedgerTotals, ledgerConstraints, parseLedger, splitsWithText, type LedgerFilter } from "./ledger";

jest.mock("@/lib/api/query", () => ({ ...jest.requireActual("@/lib/api/query"), runQuery: jest.fn() }));
const run = jest.mocked(runQuery), connection = { id: "c" } as ConnectionInstance;
const filter = (more: Partial<LedgerFilter> = {}): LedgerFilter => ({ base: emptyFilterState(), picks: emptyPicks(), bank: "any", scope: "all", closed: false, uncategorized: false, scheduled: false, ...more });
const raw = (id: string, amount: number, more: object = {}) => ({ id, date: "2026-11-03", amount, account: "bank", "account.name": "Bank", payee: "shop", "payee.name": "Shop", category: "food", "category.name": "Food", ...more });
const split = raw("p", -10_000, { is_parent: true, cleared: true, category: null, subtransactions: [raw("a", -7_000, { _unmatched: true }), raw("b", -3_000, { category: "fun", notes: "#gift" })] });
beforeEach(() => run.mockReset());

it("shows a split once, with all its lines and which of them match", () => {
  const [entry, ...more] = parseLedger({ data: [split] });
  expect(more).toEqual([]);
  expect([entry.amountMinor, entry.isParent, entry.matched]).toEqual([-10_000, true, false]);
  // A line has the state of its split.
  expect(entry.lines.map((l) => [l.id, l.parentId, l.matched, l.cleared])).toEqual([["a", "p", false, true], ["b", "p", true, true]]);
});

it("does not take an answer it cannot read for an empty list", () => {
  expect(() => parseLedger({})).toThrow("could not be read");
  expect(parseLedger({ data: [raw("x", 1.5)] })).toEqual([]);
});

it("tests the filter on the lines, never on the split itself", async () => {
  run.mockResolvedValue({ data: [split] });
  const page = await fetchLedgerPage(connection, emptyFilterState(), ledgerConstraints(filter({ bank: "uncleared" })), { key: "payee", direction: "asc" }, "2026-12-01", 200);
  const query = (run.mock.calls[0][1] as { ActualQLquery: Record<string, unknown> }).ActualQLquery;
  expect(query).toMatchObject({ options: { splits: "grouped" }, limit: 200, offset: 200, orderBy: [{ "payee.name": "asc" }, { date: "desc" }, { sort_order: "desc" }, { id: "desc" }] });
  expect((query.filter as { $and: object[] }).$and[0]).toEqual({ is_parent: false });
  expect(JSON.stringify(query.filter)).toContain('{"cleared":false}');
  expect(page.fetched).toBe(1);
});

it("tests tags again on what came back, and leaves out a split none of whose lines has them", async () => {
  run.mockResolvedValue({ data: [split, raw("x", -5, { notes: "#gifts" })] });
  const state = emptyFilterState({ tags: { names: ["#gift"], match: "any", none: false, not: false } });
  expect((await fetchLedgerPage(connection, state, {}, { key: "date", direction: "desc" }, "2026-12-01", 0)).entries.map((e) => e.id)).toEqual(["p"]);
});

it("adds up the lines, and counts a split once", async () => {
  run.mockResolvedValueOnce({ data: [{ total: 500, n: 1 }] }).mockResolvedValueOnce({ data: [{ total: -13_000, n: 3 }] }).mockResolvedValueOnce({ data: [{ parent_id: "p", n: 2 }] });
  expect(await fetchLedgerTotals(connection, emptyFilterState(), {}, "2026-12-01")).toEqual({ inMinor: 500, outMinor: -13_000, lines: 4, entries: 3 });
});

it("shows a closed account when it is asked for by name, and otherwise not", () => {
  expect(ledgerConstraints(filter()).where).toEqual({ "account.closed": false });
  expect(ledgerConstraints(filter({ base: emptyFilterState({ accounts: { ids: ["old"], not: false } }) })).where).toBeUndefined();
  expect(ledgerConstraints(filter({ closed: true, scope: "off" }), { where: { id: "x" } }).where).toEqual({ $and: [{ "account.offbudget": true }, { id: "x" }] });
});

it("takes Uncategorized in the Category filter for what needs a category, except in a list from another page", () => {
  const filter = { base: emptyFilterState({ categories: { ids: [], not: false, uncategorized: true } }), picks: emptyPicks(), bank: "any", scope: "all", closed: true, uncategorized: false, scheduled: false } as LedgerFilter;
  const asked = (given = {}) => JSON.stringify(buildSearchFilter(filter.base, ledgerConstraints(filter, given), "2026-12-01"));
  expect(asked()).toContain(JSON.stringify(UNCATEGORIZED)); expect(asked({ anyWithoutCategory: true })).not.toContain("account.offbudget");
});
it("looks for the words of a search in the split itself too", async () => {
  run.mockResolvedValue({ data: [{ id: "p" }] });
  expect(await splitsWithText(connection, " ")).toEqual([]);
  expect(await splitsWithText(connection, "-100")).toEqual(["p"]);
  expect(JSON.stringify(run.mock.calls[0][1])).toContain('{"amount":-10000}');
});

it("takes a search with % or _ as it was typed, and keeps lines whose split has it", async () => {
  const others = { data: Array.from({ length: 2_000 }, (_, i) => ({ id: `o${i}`, notes: "other" })) };
  for (let i = 0; i < 6; i++) run.mockResolvedValueOnce(others);
  run.mockResolvedValue({ data: [{ id: "p", notes: "50%_off" }, { id: "q", notes: "50 pens" }, { id: "r", notes: null, "payee.name": "50%_OFF shop" }] });
  expect(await splitsWithText(connection, "50%_off")).toEqual(["p", "r"]);
  run.mockResolvedValue({ data: [split, raw("x", -5, { notes: "50 xx off" })] });
  const state = emptyFilterState({ search: "50%_off" }), page = (more: object) => fetchLedgerPage(connection, state, more, { key: "date", direction: "desc" }, "2026-12-01", 0).then((p) => p.entries.map((e) => e.id));
  expect([await page({ searchParentIds: ["p"] }), await page({})]).toEqual([["p"], []]);
  run.mockReset(); run.mockResolvedValueOnce({ data: [raw("b", -3_000, { parent_id: "p" }), raw("x", -5)] }).mockResolvedValueOnce({ data: [{ id: "b", parent_id: "p" }] });
  expect(await fetchLedgerTotals(connection, state, { searchParentIds: ["p"] }, "2026-12-01")).toEqual({ inMinor: 0, outMinor: -3_000, lines: 1, entries: 1 });
});

it("reads all splits a search finds, and refuses rather than leave some out", async () => {
  const page = { data: Array.from({ length: 2_000 }, (_, i) => ({ id: `s${i}` })) };
  run.mockResolvedValueOnce(page).mockResolvedValueOnce({ data: [{ id: "last" }] });
  expect(await splitsWithText(connection, "gift")).toHaveLength(2_001);
  expect(run.mock.calls[1][1]).toMatchObject({ ActualQLquery: { offset: 2_000 } });
  run.mockResolvedValue(page);
  await expect(splitsWithText(connection, "a")).rejects.toThrow("Too many splits");
});

it("reads many entries in parts", async () => {
  run.mockResolvedValue({ data: [] });
  await fetchEntries(connection, Array.from({ length: 301 }, (_, i) => `t${i}`));
  expect(run).toHaveBeenCalledTimes(2);
});
