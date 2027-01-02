import { DEFAULT_SETTINGS, newTask, taskSchema, type CloseTask, type TaskCompletion } from "@/lib/period-close/model";
import type { LedgerEntry, LedgerRow } from "@/lib/transactions/ledger";
import { planningOf } from "./planning";
import { spanOf, type EntriesRead } from "./reads";
import { evaluateTasks, needsOf, type Said, type TaskSources } from "./tasks";

type Given = Partial<LedgerRow> & { id: string; date: string; amountMinor: number };
const rowOf = (r: Given): LedgerRow => ({ accountId: "bank", accountName: "Bank", payeeId: null, payeeName: null, categoryId: null, categoryName: null, notes: null, transferId: null, cleared: false, reconciled: false, scheduleId: null, importedPayee: null, imported: false, isParent: false, parentId: null, matched: true, ...r });
const entry = (r: Given, lines: Given[] = []): LedgerEntry => ({ ...rowOf(r), isParent: lines.length > 0, lines: lines.map((l) => rowOf({ ...l, date: r.date, parentId: r.id, accountId: r.accountId ?? "bank" })) });
const read = (entries: LedgerEntry[]): EntriesRead => ({ entries, known: { payee: new Set(["parents", "net"]), category: new Set(["gifts"]), account: new Set(["bank", "savings"]) }, accountOf: new Map(entries.flatMap((e) => [e, ...e.lines]).map((r) => [r.id, { accountId: r.accountId, accountName: r.accountName }])) });
const nothing = { data: undefined, error: null };
type Rule = Extract<TaskCompletion, { kind: "transaction" }>;
const task = (rule: Partial<Rule> = {}, more: Partial<CloseTask> = {}): CloseTask => taskSchema.parse({ ...newTask("t", "Parents", "2026-01"), schedule: { frequency: "monthly", first: "2026-01", due: { offset: 0, day: 27 } }, completion: { kind: "transaction", match: "all", conditions: [{ field: "payee", operator: "equals", value: "parents" }], other: null, direction: "out", amount: { kind: "any" }, evidence: "recorded", scope: { kind: "due", before: 7, after: 7 }, ...rule }, ...more });
const said = (more: Partial<Said> = {}): Said => ({ done: [], choices: {}, claims: [], ...more });
const judge = (tasks: CloseTask[], entries: LedgerEntry[], { today = "2026-12-10", say = said(), sources = {} as Partial<TaskSources>, tags = false, month = "2026-11" } = {}) => evaluateTasks(tasks, say, { entries: { data: read(entries), error: null }, tagged: { data: read(entries), error: null }, ...sources }, spanOf(month, today), tags);
const paid = (id: string, date: string, amountMinor: number, more: Partial<Given> = {}) => entry({ id, date, amountMinor, payeeId: "parents", payeeName: "Parents", ...more });

describe("ticked tasks", () => {
  const plain = newTask("t", "Look at investments", null);
  it("work as before for a task that says no more than its name", () => {
    const old = taskSchema.parse({ id: "t", name: "Old", enabled: true });
    expect(judge([old], [])[0]).toMatchObject({ state: "due", detail: "" });
    expect(judge([old], [], { say: said({ done: ["t"] }) })[0].state).toBe("done");
  });
  it("are not late before their day", () => {
    const due = { ...plain, schedule: { ...plain.schedule, due: { offset: 1 as const, day: 5 } } };
    expect(["2026-12-04", "2026-12-05", "2026-12-06"].map((today) => judge([due], [], { today })[0].state)).toEqual(["upcoming", "due", "missing"]);
  });
  it("can be skipped, with the reason", () => {
    expect(judge([plain], [], { say: said({ choices: { t: { kind: "skip", reason: "On holiday" } } }) })[0]).toMatchObject({ state: "skipped", reason: "On holiday", decided: true });
  });
});

describe("a rule", () => {
  it("must say what to look for", () => {
    const wrong = (rule: object) => () => task(rule as Partial<Rule>);
    expect(wrong({ conditions: [] })).toThrow();
    expect(wrong({ conditions: [{ field: "payee", operator: "notEquals", value: "x" }] })).toThrow();
    expect(wrong({ conditions: [{ field: "account", operator: "equals", value: "bank" }] })).toThrow();
    // Any of them is enough here, so the wide one would take everything.
    expect(wrong({ match: "any", conditions: [{ field: "payee", operator: "equals", value: "x" }, { field: "account", operator: "equals", value: "bank" }] })).toThrow();
    expect(wrong({ conditions: [{ field: "account", operator: "equals", value: "bank" }], amount: { kind: "exact", minor: 100 } })).not.toThrow();
    expect(wrong({ conditions: [], other: "savings" })).not.toThrow();
    expect(wrong({ amount: { kind: "range", minMinor: 200, maxMinor: 100 } })).toThrow();
  });
  it("takes one entry around the due day, also one of the next month", () => {
    expect(judge([task()], [paid("a", "2026-12-02", -322_500)])[0]).toMatchObject({ state: "matched", evidence: { id: "a" }, detail: expect.stringContaining("not cleared") });
    expect(judge([task()], [paid("a", "2026-12-05", -322_500)])[0]).toMatchObject({ state: "missing", evidence: null, detail: expect.stringContaining("outside its dates"), candidates: [{ id: "a" }] });
  });
  it("is upcoming, then open, then not found", () => {
    expect(["2026-11-25", "2026-11-30", "2026-12-05"].map((today) => judge([task()], [], { today })[0].state)).toEqual(["upcoming", "due", "missing"]);
  });
  it("says whether money went out or came in", () => {
    const any = task({ direction: "any" }); expect(judge([any], [paid("a", "2026-11-27", -300_000)])[0].detail).toContain("-3,000.00"); expect(judge([any], [paid("a", "2026-11-27", 300_000)])[0].detail).toContain("Recorded, 3,000.00");
  });
  it("never counts what is dated after today", () => {
    expect(judge([task()], [paid("a", "2026-12-02", -100)], { today: "2026-12-01" })[0].state).toBe("due");
  });
  it.each([
    [{ kind: "minimum", minor: 500_000 }, "missing"], [{ kind: "minimum", minor: 300_000 }, "matched"], [{ kind: "exact", minor: 300_000 }, "matched"], [{ kind: "exact", minor: 300_001 }, "missing"],
    [{ kind: "range", minMinor: 299_999, maxMinor: 300_000 }, "matched"], [{ kind: "range", minMinor: 300_001, maxMinor: 400_000 }, "missing"],
  ] as const)("compares the size of money out: %j", (amount, state) => expect(judge([task({ amount })], [paid("a", "2026-11-27", -300_000)])[0].state).toBe(state));
  it("keeps to its direction", () => {
    expect(judge([task({ direction: "out" })], [paid("a", "2026-11-27", 300_000)])[0].state).toBe("missing");
    expect(judge([task({ direction: "in" })], [paid("a", "2026-11-27", 300_000)])[0].state).toBe("matched");
  });
  it("asks for a cleared entry only where that was asked for", () => {
    expect(judge([task({ evidence: "cleared" })], [paid("a", "2026-11-27", -100)])[0]).toMatchObject({ state: "review", evidence: { id: "a" } });
    expect(judge([task({ evidence: "cleared" })], [paid("a", "2026-11-27", -100, { cleared: true })])[0].state).toBe("matched");
  });
  it("counts a transfer once, and knows the account at its other end", () => {
    const pair = [entry({ id: "out", date: "2026-11-27", amountMinor: -500, transferId: "in" }), entry({ id: "in", date: "2026-11-27", amountMinor: 500, transferId: "out", accountId: "savings", accountName: "Savings" })];
    expect(judge([task({ conditions: [], other: "savings" })], pair)[0]).toMatchObject({ state: "matched", evidence: { text: "Bank → Savings", ids: ["out", "in"] } });
    expect(judge([task({ conditions: [], other: "savings", direction: "any" })], pair)[0].state).toBe("matched");
    expect(judge([task({ conditions: [], other: "bank", direction: "out" })], pair)[0].state).toBe("missing");
  });
  it("takes the line of a split that fits, by its own amount", () => {
    const split = entry({ id: "s", date: "2026-11-27", amountMinor: -900, payeeName: "Shop" }, [{ id: "s1", date: "", amountMinor: -300, categoryId: "gifts" }, { id: "s2", date: "", amountMinor: -600 }]);
    expect(judge([task({ conditions: [{ field: "category", operator: "equals", value: "gifts" }] })], [split])[0]).toMatchObject({ state: "matched", evidence: { id: "s1", amountMinor: -300, ids: ["s"] } });
  });
  it("cannot be checked when a record in it is gone or the read failed, and is never done then", () => {
    expect(judge([task({ conditions: [{ field: "payee", operator: "equals", value: "deleted" }] })], [paid("a", "2026-11-27", -1)])[0]).toMatchObject({ state: "unavailable", detail: expect.stringContaining("payee") });
    expect(judge([task()], [], { sources: { entries: { data: undefined, error: new Error("Offline") } } })[0]).toMatchObject({ state: "unavailable", detail: "Offline" });
    // Still being read is not an answer either.
    expect(judge([task()], [], { sources: { entries: nothing } })[0].state).toBeNull();
  });
});

describe("a choice", () => {
  const two = [paid("a", "2026-11-26", -100), paid("b", "2026-11-28", -200)];
  it("is asked for when several entries fit, and holds while the entry stays as it was", () => {
    const [open] = judge([task()], two), sign = open.candidates[1].sign, choices = { t: { kind: "evidence", id: "b", sign } as const };
    expect(open).toMatchObject({ state: "review", evidence: null, candidates: [{ id: "a" }, { id: "b" }] });
    expect(judge([task()], two, { say: said({ choices }) })[0]).toMatchObject({ state: "matched", evidence: { id: "b" }, decided: true });
    expect(judge([task()], [two[0], paid("b", "2026-11-28", -201)], { say: said({ choices }) })[0]).toMatchObject({ state: "review", detail: expect.stringContaining("changed") });
    expect(judge([task()], [two[0]], { say: said({ choices }) })[0]).toMatchObject({ state: "review", detail: expect.stringContaining("gone") });
  });
  it("of the user is not called a match", () => {
    expect(judge([task()], [], { say: said({ choices: { t: { kind: "manual", reason: "Paid in cash" } } }) })[0]).toMatchObject({ state: "manual", evidence: null, reason: "Paid in cash" });
  });
  it("leaves out an entry that stands for the task in another month", () => {
    const claims = [{ month: "2026-10", taskId: "t", id: "a" }];
    expect(judge([task()], two, { say: said({ claims }) })[0]).toMatchObject({ state: "matched", evidence: { id: "b" } });
    expect(judge([task()], two, { say: said({ claims: [{ ...claims[0], taskId: "other" }] }) })[0].state).toBe("review");
  });
});

it("asks when an entry could be the one of two months, unless its month tag says which", () => {
  const wide = task({ scope: { kind: "due", before: 21, after: 21 } }), between = (notes: string | null) => [paid("a", "2026-12-12", -100, { notes })];
  const at = (month: string, notes: string | null, tags: boolean) => judge([wide], between(notes), { month, tags, today: "2027-01-20" })[0].state;
  expect([at("2026-11", null, false), at("2026-12", null, false)]).toEqual(["review", "review"]);
  expect([at("2026-11", "#2026-11", true), at("2026-12", "#2026-11", true)]).toEqual(["matched", "missing"]);
});
it("says which other tasks an entry stands for", () => {
  expect(judge([task(), { ...task(), id: "u", name: "Goal" }], [paid("a", "2026-11-27", -100)]).map((t) => t.also)).toEqual([["Goal"], ["Parents"]]);
});
it("can go by month tags, and only while they are in use", () => {
  const byTag = task({ scope: { kind: "planning" } }), entries = [paid("a", "2026-12-09", -100, { notes: "#2026-11 rent" }), paid("b", "2026-11-05", -100, { notes: "#2026-12" })];
  expect(judge([byTag], entries, { tags: true })[0]).toMatchObject({ state: "matched", evidence: { id: "a" } });
  expect(judge([byTag], entries)[0].state).toBe("unavailable");
});
it("reads one range for all tasks, and nothing for ticked ones", () => {
  const span = spanOf("2026-11", "2026-12-10");
  expect(needsOf([newTask("x", "Tick", null)], span)).toBeNull();
  expect(needsOf([task(), task({ scope: { kind: "month" } }, { id: "u" })], span)).toEqual({ from: "2026-10-01", to: "2026-12-10" });
  expect(DEFAULT_SETTINGS.tasks).toEqual([]);
});

describe("month tags", () => {
  const span = spanOf("2026-11", "2026-12-10"), card = (entries: LedgerEntry[], cards?: ReadonlySet<string>) => planningOf(entries, span, cards).in.map((u) => u.id);
  const bought = [entry({ id: "c", date: "2026-10-07", amountMinor: -500, accountId: "card", notes: "#2026-11" }), entry({ id: "b", date: "2026-10-07", amountMinor: -500, accountId: "bank", notes: "#2026-11" })];
  // On a card the tag names the statement, so it plans nothing there.
  expect(card(bought)).toEqual(["b", "c"]); expect(card(bought, new Set(["card"]))).toEqual(["b"]);
  const of = (entries: LedgerEntry[]) => { const p = planningOf(entries, span); return { in: p.in.map((u) => u.id), out: p.out.map((u) => u.id), conflicts: p.conflicts.map((u) => u.id) }; };
  const noted = (id: string, date: string, notes: string | null) => entry({ id, date, amountMinor: -100, notes });
  it("move an entry in and out of the month by an exact tag only", () => {
    expect(of([noted("in", "2026-12-02", "#2026-11 Electricity"), noted("late", "2026-12-09", "Electricity #2026-11"), noted("out", "2026-11-28", "#2026-12 Holiday"), noted("none", "2026-12-03", "Internet"), noted("suffix", "2026-12-03", "#2026-11-extra"), noted("bad", "2026-12-03", "#2026-13"), noted("own", "2026-11-03", "#2026-11"), noted("twice", "2026-12-04", "#2026-11 #2026-11")])).toEqual({ in: ["in", "twice", "late"], out: ["out"], conflicts: [] });
  });
  it("show two different tags as a conflict, and leave the entry where its date is", () => {
    expect(of([noted("both", "2026-12-03", "#2026-11 #2026-12")])).toEqual({ in: [], out: [], conflicts: ["both"] });
  });
  it("leave out what is dated after today", () => expect(of([noted("future", "2026-12-20", "#2026-11")])).toEqual({ in: [], out: [], conflicts: [] }));
  it("count a transfer once, and a split by its lines, which take the tag of the split when they have none", () => {
    expect(of([entry({ id: "x", date: "2026-12-02", amountMinor: -5, transferId: "y", notes: "#2026-11" }), entry({ id: "y", date: "2026-12-02", amountMinor: 5, transferId: "x", notes: "#2026-11", accountId: "savings" })]).in).toHaveLength(1);
    expect(of([entry({ id: "s", date: "2026-12-02", amountMinor: -9, notes: "#2026-11" }, [{ id: "s1", date: "", amountMinor: -4 }, { id: "s2", date: "", amountMinor: -5, notes: "#2026-12" }])])).toEqual({ in: ["s1"], out: [], conflicts: [] });
  });
});

it("is not settled by the tag of a third month, and leaves out what the tag gives to the other one", () => {
  const wide = task({ scope: { kind: "due", before: 21, after: 21 } }), at = (notes: string | null, month: string) => judge([wide], [paid("a", "2026-12-12", -100, { notes })], { tags: true, month, today: "2027-01-20" })[0];
  expect([at(null, "2026-11").state, at("#2027-01", "2026-11").state, at("#2027-01", "2026-12").state]).toEqual(["review", "review", "review"]);
  expect(at("#2026-12", "2026-12").state).toBe("matched"); expect(at("#2026-12", "2026-11").evidence).toBeNull();
});
it("knows the other side of a transfer that only its tag brings in", () => {
  const out = paid("o", "2026-08-03", -100, { notes: "#2026-11", transferId: "i" }), rule = task({ conditions: [], other: "savings", scope: { kind: "planning" } });
  const tagged = { data: { entries: [out], accountOf: new Map([["o", { accountId: "bank", accountName: "Bank" }], ["i", { accountId: "savings", accountName: "Savings" }]]) }, error: null };
  expect(judge([rule], [], { tags: true, sources: { tagged } })[0].state).toBe("matched");
});
