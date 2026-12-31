import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DEFAULT_SETTINGS, newTask, type CloseSnapshot } from "@/lib/period-close/model";
import { getAppDb, resetAppDbForTests } from "./connection";
import { changePeriodClose, readPeriodClose } from "./periodCloseRepository";
import type { SqliteDatabase } from "./types";

let root: string, db: SqliteDatabase;
beforeEach(() => { root = mkdtempSync(join(tmpdir(), "actual-bench-close-")); db = getAppDb(join(root, "metadata.sqlite")); });
afterEach(() => { resetAppDbForTests(); rmSync(root, { recursive: true, force: true }); });

const now = new Date("2027-01-02T08:00:00Z"), month = "2026-12";
const snapshot = (more: Partial<CloseSnapshot> = {}): CloseSnapshot => ({ version: 1, month, periodEnd: "2026-12-31", budgetMode: "envelope", accounts: [], excluded: [], receivedMinor: 500, spentMinor: 300, netMinor: 200, netNote: null, plannedMinor: null, checks: [], tasks: [], accepted: null, ...more });
const run = (command: object, budget = "b1", at = now) => changePeriodClose(db, budget, { month, ...command }, at);
const close = (id = "c1", more: object = {}) => run({ action: "close", id, snapshot: snapshot(), backup: null, ...more });
const task = newTask("t1", "Check receipts", null);

it("keeps settings per budget and refuses a save over newer ones", () => {
  expect(run({ action: "settings", settings: { ...DEFAULT_SETTINGS, tasks: [task] }, revision: 0 })).toMatchObject({ revision: 1, settings: { tasks: [task] } });
  expect(() => run({ action: "settings", settings: DEFAULT_SETTINGS, revision: 0 })).toThrow(/another tab/);
  expect(readPeriodClose(db, "b2", month)).toMatchObject({ settings: DEFAULT_SETTINGS, revision: 0, months: {} });
});

it("keeps tasks and typed balances for one month of one budget, and not once it is closed", () => {
  run({ action: "settings", settings: { ...DEFAULT_SETTINGS, tasks: [task] }, revision: 0 });
  run({ action: "task", taskId: "t1", done: true });
  expect(run({ action: "proof", accountId: "a", proof: { amountMinor: -5, actualMinor: 3 } })).toMatchObject({ done: ["t1"], proofs: [{ accountId: "a", amountMinor: -5 }], months: { [month]: "in-progress" } });
  expect(readPeriodClose(db, "b1", "2026-11")).toMatchObject({ done: [], proofs: [] });
  expect(readPeriodClose(db, "b2", month)).toMatchObject({ done: [], proofs: [] });
  expect(() => run({ action: "task", taskId: "gone", done: true })).toThrow(/deleted/);
  close();
  expect(() => run({ action: "task", taskId: "t1", done: false })).toThrow(/closed/);
  expect(() => run({ action: "proof", accountId: "a", proof: null })).toThrow(/closed/);
});

it("closes a month once, and keeps the earlier record when it is reopened", () => {
  expect(close().months[month]).toBe("closed");
  // The same confirmation again is no second close; another tab's is refused.
  expect(close().close?.id).toBe("c1");
  expect(() => close("c2")).toThrow(/another tab/);
  expect(() => run({ action: "reopen", id: "c1", reason: " " })).toThrow();
  expect(run({ action: "reopen", id: "c1", reason: "A late receipt" })).toMatchObject({ close: null, reopened: { reason: "A late receipt" }, months: { [month]: "in-progress" } });
  expect(() => close("c1")).toThrow(/already/);
  expect(close("c2").close?.id).toBe("c2");
  expect(db.prepare("SELECT count(*) AS n FROM period_closes").get<{ n: number }>()?.n).toBe(2);
  expect(readPeriodClose(db, "b2", month).close).toBeNull();
});

it("refuses a month that is running, a snapshot of another month, and open items without a reason", () => {
  expect(() => run({ action: "close", id: "c", snapshot: snapshot(), backup: null }, "b1", new Date("2026-12-30T08:00:00Z"))).toThrow(/not ended/);
  expect(() => close("c", { snapshot: snapshot({ month: "2026-11" }) })).toThrow(/another month/);
  const checks: CloseSnapshot["checks"] = [{ id: "budget", status: "unavailable", summary: "x", checkedAt: "", findings: 0, details: [] }];
  expect(() => close("c", { snapshot: snapshot({ checks }) })).toThrow(/reason/);
  const kept = close("c", { snapshot: snapshot({ checks, accepted: { reason: "Known", checks: ["budget"], tasks: [] } }) });
  expect(kept.close?.snapshot.checks[0].status).toBe("unavailable"); expect(kept.months[month]).toBe("closed-with-exceptions");
});

it("starts one backup for a close, keeps the month closed when it fails, and lets it be tried again", () => {
  close();
  expect(() => run({ action: "backup-start", id: "c1", attempt: "x" })).toThrow(/No backup/);
  run({ action: "reopen", id: "c1", reason: "again" });
  close("c2", { backup: { policyId: "p", policyName: "Nightly", holdsBench: false } });
  expect(run({ action: "backup-start", id: "c2", attempt: "one" }).close?.backup?.state).toBe("running");
  expect(() => run({ action: "backup-start", id: "c2", attempt: "two" })).toThrow(/running already/);
  expect(() => run({ action: "backup-end", id: "c2", attempt: "two", verified: true, message: null })).toThrow(/Another backup/);
  const failed = run({ action: "backup-end", id: "c2", attempt: "one", verified: false, message: "Disk full" });
  expect(failed).toMatchObject({ months: { [month]: "closed" }, close: { id: "c2", backup: { state: "failed", message: "Disk full" } } });
  run({ action: "backup-start", id: "c2", attempt: "three" });
  // Nobody reports about it any more.
  expect(run({ action: "backup-start", id: "c2", attempt: "four" }, "b1", new Date(now.getTime() + 20 * 60_000)).close?.backup?.attempt).toBe("four");
  expect(run({ action: "backup-end", id: "c2", attempt: "four", verified: true, message: null }).close?.backup?.state).toBe("verified");
  expect(() => run({ action: "backup-start", id: "c2", attempt: "five" })).toThrow(/already/);
});

it("reads settings from before tasks had a schedule", () => {
  run({ action: "settings", settings: DEFAULT_SETTINGS, revision: 0 });
  db.prepare("UPDATE period_close_settings SET body = ?").run(JSON.stringify({ include: ["a"], exclude: [], reconcile: [], tasks: [{ id: "t1", name: "Check receipts", note: "", enabled: true }], backup: { after: false, policyId: null } }));
  expect(readPeriodClose(db, "b1", month).settings).toEqual({ ...DEFAULT_SETTINGS, include: ["a"], tasks: [task] });
});

it("keeps what was decided about a task for one month, and an entry for one month of a task only", () => {
  run({ action: "settings", settings: { ...DEFAULT_SETTINGS, tasks: [task, { ...task, id: "t2" }] }, revision: 0 });
  const choose = (taskId: string, choice: object | null, m = month) => run({ action: "choice", taskId, choice, month: m }), evidence = { kind: "evidence", id: "entry", sign: "s" };
  expect(choose("t1", evidence)).toMatchObject({ choices: { t1: evidence }, claims: [], months: { [month]: "in-progress" } });
  expect(readPeriodClose(db, "b1", "2026-11")).toMatchObject({ choices: {}, claims: [{ month, taskId: "t1", id: "entry" }] });
  expect(() => choose("t1", evidence, "2026-11")).toThrow(/already/);
  expect(choose("t2", evidence, "2026-11").choices).toEqual({ t2: evidence });
  expect(readPeriodClose(db, "b2", month)).toMatchObject({ choices: {}, claims: [] });
  expect(() => choose("t1", { kind: "manual", reason: "x" })).toThrow(); expect(() => choose("gone", { kind: "skip", reason: null })).toThrow(/deleted/);
  // A tick is the later word, and the other way round.
  expect(run({ action: "task", taskId: "t1", done: true })).toMatchObject({ done: ["t1"], choices: {} });
  expect(choose("t1", { kind: "skip", reason: null })).toMatchObject({ done: [], choices: { t1: { kind: "skip" } } });
  expect(choose("t1", null).choices).toEqual({});
});

it("does not lend an entry of a closed month to the month after", () => {
  run({ action: "settings", settings: { ...DEFAULT_SETTINGS, tasks: [task] }, revision: 0 });
  const tasks: CloseSnapshot["tasks"] = [{ id: "t1", name: "Pay", done: true, state: "matched", kind: "transaction", due: null, detail: "", evidence: { id: "entry", date: "2026-12-30", amountMinor: -5, text: "Bank" }, reason: null }];
  close("c1", { snapshot: snapshot({ tasks }) });
  expect(readPeriodClose(db, "b1", "2027-01").claims).toEqual([{ month, taskId: "t1", id: "entry" }]);
  expect(() => run({ action: "choice", taskId: "t1", choice: null })).toThrow(/closed/);
  run({ action: "reopen", id: "c1", reason: "again" });
  expect(readPeriodClose(db, "b1", "2027-01").claims).toEqual([]);
});

it("does not close with an entry another month has taken for the same task meanwhile, or with a date that does not exist", () => {
  const settings = { ...DEFAULT_SETTINGS, tasks: [task] }, kept = (more: object = {}): CloseSnapshot["tasks"][number] => ({ id: "t1", name: "Pay", done: true, state: "matched", kind: "transaction", due: null, detail: "", evidence: { id: "entry", date: "2026-12-31", amountMinor: -5, text: "Bank" }, reason: null, ...more });
  run({ action: "settings", settings, revision: 0 });
  run({ action: "choice", taskId: "t1", choice: { kind: "evidence", id: "entry", sign: "s" }, month: "2027-01" });
  expect(() => close("c", { snapshot: snapshot({ tasks: [kept()] }) })).toThrow(/2027-01 already/);
  // Another task may go by the same entry.
  expect(close("c", { snapshot: snapshot({ tasks: [kept({ id: "t2" })] }) }).close?.id).toBe("c");
  expect(() => run({ action: "close", id: "d", month: "2026-11", backup: null, snapshot: snapshot({ month: "2026-11", periodEnd: "2026-11-30", target: "2026-99-99" }) })).toThrow(/date that exists/);
});
