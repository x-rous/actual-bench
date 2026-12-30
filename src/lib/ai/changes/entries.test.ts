import { addedCounts, chosen, entryLineOf, NotPossible, replaces, sharedNote, whole } from "./entries";
import type { ChangeItem, ChangePlan, ChangeRecord, EntryValues, Step } from "./types";

/** Lines about transactions: choosing among them, and versions of one change. Made-up entries. */

const values = (more: Partial<EntryValues> = {}): EntryValues => ({ date: "2026-05-01", amount: -1000, payeeId: null, categoryId: null, notes: null, cleared: false, ...more });
const line = (...steps: Step[]): ChangeItem => ({ what: "x", now: null, next: "y", steps });
const add = (amount: number, more: Partial<EntryValues> = {}) => line({ do: "addEntry", ref: `new:e${amount}`, accountId: "bank", values: values({ amount, ...more }) });
const edit = (id: string, after: Partial<EntryValues>) => line({ do: "editEntry", id, accountId: "bank", before: values(), after });
const drop = (id: string) => line({ do: "deleteEntry", id, accountId: "bank", before: values(), again: true });
const plan = (items: ChangeItem[], title = `Add ${items.length} transactions`): ChangePlan => ({ title, items, warnings: [] });
const text = { what: "w", now: null, next: "n" };
const payee: Step = { do: "create", kind: "payee", ref: "new:p", values: { name: "Cafe" } };

describe("what a line shows", () => {
  it("is the one transaction it is about, and nothing for a line about more or worked out from a balance", () => {
    expect(entryLineOf(add(-500))).toMatchObject({ kind: "add", accountId: "bank", values: { amount: -500 } });
    expect(entryLineOf(edit("a", { categoryId: "food" }))).toMatchObject({ kind: "edit", after: { categoryId: "food" } });
    expect(entryLineOf(line({ do: "deleteEntry", id: "a", accountId: "bank", before: values(), again: false, imported: true }))).toMatchObject({ kind: "delete", forGood: true, imported: true });
    expect(entryLineOf(line({ do: "addEntry", ref: "r", accountId: "bank", values: values(), balance: 5 }))).toBeNull();
    expect(entryLineOf(line({ do: "note", on: "category", id: "food", before: "", after: "x" }))).toBeNull();
  });
});

describe("choosing lines", () => {
  it("keeps what is ticked, names how many, and can put the rest back", () => {
    const all = plan([add(-1), add(-2), add(-3)]), some = chosen(all, { left: [1] });
    expect(some.items).toEqual([all.items[0], all.items[2]]); expect(some.title).toBe("Add 2 transactions"); expect(some.left!.items.map((l) => l.at)).toEqual([1]);
    expect(whole(some)).toEqual(all);
  });
  it("lets another line make a payee whose own line is left out", () => {
    const all = plan([line(payee, ...add(-1, { payeeId: "new:p" }).steps), add(-2), add(-3, { payeeId: "new:p" })]), some = chosen(all, { left: [0] });
    expect(some.items.map((i) => i.steps.map((s) => s.do))).toEqual([["addEntry"], ["create", "addEntry"]]);
    expect(whole(some)).toEqual(all);
    // The line that makes it takes another one, and the line left out still needs it.
    const back = chosen(plan(all.items.toSpliced(1, 1)), { left: [1], picks: [{ at: 0, payeeId: "shop", ...text }] });
    expect(JSON.stringify(back.items)).not.toContain("Cafe"); expect(whole(back)).toEqual(plan(all.items.toSpliced(1, 1)));
    // Nobody needs it any more.
    expect(JSON.stringify(chosen(all, { left: [0], picks: [{ at: 2, payeeId: "shop", ...text }] }).items)).not.toContain("Cafe");
    const picked = chosen(all, { picks: [{ at: 0, payeeId: null, ...text }] });
    expect(picked.items.map((i) => i.steps.map((s) => s.do))).toEqual([["addEntry"], ["addEntry"], ["create", "addEntry"]]);
  });
  it("sets another category or payee, and only where one was open", () => {
    const some = chosen(plan([{ ...add(-1, { categoryId: "food" }), note: "3 of 3 times before" }, edit("a", { categoryId: "food" })]), { picks: [{ at: 0, categoryId: null, payeeId: "shop", ...text }, { at: 1, categoryId: "fun", ...text }] });
    expect(some.items[0]).toEqual({ ...text, steps: [{ do: "addEntry", ref: "new:e-1", accountId: "bank", values: values({ amount: -1, payeeId: "shop" }) }] }); expect(some.items[1].steps[0]).toMatchObject({ after: { categoryId: "fun" } });
    const refused = (items: ChangeItem[], choice: Parameters<typeof chosen>[1]) => expect(() => chosen(plan(items), choice)).toThrow(NotPossible);
    refused([edit("a", { notes: "n" })], { picks: [{ at: 0, categoryId: "fun", ...text }] }); refused([drop("a")], { picks: [{ at: 0, categoryId: "fun", ...text }] });
    refused([edit("a", { categoryId: "food" })], { picks: [{ at: 0, categoryId: null, ...text }] }); refused([add(-1)], { left: [0] }); refused([add(-1), add(-2)], { left: [7] });
    refused([add(-1), line({ do: "note", on: "category", id: "food", before: "", after: "x" })], { left: [1] });
  });
  it("leaves out nothing that a difference to a statement was worked out from", () => {
    const rest = line({ do: "addEntry", ref: "r", accountId: "bank", values: values(), cleared: { to: "2026-05-31", late: [], total: 0 } });
    expect(() => chosen(plan([add(-1), add(-2), rest]), { left: [0] })).toThrow("worked out with every line");
  });
});

describe("another version of a change", () => {
  const list = [-1, -2, -3, -4].map((n) => add(n, { categoryId: "food" }));
  it("takes the place of the one before when nearly all of it is the same", () => {
    expect(replaces(plan(list.slice(1)), plan(list))).toBe(true); expect(replaces(plan([-1, -2, -3, -4].map((n) => add(n))), plan(list))).toBe(true);
    expect(replaces(plan([...list, add(-9)]), plan(list))).toBe(true); expect(replaces(plan([...list.slice(1), add(-9)]), plan(list))).toBe(true);
  });
  it("is no other purchase that happens to cost the same that day", () => {
    const made = (name: string, more: Partial<EntryValues> = {}) => plan([line({ do: "create", kind: "payee", ref: "new:1", values: { name } }, ...add(-1, { payeeId: "new:1", ...more }).steps)]);
    expect(replaces(made("Taxi"), made("Cafe"))).toBe(false); expect(replaces(made("Cafe", { categoryId: "food" }), made("Cafe"))).toBe(true); expect(replaces(made("Taxi", { notes: "n" }), made("Cafe", { notes: "n" }))).toBe(true);
    // One payee put right among several lines is still a correction.
    expect(replaces(plan([add(-1, { payeeId: "a" }), add(-2, { payeeId: "b" }), add(-3, { payeeId: "x" })]), plan([add(-1, { payeeId: "a" }), add(-2, { payeeId: "b" }), add(-3, { payeeId: "c" })]))).toBe(true);
  });
  it("does not where something would get lost", () => {
    // One more of the same, another piece of work on the same entries, or lines about something else.
    expect(replaces(plan([list[0]]), plan(list))).toBe(false); expect(replaces(plan([add(-9)]), plan(list))).toBe(false);
    expect(replaces(plan([edit("a", { notes: "n" })]), plan([edit("a", { categoryId: "food" })]))).toBe(false); expect(replaces(plan([edit("a", { notes: "n", categoryId: "fun" })]), plan([edit("a", { categoryId: "food" })]))).toBe(true);
    expect(replaces(plan([drop("a")]), plan([edit("a", { categoryId: "food" })]))).toBe(false); expect(replaces(plan([drop("a")]), plan([drop("a"), drop("b")]))).toBe(true);
    expect(replaces(plan(list), plan([...list, line({ do: "note", on: "category", id: "food", before: "", after: "x" })]))).toBe(false);
  });
  it("tells what is in an earlier one that waits, or was added already", () => {
    const was = (state: string, outcome: object | null = null) => ({ plan: plan(list), state, outcome }) as unknown as ChangeRecord;
    expect(sharedNote(plan([list[0]]), was("waiting"))).toContain("1 of these transactions is also in"); expect(sharedNote(plan([add(-9)]), was("waiting"))).toBeNull();
    const done = { items: [{ ok: true }, { ok: true }, { ok: false, reason: "" }, { ok: true }] };
    expect(sharedNote(plan(list), was("partly", done))).toContain("3 of these transactions are in the budget already"); expect(sharedNote(plan(list), was("undone", done))).toBeNull(); expect(sharedNote(plan(list), was("declined"))).toBeNull();
  });
  it("counts what has a category and a payee", () => {
    expect(addedCounts([add(-1, { categoryId: "food" }), add(-2, { payeeId: "shop" }), drop("a")])).toEqual({ new_transactions: 2, with_a_category: 1, without_a_category: 1, without_a_payee: 1 }); expect(addedCounts([drop("a")])).toEqual({});
    expect(addedCounts([line({ do: "addEntry", ref: "r", accountId: "bank", values: values(), split: [{ amount: -500, categoryId: "food", notes: null }, { amount: -500, categoryId: null, notes: null }] })])).toMatchObject({ with_a_category: 0, without_a_category: 1 });
    // A transfer between own accounts has none to give.
    expect(addedCounts([line({ do: "addEntry", ref: "r", accountId: "bank", values: values({ payeeId: "t" }), noCategory: true })])).toMatchObject({ new_transactions: 1, with_a_category: 0, without_a_category: 0 });
  });
});
