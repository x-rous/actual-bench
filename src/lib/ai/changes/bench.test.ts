/** @jest-environment node */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ActualBenchTransport } from "@/lib/actual/transport";
import { getAppDb, resetAppDbForTests } from "@/lib/app-db/connection";
import type { ToolSource } from "@/lib/ai/tools/source";
import { createAutomation } from "@/lib/app-db/automationRepository";
import { upsertSyncCredential } from "@/lib/credentials/unattendedCredentials";
import { answerLocally, whileWriting } from "@/lib/mcp/localApi";
import { applyItems } from "./apply";
import { createBench } from "./bench";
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
  const loan = await applied("loans", { items: [{ do: "rate", loan: "Home", rate_percent: "4.5", date: "2027-03-01" }, { do: "extra", loan: "Home", amount: "5000", date: "2027-06-01" }] });
  const worth = await applied("assets", { items: [{ do: "value", asset: "House", value: "310000" }] });
  expect(entries).toEqual([expect.objectContaining({ accountId: "house", amount: 1000000 })]);
  expect((await bench.registry()).metadata).toEqual([expect.objectContaining({ classification: "revaluation" })]);
  for (const { undo } of [worth, loan]) expect((await apply(undo)).items.every((i) => i.ok)).toBe(true);
  expect(entries).toEqual([]);
  expect(await everything()).toEqual(before);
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
  expect((await apply(change.items)).items[0].ok).toBe(false); // Its routes are not there for a worker.
  createAutomation(getAppDb(), { type: "bank-sync", name: "Bank sync", scheduleKind: "interval", intervalMinutes: 1440, timezone: "Europe/Berlin", credentialRef: "ours", targetRef: { version: 1, data: {} }, config: { version: 1, data: { connectionFingerprint: "ours" } } });
  expect((await plan("settings", { bank_sync_schedule: { every_hours: 6 } }))[0]).toMatchObject({ now: "Every 24 hours", next: "Every 6 hours", steps: [{ kind: "automationTiming", after: { timezone: "Europe/Berlin", intervalMinutes: 360 } }] });
});
