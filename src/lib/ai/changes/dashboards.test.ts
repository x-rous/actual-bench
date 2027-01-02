import type { ActualBenchTransport } from "@/lib/actual/transport";
import { cardPeriod, laidOut, periodText, readDashboards, type Dashboard, type DashboardCard } from "@/lib/ai/dashboard";
import { getDetails } from "@/lib/ai/tools/recordTools";
import type { ToolSource } from "@/lib/ai/tools/source";
import { applyItems } from "./apply";
import { planChange } from "./plan";
import { createState } from "./state";
import type { ChangeOutcome } from "./types";

const card = (id: string, type: string, x: number, y: number, width: number, height: number, meta: Record<string, unknown> | null): DashboardCard => ({ id, dashboardId: "main", type, x, y, width, height, meta });

/** Actual's dashboards in memory. `writes` false is what the HTTP API server can do. */
function reports({ writes = true, flags = [] as string[], serverVersion = undefined as string | undefined } = {}) {
  let n = 0;
  const db = { pages: [{ id: "main", name: "Main" }], cards: [card("c1", "net-worth-card", 0, 0, 8, 2, null), card("c2", "markdown-card", 8, 0, 4, 2, { content: "## Hello" }), card("c3", "crossover-card", 0, 2, 5, 3, { name: "Freedom" })] };
  const TABLES: Record<string, () => unknown[]> = {
    dashboard_pages: () => db.pages, dashboard: () => db.cards.map(({ dashboardId, meta, ...c }, i) => ({ ...c, dashboard_page_id: dashboardId, meta: i % 2 ? meta : meta && JSON.stringify(meta) })),
    custom_reports: () => [{ id: "r1", name: "Fun by month" }], preferences: () => [...flags.map((f) => ({ id: `flags.${f}`, value: "true" })), { id: "flags.other", value: "false" }], transactions: () => [{ date: "2024-02-03" }],
  };
  const transport = {
    getAccounts: async () => [{ id: "bank", name: "Bank", offBudget: false, closed: false }, { id: "card", name: "Card", offBudget: false, closed: false }], getAccountGroups: async () => [], getPayees: async () => [{ id: "shop", name: "Shop" }], getTags: async () => [],
    getCategoryGroups: async () => ({ groups: [{ id: "living", name: "Living", isIncome: false, hidden: false }], categories: [{ id: "food", name: "Food", groupId: "living", isIncome: false, hidden: false }, { id: "rent", name: "Rent", groupId: "living", isIncome: false, hidden: false }] }),
    runQuery: async ({ ActualQLquery: q }: { ActualQLquery: { table: string } }) => ({ data: structuredClone(TABLES[q.table]()) }), sync: async () => {},
    ...(writes ? { dashboards: {
      createPage: async (name: string) => { const id = `page-${(n += 1)}`; db.pages.push({ id, name }); return id; },
      renamePage: async (id: string, name: string) => { db.pages.find((p) => p.id === id)!.name = name; },
      deletePage: async (id: string) => { db.pages = db.pages.filter((p) => p.id !== id); db.cards = db.cards.filter((c) => c.dashboardId !== id); },
      addCard: async (c: Omit<DashboardCard, "id">) => { const id = `card-${(n += 1)}`; db.cards.push({ ...c, id }); return id; },
      updateCard: async (id: string, patch: object) => { Object.assign(db.cards.find((c) => c.id === id)!, patch); },
      removeCard: async (id: string) => { db.cards = db.cards.filter((c) => c.id !== id); },
    } } : {}),
  } as unknown as ActualBenchTransport;
  const source = { today: "2026-06-15", accounts: transport.getAccounts, payees: transport.getPayees, insights: async () => ({ facts: { accounts: [], reclassified: [] }, categories: new Map(), excluded: [], notes: [] }) } as unknown as ToolSource;
  const prepare = (input: unknown) => planChange({ today: "2026-06-15", source, state: createState(transport, { mode: "browser-api", serverVersion } as never) }, "dashboards", input);
  const planned = async (input: unknown) => { const r = await prepare(input); if (!r.ok) throw new Error(r.error); return r.plan; };
  const apply = async (input: unknown) => { const plan = await planned(input), done = await applyItems(transport, plan.items); expect(done.items.filter((i) => !i.ok)).toEqual([]); return done; };
  const undo = async (done: ChangeOutcome) => applyItems(transport, done.undo.map((u) => u));
  const page = (name: string) => { const p = db.pages.find((x) => x.name === name)!; return { ...p, cards: db.cards.filter((c) => c.dashboardId === p.id) } as Dashboard; };
  return { db, transport, prepare, planned, apply, undo, page };
}
const withoutIds = (cards: DashboardCard[]) => cards.map((c) => ({ ...c, id: "", dashboardId: "" }));

it("fills every row to the full width with one height", () => {
  expect(laidOut([{ width: 3, height: 2 }, { width: 3, height: 1 }, { width: 3, height: 2 }, { width: 6, height: 3 }, { width: 8, height: 3 }], 4)).toEqual([
    { x: 0, y: 4, width: 4, height: 2 }, { x: 4, y: 4, width: 4, height: 2 }, { x: 8, y: 4, width: 4, height: 2 }, { x: 0, y: 6, width: 12, height: 3 }, { x: 0, y: 9, width: 12, height: 3 },
  ]);
  for (const widths of [[5, 6], [3, 4, 4], [2, 3, 5]]) expect(laidOut(widths.map((width) => ({ width, height: 2 }))).reduce((s, b) => s + b.width, 0)).toBe(12);
});

it("keeps a period the way Actual moves it on", () => {
  const of = (text: string) => cardPeriod(text, "2026-01-15", "2024-02");
  expect(of("last-6-months")).toEqual({ start: "2025-08", end: "2026-01", mode: "sliding-window" });
  expect(of("last-month")).toEqual({ start: "2025-12", end: "2025-12", mode: "lastMonth" });
  expect(of("all")).toEqual({ start: "2024-02", end: "2026-01", mode: "full" });
  // Nothing is entered before this month.
  expect(cardPeriod("all", "2026-01-15", "2026-03")).toEqual({ start: "2026-01", end: "2026-01", mode: "full" });
  expect(of("2025-01 to 2025-06")).toEqual({ start: "2025-01", end: "2025-06", mode: "static" });
  expect(["this-month", "last-6-months", "last-month", "all", "2025-01 to 2025-06"].map((t) => periodText(of(t)))).toEqual(["this month", "last 6 months", "last month", "all time", "Jan 2025 to Jun 2025"]);
  for (const wrong of ["soon", "2025-06 to 2025-01", "2025-13", "last-0-months"]) expect(() => of(wrong)).toThrow("one of");
});

it("makes a dashboard with its cards, and takes it away again", async () => {
  const b = reports(), before = structuredClone(b.db);
  const input = { dashboard: "Money", create: true, cards: [
    { card: "Spent", kind: "total", direction: "out", size: "small" }, { card: "A month", kind: "total", direction: "out", show: "per-month", period: "last-12-months", size: "small" },
    { card: "Living", kind: "spending", categories: ["Living"], compare: "average-6" }, { card: "Fun", kind: "report", report: "Fun by month" }, { card: "Food on the card", kind: "calendar", accounts: ["Card"], categories: ["Food"] },
  ] };
  const plan = await b.planned(input);
  expect(b.db).toEqual(before);
  expect(plan.items.map((i) => i.next)).toEqual(["new, with 5 cards", "total, this month, money out, 3 of 12 columns wide", expect.stringContaining("average a month, last 12 months"), expect.stringContaining("against the average of 6 months, Living"), expect.any(String), expect.stringContaining("Card, Food")]);
  expect(plan.warnings.join()).toContain("differ from Bench's"); expect(plan.warnings.join()).toContain("not over yet");
  const done = await b.apply(input), made = b.page("Money");
  expect(made.cards.map((c) => [c.type, c.x, c.y, c.width, c.height])).toEqual([["summary-card", 0, 0, 3, 3], ["summary-card", 3, 0, 3, 3], ["spending-card", 6, 0, 6, 3], ["custom-report", 0, 3, 6, 4], ["calendar-card", 6, 3, 6, 4]]);
  expect(made.cards[0].meta).toEqual({ name: "Spent", content: '{"type":"sum","fontSize":32}', timeFrame: { start: "2026-06", end: "2026-06", mode: "sliding-window" }, conditionsOp: "and", conditions: [{ field: "account", op: "onBudget", value: "" }, { field: "transfer", op: "is", value: false }, { field: "amount", op: "lt", value: 0 }] });
  expect(made.cards[2].meta).toMatchObject({ mode: "average", averageRange: { mode: "last-n-months", months: 6 }, isLive: true, conditions: [{ field: "category_group", op: "is", value: "living" }] });
  expect(made.cards[3].meta).toEqual({ id: "r1" });
  // A card that was only dragged is still the one that was made.
  b.db.cards.at(-1)!.y = 20;
  await b.undo(done);
  expect(b.db).toEqual(before);
});

it("keeps a dashboard that got other cards since", async () => {
  const b = reports(), done = await b.apply({ dashboard: "Money", create: true, cards: [{ card: "Net worth", kind: "net-worth" }] });
  b.db.cards.push({ ...card("mine", "markdown-card", 0, 5, 4, 2, { content: "mine" }), dashboardId: b.page("Money").id });
  const undone = await b.undo(done);
  expect(undone.items.some((i) => !i.ok)).toBe(true);
  expect(b.page("Money").cards.map((c) => c.id)).toEqual(["mine"]);
});

it("changes, resizes, removes and adds cards on one there is, and puts all of it back", async () => {
  const b = reports(), before = structuredClone(b.db);
  const done = await b.apply({ cards: [{ do: "change", card: "Net Worth", rename: "Worth", period: "this-year", size: "full" }, { do: "remove", card: "Hello" }, { card: "Notes", kind: "text", text: "## Notes" }] });
  expect(b.page("Main").cards.map((c) => [c.type, c.x, c.y, c.width, c.height, c.meta?.name ?? null])).toEqual([["net-worth-card", 0, 0, 12, 2, "Worth"], ["crossover-card", 0, 2, 12, 3, "Freedom"], ["markdown-card", 0, 5, 12, 1, null]]);
  await b.undo(done);
  expect(withoutIds(b.db.cards).sort((x, y) => x.y - y.y || x.x - y.x)).toEqual(withoutIds(before.cards));
});

it("deletes a dashboard and makes it again with its cards, but never the last one", async () => {
  const b = reports();
  expect(await b.prepare({ dashboard: "Main", delete: true })).toMatchObject({ ok: false, error: expect.stringContaining("last dashboard") });
  await b.apply({ dashboard: "Money", create: true, cards: [{ card: "Flow", kind: "cash-flow" }, { card: "Worth", kind: "net-worth" }] });
  const was = b.page("Money"), done = await b.apply({ dashboard: "Money", delete: true });
  expect(b.db.pages).toHaveLength(1); expect(b.db.cards).toHaveLength(3);
  await b.undo(done);
  expect(withoutIds(b.page("Money").cards)).toEqual(withoutIds(was.cards));
});

it("keeps the new name of a card that is changed again in the same change, by either name", async () => {
  for (const again of ["Net Worth", "What we own"]) {
    const { apply, page } = reports();
    await apply({ cards: [{ do: "change", card: "Net Worth", rename: "What we own" }, { do: "change", card: again, period: "all" }] });
    expect(page("Main").cards[0].meta).toMatchObject({ name: "What we own", timeFrame: { mode: "full" } });
  }
});

it("changes nothing when a later line puts a card back as it was", async () => {
  const { prepare, planned } = reports(), back = [{ do: "change", card: "Net Worth", rename: "For now" }, { do: "change", card: "For now", rename: "Net Worth" }];
  expect(await prepare({ cards: back })).toMatchObject({ ok: false, error: expect.stringContaining("Nothing would change") });
  expect((await planned({ cards: [...back, { card: "Notes", kind: "text", text: "Hi" }] })).items).toHaveLength(1);
});

it("only renames a card that still is as Actual made it", async () => {
  const b = reports(); await b.apply({ cards: [{ do: "change", card: "Net Worth", rename: "Worth" }] });
  expect(b.page("Main").cards[0].meta).toEqual({ name: "Worth" });
});

it("keeps a text as it is written, also one that looks like a name used inside a change", async () => {
  for (const text of ["new:dashboard", "new: save for travel", "new:card-1"]) {
    const b = reports(), before = structuredClone(b.db), done = await b.apply({ dashboard: "Money", create: true, cards: [{ card: "T", kind: "text", text }, { card: text, kind: "net-worth" }] });
    expect(b.page("Money").cards.map((c) => c.meta)).toEqual([{ content: text }, expect.objectContaining({ name: text })]);
    const was = b.page("Money").cards; await b.undo(await b.apply({ dashboard: "Money", delete: true })); expect(withoutIds(b.page("Money").cards)).toEqual(withoutIds(was));
    await b.apply({ dashboard: "Money", delete: true }); expect(b.db).toEqual(before); expect(done.items).toHaveLength(3);
  }
});

it("leaves no half of a dashboard behind when it cannot be made again, so another try works", async () => {
  const b = reports(), writes = b.transport.dashboards!, addCard = writes.addCard, deletePage = writes.deletePage;
  await b.apply({ dashboard: "Money", create: true, cards: [{ card: "Flow", kind: "cash-flow" }, { card: "Worth", kind: "net-worth" }] });
  const was = b.page("Money").cards, done = await b.apply({ dashboard: "Money", delete: true });
  const failSecond = () => { let n = 0; writes.addCard = async (c) => { if ((n += 1) === 2) throw new Error("No connection"); return addCard(c); }; };
  failSecond(); expect((await b.undo(done)).items).toEqual([{ ok: false, reason: "No connection" }]);
  expect(b.db.pages).toHaveLength(1); expect(b.db.cards).toHaveLength(3);
  writes.addCard = addCard; expect((await b.undo(done)).items).toEqual([{ ok: true }]); expect(withoutIds(b.page("Money").cards)).toEqual(withoutIds(was));
  // When not even that can be taken away, it is said.
  const again = await b.apply({ dashboard: "Money", delete: true });
  failSecond(); writes.deletePage = async () => { throw new Error("No connection"); };
  expect((await b.undo(again)).items[0]).toMatchObject({ ok: false, reason: expect.stringContaining("Delete it in Actual") }); writes.deletePage = deletePage;
});

it("reads the other cards beside one that cannot be read", async () => {
  const bad = { dashboard_pages: [{ id: "p", name: "Main" }], dashboard: [{ id: "a", dashboard_page_id: "p", type: "summary-card", x: 0, y: 0, width: 3, height: 2, meta: "{broken" }, { id: "b", dashboard_page_id: "p", type: "summary-card", x: 3, y: 0, width: 3, height: 2, meta: '{"name":"Food"}' }] } as Record<string, unknown[]>;
  const [page] = await readDashboards((async (q: { table: string }) => bad[q.table]) as never);
  expect(page.cards.map((c) => c.meta)).toEqual([null, { name: "Food" }]);
});

it("keeps the filters of a card that were not asked about", async () => {
  const b = reports(), conditions = () => b.page("Main").cards.at(-1)!.meta!.conditions as { field: string; value: unknown }[];
  await b.apply({ cards: [{ card: "Food out", kind: "total", direction: "out", categories: ["Food"] }] });
  expect(conditions().map((c) => c.field)).toEqual(["category", "transfer", "amount"]);
  await b.apply({ cards: [{ do: "change", card: "Food out", accounts: ["Card"] }] });
  expect(conditions().map((c) => c.field)).toEqual(["category", "transfer", "amount", "account"]);
  await b.apply({ cards: [{ do: "change", card: "Food out", direction: "in", categories: ["Living"] }] });
  expect(conditions().map((c) => [c.field, c.value])).toEqual([["account", "card"], ["category_group", "living"], ["transfer", false], ["amount", 0]]);
  Object.assign(b.db.cards.at(-1)!.meta!, { conditionsOp: "or" });
  expect(await b.prepare({ cards: [{ do: "change", card: "Food out", accounts: ["Bank"] }] })).toMatchObject({ ok: false, error: expect.stringContaining('joined with "or"') });
});

it("says what cannot be done, and why", async () => {
  const b = reports(), refused = async (input: unknown, why: string, on = b) => expect(await on.prepare(input)).toMatchObject({ ok: false, error: expect.stringContaining(why) });
  await refused({ cards: [{ card: "X", kind: "text", text: "x" }] }, "Direct connection", reports({ writes: false }));
  await refused({ cards: [{ card: "X", kind: "forecast" }] }, "Balance Forecast Report");
  const sankey = (more: object) => reports(more).prepare({ cards: [{ card: "X", kind: "money-flow" }] });
  expect(await sankey({ serverVersion: "26.12.0" })).toMatchObject({ ok: false });
  expect(await sankey({ serverVersion: "27.1.0" })).toMatchObject({ ok: true, plan: { warnings: [] } });
  expect(await sankey({})).toMatchObject({ ok: true, plan: { warnings: [expect.stringContaining("before 27.1.0")] } });
  expect(await reports({ flags: ["balanceForecastReport"] }).prepare({ cards: [{ card: "X", kind: "forecast", period: "next-6-months" }] })).toMatchObject({ ok: true });
  await refused({ cards: [{ card: "X" }] }, "needs a kind");
  await refused({ cards: [{ card: "X", kind: "spending", period: "this-year" }] }, "always shows this month");
  await refused({ cards: [{ card: "X", kind: "net-worth", compare: "budget" }] }, "only for the kind spending");
  await refused({ cards: [{ card: "X", kind: "report", report: "Nothing" }] }, "Fun by month");
  await refused({ cards: [{ do: "change", card: "Freedom", period: "all" }] }, "only Actual can change");
  await refused({ cards: [{ do: "change", card: "Hello", rename: "Hi" }] }, "Change its text");
  await refused({ dashboard: "main", create: true, cards: [{ card: "X", kind: "text", text: "x" }] }, "already a dashboard");
  await refused({ dashboard: "Empty", create: true }, "Give the cards");
});

it("tells which cards a dashboard has, also where they cannot be changed", async () => {
  const { transport } = reports({ writes: false }), source = { accounts: transport.getAccounts, payees: transport.getPayees, categories: transport.getCategoryGroups, query: async (q: Record<string, unknown>) => (await transport.runQuery<{ data: unknown[] }>({ ActualQLquery: q })).data } as unknown as ToolSource;
  const told = await getDetails(source, { kind: "dashboard", name: "Main" });
  expect(told.rows).toEqual([["Net Worth", "net worth over time", "8 of 12", 0], ["Hello", "text", "4 of 12", 0], ["Freedom", "crossover-card", "5 of 12", 2]]);
  expect(told.notes!.join(" ")).toContain("Fun by month");
});
