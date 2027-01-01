/** @jest-environment node */
import { CARD_ACCOUNT, snapshot, transfer } from "@/features/credit-cards/lib/fixtures/testKit";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ActualBenchTransport } from "@/lib/actual/transport";
import { getAppDb, resetAppDbForTests } from "@/lib/app-db/connection";
import type { ToolSource } from "@/lib/ai/tools/source";
import * as automationsRoute from "@/app/api/automations/route";
import * as automationRoute from "@/app/api/automations/[automationId]/route";
import { createAutomation, getAutomation, listAutomations, pauseAutomationForHealth, recordAutomationOutcome, updateAutomation } from "@/lib/app-db/automationRepository";
import { finishDebtWrite, startDebtWrite } from "@/lib/app-db/debtTrackingRepository";
import { saveDepreciationSettings } from "@/lib/app-db/assetDepreciationRepository";
import { deleteSyncCredential, upsertSyncCredential } from "@/lib/credentials/unattendedCredentials";
import { answerLocally, whileWriting } from "@/lib/mcp/localApi";
import { applyItems } from "./apply";
import { httpPersistence } from "@/features/credit-cards/lib/store/persistence";
import { EMPTY_CHANGES } from "@/lib/credit-cards/changes";
import { assetValue, createBench } from "./bench";
import { planChange } from "./plan";
import { createState } from "./state";
import { isReversible, waitsForPerson, type ChangeItem, type ChangeSubject } from "./types";

/** What Bench keeps itself, changed through its real routes on a real database: every change has to come back exactly. */

const BUDGET = "budget-1", bench = createBench(BUDGET), outside = globalThis.fetch;
let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "bench-changes-")); process.env.ACTUAL_BENCH_DB_PATH = join(root, "db.sqlite"); resetAppDbForTests(); getAppDb();
  globalThis.fetch = ((path: string, init?: RequestInit) => answerLocally(path, init)) as typeof fetch;
});
afterEach(() => { globalThis.fetch = outside; resetAppDbForTests(); delete process.env.ACTUAL_BENCH_DB_PATH; rmSync(root, { recursive: true, force: true }); });

const entries: Record<string, unknown>[] = [];
const accounts = [["bank", false], ["visa", false], ["house", true], ["mortgage", true]].map(([id, offBudget]) => ({ id, name: id, offBudget, closed: false, groupId: null }));
const transport = {
  getAccounts: async () => structuredClone(accounts), getAccountGroups: async () => [], getPayees: async () => [], getTags: async () => [], getRules: async () => [], getSchedules: async () => [],
  getCategoryGroups: async () => ({ groups: [{ id: "g", name: "Living", isIncome: false, hidden: false }], categories: [{ id: "food", name: "Food", groupId: "g", isIncome: false, hidden: false }] }),
  getAccountBalances: async () => new Map([["house", 300000 + entries.reduce((n, e) => n + Number(e.amount) / 100, 0)]]), sync: async () => {},
  queryTransactionsForSync: async ({ ids }: { ids: string[] }) => structuredClone(entries.filter((e) => ids.includes(e.id as string))),
  createTransactionsForSync: async ([v]: Record<string, unknown>[]) => { const id = `entry-${entries.length + 1}`; entries.push({ payeeName: null, reconciled: false, isParent: false, isChild: false, splitLines: [], ...v, id }); return { created: [{ transactionId: id, applied: { categoryId: null } }] }; },
  deleteTransactionForSync: async ({ transactionId }: { transactionId: string }) => { entries.splice(entries.findIndex((e) => e.id === transactionId), 1); },
} as unknown as ActualBenchTransport;
const source = { today: "2026-06-15", accounts: async () => accounts } as unknown as ToolSource;

const prepare = (subject: ChangeSubject, input: unknown) => planChange({ today: "2026-06-15", source, state: createState(transport), bench }, subject, input);
const plan = async (subject: ChangeSubject, input: unknown) => { const r = await prepare(subject, input); if (!r.ok) throw new Error(r.error); return r.plan.items; };
const apply = (items: readonly ChangeItem[]) => whileWriting(() => applyItems(transport, items, { bench }));
const applied = async (subject: ChangeSubject, input: unknown) => { const outcome = await apply(await plan(subject, input)); expect(outcome.items.filter((i) => !i.ok)).toEqual([]); return outcome; };
const plain = (value: unknown) => JSON.parse(JSON.stringify(value, (key, v) => (["revision", "currentRevision", "updatedAt", "createdAt"].includes(key) ? undefined : v)));
const everything = async () => plain([await bench.classes(), await bench.flags(), await bench.buffer(), await bench.queries(), await bench.facts(), await bench.cards(), await bench.plans(), await bench.registry(), await bench.debts()]);

const TYPES = { account_types: [{ account: "visa", type: "credit-card" }] };
const CARD = { do: "add", card: "visa", limit: "8000", closing_day: 15, due_day: 5 };

it.each<[ChangeSubject, unknown]>([
  ["settings", { account_types: [...TYPES.account_types, { account: "house", type: "savings" }], access: [{ account: "house", usable_now: true }], cash_buffer: { goal_months: 6 }, save_query: { name: "Mine", query: "{}" } }],
  ["plans", { create: { name: "Mine", months: 24 }, settings: { minimum_cash: "500" }, rows: [{ do: "add", row: "Food", section: "expenses", categories: ["Food"] }, { do: "add", row: "Trip", section: "expenses" }], amounts: [{ row: "Trip", month: "2027-03", amount: "900" }], goals: [{ do: "add", goal: "Safe", month: "2027-12", amount: "5000" }] }],
  ["loans", { items: [{ do: "add", loan: "Home", amount: "200000", rate_percent: "5.1", term_months: 240, start_date: "2026-01-01", account: "mortgage", type: "mortgage" }] }],
  ["assets", { items: [{ do: "add", asset: "Home", account: "house", type: "real-estate" }] }],
])("applies and takes back a change to %s", async (subject, input) => {
  const before = await everything(), { undo } = await applied(subject, input);
  expect(await everything()).not.toEqual(before);
  expect((await apply(undo)).items.every((i) => i.ok)).toBe(true);
  expect(await everything()).toEqual(before);
});

it("takes back several changes to one card, but not over somebody else's", async () => {
  await applied("settings", TYPES); await applied("cards", { items: [CARD] });
  const several = { items: [{ do: "change", card: "visa", limit: "9000" }, { do: "statement", card: "visa", closing_date: "2026-06-10", due_date: "2026-07-05", balance: "812.40", minimum: "40" }, { do: "change", card: "visa", autopay: "full" }] };
  const before = await everything(), first = await applied("cards", several);
  expect((await apply(first.undo)).items).toEqual([{ ok: true }, { ok: true }, { ok: true }]);
  expect(await everything()).toEqual(before);

  const second = await applied("cards", { items: [{ do: "change", card: "visa", apr_percent: 20 }] });
  await applied("cards", { items: [{ do: "change", card: "visa", autopay: "minimum" }] });
  const now = await everything(), late = await apply(second.undo);
  expect(late.items[0]).toMatchObject({ ok: false, reason: expect.stringContaining("changed") });
  expect(await everything()).toEqual(now);
});

it("changes a loan and what an asset is worth, and puts both back", async () => {
  await applied("loans", { items: [{ do: "add", loan: "Home", amount: "200000", rate_percent: "5.1", term_months: 240, start_date: "2026-01-01", account: "mortgage" }] });
  await applied("assets", { items: [{ do: "add", asset: "House", account: "house", type: "real-estate" }] });
  const before = await everything();
  expect(await bench.paymentRules((await bench.debts())[0].id)).toEqual([]);
  const loan = await applied("loans", { items: [{ do: "rate", loan: "Home", rate_percent: "4.5", date: "2027-03-01" }, { do: "extra", loan: "Home", amount: "5000", date: "2027-06-01" }] });
  const worth = await applied("assets", { items: [{ do: "value", asset: "House", value: "310000" }] });
  expect(entries).toEqual([expect.objectContaining({ accountId: "house", amount: 1000000 })]);
  expect((await bench.registry()).metadata).toEqual([expect.objectContaining({ classification: "revaluation" })]);
  for (const { undo } of [worth, loan]) expect((await apply(undo)).items.every((i) => i.ok)).toBe(true);
  expect(entries).toEqual([]);
  expect(await everything()).toEqual(before);
});

it("writes a skill of the user's own, replaces it, and leaves both to a person", async () => {
  const own = async () => (await bench.skills()).filter((s) => !s.builtIn), text = "Compare {input} with last-month.";
  const first = { save_skill: { title: "Check my debts", description: "Mine", text, ask_for: "Which card" } };
  expect(waitsForPerson({ title: "", warnings: [], items: await plan("settings", first) })).toBe(true);
  await applied("settings", first);
  // Bench has one with that command, so it gets another.
  expect(await own()).toMatchObject([{ name: "check-my-debts", text, input: { label: "Which card", needed: true }, changes: false, auto: true, on: true }]);
  getAppDb().prepare("UPDATE ai_skills SET group_name = 'Every week'").run();
  await applied("settings", { save_skill: { title: "Check my debts", description: "Mine", text: "Shorter", replace: "check-my-debts" } });
  expect(await own()).toMatchObject([{ name: "check-my-debts", text: "Shorter", group: "Every week" }]); expect((await own())[0].input).toBeUndefined();
  await applied("settings", { save_skill: { title: "Debt check", description: "Mine", text } });
  expect((await own()).map((s) => s.name)).toEqual(["check-my-debts", "debt-check-2"]);
  await expect(plan("settings", { save_skill: { title: "X", description: "Y", text: "Z", replace: "tidy-up" } })).rejects.toThrow("own skill");
});

it("remembers and forgets facts, and puts them back in place", async () => {
  await applied("settings", { remember: ["School fees come three times a year", " The  car is\nleased "] });
  expect(await bench.facts()).toEqual(["School fees come three times a year", "The car is leased"]);
  const change = await applied("settings", { remember: ["The car is ours now"], forget: ["the car is leased"] });
  expect(await bench.facts()).toEqual(["School fees come three times a year", "The car is ours now"]);
  expect((await apply(change.undo)).items.every((i) => i.ok)).toBe(true);
  expect(await bench.facts()).toEqual(["School fees come three times a year", "The car is leased"]);
});

it("leaves alone what was changed after the change was prepared", async () => {
  const items = await plan("settings", { cash_buffer: { goal_months: 6 } });
  await applied("settings", { cash_buffer: { goal_months: 9 } });
  expect((await apply(items)).items[0]).toMatchObject({ ok: false });
  expect((await bench.buffer()).goalMonths).toBe(9);
});

it("cannot write anything outside of a change that is being applied", async () => {
  await expect(applyItems(transport, await plan("settings", TYPES), { bench })).resolves.toMatchObject({ items: [{ ok: false }] });
  expect(await bench.classes()).toEqual([]);
});

it("sees only this budget's automations, and never lets an app switch or run one", async () => {
  const enrol = (budgetSyncId: string, connectionFingerprint: string) => upsertSyncCredential(getAppDb(), { connectionFingerprint, mode: "browser-api", baseUrl: "http://actual.test", budgetSyncId, label: budgetSyncId, secret: { serverPassword: "x" } });
  enrol(BUDGET, "ours"); enrol("budget-2", "theirs");
  for (const [name, connectionFingerprint] of [["Bank ours", "ours"], ["Bank theirs", "theirs"]]) createAutomation(getAppDb(), { type: "bank-sync", name, scheduleKind: "interval", intervalMinutes: 1440, timezone: "UTC", targetRef: { version: 1, data: {} }, config: { version: 1, data: { connectionFingerprint } } });
  expect((await bench.automations()).map((a) => [a.name, a.on, a.status])).toEqual([["Bank ours", true, "idle"]]);
  expect(await prepare("settings", { automations: [{ automation: "Bank theirs", do: "run" }] })).toMatchObject({ ok: false });
  expect(await prepare("settings", { automations: [{ automation: "Bank ours", do: "turn-off" }, { automation: "Bank ours", do: "turn-on" }] })).toMatchObject({ ok: false, error: expect.stringContaining("twice") });
  for (const what of ["turn-off", "run"]) {
    const change = { title: "", items: await plan("settings", { automations: [{ automation: "Bank ours", do: what }] }), warnings: [] };
    expect([change.items.length, waitsForPerson(change), isReversible(change)]).toEqual([1, true, what === "turn-off"]);
    // Neither route is there for a worker, even while a change is carried out.
    expect((await apply(change.items)).items[0].ok).toBe(false);
  }
});

it("sets when bank syncs run, for a person to approve, and only where Bench may reach the budget", async () => {
  expect(await prepare("settings", { bank_sync_schedule: { at: "06:30" } })).toMatchObject({ ok: false, error: expect.stringContaining("no stored access") });
  upsertSyncCredential(getAppDb(), { connectionFingerprint: "ours", mode: "browser-api", baseUrl: "http://actual.test", budgetSyncId: BUDGET, label: "Home", secret: { serverPassword: "x" } });
  expect(await prepare("settings", { bank_sync_schedule: { days: ["mon"] } })).toMatchObject({ ok: false });
  const change = { title: "", items: await plan("settings", { bank_sync_schedule: { at: "06:30", days: ["fri", "mon"] } }), warnings: [] };
  expect([change.items[0].next, waitsForPerson(change), isReversible(change)]).toEqual([expect.stringMatching(/^Monday.*Friday at 06:30/), true, true]);
  // For a connected app this runs on the server, whose own time zone says nothing about the user.
  expect(await planChange({ today: "2026-06-15", timeZone: "Asia/Tokyo", source, state: createState(transport), bench }, "settings", { bank_sync_schedule: { at: "06:30" } })).toMatchObject({ plan: { items: [{ next: expect.stringContaining("Asia/Tokyo") }] } });
  expect((await apply(change.items)).items[0].ok).toBe(false); // Its routes are not there for a worker.
  createAutomation(getAppDb(), { type: "bank-sync", name: "Bank sync", scheduleKind: "interval", intervalMinutes: 1440, timezone: "Europe/Berlin", credentialRef: "ours", targetRef: { version: 1, data: {} }, config: { version: 1, data: { connectionFingerprint: "ours" } } });
  // Set up meanwhile: a change that was to make the first one does not make a second.
  expect(await bench.current(change.items[0].steps[0] as never)).toMatchObject({ name: "Bank sync" });
  expect((await plan("settings", { bank_sync_schedule: { every_hours: 6 } }))[0]).toMatchObject({ now: "Every 24 hours", next: "Every 6 hours", steps: [{ kind: "automationTiming", after: { timezone: "Europe/Berlin", intervalMinutes: 360 } }] });
});

it("takes a bank sync back while it is as it was made, also without access, and makes only one", async () => {
  // As in a browser, where these routes can be reached.
  globalThis.fetch = (async (path: string, init?: RequestInit) => {
    const [, id] = /^\/api\/automations(?:\/([^/]+))?$/.exec(path) ?? [null, null];
    if (id === null) return answerLocally(path, init);
    const request = new Request(`http://bench.test${path}`, init), method = (init?.method ?? "GET") as "GET";
    return id ? automationRoute[method](request, { params: Promise.resolve({ automationId: id }) }) : (automationsRoute as unknown as Record<string, (r: Request) => Promise<Response>>)[method](request);
  }) as typeof fetch;
  const db = getAppDb(), enrol = () => upsertSyncCredential(db, { connectionFingerprint: "ours", mode: "browser-api", baseUrl: "http://actual.test", budgetSyncId: BUDGET, label: "Home", secret: { serverPassword: "x" } }), all = () => listAutomations(db, { type: "bank-sync" });
  enrol();
  const first = await plan("settings", { bank_sync_schedule: { at: "06:30" } }), step = first[0].steps[0] as never;
  // Two tabs at once: both found none, and one of them makes it.
  const both = await Promise.allSettled([bench.write(step, async () => ({}) as never), bench.write(step, async () => ({}) as never)]);
  expect([both.map((r) => r.status).sort(), all().length]).toEqual([["fulfilled", "rejected"], 1]);
  const [made] = all(), undo = [{ ...first[0], steps: [(both.find((r) => r.status === "fulfilled") as PromiseFulfilledResult<never>).value] }];

  updateAutomation(db, made.id, { enabled: false });
  expect((await apply(undo)).items[0]).toMatchObject({ ok: false, reason: expect.stringContaining("changed") });
  updateAutomation(db, made.id, { enabled: true });
  const timed = await applied("settings", { bank_sync_schedule: { every_hours: 6 } });
  // It ran, was paused after failures, and Bench's access was withdrawn: none of it is an edit.
  recordAutomationOutcome(db, made.id, { success: false, at: "2026-06-15T10:00:00.000Z" }); pauseAutomationForHealth(db, made.id, "2026-06-15T10:00:00.000Z", "no"); deleteSyncCredential(db, "ours");
  expect((await apply(timed.undo)).items).toEqual([{ ok: true }]);
  expect(getAutomation(db, made.id)).toMatchObject({ scheduleKind: "cron", cronExpression: made.cronExpression });
  expect((await apply(undo)).items).toEqual([{ ok: true }]);
  expect(all()).toEqual([]);
});

const HOME = { do: "add", loan: "Home", amount: "200000", rate_percent: "5.1", term_months: 240, start_date: "2026-01-01", account: "mortgage" };
const PLAN = { create: { name: "Mine", months: 24, start: "2026-06" }, rows: [{ do: "add", row: "Food", section: "expenses", categories: ["Food"] }, { do: "add", row: "Trip", section: "expenses" }] };

it("puts a removed row back where it was, and says what a row follows", async () => {
  await applied("plans", PLAN);
  const before = await everything(), { undo } = await applied("plans", { rows: [{ do: "remove", row: "Food" }] });
  await apply(undo);
  expect(await everything()).toEqual(before);
  const [grown] = await plan("plans", { rows: [{ do: "change", row: "Food", growth_percent: 5 }] });
  expect(grown).toMatchObject({ now: expect.stringContaining("following Food"), next: expect.stringContaining("growing 5% a year") });
  expect(await prepare("plans", { rows: [{ do: "change", row: "Trip", growth_percent: 5 }] })).toMatchObject({ ok: false });
});

it("does not shorten a plan over an amount or a goal added since", async () => {
  await applied("plans", PLAN);
  const shorter = await plan("plans", { settings: { months: 12 } });
  await applied("plans", { amounts: [{ row: "Trip", month: "2028-01", amount: "900" }] });
  expect((await apply(shorter)).items[0]).toMatchObject({ ok: false, reason: expect.stringContaining("past the new end") });
  expect((await bench.plans())[0].document.months).toBe(24);
});

it("goes on from its own earlier lines, and from none that changed nothing", async () => {
  await applied("settings", TYPES); await applied("cards", { items: [{ ...CARD, apr_percent: 20 }] });
  await applied("cards", { items: [{ do: "change", card: "visa", apr_percent: 20 }, { do: "change", card: "visa", autopay: "full" }] });
  await applied("loans", { items: [HOME] });
  await applied("loans", { items: [{ do: "rate", loan: "Home", rate_percent: "5.10", date: "2027-01-01" }, { do: "extra", loan: "Home", amount: "500", date: "2027-02-01" }] });
  await applied("assets", { items: [{ do: "add", asset: "House", account: "house", type: "real-estate" }] });
  await applied("assets", { items: [{ do: "change", asset: "House", owned_percent: 100 }, { do: "change", asset: "House", description: "Brick" }, { do: "archive", asset: "House" }] });
  expect((await bench.registry()).assets[0]).toMatchObject({ description: "Brick", status: "archived" });
});

it("lets the first statement correct billing days of which one was a guess", async () => {
  await applied("settings", TYPES); await applied("cards", { items: [{ do: "add", card: "visa", due_day: 5 }] });
  expect((await bench.cards()).cards[0].billingDaysSource).toBe("default");
});

it("works out a loan's schedule for a lookup, which may write nothing", async () => {
  await applied("loans", { items: [HOME] }); const id = (await bench.debts())[0].id, ask = (path: string) => fetch(path, { method: "POST", body: JSON.stringify({ today: "2026-06-15" }) });
  expect((await (await ask(`/api/assets-debt/debts/${id}/summary`)).json()).summary).toBeDefined();
  await expect(ask("/api/assets-debt/debts")).rejects.toThrow("cannot be used here");
});

it("finishes deleting a loan that was only archived", async () => {
  const before = await everything(), { undo } = await applied("loans", { items: [HOME] }), id = (await bench.debts())[0].id;
  await whileWriting(() => fetch(`/api/assets-debt/debts/${id}`, { method: "DELETE" }));
  expect((await apply(undo)).items).toEqual([{ ok: true }]);
  expect(await everything()).toEqual(before);
  expect((await fetch(`/api/assets-debt/debts/${id}`)).status).toBe(404);
});

it("does not write over what another tab saved between the comparison and the writing", async () => {
  await applied("plans", PLAN); await applied("loans", { items: [HOME] });
  const [row] = await plan("plans", { rows: [{ do: "change", row: "Trip", note: "mine" }] }), [rate] = await plan("loans", { items: [{ do: "rate", loan: "Home", rate_percent: "4", date: "2027-01-01" }] });
  await applied("plans", { rows: [{ do: "change", row: "Trip", note: "theirs" }] }); await applied("loans", { items: [{ do: "rename", loan: "Home", rename: "Theirs" }] });
  // `write` is reached only after the comparison, so this is what it finds when somebody was faster.
  for (const item of [row, rate]) await expect(whileWriting(() => bench.write(item.steps[0] as never, async () => ({ loans: accounts, accounts }) as never))).rejects.toThrow("changed");
  expect(JSON.stringify(await bench.plans())).toContain("theirs");
});

it("takes back a new asset only while it is as it was, also when it got no further than archived", async () => {
  const before = await everything(), { undo } = await applied("assets", { items: [{ do: "add", asset: "House", account: "house", type: "real-estate" }] });
  const edit = undo[0].steps.find((s) => s.do === "bench" && s.kind === "asset") as never, theirs = await applied("assets", { items: [{ do: "change", asset: "House", description: "Theirs" }] });
  await expect(whileWriting(() => bench.write(edit, async () => ({ loans: accounts, accounts }) as never))).rejects.toThrow("changed");
  expect((await bench.registry()).assets[0]).toMatchObject({ description: "Theirs", status: "active" });
  await apply(theirs.undo); await applied("assets", { items: [{ do: "archive", asset: "House" }] });
  expect((await apply(undo)).items.every((i) => i.ok)).toBe(true);
  expect(await everything()).toEqual(before);
});

it("keeps a first share of 0% when only a later one is known", async () => {
  await applied("assets", { items: [{ do: "add", asset: "House", account: "house", type: "real-estate" }] });
  const asset = (await bench.registry()).assets[0], later = { ...assetValue(asset), ownership: [{ effectiveFrom: "2027-01-01", ownershipBps: 5000 }] };
  await whileWriting(() => bench.write({ do: "bench", kind: "asset", id: asset.id, before: assetValue(asset), after: later } as never, async () => ({ loans: accounts, accounts }) as never));
  expect(await plan("assets", { items: [{ do: "change", asset: "House", owned_percent: 0 }] })).toMatchObject([{ now: "no share yet", next: "0% yours" }]);
});

it("adds and removes one fact, whatever was saved beside it meanwhile", async () => {
  const save = (body: object) => fetch(`/api/ai/memory?budgetSyncId=${BUDGET}`, { method: "PATCH", body: JSON.stringify(body) }), fact = (before: unknown, after: unknown) => ({ do: "bench", kind: "fact", id: "B", before, after }) as never, none = async () => ({}) as never;
  await whileWriting(() => save({ do: "add", list: "facts", text: "A" }));
  // Settings saves C after the change was compared with [A], and the change does not know of it.
  await whileWriting(async () => { await save({ do: "add", list: "facts", text: "C" }); await bench.write(fact(null, "B"), none); });
  expect(await bench.facts()).toEqual(["A", "C", "B"]);
  // Settings still showing B removes A: B, forgotten meanwhile, does not come back.
  await whileWriting(async () => { await bench.write(fact("B", null), none); await save({ do: "remove", list: "facts", text: "A" }); });
  expect(await bench.facts()).toEqual(["C"]);
});

it("goes by the type an account will have, which its group decides", async () => {
  const grouped = accounts.find((a) => a.id === "house")! as { groupId: string | null }, all = transport as unknown as { getAccountGroups: () => Promise<unknown[]> }, none = all.getAccountGroups;
  grouped.groupId = "far"; all.getAccountGroups = async () => [{ id: "far", name: "Far" }];
  try {
    const group = { account_group: "Far", type: "investment" };
    expect(await prepare("settings", { account_types: [group, { account: "house", type: "savings" }] })).toMatchObject({ ok: false, error: expect.stringContaining("account group") });
    expect(await prepare("settings", { account_types: [group], leave_out: [{ account: "house", out: true }] })).toMatchObject({ ok: false, error: expect.stringContaining("group decides") });
    expect(await prepare("settings", { account_types: [group], access: [{ account: "house", usable_now: true }] })).toMatchObject({ ok: true, plan: { items: [{}, { what: "Money in house" }] } });
  } finally { grouped.groupId = null; all.getAccountGroups = none; }
});

const depreciating = async () => {
  entries.length = 0;
  await applied("assets", { items: [{ do: "add", asset: "Home", account: "house", type: "real-estate" }] });
  const asset = (await bench.registry()).assets[0];
  saveDepreciationSettings(getAppDb(), { budgetSyncId: BUDGET, assetId: asset.id, assetRevision: asset.revision, expectedUpdatedAt: null, settings: { method: "straight-line", basisMinor: 1_200_00, residualMinor: 0, startDate: "2026-04-01", lifeMonths: 12, annualRateBps: null } });
  const reads = source as unknown as { query: () => Promise<unknown> }; reads.query = async () => entries.map((e) => ({ id: e.id }));
  return { items: [{ do: "depreciate", asset: "Home" }] };
};

it("posts the months of depreciation that are due, once, and takes them back", async () => {
  const months = await depreciating(), before = await everything(), { undo } = await applied("assets", months);
  expect(entries.map((e) => [e.date, e.amount])).toEqual([["2026-04-30", -10_000], ["2026-05-31", -10_000]]);
  expect(await prepare("assets", months)).toMatchObject({ ok: false, error: expect.stringContaining("No month of the depreciation of Home is due") });
  expect((await apply(undo)).items.every((i) => i.ok)).toBe(true); expect(entries).toEqual([]); expect(await everything()).toEqual(before);
});

it("makes no second entry for a month that was posted meanwhile, and none below the residual value", async () => {
  const months = await depreciating(), waiting = await plan("assets", months);
  expect(await prepare("assets", { items: [...months.items, ...months.items] })).toMatchObject({ ok: false, error: expect.stringContaining("twice") });
  // Written down by hand after the change was prepared: 150.00 is left, enough for one month.
  entries.push({ id: "write-down", accountId: "house", amount: -(30_000_000 - 15_000) });
  expect(await prepare("assets", months)).toMatchObject({ ok: false, error: expect.stringContaining("below its residual value") });
  expect((await apply(waiting)).items).toEqual([{ ok: true }, { ok: false, reason: expect.stringContaining("residual") }]);
  entries.shift();
  expect((await apply(waiting)).items[0]).toEqual({ ok: false, reason: expect.stringContaining("posted since") });
  expect(entries).toHaveLength(2);
});

it("keeps a month of depreciation posted when its entry was changed and cannot be taken back", async () => {
  const { undo } = await applied("assets", await depreciating());
  entries[0].notes = "Mine now";
  const back = await apply(undo);
  expect(back.items.filter((i) => i.ok)).toHaveLength(1); expect(entries).toHaveLength(1);
  expect((await bench.registry()).metadata.map((m) => m.actualTransactionId)).toEqual([entries[0].id]);
});

it("holds repayments back while a write to the loan is not settled, or when the loan was changed", async () => {
  await applied("loans", { items: [{ do: "add", loan: "Home", amount: "200000", rate_percent: "5.1", term_months: 240, start_date: "2026-01-01", account: "mortgage" }] });
  const [{ id, currentRevision: revision }] = await bench.debts(), planned = { accountId: "mortgage", revision };
  expect(await bench.loanBlocked(id, planned)).toBeNull();
  const write = startDebtWrite(getAppDb(), id, { kind: "split", targetIds: ["t"], before: null, after: null });
  expect(await bench.loanBlocked(id)).toContain("not settled");
  finishDebtWrite(getAppDb(), id, write.id, { status: "uncertain" }); expect(await bench.loanBlocked(id)).toContain("not settled");
  finishDebtWrite(getAppDb(), id, write.id, { status: "applied" }); expect(await bench.loanBlocked(id)).toBeNull();
  expect(await bench.loanBlocked(id, { accountId: "house" })).toContain("was changed");
  const both = [{ do: "rate", loan: "Home", rate_percent: "4.5", date: "2026-03-01" }, { do: "record", loan: "Home" }];
  expect(await prepare("loans", { items: both })).toMatchObject({ ok: false, error: expect.stringContaining("without any other line") });
  await applied("loans", { items: both.slice(0, 1) });
  expect(await bench.loanBlocked(id, planned)).toContain("was changed");
});

it("replaces a saved empty statement only when its transactions were read", async () => {
  await applied("settings", TYPES); await applied("cards", { items: [CARD, { do: "statement", card: "visa", closing_date: "2026-03-15", due_date: "2026-04-05", balance: "0", minimum: "0" }] });
  const input = { items: [{ do: "no-statement", card: "visa", closing_date: "2026-03-15" }] };
  const ask = (read: unknown) => planChange({ today: "2026-06-15", source: { ...source, cardActivity: async () => read } as unknown as ToolSource, state: createState(transport), bench }, "cards", input);
  expect(await ask(null)).toMatchObject({ ok: false, error: expect.stringContaining("could not be checked") });
  expect(await ask({ ...snapshot([], { from: "2026-01-01", to: "2026-06-15" }), accountId: "visa" })).toMatchObject({ ok: true });
});

it("corrects a saved statement in part, marks a cycle without one, dates a change of billing days, and takes all of it back", async () => {
  await applied("settings", TYPES); await applied("cards", { items: [CARD, { do: "statement", card: "visa", closing_date: "2026-03-15", due_date: "2026-04-05", balance: "812.40", minimum: "40" }] });
  const before = await everything();
  const { undo } = await applied("cards", { items: [
    { do: "statement", card: "visa", closing_date: "2026-03-15", minimum: "45", amount_due: "500" }, { do: "no-statement", card: "visa", closing_date: "2026-04-15" }, { do: "change", card: "visa", closing_day: 25, billing_from: "2026-05-20" },
  ] });
  const { cards: [card], statements } = await bench.cards();
  expect(statements).toMatchObject([{ balanceMinor: 81240, minimumDueMinor: 4500, amountDueMinor: 50000, dueDate: "2026-04-05" }]);
  expect(card).toMatchObject({ closingDay: 15, noStatementDates: ["2026-04-15"], billingChanges: [{ effectiveDate: "2026-05-20", closingDay: 25, dueRule: { value: 5 } }] });
  // Without a date it corrects the days in force, not those before the change.
  await applied("cards", { items: [{ do: "change", card: "visa", closing_day: 26 }] });
  expect((await bench.cards()).cards[0]).toMatchObject({ closingDay: 15, billingChanges: [{ closingDay: 26 }] });
  expect(await prepare("cards", { items: [{ do: "plan", card: "visa", plan: "Laptop" }] })).toMatchObject({ ok: false });
  await applied("cards", { items: [{ do: "change", card: "visa", closing_day: 25 }] });
  expect((await apply(undo)).items.every((i) => i.ok)).toBe(true);
  expect(await everything()).toEqual(before);
});

it("starts a statement after a cycle marked as having none, and takes back a change kept before cards had these lists", async () => {
  await applied("settings", TYPES); await applied("cards", { items: [CARD, { do: "statement", card: "visa", closing_date: "2026-03-15", due_date: "2026-04-05", balance: "812.40", minimum: "40" }] });
  const { undo } = await applied("cards", { items: [{ do: "change", card: "visa", apr_percent: 30 }] });
  const text = JSON.stringify(undo), old = text.replace(/\\?"billingChanges\\?":\[\],\\?"noStatementDates\\?":\[\],/g, "");
  expect(old).not.toBe(text); expect(old).not.toContain("noStatementDates");
  expect((await apply(JSON.parse(old) as typeof undo)).items).toEqual([{ ok: true }]);
  await applied("cards", { items: [{ do: "no-statement", card: "visa", closing_date: "2026-04-15" }, { do: "statement", card: "visa", closing_date: "2026-05-15", due_date: "2026-06-05", balance: "100", minimum: "10" }] });
  const { cards: [card], statements } = await bench.cards();
  expect(card.noStatementDates).toEqual(["2026-04-15"]);
  expect(statements.find((s) => s.closingDate === "2026-05-15")).toMatchObject({ periodStart: "2026-04-16" });
});

it("adds plans, by hand and from what was found in a plan account, and changes the one that is there", async () => {
  await applied("settings", TYPES); await applied("cards", { items: [CARD] });
  const legs = [transfer("book", "2026-02-09", 600000, "house", { notes: "#EMI_LAPTOP Laptop" }), transfer("back", "2026-03-09", -100000, "house", { notes: "#EMI_LAPTOP" }), transfer("phone", "2026-04-09", 90000, "house", { notes: "#EMI_PHONE Phone" })];
  const onVisa = JSON.parse(JSON.stringify(legs).replaceAll(`"${CARD_ACCOUNT}"`, '"visa"')) as typeof legs;
  const read = { ...snapshot(onVisa.map((l) => l.card), { accountId: "visa", planAccounts: { house: { rows: onVisa.map((l) => l.peer) } } }), accounts };
  const ask = async (line: object) => { const r = await planChange({ today: "2026-06-15", source: { ...source, cardActivity: async () => read } as unknown as ToolSource, state: createState(transport), bench }, "cards", { items: [{ do: "plan", card: "visa", ...line }] }); if (!r.ok) throw new Error(r.error); return r.plan.items; };
  await apply(await ask({ plan: "Laptop", kept_in: "plan-account", plan_account: "house", plan_tag: "#EMI_LAPTOP", original: "6000", start: "2026-02-09" }));
  await apply(await ask({ plan: "#EMI_LAPTOP", schedule: "fixed", first_due: "2026-03-05", instalments: 6, instalment: "1000" }));
  expect((await bench.cards()).plans).toMatchObject([{ name: "Laptop", planAccountTag: "#EMI_LAPTOP", originalAmountMinor: 600000, scheduleKind: "fixed", instalmentCount: 6 }]);
  await apply(await ask({ plan: "Deadline", kept_in: "card-balance", original: "900", start: "2026-05-01", schedule: "minimum-deadline", first_due: "2026-06-05", instalments: 6, plan_until: "2026-12-01", minimum_percent: 4, minimum_at_least: "25" }));
  expect((await bench.cards()).plans.find((p) => p.name === "Deadline")).toMatchObject({ scheduleKind: "minimum-deadline", minimumPercentBps: 400, minimumFloorMinor: 2500 });
  // A plan without a floor stays without one: the card's is only where a new one starts.
  const { cards: [visa], ...rest } = await bench.cards(), deadline = rest.plans.find((p) => p.name === "Deadline")!;
  await whileWriting(async () => httpPersistence.commit(BUDGET, { ...EMPTY_CHANGES, plans: { put: [{ ...deadline, minimumFloorMinor: null, revision: deadline.revision + 1 }], remove: [] }, cards: { put: [{ ...visa, minimumFloorMinor: 9900, revision: visa.revision + 1 }], remove: [] } }));
  await apply(await ask({ plan: "Deadline", rename: "By December" }));
  expect((await bench.cards()).plans.find((p) => p.name === "By December")).toMatchObject({ minimumPercentBps: 400, minimumFloorMinor: null });
  await apply(await ask({ plan: "Laptop", state: "completed", ended_on: "2026-06-01" }));
  await apply(await ask({ plan: "#emi_phone" }));
  const plans = (await bench.cards()).plans;
  expect(plans.find((p) => p.name === "Laptop")).toMatchObject({ status: "completed", endedOn: "2026-06-01" });
  expect(plans.find((p) => p.name === "Phone")).toMatchObject({ planAccountTag: "#EMI_PHONE", originalAmountMinor: 90000, startDate: "2026-04-09", status: "active" });
  expect(plans).toHaveLength(3);
});
