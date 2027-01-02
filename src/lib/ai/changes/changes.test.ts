import type { ActualBenchTransport, SyncSourceTransaction } from "@/lib/actual/transport";
import type { ToolSource } from "@/lib/ai/tools/source";
import { draftBudget } from "./planDraft";
import { checkStatement } from "@/lib/ai/tools/statementTools";
import { applyItems, NotBegun } from "./apply";
import { chosen } from "./entries";
import { planChange } from "./plan";
import { planToTransfer } from "./planEntries";
import { readDirectory } from "./directory";
import { tryRules } from "./planTry";
import { createState, rowStateOf, splitStateOf } from "./state";
import { isReversible, MAX_ITEMS, waitsForPerson, type ChangeSubject } from "./types";

type Row = Record<string, unknown> & { id: string };

/** A budget in memory that answers like Actual does. `failOn` makes one write fail. */
function budget() {
  let n = 0;
  const db = {
    accounts: [{ id: "bank", name: "Bank", offBudget: false, closed: false, groupId: null }, { id: "card", name: "Card", offBudget: false, closed: false, groupId: null }, { id: "house", name: "House", offBudget: true, closed: false, groupId: null }] as Row[],
    payees: [{ id: "shop", name: "Shop" }, { id: "shop2", name: "SHOP 123" }, { id: "t-card", name: "", transferAccountId: "card" }, { id: "t-bank", name: "", transferAccountId: "bank" }] as Row[],
    groups: [{ id: "living", name: "Living", isIncome: false, hidden: false }, { id: "inc", name: "Income", isIncome: true, hidden: false }] as Row[],
    categories: [{ id: "food", name: "Food", groupId: "living", isIncome: false, hidden: false }, { id: "fun", name: "Fun", groupId: "living", isIncome: false, hidden: false }, { id: "pay", name: "Salary", groupId: "inc", isIncome: true, hidden: false }] as Row[],
    tags: [] as Row[], rules: [] as Row[], schedules: [{ id: "s1", name: "Rent", postsTransaction: false, completed: false, payeeId: "shop", accountId: "bank", amount: -100000, amountOp: "is", date: "2026-07-01" }] as Row[],
    budgeted: { "2026-05": { food: 40000, fun: 0 }, "2026-06": { food: 50000, fun: 10000 }, "2026-07": { food: 0, fun: 0 } } as Record<string, Record<string, number>>,
    entries: [
      { id: "e1", accountId: "card", date: "2026-06-03", amount: -2500, payeeId: "shop", categoryId: null, notes: null, cleared: true },
      { id: "e2", accountId: "card", date: "2026-06-04", amount: -4000, payeeId: "shop", categoryId: "fun", notes: "old", cleared: true },
    ] as Row[],
    notes: new Map<string, string>(), held: 0, rollover: {} as Record<string, boolean>, writes: [] as string[], failOn: "",
  };
  const wrote = (what: string) => { db.writes.push(what); if (db.failOn === what) { db.failOn = ""; throw new Error("no connection to https://secret.example/x"); } };
  const crud = (list: () => Row[], what: string) => ({
    create: async (v: object) => { wrote(`create ${what}`); const row = { ...v, id: `${what}-${(n += 1)}` }; list().push(row); return row; },
    update: async (id: string, v: object) => { wrote(`update ${what}`); Object.assign(list().find((r) => r.id === id)!, v); },
    remove: async (id: string) => { wrote(`delete ${what}`); list().splice(list().findIndex((r) => r.id === id), 1); },
  });
  const accounts = crud(() => db.accounts, "account"), payees = crud(() => db.payees, "payee"), groups = crud(() => db.groups, "group"), categories = crud(() => db.categories, "category"), rules = crud(() => db.rules, "rule"), schedules = crud(() => db.schedules, "schedule"), tags = crud(() => db.tags, "tag");
  const copy = <T,>(v: T): T => structuredClone(v);
  const entry = (r: Row) => ({ payeeName: null, categoryName: null, reconciled: false, importedId: null, transferId: null, isParent: false, isChild: false, parentId: null, splitLines: [], ...copy(r) }) as unknown as SyncSourceTransaction;
  const transport = {
    getAccounts: async () => copy(db.accounts), getAccountGroups: async () => [], getPayees: async () => copy(db.payees), getCategoryGroups: async () => copy({ groups: db.groups, categories: db.categories }), getTags: async () => copy(db.tags), getRules: async () => copy(db.rules), getSchedules: async () => copy(db.schedules),
    getAccountBalances: async () => new Map([["bank", 100], ["card", 0]]), getAllNotes: async () => new Map(db.notes),
    createAccount: accounts.create, updateAccount: accounts.update, deleteAccount: accounts.remove, createPayee: payees.create, updatePayee: payees.update, deletePayee: payees.remove, createTag: tags.create, updateTag: tags.update, deleteTag: tags.remove,
    createCategory: async (v: object) => (await categories.create(v)).id, updateCategory: categories.update, deleteCategory: categories.remove, createCategoryGroup: async (v: object) => (await groups.create(v)).id, updateCategoryGroup: groups.update, deleteCategoryGroup: groups.remove,
    createRule: rules.create, updateRule: rules.update, deleteRule: rules.remove, createSchedule: schedules.create, updateSchedule: schedules.update, deleteSchedule: schedules.remove,
    mergePayees: async (into: string, ids: string[]) => { wrote("merge"); db.entries.forEach((e) => { if (ids.includes(e.payeeId as string)) e.payeeId = into; }); db.payees = db.payees.filter((p) => !ids.includes(p.id)); },
    getBudgetMonths: async () => Object.keys(db.budgeted),
    getBudgetMonth: async (month: string) => ({ month, toBudget: 30000 - db.held, forNextMonth: db.held, categoryGroups: [{ id: "living", categories: ["food", "fun"].map((id) => ({ id, name: id, budgeted: db.budgeted[month][id], spent: id === "food" ? -45000 : -12000, balance: db.budgeted[month][id] - (id === "food" ? 45000 : 12000), carryover: !!db.rollover[`${month} ${id}`] })) }] }),
    setBudgetAmount: async (m: string, c: string, v: number) => { wrote(`budget ${c}`); db.budgeted[m][c] = v; }, transferBudget: async (m: string, i: { fromCategoryId: string; toCategoryId: string; amount: number }) => { wrote("move"); db.budgeted[m][i.fromCategoryId] -= i.amount; db.budgeted[m][i.toCategoryId] += i.amount; },
    setBudgetCarryover: async (from: string, id: string, on: boolean) => { wrote("rollover"); for (const m of Object.keys(db.budgeted)) if (m >= from) db.rollover[`${m} ${id}`] = on; },
    holdBudgetForNextMonth: async (_: string, v: number) => { wrote("hold"); db.held += v; }, resetBudgetHold: async () => { db.held = 0; },
    setCategoryNote: async (id: string, v: string) => { wrote("note"); db.notes.set(id, v); }, deleteCategoryNote: async (id: string) => { db.notes.delete(id); },
    queryTransactionsForSync: async ({ ids }: { ids: string[] }) => db.entries.filter((e) => ids.includes(e.id)).map(entry),
    createTransactionsForSync: async ([v]: Row[]) => { wrote("create entry"); const id = `entry-${(n += 1)}`; let payeeId = v.payeeId; if (!payeeId && v.payeeName) payeeId = (await payees.create({ name: v.payeeName })).id; db.entries.push({ id, accountId: v.accountId, date: v.date, amount: v.amount, payeeId, categoryId: v.categoryId, notes: v.notes, cleared: v.cleared, importedId: v.importedId }); return { created: [{ transactionId: id, applied: { categoryId: v.categoryId } }] }; },
    updateTransactionForSync: async ({ transactionId, payeeName, ...v }: Row) => { wrote("update entry"); delete v.accountId; delete v.returnApplied; if (payeeName) v.payeeId = (await payees.create({ name: payeeName })).id; Object.assign(db.entries.find((e) => e.id === transactionId)!, v); return null; },
    convertToTransfer: async ({ expected, transferPayeeId, counterpartAccountId }: { expected: Row; transferPayeeId: string; counterpartAccountId: string }) => {
      wrote("transfer"); const id = `entry-${(n += 1)}`, row = db.entries.find((e) => e.id === expected.id)!;
      Object.assign(row, { payeeId: transferPayeeId, transferId: id, categoryId: null });
      db.entries.push({ id, accountId: counterpartAccountId, date: row.date, amount: 0 - Number(row.amount), payeeId: `t-${String(row.accountId)}`, categoryId: null, notes: row.notes, cleared: false, transferId: row.id });
      return { transactionId: row.id, transferId: id, counterpart: null };
    },
    revertTransferConversion: async ({ counterpart, restoreTo }: { counterpart: Row; restoreTo: Row }) => {
      wrote("no transfer"); db.entries = db.entries.filter((e) => e.id !== counterpart.id); const { payeeId, categoryId, notes } = restoreTo, row = db.entries.find((e) => e.id === restoreTo.id)!;
      Object.assign(row, { payeeId, categoryId, notes }); delete row.transferId; return { differences: [], counterpartRemains: false };
    },
    mergeTransactions: async ([keep, drop]: string[]) => { wrote("merge entries"); const [a, b] = [keep, drop].map((id) => db.entries.find((e) => e.id === id)!), linked = a.transferId ? a : b; db.entries = db.entries.filter((e) => e.id !== drop); if (linked.transferId) { Object.assign(a, { transferId: linked.transferId, payeeId: linked.payeeId, categoryId: null }); db.entries.find((e) => e.id === linked.transferId)!.transferId = keep; } if (db.failOn === "merge answer") { db.failOn = ""; throw new Error("no answer"); } return keep; },
    deleteTransactionForSync: async ({ transactionId }: { transactionId: string }) => { wrote("delete entry"); db.entries.splice(db.entries.findIndex((e) => e.id === transactionId), 1); },
    runQuery: async ({ ActualQLquery: { filter, select } }: { ActualQLquery: { select?: unknown; filter: Row & { $and?: [{ account: string }, unknown, { $or: [{ $and: [{ amount: number }, { date: { $gte: string } }, { date: { $lte: string } }] }, { imported_id: { $oneof: string[] } }?] }] } } }) => {
      if (filter.$and && JSON.stringify(select).includes("$sum")) { const to = (filter.$and as unknown as { date?: { $lte: string } }[]).find((f) => f.date)!.date!.$lte; return { data: [{ total: db.entries.filter((e) => e.accountId === filter.$and![0].account && e.cleared && String(e.date) <= to).reduce((s, e) => s + Number(e.amount), 0) }] }; }
      if (filter.$and) { const [{ account }, , { $or: [{ $and: [{ amount }, { date: { $gte } }, { date: { $lte } }] }, byId] }] = filter.$and; return { data: db.entries.filter((e) => e.accountId === account && ((e.amount === amount && String(e.date) >= $gte && String(e.date) <= $lte) || (byId && byId.imported_id.$oneof.includes(String(e.importedId))))).map((e) => ({ id: e.id, imported_id: e.importedId })) }; }
      return { data: [{ count: db.entries.filter((e) => !filter.payee || e.payeeId === filter.payee).length }] };
    }, sync: async () => {},
  } as unknown as ActualBenchTransport;
  const source = {
    today: "2026-06-15", budgetType: async () => "envelope", accounts: async () => copy(db.accounts), payees: async () => copy(db.payees),
    insights: async () => ({ facts: { accounts: [], reclassified: [] }, categories: new Map(db.categories.map((c) => [c.id, { ...c, groupName: String(db.groups.find((g) => g.id === c.groupId)?.name) }])), excluded: [], notes: [] }),
    query: async (q: { select: string[]; filter?: { $and: [{ account: string }] } }) => (q.select.includes("reconciled") ? db.entries.filter((e) => e.accountId === q.filter!.$and[0].account) : q.select.includes("imported_payee") ? [{ imported_payee: "SHOP 0042", payee: "shop", category: "food" }] : db.entries.map((e) => ({ id: e.id }))),
    accountEntries: async (accountId: string) => db.entries.filter((e) => e.accountId === accountId).map((e) => ({ payeeName: null, importedPayee: null, importedId: null, transferId: null, isChild: false, splitLines: [], ...e })),
  } as unknown as ToolSource;
  const prepare = (subject: ChangeSubject, input: unknown) => planChange({ today: "2026-06-15", source, state: createState(transport) }, subject, input);
  const planned = async (subject: ChangeSubject, input: unknown) => { const r = await prepare(subject, input); if (!r.ok) throw new Error(r.error); return r.plan; };
  return { db, source, transport, prepare, planned, apply: (items: Awaited<ReturnType<typeof planned>>["items"]) => applyItems(transport, items) };
}

it("changes budgeted amounts, says what that does to To Budget, and puts them back", async () => {
  const b = budget(), before = structuredClone(b.db.budgeted);
  const plan = await b.planned("budget", { set: [{ category: "Food", add: "100" }], move: [{ from: "Food", to: "Fun", amount: "50" }], fill: null });
  expect(plan.items.map((i) => [i.now, i.next])).toEqual([["500.00", "600.00"], ["600.00 and 100.00", "550.00 and 150.00"]]);
  expect(plan.warnings.join(" ")).toContain("from 300.00 to 200.00");
  expect(b.db.writes).toEqual([]);
  const done = await b.apply(plan.items);
  expect(done.items.every((i) => i.ok)).toBe(true);
  expect(b.db.budgeted["2026-06"]).toEqual({ food: 55000, fun: 15000 });
  expect((await b.apply(done.undo)).items.every((i) => i.ok)).toBe(true);
  expect(b.db.budgeted).toEqual(before);
});

it("fills from the average of complete months and refuses a month the budget does not have", async () => {
  const b = budget();
  const plan = await b.planned("budget", { month: "next-month", fill: { from: "average-3" } });
  expect(plan.items.map((i) => i.next)).toEqual(["450.00", "120.00"]);
  expect(plan.warnings[0]).toContain("Only 1 earlier month");
  expect(await b.prepare("budget", { month: "2028-01", set: [{ category: "Food", amount: "1" }] })).toMatchObject({ ok: false, error: expect.stringContaining("has no") });
  expect(await b.prepare("budget", { set: [{ category: "Salary", amount: "1" }] })).toMatchObject({ ok: false, error: expect.stringContaining("income category") });
});

it("drafts a month from its bills and what is usually spent, and cuts to what there is", async () => {
  const b = budget(), ask = async (query: ToolSource["query"], over: object = {}) => {
    Object.assign(b.source, { query, schedules: async () => [{ id: "gym", name: "Gym", completed: false, nextDate: "2026-07-05", date: "2026-07-05", amount: -3_000, accountId: "bank" }, { id: "tv", name: "TV", completed: false, nextDate: "2026-07-09", date: "2026-07-09", amount: -900, accountId: "bank" }], ...over });
    const plan = await b.planned("budget", { month: "next-month", fill: { from: "draft" } }); return { lines: plan.items.map((i) => [i.what, i.next]), said: plan.warnings.join(" ") };
  };
  // 100.50 of food in May and nothing in the two months before, which were not kept; the gym's last payment was under Fun.
  const spent = (food: number) => (async (q: { select: unknown[]; filter: object }) => { const text = JSON.stringify(q); return q.select[0] === "schedule" ? [{ schedule: "gym", category: "fun" }] : text.includes("2026-05-01") ? [{ category: "food", total: -food }] : []; }) as never;
  const small = await ask(spent(10_050));
  expect(small.lines).toEqual([["Food, Jul 2026", "101.00 (usual 100.50)"], ["Fun, Jul 2026", "30.00 (bills 30.00)"]]); expect(small.said).toContain("No payment is linked to these schedules yet, so they count only as far as they are part of the usual spending: TV 9.00");
  // 300.00 is to budget: 30.00 for the gym leaves 270.00 of the usual 400.00.
  const cut = await ask(spent(40_000)); expect(cut.lines[0]).toEqual(["Food, Jul 2026", "270.00 (usual 400.00)"]); expect(cut.said).toContain("cut to 67% of the usual");
  expect((await ask(spent(400_000))).said).toContain("nothing was cut");
});

it("drafts later months with what the earlier ones leave, keeps the money of paid bills, and takes no transfer for income", async () => {
  const b = budget(), draft = async (input: object, over: object) => { Object.assign(b.source, { schedules: async () => [], ...over }); return b.planned("budget", { fill: { from: "draft" }, ...input }); };
  const usual = (food: number, paid: object[] = []) => (async (q: { select: unknown[] }) => { const text = JSON.stringify(q); return q.select[0] === "schedule" ? [] : text.includes("2026-06-01") ? paid : text.includes("2026-05-01") ? [{ category: "food", total: -food }] : []; }) as never;
  b.db.budgeted["2026-06"].fun = 0; b.db.budgeted["2026-07"] = { food: 0, fun: 0 }; b.db.budgeted["2026-08"] = { food: 0, fun: 0 };
  // The test budget has spending in July already; rolled over, it takes nothing from August.
  b.db.rollover["2026-07 food"] = true;
  // 300.00 in all: 200.00 for July leaves 100.00 for August, which is half of what is usual.
  const two = await draft({ month: "2026-07", months: 2 }, { query: usual(20_000) });
  expect(two.items.map((i) => i.next)).toEqual(["200.00 (usual 200.00)", "100.00 (usual 200.00)"]);
  const paid = await draft({}, { query: usual(20_000, [{ category: "fun", total: -10_100 }]) });
  expect(paid.items.map((i) => i.next)).toContain("101.00 (bills 101.00)");
  const moved = await draft({ month: "2026-07" }, { query: usual(50_000), payees: async () => [{ id: "to-card", name: "Card", transferAccountId: "card" }], schedules: async () => [{ id: "s", name: "Top up", payeeId: "to-card", completed: false, nextDate: "2026-07-05", date: "2026-07-05", amount: 50_000, accountId: "bank" }] });
  expect(moved.warnings.join(" ")).not.toContain("is scheduled"); expect(moved.items[0].next).toBe("300.00 (usual 500.00)");
  // From an account off budget, written from its side: money comes in.
  const brought = await draft({ month: "2026-07" }, { query: usual(50_000), accounts: async () => b.db.accounts.map((a) => ({ ...a, offBudget: a.id !== "card" })), payees: async () => [{ id: "to-card", name: "Card", transferAccountId: "card" }], schedules: async () => [{ id: "s", name: "Top up", payeeId: "to-card", completed: false, nextDate: "2026-07-05", date: "2026-07-05", amount: -50_000, accountId: "bank" }] });
  expect(brought.warnings.join(" ")).toContain("Income of 500.00 is scheduled");
  // Half of the usual stays half, however small.
  expect((await draftBudget(Object.assign(b.source, { query: (async (q: { select: unknown[] }) => (q.select[0] === "schedule" ? [] : JSON.stringify(q).includes("2026-05-01") ? [{ category: "food", total: -1 }, { category: "fun", total: -1 }] : [])) as never, schedules: async () => [] }), "2026-07", ["food", "fun"].map((id) => ({ id, name: id, isIncome: false, budgeted: 0 })), new Map(), 199)).by.get("food")?.amount).toBe(1);
});

it("leaves a value alone that was changed after the change was prepared", async () => {
  const b = budget(), plan = await b.planned("budget", { set: [{ category: "Food", amount: "10" }, { category: "Fun", amount: "20" }] });
  b.db.budgeted["2026-06"].food = 77700;
  const done = await b.apply(plan.items);
  expect(done.items).toEqual([{ ok: false, reason: expect.stringContaining("changed since") }, { ok: true }]);
  expect(b.db.budgeted["2026-06"]).toEqual({ food: 77700, fun: 2000 });
  expect(done.undo).toHaveLength(1);
});

it("edits transactions, only in what was asked, and puts each back as it was", async () => {
  const b = budget(), before = structuredClone(b.db.entries);
  const plan = await b.planned("transactions", { where: { payee: "Shop" }, set: { category: "Food", add_note: "#groceries" } });
  expect(plan.items[1]).toMatchObject({ now: 'Fun, note "old"', next: 'Food, note "old #groceries"' });
  const done = await b.apply(plan.items);
  expect(b.db.entries).toMatchObject([{ categoryId: "food", notes: "#groceries", amount: -2500 }, { categoryId: "food", notes: "old #groceries", amount: -4000 }]);
  await b.apply(done.undo);
  expect(b.db.entries).toEqual(before);
});

it("adds a transaction with a new payee and a transfer, and deletes with a way back", async () => {
  const b = budget();
  const plan = await b.planned("transactions", { add: [{ account: "Card", date: "2026-06-10", amount: "-12.50", payee: "Bakery", category: "Food" }, { account: "Bank", date: "2026-06-11", amount: "-40", transfer_to: "Card" }] });
  expect(plan.items[0].next).toBe("-12.50, Food, new payee");
  const added = await b.apply(plan.items);
  expect(b.db.entries.slice(2)).toMatchObject([{ amount: -1250, categoryId: "food" }, { payeeId: "t-card", amount: -4000, categoryId: null }]);
  expect((await b.apply(added.undo)).items.every((i) => i.ok)).toBe(true);
  const renamed = await b.apply((await b.planned("transactions", { where: { payee: "Shop" }, set: { payee: "Corner shop" } })).items);
  expect(b.db.payees.filter((p) => p.name === "Corner shop")).toHaveLength(1);
  await b.apply(renamed.undo);
  // A payee that a change made does not stay behind.
  expect([b.db.entries.length, b.db.payees.map((p) => p.name).filter((n) => /Bakery|Corner/.test(String(n)))]).toEqual([2, []]);
  const gone = await b.apply((await b.planned("transactions", { where: { payee: "Shop" }, delete: true })).items);
  expect(b.db.entries).toHaveLength(0);
  await b.apply(gone.undo);
  expect(b.db.entries.map((e) => e.amount).sort()).toEqual([-2500, -4000]);
});

it("never takes an empty filter or an off-budget category for an answer", async () => {
  const b = budget();
  for (const [input, words] of [[{ where: {}, delete: true }, "all of them"], [{ where: { payee: "Shop" } }, "belong together"], [{ where: { payee: "Shop" }, set: { amount: "1" } }, "one at a time"], [{ add: [{ account: "House", date: "2026-06-01", amount: "1", category: "Food" }] }, "off budget"], [{ add: [{ account: "Bank", date: "2026-02-30", amount: "1" }] }, "calendar"]] as const) {
    expect(await b.prepare("transactions", input)).toMatchObject({ ok: false, error: expect.stringContaining(words) });
  }
  expect(b.db.writes).toEqual([]);
});

it("makes a category in a group from the same list, and stops there when the group fails", async () => {
  const items = [{ do: "create", kind: "category-group", name: "Travel" }, { do: "create", kind: "category", name: "Flights", group: "Travel", note: "goal" }];
  const b = budget(), plan = await b.planned("names", { items }), done = await b.apply(plan.items);
  expect(done.items.every((i) => i.ok)).toBe(true);
  const group = b.db.groups.at(-1)!, category = b.db.categories.at(-1)!;
  expect(category).toMatchObject({ name: "Flights", groupId: group.id }); expect(b.db.notes.get(category.id)).toBe("goal");

  const c = budget(), again = await c.planned("names", { items }); c.db.failOn = "create group";
  const failed = await c.apply(again.items);
  expect(failed.items).toEqual([{ ok: false, reason: "no connection to the server" }, { ok: false, reason: "What it belongs to could not be made." }]);
  expect(c.db.categories).toHaveLength(3); expect(failed.undo).toEqual([]);
});

it("refuses what would lose data, and says what cannot be undone", async () => {
  const b = budget(), one = (line: object) => b.prepare("names", { items: [line] });
  expect(await one({ do: "delete", kind: "account", name: "Card" })).toMatchObject({ error: expect.stringContaining("use close") });
  expect(await one({ do: "delete", kind: "category", name: "Food" })).toMatchObject({ error: expect.stringContaining("takes them over") });
  expect(await one({ do: "close", kind: "account", name: "Bank" })).toMatchObject({ error: expect.stringContaining("holds 100.00") });
  expect(await one({ do: "rename", kind: "payee", name: "SHOP 123", to: "Shop" })).toMatchObject({ error: expect.stringContaining("Use merge") });
  const merge = await b.planned("names", { items: [{ do: "merge", kind: "payee", name: "SHOP 123", to: "Shop" }] });
  expect(merge.warnings).toEqual(["Merging payees cannot be undone."]);
  expect((await b.apply(merge.items)).undo).toEqual([]);
});

it("writes schedules and rules the way Actual keeps them", async () => {
  const b = budget();
  const schedules = await b.planned("schedules", { items: [{ do: "create", schedule: "Gym", payee: "Gym Club", account: "Card", amount: "-30", about: true, date: "2026-07-03", unit: "month", on: "last friday" }, { do: "change", schedule: "Rent", amount: "-1100" }] });
  expect(schedules.items[0].next).toBe("about -30.00, Monthly on the last Friday, from 2026-07-03, Gym Club, in Card");
  expect(schedules.items[1]).toMatchObject({ now: expect.stringContaining("-1,000.00"), next: expect.stringContaining("-1,100.00") });
  const done = await b.apply(schedules.items);
  expect(b.db.schedules.at(-1)).toMatchObject({ amount: -3000, amountOp: "isapprox", payeeId: b.db.payees.at(-1)!.id, date: { frequency: "monthly", patterns: [{ value: -1, type: "FR" }] } });
  await b.apply(done.undo);
  expect(b.db.schedules).toMatchObject([{ id: "s1", amount: -100000 }]);

  const tagged = { items: [{ do: "create", when: [{ field: "notes", op: "hasNoneOfTags", value: ["#a", "#b"] }], then: [{ set: "category", to: "Food" }] }] };
  const on = (apiVersion: string) => planChange({ today: "2026-06-15", source: b.source, state: createState(b.transport, { mode: "http-api", apiVersion } as never) }, "rules", tagged);
  expect(await on("26.12.1")).toMatchObject({ ok: false, error: expect.stringContaining("needs Actual 27.1.0") });
  expect(await on("")).toMatchObject({ ok: true, plan: { warnings: expect.arrayContaining([expect.stringContaining("could not read its version")]) } });
  expect(await on("27.1.0")).toMatchObject({ ok: true, plan: { items: [{ next: expect.stringContaining("#a #b") }] } });

  const rule = { do: "create", when: [{ field: "imported_payee", op: "contains", value: "BAKERY" }, { field: "amount-outflow", op: "lt", value: "20" }], then: [{ set: "category", to: "Food" }] };
  const rules = await b.planned("rules", { items: [rule] }); await b.apply(rules.items);
  expect(b.db.rules[0]).toMatchObject({ stage: "default", conditionsOp: "and", conditions: [{ field: "imported_payee", op: "contains", value: "BAKERY" }, { field: "amount", op: "lt", value: 20, options: { outflow: true } }], actions: [{ op: "set", field: "category", value: "food" }] });
  expect(await b.prepare("rules", { items: [rule] })).toMatchObject({ error: expect.stringContaining("there already") });
  expect(await b.prepare("rules", { items: [{ do: "create", when: [{ field: "payee", op: "contains", value: "x" }], then: rule.then }] })).toMatchObject({ error: expect.stringContaining("imported_payee contains") });
});

it("undoes two changes to the same thing back to where it started", async () => {
  const b = budget(), plan = await b.planned("names", { items: [{ do: "rename", kind: "category", name: "Food", to: "Groceries" }, { do: "rename", kind: "category", name: "Groceries", to: "Meals" }] });
  const done = await b.apply(plan.items);
  expect(done.items).toEqual([{ ok: true }, { ok: true }]); expect(b.db.categories[0].name).toBe("Meals");
  await b.apply(done.undo);
  expect(b.db.categories[0].name).toBe("Food");
});

it("does not delete what was edited since", async () => {
  const b = budget(), split = b.db.entries[0];
  Object.assign(split, { isParent: true, splitLines: [{ id: "l1", amount: -1000, categoryId: "food", notes: null, payeeId: "shop" }, { id: "l2", amount: -1500, categoryId: "fun", notes: null, payeeId: "shop" }] });
  const plan = await b.planned("transactions", { where: { payee: "Shop" }, delete: true });
  (split.splitLines as Row[])[1].notes = "checked by hand";
  expect((await b.apply(plan.items)).items).toEqual([{ ok: false, reason: expect.stringContaining("changed since") }, { ok: true }]);

  // Nor something a change made, on undo.
  const made = await b.apply((await b.planned("schedules", { items: [{ do: "create", schedule: "Gym", account: "Card", amount: "-30", date: "2026-07-03" }] })).items);
  b.db.schedules.at(-1)!.amount = -4500;
  expect((await b.apply(made.undo)).items).toEqual([{ ok: false, reason: expect.stringContaining("changed since") }]);
  expect(b.db.schedules).toHaveLength(2);
  const payee = await b.apply((await b.planned("names", { items: [{ do: "create", kind: "payee", name: "Bakery" }] })).items);
  b.transport.runQuery = (async () => ({ data: [{ count: 0 }] })) as never; b.db.payees.at(-1)!.categoryId = "food";
  expect((await b.apply(payee.undo)).items).toEqual([{ ok: false, reason: expect.stringContaining("changed since") }]);
});

it("does not delete a group when moving a category out of it did not work", async () => {
  const b = budget();
  b.db.groups.push({ id: "old", name: "Old", isIncome: false, hidden: false }); b.db.categories.push({ id: "keep", name: "Keep", groupId: "old", isIncome: false, hidden: false });
  b.transport.runQuery = (async () => ({ data: [{ count: 0 }] })) as never;
  const plan = await b.planned("names", { items: [{ do: "move", kind: "category", name: "Keep", to: "Living" }, { do: "delete", kind: "category-group", name: "Old" }] });
  b.db.failOn = "update category";
  expect((await b.apply(plan.items)).items).toEqual([{ ok: false, reason: expect.any(String), unchanged: true }, { ok: false, reason: expect.stringContaining("Other categories") }]);
  expect(b.db.groups.some((g) => g.id === "old")).toBe(true);
});

it("gives rollover back to every later month as it was", async () => {
  const b = budget(); b.db.rollover = { "2026-07 food": true };
  const done = await b.apply((await b.planned("budget", { rollover: [{ category: "Food", on: true }] })).items);
  expect(b.db.rollover).toMatchObject({ "2026-06 food": true, "2026-07 food": true });
  await b.apply(done.undo);
  expect(b.db.rollover).toMatchObject({ "2026-06 food": false, "2026-07 food": true });
});

it("keeps a way back from a write that stopped halfway, and lets a hold go when too much is budgeted", async () => {
  const b = budget(); b.db.held = 10000;
  const plan = await b.planned("budget", { hold_for_next_month: "50" }); b.db.failOn = "hold";
  const done = await b.apply(plan.items);
  expect(done.items[0].ok).toBe(false); expect(b.db.held).toBe(0);
  await b.apply(done.undo);
  expect(b.db.held).toBe(10000);
  b.db.held = 40000;
  expect(await b.prepare("budget", { hold_for_next_month: "0" })).toMatchObject({ ok: true });
  // Less than now, but more than Actual would hold again after letting go of all of it.
  expect(await b.prepare("budget", { hold_for_next_month: "350" })).toMatchObject({ ok: false, error: expect.stringContaining("can be held") });
});

it("reports how far it is with the way back so far, and counts nothing as done that the server never got", async () => {
  const b = budget(), plan = await b.planned("budget", { set: [{ category: "Food", amount: "10" }, { category: "Fun", amount: "20" }] }), seen: number[][] = [];
  await applyItems(b.transport, plan.items, { onProgress: async (p) => { await Promise.resolve(); seen.push([p.items.length, p.undo.length, b.db.writes.length]); } });
  // Each line is kept before the next is written.
  expect(seen).toEqual([[0, 0, 0], [1, 1, 1], [2, 2, 2]]);

  const offline = { ...b.transport, mode: "browser-api", sync: jest.fn().mockResolvedValueOnce(undefined).mockRejectedValue(new Error("offline")) } as unknown as ActualBenchTransport, unsent: unknown[] = [];
  jest.useFakeTimers();
  try {
    const running = applyItems(offline, (await b.planned("budget", { set: [{ category: "Food", amount: "30" }] })).items, { mustArrive: true, onProgress: (p) => { unsent.push(p.unsent); } });
    await jest.advanceTimersByTimeAsync(10_000);
    expect(await running).toMatchObject({ items: [{ ok: false, reason: expect.stringContaining("did not confirm") }], undo: [{}], wrote: true });
    expect(unsent).toEqual([undefined, true]);
    // Without the latest state nothing is compared, and nothing is written or reported as begun.
    const before = b.db.writes.length, begun = jest.fn(), blind = applyItems(offline, plan.items, { onProgress: begun }).catch((e: unknown) => e);
    await jest.advanceTimersByTimeAsync(10_000);
    expect(await blind).toBeInstanceOf(NotBegun);
    expect([b.db.writes.length, begun.mock.calls.length]).toEqual([before, 0]);
  } finally { jest.useRealTimers(); }
});

it("adds what a statement has and the account does not, once, with the payee and category the bank's text had before", async () => {
  const b = budget(), before = structuredClone(b.db.entries);
  const text = "Date,Description,Amount\n2026-06-03,SHOP 0042,-25.00\n2026-06-10,SHOP 0042,-12.00\n2026-06-11,NEW CAFE 7,-4.50\n2026-06-11,NEW CAFE 7,-4.50\n2026-06-12,VISA PAYMENT,40.00\n";
  const input = { add_missing: { account: "Card", text, as: [{ text: "cafe", payee: "Cafe", category: "Fun" }, { text: "visa payment", skip: true }] } };
  const plan = await b.planned("transactions", input);
  expect(plan.items.map((i) => i.next)).toEqual(["-12.00, Food, bank: SHOP 0042", "-4.50, Fun, new payee, bank: NEW CAFE 7", "-4.50, Fun, bank: NEW CAFE 7"]);
  const done = await b.apply(plan.items);
  expect(done.items.every((i) => i.ok)).toBe(true);
  expect(b.db.entries.slice(2).map((e) => [e.date, e.amount, e.categoryId])).toEqual([["2026-06-10", -1200, "food"], ["2026-06-11", -450, "fun"], ["2026-06-11", -450, "fun"]]);
  // Applied again, as after a bank sync that brought the same entries: none is made twice.
  expect((await b.apply(plan.items)).items.every((i) => !i.ok)).toBe(true);
  expect(await b.prepare("transactions", input)).toMatchObject({ ok: false });
  await b.apply(done.undo);
  expect(b.db.entries).toEqual(before);
  expect(b.db.payees.map((x) => x.name)).not.toContain("Cafe");
});

it("adds no line of a statement that may have arrived in the meantime, also days away or between two lines", async () => {
  const b = budget(), arrive = (id: string, date: string) => b.db.entries.push({ id, accountId: "card", date, amount: -1200, payeeId: "shop", categoryId: null, notes: null, cleared: true });
  arrive("old", "2026-06-08");
  const input = { add_missing: { account: "Card", text: "Date,Description,Amount\n2026-06-08,SHOP 0042,-12.00\n2026-06-10,SHOP 0042,-12.00\n2026-06-10,CAFE 7,-12.00\n2026-06-11,KIOSK,-3.00\n" } };
  const plan = await b.planned("transactions", input);
  expect(plan.items).toHaveLength(3);
  expect(plan.warnings.join(" ")).toContain("passed on as text");
  arrive("synced", "2026-06-12");
  expect((await b.apply(plan.items)).items).toMatchObject([{ ok: false, reason: expect.stringContaining("Compare the statement again") }, { ok: false }, { ok: true }]);
  expect(b.db.entries.filter((e) => e.amount === -1200)).toHaveLength(2);
  expect(b.db.payees.map((x) => x.name)).not.toContain("CAFE 7");
  // Compared again, one is still missing.
  expect((await b.planned("transactions", input)).items).toHaveLength(1);
});

it("adds no statement entry that the same change adds by hand, or whose bank number is there by now", async () => {
  const b = budget(), csv = "Date,Description,Amount\n2026-06-10,KIOSK,-3.00\n";
  const both = await b.planned("transactions", { add: [{ account: "Card", date: "2026-06-10", amount: "-3", payee: "Shop" }], add_missing: { account: "Card", text: csv } });
  expect((await b.apply(both.items)).items.map((i) => i.ok)).toEqual([true, false]);
  const ofx = "OFXHEADER:100\n\n<OFX><BANKMSGSRSV1><STMTTRNRS><STMTRS><BANKTRANLIST><STMTTRN><TRNTYPE>DEBIT<DTPOSTED>20260612<TRNAMT>-8.00<FITID>F-1<NAME>BAKER</STMTTRN></BANKTRANLIST></STMTRS></STMTTRNRS></BANKMSGSRSV1></OFX>";
  const plan = await b.planned("transactions", { add_missing: { account: "Card", text: ofx } });
  b.db.entries.push({ id: "synced", accountId: "card", date: "2026-06-12", amount: -950, payeeId: "shop", importedId: "F-1", categoryId: null, notes: null, cleared: true });
  expect((await b.apply(plan.items)).items).toMatchObject([{ ok: false }]);
});

it("adds a payment with the bank's own number once, also when the file repeats it or its date was corrected since", async () => {
  const b = budget(), row = (id: string, name: string) => `<STMTTRN><TRNTYPE>DEBIT<DTPOSTED>20260612<TRNAMT>-8.00<FITID>${id}<NAME>${name}</STMTTRN>`;
  const plan = async (...rows: string[]) => (await b.planned("transactions", { add_missing: { account: "Card", text: `OFXHEADER:100\n\n<OFX><BANKMSGSRSV1><STMTTRNRS><STMTRS><BANKTRANLIST>${rows.join("")}</BANKTRANLIST></STMTRS></STMTTRNRS></BANKMSGSRSV1></OFX>` } })).items;
  const first = await b.apply(await plan(row("F-1", "BAKER"), row("F-1", "BAKER"), row("F-2", "BAKER")));
  expect(first.items.map((i) => i.ok)).toEqual([true, false, true]);
  // Moved so far away that the comparison does not find it any more.
  for (const e of b.db.entries) if (e.amount === -800) e.date = "2026-06-28";
  expect((await b.apply(await plan(row("F-1", "BAKER")))).items).toMatchObject([{ ok: false, reason: expect.stringContaining("own number") }]);
  // Taken back, it can be added again.
  for (const e of b.db.entries) if (e.amount === -800) e.date = "2026-06-12";
  await b.apply(first.undo);
  expect((await b.apply(await plan(row("F-1", "BAKER")))).items).toMatchObject([{ ok: true }]);
});

it("does not lead to adding more entries than one change takes", async () => {
  const hints = async (n: number) => (await checkStatement(budget().source, { account: "Card", text: ["Date,Description,Amount", ...Array.from({ length: n }, (_, i) => `2026-06-10,KIOSK ${i},-${700 + i}.00`)].join("\n") })).hints?.length;
  expect([await hints(MAX_ITEMS), await hints(MAX_ITEMS + 1)]).toEqual([1, undefined]);
});

it("lets no app apply more statement rows than it was shown", async () => {
  const rows = (n: number) => ["Date,Description,Amount", ...Array.from({ length: n }, (_, i) => `2026-06-10,KIOSK ${i},-${700 + i}.00`)].join("\n");
  const waits = async (n: number) => waitsForPerson(await budget().planned("transactions", { add_missing: { account: "Card", text: rows(n) } }));
  expect([await waits(40), await waits(41)]).toEqual([false, true]);
});

it("names the entries of a statement it is not sure about, in warnings short enough to be kept", async () => {
  const b = budget(), day = (i: number) => `2026-06-${String(1 + (i % 28)).padStart(2, "0")}`, name = (i: number) => `UNCLEAR MERCHANT WITH A LONG NAME ${"X".repeat(40)} ${i}`;
  // The same reference with another amount: Bank Reconciliation asks about these.
  for (let i = 0; i < 45; i++) b.db.entries.push({ id: `u${i}`, accountId: "card", date: day(i), amount: -(10000 + i), payeeId: "shop", importedId: `R-${i}`, categoryId: null, notes: null, cleared: true });
  const input = (count: number) => ({ add_missing: { account: "Card", text: ["Date,Description,Reference,Amount", ...Array.from({ length: count }, (_, i) => `${day(i)},${name(i)},R-${i},-${(500 + i).toFixed(2)}`), "2026-06-11,KIOSK,Z-1,-3.00", ""].join("\n") } });
  expect(await b.prepare("transactions", input(45))).toMatchObject({ ok: false, error: expect.stringContaining("too many to leave out") });
  // Then the comparison does not lead there either.
  const hints = async (count: number) => (await checkStatement(b.source, input(count).add_missing)).hints?.length;
  expect([await hints(45), await hints(40)]).toEqual([undefined, 1]);
  const plan = await b.planned("transactions", input(40));
  expect(plan.items).toHaveLength(1);
  const left = plan.warnings.filter((w) => /^(Left|Also left) out/.test(w));
  expect(left).toHaveLength(5);
  expect(left.join(" ").match(/row \d+: \S+ -5\d\d\.00 UNCLEAR/g)).toHaveLength(40);
  expect(Math.max(...plan.warnings.map((w) => w.length))).toBeLessThanOrEqual(1000);
});

it("begins no other line once it may not write any more", async () => {
  const b = budget(), plan = await b.planned("budget", { set: [{ category: "Food", amount: "10" }, { category: "Fun", amount: "20" }] });
  let asked = 0;
  const outcome = await applyItems(b.transport, plan.items, { mayWrite: () => { if ((asked += 1) > 1) throw new Error("this app is not connected any more."); } });
  expect(b.db.writes).toHaveLength(1);
  expect(outcome).toMatchObject({ items: [{ ok: true }, { ok: false, reason: "Not begun: this app is not connected any more." }], undo: [{}] });
});

it("keeps the way back of a line that was written but could not be read again", async () => {
  const b = budget(), plan = await b.planned("budget", { set: [{ category: "Food", amount: "10" }] }), before = structuredClone(b.db);
  const blind = { ...b.transport, getBudgetMonth: async (m: string) => { if (b.db.writes.length) throw new Error("offline"); return b.transport.getBudgetMonth(m); } } as ActualBenchTransport;
  jest.useFakeTimers();
  try {
    const running = applyItems(blind, plan.items); await jest.advanceTimersByTimeAsync(10_000);
    const outcome = await running;
    expect(outcome).toMatchObject({ items: [{ ok: false, reason: expect.stringContaining("could not be read back") }], undo: [{}] });
    expect((await b.apply(outcome.undo)).items).toEqual([{ ok: true }]);
    expect({ ...b.db, writes: [] }).toEqual({ ...before, writes: [] });
  } finally { jest.useRealTimers(); }
});

it("compares again when it had to wait for the go-ahead", async () => {
  const b = budget(), plan = await b.planned("budget", { set: [{ category: "Food", amount: "10" }, { category: "Fun", amount: "20" }] });
  let first = true;
  const outcome = await applyItems(b.transport, plan.items, { mayWrite: async () => { if (!first) return false; first = false; await b.transport.setBudgetAmount("2026-06", "food", 77); return true; } });
  expect(outcome.items).toMatchObject([{ ok: false, reason: expect.stringContaining("changed") }, { ok: true }]);
});

describe("entries that are there already", () => {
  const shopRule = { id: "r1", stage: "default", conditionsOp: "and", conditions: [{ field: "payee", op: "is", value: "shop" }], actions: [{ op: "set", field: "category", value: "food" }] };

  it("runs the budget's rules over them, and takes that back", async () => {
    const b = budget(), before = structuredClone(b.db.entries); b.db.rules.push(shopRule);
    const plan = await b.planned("transactions", { where: { payee: "Shop" }, run_rules: "all" });
    expect(plan.items.map((i) => [i.now, i.next])).toEqual([["no category", "Food"], ["Fun", "Food"]]); expect(plan.warnings[0]).toContain("1 transaction had a category already");
    const done = await b.apply(plan.items);
    expect(b.db.entries.map((e) => e.categoryId)).toEqual(["food", "food"]);
    expect(await b.prepare("transactions", { where: { payee: "Shop" }, run_rules: "all" })).toMatchObject({ ok: false, error: expect.stringContaining("already are as the rules") });
    await b.apply(done.undo);
    expect(b.db.entries).toEqual(before);
  });

  it("leaves out what only Actual can work out, and says so", async () => {
    const b = budget(); b.db.rules.push({ ...shopRule, actions: [{ op: "delete-transaction", value: "" }] });
    expect(await b.prepare("transactions", { where: { payee: "Shop" }, run_rules: "all" })).toMatchObject({ ok: false, error: expect.stringContaining("2 transactions left out: a rule deletes it") });
    expect(b.db.writes).toEqual([]);
  });

  it("makes a payment a transfer and back", async () => {
    const b = budget(), before = structuredClone(b.db.entries); b.db.entries.splice(1);
    const plan = await b.planned("transactions", { where: { text: "x" }, transfer_to: "Bank" });
    expect(plan.items[0].next).toBe("transfer to Bank, no category; a new entry in Bank"); expect(waitsForPerson(plan)).toBe(false);
    const done = await b.apply(plan.items);
    expect(done.items).toEqual([{ ok: true }]); expect(b.db.entries).toHaveLength(2);
    expect((await b.apply(done.undo)).items).toEqual([{ ok: true }]);
    expect(b.db.entries).toEqual(before.slice(0, 1));
  });

  it("takes a split apart and makes it again with the payees of its lines", async () => {
    const b = budget(), row = b.db.entries[0], line = (id: string, amount: number, categoryId: string | null, payeeId: string, transferId: string | null = null) => ({ id, amount, categoryId, notes: null, payeeId, transferId });
    let asked: string[] = [];
    const split = (lines: object[]) => Object.assign(row, { isParent: true, categoryId: null, splitLines: lines });
    split([line("l1", -1500, "food", "shop2"), line("l2", -1000, null, "t-bank", "far")]);
    const transport = { ...b.transport,
      restoreSplit: async ({ restoreTo, counterpartAccountIds }: { restoreTo: Row; counterpartAccountIds: string[] }) => { asked = counterpartAccountIds; Object.assign(row, { isParent: false, categoryId: restoreTo.categoryId, splitLines: [] }); return { differences: [], leftovers: [] }; },
      restructureTransactionAsSplit: async ({ children }: { children: { amount: number; categoryId: string | null; notes: null; payeeId: string }[] }) => { split(children.map((c, i) => line(`m${i}`, c.amount, c.categoryId, c.payeeId, c.payeeId === "t-bank" ? "far2" : null))); },
    } as unknown as ActualBenchTransport;
    const { row: now } = (await createState(transport).entry("e1"))!;
    const step = { do: "unsplit" as const, id: "e1", accountId: "card", before: splitStateOf(now), restoreTo: { ...rowStateOf(now), isParent: false, childCount: 0, categoryId: "fun" }, counterparts: ["bank"] };
    const item = (again?: true) => ({ what: "Shop", now: "split", next: "Fun", steps: [{ ...step, ...(again ? { again } : {}) }] });
    expect([isReversible({ items: [item()] }), isReversible({ items: [item(true)] })]).toEqual([false, true]);
    const done = await applyItems(transport, [item(true)]);
    expect([done.items, asked, row.categoryId]).toEqual([[{ ok: true }], ["bank"], "fun"]);
    const back = await applyItems(transport, done.undo);
    expect(back.items).toEqual([{ ok: true }]); expect((row.splitLines as object[])).toMatchObject([{ amount: -1500, categoryId: "food", payeeId: "shop2" }, { amount: -1000, payeeId: "t-bank" }]);
    // The way back from that knows where the other side of the transfer is.
    expect(back.undo[0].steps).toMatchObject([{ do: "unsplit", counterparts: ["bank"] }]);
    // Somebody changed a line since: it is left alone.
    (row.splitLines as { amount: number }[])[0].amount = -1400;
    expect((await applyItems(transport, back.undo)).items[0].ok).toBe(false); expect(row.isParent).toBe(true);
  });

  it("marks the other side of a transfer line as cleared again when the split is made again", async () => {
    const b = budget(), row = b.db.entries[0], line = (id: string, amount: number, payeeId: string, transferId: string | null, notes: string | null = null) => ({ id, amount, categoryId: null, notes, payeeId, transferId });
    Object.assign(row, { isParent: true, categoryId: null, splitLines: [line("l1", -1500, "t-bank", "near", "one"), line("l2", -1500, "t-bank", "far", "two")] });
    const transport = { ...b.transport,
      restoreSplit: async () => { Object.assign(row, { isParent: false, splitLines: [] }); return { differences: [], leftovers: [] }; },
      restructureTransactionAsSplit: async () => { Object.assign(row, { isParent: true, splitLines: [line("m1", -1500, "t-bank", "near2", "one"), line("m2", -1500, "t-bank", "far2", "two")] }); for (const [id, transferId] of [["near2", "m1"], ["far2", "m2"]]) b.db.entries.push({ id, accountId: "bank", date: "2026-06-03", amount: 1500, payeeId: "t-card", categoryId: null, notes: null, cleared: false, transferId }); },
    } as unknown as ActualBenchTransport;
    const { row: now } = (await createState(transport).entry("e1"))!;
    const done = await applyItems(transport, [{ what: "Shop", now: "split", next: "one", steps: [{ do: "unsplit", id: "e1", accountId: "card", before: splitStateOf(now), restoreTo: { ...rowStateOf(now), isParent: false, childCount: 0 }, counterparts: ["bank"], again: true, cleared: ["l2"] }] }]);
    expect((await applyItems(transport, done.undo)).items).toEqual([{ ok: true }]);
    expect(["near2", "far2"].map((id) => b.db.entries.find((e) => e.id === id)!.cleared)).toEqual([false, true]);
  });

  it("says that nothing was changed only when it could be read again, and never for a new entry", async () => {
    const values = { date: "2026-06-03", amount: -500, payeeId: "shop", categoryId: "food", notes: null, cleared: false }, b = budget(), item = (step: object) => [{ what: "x", now: null, next: null, steps: [step] }] as never;
    b.db.failOn = "create entry";
    expect((await b.apply(item({ do: "addEntry", ref: "new:1", accountId: "card", values }))).items).toEqual([{ ok: false, reason: expect.any(String) }]);
    b.db.failOn = "update entry"; const { row } = (await createState(b.transport).entry("e2"))!;
    expect((await b.apply(item({ do: "editEntry", id: "e2", accountId: "card", before: { date: row.date, amount: row.amount, payeeId: row.payeeId, categoryId: row.categoryId, notes: row.notes, cleared: row.cleared }, after: { categoryId: "food" } }))).items).toEqual([{ ok: false, reason: expect.any(String), unchanged: true }]);
  });

  it("joins the other side a person chose where two could be it", async () => {
    const b = budget(); b.db.entries.splice(1);
    for (const id of ["in1", "in2"]) b.db.entries.push({ id, accountId: "bank", date: "2026-06-05", amount: 2500, payeeId: "shop2", categoryId: null, notes: null, cleared: true });
    const reader = { today: "2026-06-15", source: b.source, state: createState(b.transport), bench: null }, dir = await readDirectory(reader), found = [(await reader.state.entry("e1"))!];
    await expect(planToTransfer(reader, dir, found, "Bank", [])).rejects.toThrow("several entries");
    const [item] = await planToTransfer(reader, dir, found, "Bank", [], "in2");
    expect(item.steps[1]).toMatchObject({ do: "mergeEntries", ids: ["in2", expect.any(String)] });
    await expect(planToTransfer(reader, dir, found, "Bank", [], "gone")).rejects.toThrow("just changed");
  });

  it("joins the other side when the bank brought it already, which waits for a person", async () => {
    const b = budget(); b.db.entries.splice(1);
    const query = b.source.query; b.db.entries.push({ id: "in", accountId: "bank", date: "2026-06-05", amount: 2500, payeeId: "shop2", categoryId: null, notes: null, cleared: true });
    Object.assign(b.source, { query: async (q: { select: string[] }) => (q.select.includes("reconciled") ? query(q as never) : [{ id: "e1" }]) });
    const plan = await b.planned("transactions", { where: { text: "x" }, transfer_to: "Bank" });
    expect(plan.items[0].next).toContain("the entry of 2026-06-05 there becomes its other side"); expect(waitsForPerson(plan)).toBe(true);
    const done = await b.apply(plan.items);
    expect(done).toMatchObject({ items: [{ ok: true }], undo: [] }); expect(b.db.entries).toHaveLength(2);
    const [from, to] = [b.db.entries.find((e) => e.id === "e1")!, b.db.entries.find((e) => e.id === "in")!];
    expect([from.transferId, to.transferId]).toEqual(["in", "e1"]); expect([from.payeeId, to.payeeId]).toEqual(["t-bank", "t-card"]);
  });

  it("does not join an entry that changed since, and offers no way back from a merge whose answer got lost", async () => {
    const joining = async () => {
      const b = budget(); b.db.entries.splice(1);
      const query = b.source.query; b.db.entries.push({ id: "in", accountId: "bank", date: "2026-06-05", amount: 2500, payeeId: "shop2", categoryId: null, notes: null, cleared: true });
      Object.assign(b.source, { query: async (q: { select: string[] }) => (q.select.includes("reconciled") ? query(q as never) : [{ id: "e1" }]) });
      return { b, plan: await b.planned("transactions", { where: { text: "x" }, transfer_to: "Bank" }) };
    };
    const moved = await joining(); moved.b.db.entries[1].date = "2026-07-05";
    expect((await moved.b.apply(moved.plan.items)).items).toEqual([{ ok: false, reason: expect.stringContaining("changed since") }]); expect(moved.b.db.writes).toEqual([]);
    const lost = await joining(); lost.b.db.failOn = "merge answer";
    expect(await lost.b.apply(lost.plan.items)).toMatchObject({ items: [{ ok: false }], undo: [] }); expect(lost.b.db.entries).toHaveLength(2);
  });

  it("merges two entries of one amount only", async () => {
    const b = budget();
    expect(await b.prepare("transactions", { where: { payee: "Shop" }, merge: true })).toMatchObject({ ok: false, error: expect.stringContaining("the same amount") });
    b.db.entries[1].amount = -2500; Object.assign(b.db.entries[1], { importedPayee: "SHOP 0042" });
    const plan = await b.planned("transactions", { where: { payee: "Shop" }, merge: true });
    expect(plan.items[0].next).toBe('one: Shop, 2026-06-04, Fun, note "old"'); expect(waitsForPerson(plan)).toBe(true);
    b.db.entries[0].notes = "changed"; expect((await b.apply(plan.items)).items[0]).toMatchObject({ ok: false }); expect(b.db.entries).toHaveLength(2);
    b.db.entries[0].notes = null; expect((await b.apply(plan.items)).items).toEqual([{ ok: true }]); expect(b.db.entries).toHaveLength(1);
  });

  it("books what an account is off by, unless it changed meanwhile", async () => {
    const b = budget(), plan = await b.planned("transactions", { correct_balance: { account: "Bank", balance: "92.50", category: "Fun" } });
    expect(plan.items[0]).toMatchObject({ now: "100.00", next: "92.50, with an entry of -7.50 on 2026-06-15, Fun" });
    Object.assign(b.transport, { getAccountBalances: async () => new Map([["bank", 90]]) });
    expect((await b.apply(plan.items)).items[0]).toMatchObject({ ok: false }); expect(b.db.writes).toEqual([]);
    expect(await b.prepare("transactions", { correct_balance: { account: "Bank", balance: "90" } })).toMatchObject({ ok: false, error: expect.stringContaining("nothing to correct") });
  });

  it("shows the category a rule gives to what is added", async () => {
    const b = budget(); b.db.rules.push(shopRule);
    const plan = await b.planned("transactions", { add: [{ account: "Bank", date: "2026-06-10", amount: "-5", payee: "Shop" }] });
    expect(plan.items[0].next).toBe("-5.00, Food"); expect(plan.warnings).toEqual(["A rule of the budget sets the category of 1 of these."]);
  });

  it("moves an account off budget only with a person's yes", async () => {
    const b = budget(), plan = await b.planned("names", { items: [{ do: "off-budget", kind: "account", name: "Card" }] });
    expect(waitsForPerson(plan)).toBe(true); const done = await b.apply(plan.items); expect(b.db.accounts[1].offBudget).toBe(true);
    await b.apply(done.undo); expect(b.db.accounts[1].offBudget).toBe(false);
  });
});

it("writes nothing when somebody gave up on the run while the budget was fetched again", async () => {
  const b = budget(), plan = await b.planned("budget", { set: [{ category: "Food", amount: "10" }] }), before = structuredClone(b.db.budgeted); let asked = 0;
  const done = await applyItems(b.transport, plan.items, { mayWrite: async () => { if ((asked += 1) > 1) throw new Error("somebody gave up on it."); return true; } });
  expect(done).toMatchObject({ wrote: false, items: [{ ok: false, reason: "Not begun: somebody gave up on it." }] }); expect(b.db.budgeted).toEqual(before);
});

it("books the rest of a statement only on the balance it was worked out from", async () => {
  const text = "Date,Description,Amount\n2026-06-03,Shop,-25.00\n2026-06-04,Kiosk,-40.00", settle = (over: object) => ({ add_missing: { account: "Card", text, settle: { closing_balance: "-66.00", book_rest: "Fun", ...over } } });
  const start = () => { const b = budget(); b.db.entries[0].payeeName = "Shop"; b.db.entries[1].payeeName = "Kiosk"; b.db.entries.forEach((e) => { e.cleared = true; }); return b; };
  const late = start(), plan = await late.planned("transactions", settle({}));
  expect(plan.items.map((i) => i.next)).toEqual(["-1.00, Fun"]); expect(plan.warnings.join(" ")).toContain("give its closing date too");
  late.db.entries.push({ id: "own", accountId: "card", date: "2026-06-04", amount: -100, payeeId: "shop", categoryId: null, notes: null, cleared: true });
  expect((await late.apply(plan.items)).items).toEqual([{ ok: false, reason: expect.stringContaining("cleared balance is not the one") }]); expect(late.db.entries).toHaveLength(3);
  // Two lines that were not done and cancel each other out leave the balance as expected, and still nothing is booked.
  const pair = start(); for (const [id, amount, name] of [["up", 1_000, "Refund"], ["down", -1_000, "Cinema"]] as const) pair.db.entries.push({ id, accountId: "card", date: "2026-06-04", amount, payeeId: null, payeeName: name, categoryId: null, notes: null, cleared: false });
  const four = await pair.planned("transactions", { add_missing: { account: "Card", text: `${text}\n2026-06-04,Refund,10.00\n2026-06-04,Cinema,-10.00`, settle: { closing_balance: "-66.00", book_rest: "Fun" } } });
  expect(four.items.map((i) => i.next)).toEqual(["cleared", "cleared", "-1.00, Fun"]);
  for (const e of pair.db.entries.slice(-2)) e.notes = "changed meanwhile";
  expect((await pair.apply(four.items)).items.map((i) => (i.ok ? "ok" : i.reason))).toEqual([expect.stringContaining("changed since"), expect.stringContaining("changed since"), expect.stringContaining("line of the statement before")]);
  // An entry given in the same change counts, and so does one between the last row and the closing date.
  const both = start(), fee = { account: "Card", date: "2026-06-04", amount: "-1", cleared: true };
  expect((await both.planned("transactions", { add: [fee], ...settle({}) })).warnings.join(" ")).toContain("then agrees with the statement: -66.00");
  both.db.entries.push({ id: "own", accountId: "card", date: "2026-06-20", amount: -100, payeeId: "shop", categoryId: null, notes: null, cleared: true });
  expect(await both.prepare("transactions", settle({ closing_date: "2026-06-30" }))).toMatchObject({ ok: false, error: expect.stringContaining("agrees with the statement: -66.00 on 2026-06-30") });
  // More rows than an app is shown wait for a person, also when nothing of it is new.
  expect(waitsForPerson({ ...plan, items: Array.from({ length: 41 }, () => plan.items[0]) })).toBe(true);
});

it("settles a statement: clears, adds, corrects when asked, and says or books what is still apart", async () => {
  const b = budget(); b.db.entries[0].cleared = false; b.db.entries[0].payeeName = "Shop"; b.db.entries[1].payeeName = "Kiosk Central";
  const text = "Date,Description,Amount\n2026-06-03,Shop,-25.00\n2026-06-04,Kiosk Central,-42.00\n2026-06-05,Bakery,-6.00", ask = (settle: object) => ({ add_missing: { account: "Card", text, settle } });
  const said = await b.planned("transactions", ask({ closing_balance: "-73.00" }));
  expect(said.items.map((i) => [i.now, i.next])).toEqual([["not cleared", "cleared"], [null, expect.stringContaining("-6.00")]]);
  expect(said.warnings.join(" ")).toContain("will be -71.00 and the statement says -73.00: 2.00 apart. 1 entry is not decided yet.");
  expect(await b.prepare("transactions", ask({ closing_balance: "-73.00", book_rest: "Fun" }))).toMatchObject({ ok: false, error: expect.stringContaining("not decided yet") });
  const all = await b.planned("transactions", ask({ closing_balance: "-75.00", correct_amounts: true, book_rest: "Fun" }));
  expect(all.items.map((i) => i.next)).toEqual(["-42.00, as the bank has it", "cleared", expect.stringContaining("-6.00"), "-2.00, Fun"]); expect(all.title).toContain("Settle");
  const done = await b.apply(all.items); expect(done.items.every((i) => i.ok)).toBe(true);
  expect(b.db.entries.reduce((n, e) => n + Number(e.amount), 0)).toBe(-7_500); expect(b.db.entries.every((e) => e.cleared)).toBe(true);
  expect(await b.prepare("transactions", ask({ closing_balance: "-75.00" }))).toMatchObject({ ok: false, error: expect.stringContaining("then agrees with the statement: -75.00") });
});

it("says what a new rule would have done to past transactions", async () => {
  const b = budget(), row = (id: string, over: object) => ({ id, date: "2026-06-03", amount: -2_500, account: "card", payee: "shop", category: null, notes: null, imported_payee: "SHOP 0042", cleared: true, reconciled: false, is_parent: false, transfer_id: null, ...over });
  Object.assign(b.source, { query: async () => [row("e1", {}), row("e2", { category: "food" }), row("e3", { imported_payee: "BAKERY" }), row("e4", { transfer_id: "x" })] });
  const rule = (value: string) => ({ items: [{ do: "create", when: [{ field: "imported_payee", op: "contains", value }], then: [{ set: "category", to: "Food" }] }] });
  expect((await b.planned("rules", rule("shop"))).warnings.join(" ")).toContain("It fits 2 transactions of the last 12 months. 1 would have got another category or payee than now, such as 2026-06-03 Shop -25.00: no category to Food");
  expect((await b.planned("rules", rule("shpo"))).warnings.join(" ")).toContain("fits no transaction of the last 12 months, so check what it looks for");
});

it("does not call a transaction unchanged when it cannot tell what a rule would do to it", async () => {
  const b = budget(); b.db.rules.push({ id: "split", stage: "default", conditionsOp: "and", conditions: [{ field: "imported_payee", op: "contains", value: "shop", type: "string" }], actions: [{ op: "set-split-amount", value: 100, options: { splitIndex: 1, method: "fixed-amount" } }] });
  Object.assign(b.source, { query: async () => [{ id: "e1", date: "2026-06-03", amount: -2_500, account: "card", payee: "shop", category: null, notes: null, imported_payee: "SHOP 0042", cleared: true, reconciled: false, is_parent: false, transfer_id: null }] });
  const dir = await readDirectory({ today: "2026-06-15", source: b.source, state: createState(b.transport) });
  expect(await tryRules({ today: "2026-06-15", source: b.source, state: createState(b.transport) }, dir, [{ rule: b.db.rules[0] as never, words: "shops" }])).toEqual(["It fits 1 transaction of the last 12 months. What it would have done to them is not known, because it splits it."]);
});

const tidied = (b: ReturnType<typeof budget>) => Object.assign(b.source, {
  query: async (q: { groupBy?: unknown }) => (q.groupBy ? [{ payee: "kiosk", category: "food", count: 9 }] : b.db.entries.filter((e) => !e.categoryId).map((e) => ({ id: e.id, payee: e.payeeId }))), rules: async () => structuredClone(b.db.rules), payees: async () => b.db.payees, schedules: async () => [],
  upkeep: async () => ({ categories: b.db.categories, groups: b.db.groups, dismissals: [], suppressions: [], payeeMetadata: new Map(), uses: new Map(b.db.payees.map((p) => [p.id, b.db.entries.filter((e) => e.payeeId === p.id).length])) }),
});

it("leaves rules for a person when deleting one could change what happens", async () => {
  const b = budget(), rule = (id: string, category: string, conditions: object[]) => ({ id, stage: "default", conditionsOp: "and", conditions, actions: [{ op: "set", field: "category", value: category, type: "id" }] }), shop = [{ field: "imported_payee", op: "is", value: "shop", type: "string" }];
  tidied(b);
  // The copy has the last word over the rule in between. A year and a month of it do not contradict each other.
  b.db.rules = [rule("a", "food", shop), rule("b", "fun", shop), rule("c", "food", shop), rule("d", "fun", [{ field: "date", op: "is", value: "2026", type: "date" }, { field: "date", op: "is", value: "2026-06", type: "date" }])];
  expect(await b.prepare("tidy", { rules: true })).toMatchObject({ ok: false, error: expect.stringMatching(/nothing here that is certain enough.*decision/) });
  // A schedule's rule in between can set the category too.
  b.db.rules = [rule("a", "food", shop), { ...rule("b", "fun", shop), actions: [{ op: "link-schedule", value: "s", type: "id" }, { op: "set", field: "category", value: "fun", type: "id" }] }, rule("c", "food", shop)];
  expect(await b.prepare("tidy", { rules: true })).toMatchObject({ ok: false });
  // Adding a note twice is not the same as adding it once.
  const note = { stage: "default", conditionsOp: "and", conditions: shop, actions: [{ op: "append-notes", value: "x" }] }; b.db.rules = [{ id: "a", ...note }, { id: "b", ...note }];
  expect(await b.prepare("tidy", { rules: true })).toMatchObject({ ok: false });
});

it("keeps a payee that a loan uses or a new rule names, and does not guess when Bench's pages cannot be read", async () => {
  const b = budget(); tidied(b); b.db.schedules = []; b.db.payees = [{ id: "shop", name: "Shop" }, { id: "lender", name: "Lender" }, { id: "nobody", name: "Nobody" }];
  const bench = (paymentRules: () => Promise<unknown[]>) => ({ cards: async () => ({ cards: [] }), allPlans: async () => ({ plans: [], unreadable: [] }), registry: async () => ({ assets: [] }), debts: async () => [{ id: "d", name: "Car" }], loan: async () => null, paymentRules }) as never;
  const ask = (paymentRules: () => Promise<unknown[]>) => planChange({ today: "2026-06-15", source: b.source, state: createState(b.transport), bench: bench(paymentRules) }, "tidy", { unused_payees: true });
  const answer = await ask(async () => [{ conditions: [{ field: "payee", operator: "equals", value: "lender" }] }]); if (!answer.ok) throw new Error(answer.error);
  expect(answer.plan.items.map((i) => i.what)).toEqual(["Payee Nobody"]); expect(answer.plan.warnings.join(" ")).toContain("Lender (the loan Car)");
  b.db.rules = [{ id: "new", stage: "default", conditionsOp: "and", conditions: [{ field: "payee", op: "is", value: "nobody", type: "id" }], actions: [] }];
  expect((await b.apply(answer.plan.items)).items).toEqual([{ ok: false, reason: "A rule uses it by now." }]);
  b.db.rules = []; expect(await ask(async () => { throw new Error("no"); })).toMatchObject({ ok: false, error: expect.stringContaining("the loan Car could not be read") });
});

it("still takes back a category after the same change merged the payee", async () => {
  const b = budget(), before = { date: "2026-06-03", amount: -2_500, payeeId: "shop", categoryId: null, notes: null, cleared: true }, set = { what: "Shop", now: null, next: "Food", steps: [{ do: "editEntry" as const, id: "e1", accountId: "card", before, after: { categoryId: "food" } }] }, merge = { what: "Payee", now: null, next: "merged", steps: [{ do: "merge" as const, into: "shop2", ids: ["shop"] }] };
  const done = await b.apply([set, merge]); expect(done.items.every((i) => i.ok)).toBe(true);
  expect((await b.apply(done.undo)).items).toEqual([{ ok: true }]); expect(b.db.entries.find((e) => e.id === "e1")).toMatchObject({ categoryId: null, payeeId: "shop2" });
});

it("says what still uses something before it is deleted", async () => {
  const b = budget(); b.db.payees.push({ id: "old-payee", name: "Old payee" }); b.db.entries.length = 0;
  b.db.rules.push({ id: "r-old", stage: "default", conditionsOp: "and", conditions: [{ field: "payee", op: "is", value: "old-payee", type: "id" }], actions: [{ op: "set", field: "category", value: "food", type: "id" }] });
  b.db.schedules.push({ id: "s-old", name: "Old bill", completed: false, payeeId: "old-payee", accountId: null });
  const plan = await b.planned("names", { items: [{ kind: "payee", do: "delete", name: "Old payee" }] });
  expect(plan.warnings.join(" ")).toContain('"Old payee" is still used by 1 rule, 1 schedule (Old bill). They will');
});

it("tidies up only what is certain, and names the rest", async () => {
  const b = budget(), usual = [{ payee: "shop", category: "food", count: 9 }, { payee: "shop", category: "fun", count: 1 }, { payee: "kiosk", category: "food", count: 2 }];
  b.db.payees.push({ id: "kiosk", name: "Kiosk" }); b.db.entries.push({ id: "e9", accountId: "card", date: "2026-06-09", amount: -300, payeeId: "kiosk", categoryId: null, notes: null, cleared: true });
  const same = { stage: "default", conditionsOp: "and", conditions: [{ field: "imported_payee", op: "contains", value: "gym", type: "string" }], actions: [{ op: "set", field: "category", value: "fun", type: "id" }] };
  b.db.rules = [{ id: "a", ...same }, { id: "b", ...structuredClone(same) }, { id: "c", ...structuredClone(same), conditions: [{ field: "payee", op: "is", value: "gone", type: "id" }] }, { id: "d", ...structuredClone(same), conditionsOp: "or", conditions: [{ field: "payee", op: "is", value: "gone", type: "id" }, { field: "payee", op: "is", value: "shop", type: "id" }] }];
  Object.assign(b.source, {
    query: async (q: { groupBy?: unknown }) => (q.groupBy ? usual : b.db.entries.filter((e) => !e.categoryId).map((e) => ({ id: e.id, payee: e.payeeId }))), rules: async () => structuredClone(b.db.rules), payees: async () => b.db.payees, schedules: async () => [],
    upkeep: async () => ({ categories: b.db.categories, groups: b.db.groups, dismissals: [], suppressions: [], payeeMetadata: new Map(), uses: new Map() }),
  });
  // The second rule of "or" can still fit through the shop, so it is left for a person; it also gives the shop's entry its category.
  const plan = await b.planned("tidy", { categories: true, rules: true });
  expect(plan.items.map((i) => [i.now, i.next])).toEqual([["no category", "Fun (by your rules)"], ["it looks for something that was deleted", "deleted"], ["the same as the rule before it", "deleted"]]);
  expect(plan.warnings.join(" ")).toMatch(/1 transaction without a category has no payee with a usual one.* need/);
  b.db.rules = []; expect((await b.planned("tidy", { categories: true })).items[0].next).toBe("Food (9 of 10 times before)");
  const done = await b.apply(plan.items.slice(0, 1)); expect(done.items).toEqual([{ ok: true }]); expect(b.db.entries.find((e) => e.id === "e1")!.categoryId).toBe("fun");
  expect(await b.prepare("tidy", {})).toMatchObject({ ok: false, error: expect.stringContaining("Say what to tidy") });
});

it("says which deleted entries came from a bank, also those Bench added from a statement", async () => {
  const b = budget(), one = b.db.entries.find((e) => e.id === "e1")!, imported = async (importedId: string | null) => { one.importedId = importedId; const p = await b.planned("transactions", { where: { text: "shop" }, delete: true }); return [p.items.some((i) => i.steps.some((s) => s.do === "deleteEntry" && !!s.imported)), p.warnings.join().includes("came from a bank")]; };
  expect(await imported("actual-bench:bank:77")).toEqual([true, true]); expect(await imported("77")).toEqual([true, true]); expect(await imported("actual-bench:0b1c")).toEqual([false, false]);
});

it("leaves the last word to the rules of the budget, says so, and undoes only what was applied", async () => {
  const b = budget(), create = b.transport.createTransactionsForSync, before = structuredClone(b.db.entries), text = { what: "w", now: null, next: "n" };
  // Actual runs its rules on what is added.
  b.transport.createTransactionsForSync = async (all) => { const made = await create(all); b.db.entries.at(-1)!.categoryId = "fun"; return { ...made, created: [{ ...made.created[0], applied: { categoryId: "fun" } }] } as never; };
  const plan = await b.planned("transactions", { add: ["-1", "-2", "-3"].map((amount) => ({ date: "2026-06-01", account: "Bank", amount, payee: "Kiosk" })) });
  expect(plan.items.map((i) => i.steps.length)).toEqual([2, 1, 1]);
  const some = chosen(plan, { left: [0], picks: [{ at: 1, categoryId: "food", ...text }] }), done = await b.apply(some.items), added = b.db.entries.slice(before.length);
  expect(done.items).toEqual([{ ok: true }, { ok: true }]); expect(added.map((e) => [e.amount, e.categoryId])).toEqual([[-200, "fun"], [-300, "fun"]]);
  expect(done.notes).toEqual(["A rule in Actual gave a new transaction another category than the one shown."]);
  expect(b.db.payees.filter((p) => p.name === "Kiosk")).toHaveLength(1); expect(new Set(added.map((e) => e.payeeId)).size).toBe(1);
  await b.apply(done.undo); expect(b.db.entries).toEqual(before); expect(b.db.payees.some((p) => p.name === "Kiosk")).toBe(false);
});
