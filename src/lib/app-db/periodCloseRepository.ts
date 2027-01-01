import { lastDayOf } from "@/lib/financial-insights/period";
import { acceptedSchema, BACKUP_SILENT_MS, backupSchema, choiceSchema, commandSchema, DEFAULT_SETTINGS, markOf, monthSchema, settingsSchema, snapshotSchema, upgradeSettings, type CheckReview, type CloseBackup, type CloseProof, type CloseRecord, type CloseSettings, type KeptEntry, type MonthState, type PeriodCloseState, type PeriodCloseWatch, type ReviewableId, type TaskChoice } from "@/lib/period-close/model";
import { billDays, type BillDays } from "@/lib/period-close/days";
import { AppDbConflictError, AppDbValidationError } from "./errors";
import type { SqliteDatabase } from "./types";

/** What Monthly Close keeps about a budget: its settings, what was done in each month, and the closes. Actual is never touched. */

const requireBudget = (id: string) => { const budget = id.trim(); if (!budget) throw new AppDbValidationError("budgetSyncId is required"); return budget; };
const requireMonth = (month: string) => { if (!monthSchema.safeParse(month).success) throw new AppDbValidationError("month must be YYYY-MM"); return month; };
const parsed = (text: string): unknown => { try { return JSON.parse(text); } catch { return null; } };

type CloseRow = { id: string; month: string; closed_at: string; snapshot: string; backup: string | null; reopened_at: string | null };
function toRecord(db: SqliteDatabase, row: CloseRow): CloseRecord {
  const snapshot = snapshotSchema.safeParse(parsed(row.snapshot)), backup = row.backup ? backupSchema.safeParse(parsed(row.backup)) : null;
  // Never shown as a month that is open: closing it again would put a second record beside one that is there.
  if (!snapshot.success) throw new Error("This month was closed, and its record cannot be read by this version of Bench.");
  const accepts = db.prepare("SELECT accepted_at AS at, body FROM period_close_accepts WHERE close_id = ? ORDER BY id").all<{ at: string; body: string }>(row.id).map(({ at, body }) => ({ at, ...acceptedSchema.parse(parsed(body)) })), last = accepts.at(-1);
  return { id: row.id, month: row.month, closedAt: row.closed_at, snapshot: snapshot.data, backup: backup?.success ? backup.data : null, accepts: accepts.map(({ at, changes }) => ({ at, ...changes })), baseline: last ? { entries: last.entries, balances: last.balances } : null };
}
function settingsOf(db: SqliteDatabase, budget: string): { settings: CloseSettings; revision: number } {
  const row = db.prepare("SELECT body, revision FROM period_close_settings WHERE budget_sync_id = ?").get<{ body: string; revision: number }>(budget);
  if (!row) return { settings: DEFAULT_SETTINGS, revision: 0 };
  const settings = settingsSchema.safeParse(upgradeSettings(parsed(row.body)));
  if (!settings.success) throw new Error("The settings of Monthly Close cannot be read by this version of Bench.");
  return { settings: settings.data, revision: row.revision };
}
/** Entries that stand for a task in another month: chosen by the user there, or kept with its close. */
const claimsOutside = (db: SqliteDatabase, budget: string, month: string) => db.prepare(`SELECT month, task_id AS taskId, json_extract(body, '$.id') AS id FROM period_close_task_choices WHERE budget_sync_id = ? AND month <> ? AND json_extract(body, '$.kind') = 'evidence'
  UNION SELECT c.month, json_extract(t.value, '$.id'), json_extract(t.value, '$.evidence.id') FROM period_closes c, json_each(c.snapshot, '$.tasks') t WHERE c.budget_sync_id = ? AND c.month <> ? AND c.reopened_at IS NULL AND json_extract(t.value, '$.evidence.id') IS NOT NULL`)
  .all<{ month: string; taskId: string; id: string }>(budget, month, budget, month);
const choicesIn = (db: SqliteDatabase, budget: string, month: string): Record<string, TaskChoice> => Object.fromEntries(db.prepare("SELECT task_id AS id, body FROM period_close_task_choices WHERE budget_sync_id = ? AND month = ?").all<{ id: string; body: string }>(budget, month).map((r) => {
  const choice = choiceSchema.safeParse(parsed(r.body));
  if (!choice.success) throw new Error("What was decided about a task cannot be read by this version of Bench.");
  return [r.id, choice.data];
}));
/** The card bills each month was closed with, by its last close. Before they were kept, a close went from the first to the last day of its month. */
const recordedBills = (db: SqliteDatabase, budget: string): (BillDays & { month: string })[] => [...new Map(db.prepare("SELECT month, json_extract(snapshot, '$.bills.from') AS \"from\", json_extract(snapshot, '$.bills.through') AS through FROM period_closes WHERE budget_sync_id = ? ORDER BY closed_at, rowid").all<{ month: string; from: string | null; through: string | null }>(budget)
  .map((r) => [r.month, { month: r.month, from: r.from ?? `${r.month}-01`, through: r.through ?? lastDayOf(r.month) }])).values()];
const openClose = (db: SqliteDatabase, budget: string, month: string) => db.prepare("SELECT * FROM period_closes WHERE budget_sync_id = ? AND month = ? AND reopened_at IS NULL").get<CloseRow>(budget, month);

/** How far each month is, and when the closed ones were closed. */
function monthsOf(db: SqliteDatabase, budget: string) {
  const months: Record<string, MonthState> = {}, closedAt: Record<string, string> = {};
  const touched = db.prepare("SELECT month FROM period_close_tasks_done WHERE budget_sync_id = ? UNION SELECT month FROM period_close_proofs WHERE budget_sync_id = ? UNION SELECT month FROM period_close_task_choices WHERE budget_sync_id = ? UNION SELECT month FROM period_close_reviews WHERE budget_sync_id = ? UNION SELECT month FROM period_closes WHERE budget_sync_id = ?").all<{ month: string }>(budget, budget, budget, budget, budget);
  for (const row of touched) months[row.month] = "in-progress";
  for (const row of db.prepare("SELECT month, closed_at, json_type(snapshot, '$.accepted') AS accepted FROM period_closes WHERE budget_sync_id = ? AND reopened_at IS NULL").all<{ month: string; closed_at: string; accepted: string | null }>(budget)) {
    months[row.month] = row.accepted === "object" ? "closed-with-exceptions" : "closed"; closedAt[row.month] = row.closed_at;
  }
  return { months, closedAt };
}
/** A mark of what each closed month held. Only what is needed to notice a change, so it can be asked for anywhere. */
export function readPeriodCloseWatch(db: SqliteDatabase, budgetSyncId: string): PeriodCloseWatch {
  const budget = requireBudget(budgetSyncId), watched: Record<string, string> = {};
  const held = `SELECT c.month, CASE WHEN a.id IS NULL THEN json_extract(c.snapshot, '$.entries') ELSE json_extract(a.body, '$.entries') END AS entries FROM period_closes c
    LEFT JOIN period_close_accepts a ON a.id = (SELECT max(id) FROM period_close_accepts WHERE close_id = c.id) WHERE c.budget_sync_id = ? AND c.reopened_at IS NULL`;
  for (const { month, entries } of db.prepare(held).all<{ month: string; entries: string | null }>(budget)) if (entries) watched[month] = markOf(parsed(entries) as KeptEntry[]);
  return { months: monthsOf(db, budget).months, watched };
}

export function readPeriodClose(db: SqliteDatabase, budgetSyncId: string, forMonth: string): PeriodCloseState {
  const budget = requireBudget(budgetSyncId), month = requireMonth(forMonth), close = openClose(db, budget, month);
  const { months, closedAt } = monthsOf(db, budget);
  const reopened = db.prepare("SELECT reopened_at AS at, reopen_reason AS reason FROM period_closes WHERE budget_sync_id = ? AND month = ? AND reopened_at IS NOT NULL ORDER BY reopened_at DESC LIMIT 1").get<{ at: string; reason: string }>(budget, month);
  const kept = settingsOf(db, budget), recorded = recordedBills(db, budget);
  return {
    month, ...kept, months, closedAt, bills: billDays(month, kept.settings.closing, recorded), recorded,
    reviews: Object.fromEntries(db.prepare("SELECT check_id AS id, sign, reviewed_at AS at FROM period_close_reviews WHERE budget_sync_id = ? AND month = ?").all<CheckReview & { id: ReviewableId }>(budget, month).map(({ id, ...review }) => [id, review])),
    close: close ? toRecord(db, close) : null, reopened: reopened ? { at: reopened.at, reason: reopened.reason } : null,
    done: db.prepare("SELECT task_id AS id FROM period_close_tasks_done WHERE budget_sync_id = ? AND month = ?").all<{ id: string }>(budget, month).map((r) => r.id),
    choices: choicesIn(db, budget, month), claims: claimsOutside(db, budget, month),
    proofs: db.prepare("SELECT account_id AS accountId, amount_minor AS amountMinor, actual_minor AS actualMinor, checked_at AS checkedAt FROM period_close_proofs WHERE budget_sync_id = ? AND month = ?").all<CloseProof>(budget, month),
  };
}

/** Whether a month can be over where the user is: the server does not know the time zone, and the furthest is 14 hours ahead. The page goes by the user's own day. */
const isOver = (month: string, now: Date) => lastDayOf(month) < new Date(now.getTime() + 14 * 3_600_000).toISOString().slice(0, 10);

/** Everything that is changed on the page, each in one transaction. Returns what is kept afterwards. */
export function changePeriodClose(db: SqliteDatabase, budgetSyncId: string, request: unknown, now = new Date()): PeriodCloseState {
  const budget = requireBudget(budgetSyncId), read = commandSchema.safeParse(request);
  if (!read.success) throw new AppDbValidationError(read.error.issues[0]?.message ?? "The request is not valid");
  const command = read.data, { month } = command, at = now.toISOString();
  const mustBeOpen = () => { if (openClose(db, budget, month)) throw new AppDbConflictError("This month is closed. Reopen it to change it."); };
  const mustHaveTask = (taskId: string) => { if (!settingsOf(db, budget).settings.tasks.some((t) => t.id === taskId)) throw new AppDbConflictError("This task was deleted."); };
  const setBackup = (id: string, change: (backup: CloseBackup) => CloseBackup) => {
    const row = openClose(db, budget, month);
    if (!row || row.id !== id) throw new AppDbConflictError("This close was reopened or replaced.");
    const { backup } = toRecord(db, row);
    if (!backup) throw new AppDbConflictError("No backup was asked for with this close.");
    db.prepare("UPDATE period_closes SET backup = ? WHERE id = ?").run(JSON.stringify(change(backup)), id);
  };
  /** Only the attempt that is running may say how it goes. */
  const running = (backup: CloseBackup, attempt: string) => { if (backup.state !== "running" || backup.attempt !== attempt) throw new AppDbConflictError("Another backup of this close was started meanwhile."); return backup; };

  return db.transaction(() => {
    switch (command.action) {
      case "settings": {
        if (settingsOf(db, budget).revision !== command.revision) throw new AppDbConflictError("The settings were changed in another tab. Open them again.");
        db.prepare("INSERT INTO period_close_settings (budget_sync_id, body, revision, updated_at) VALUES (?, ?, 1, ?) ON CONFLICT (budget_sync_id) DO UPDATE SET body = excluded.body, revision = revision + 1, updated_at = excluded.updated_at").run(budget, JSON.stringify(command.settings), at);
        break;
      }
      case "task": {
        mustBeOpen();
        if (!command.done) db.prepare("DELETE FROM period_close_tasks_done WHERE budget_sync_id = ? AND month = ? AND task_id = ?").run(budget, month, command.taskId);
        else {
          mustHaveTask(command.taskId);
          db.prepare("DELETE FROM period_close_task_choices WHERE budget_sync_id = ? AND month = ? AND task_id = ?").run(budget, month, command.taskId);
          db.prepare("INSERT OR IGNORE INTO period_close_tasks_done (budget_sync_id, month, task_id, done_at) VALUES (?, ?, ?, ?)").run(budget, month, command.taskId, at);
        }
        break;
      }
      case "choice": {
        mustBeOpen();
        const { taskId, choice } = command;
        db.prepare("DELETE FROM period_close_task_choices WHERE budget_sync_id = ? AND month = ? AND task_id = ?").run(budget, month, taskId);
        if (!choice) break;
        mustHaveTask(taskId);
        const elsewhere = choice.kind === "evidence" ? claimsOutside(db, budget, month).find((c) => c.taskId === taskId && c.id === choice.id) : undefined;
        if (elsewhere) throw new AppDbConflictError(`This entry stands for the same task in ${elsewhere.month} already.`);
        db.prepare("DELETE FROM period_close_tasks_done WHERE budget_sync_id = ? AND month = ? AND task_id = ?").run(budget, month, taskId);
        db.prepare("INSERT INTO period_close_task_choices (budget_sync_id, month, task_id, body, decided_at) VALUES (?, ?, ?, ?, ?)").run(budget, month, taskId, JSON.stringify(choice), at);
        break;
      }
      case "proof": {
        mustBeOpen();
        if (!command.proof) db.prepare("DELETE FROM period_close_proofs WHERE budget_sync_id = ? AND month = ? AND account_id = ?").run(budget, month, command.accountId);
        else db.prepare("INSERT INTO period_close_proofs (budget_sync_id, month, account_id, amount_minor, actual_minor, checked_at) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT (budget_sync_id, month, account_id) DO UPDATE SET amount_minor = excluded.amount_minor, actual_minor = excluded.actual_minor, checked_at = excluded.checked_at")
          .run(budget, month, command.accountId, command.proof.amountMinor, command.proof.actualMinor, at);
        break;
      }
      case "review": {
        mustBeOpen();
        if (!command.sign) db.prepare("DELETE FROM period_close_reviews WHERE budget_sync_id = ? AND month = ? AND check_id = ?").run(budget, month, command.check);
        else db.prepare("INSERT INTO period_close_reviews (budget_sync_id, month, check_id, sign, reviewed_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT (budget_sync_id, month, check_id) DO UPDATE SET sign = excluded.sign, reviewed_at = excluded.reviewed_at").run(budget, month, command.check, command.sign, at);
        break;
      }
      case "close": {
        const kept = openClose(db, budget, month);
        // The same confirmation sent twice is one close.
        if (kept?.id === command.id) break;
        if (kept) throw new AppDbConflictError("This month was closed in another tab.");
        if (command.snapshot.month !== month || command.snapshot.periodEnd !== lastDayOf(month)) throw new AppDbValidationError("The snapshot is of another month");
        if (!isOver(month, now)) throw new AppDbValidationError("This month has not ended yet.");
        if (db.prepare("SELECT id FROM period_closes WHERE id = ?").get(command.id)) throw new AppDbConflictError("This close was already recorded and reopened.");
        // Another month may have taken an entry since this one was looked at.
        const claims = claimsOutside(db, budget, month), twice = command.snapshot.tasks.flatMap((t) => claims.find((c) => c.taskId === t.id && c.id === t.evidence?.id) ?? [])[0];
        if (twice) throw new AppDbConflictError(`The entry for one of the tasks stands for the same task in ${twice.month} already. Look at the tasks again before you close.`);
        // So do the card bills: no day may be missing between two months, and none may count twice.
        const bills = billDays(month, settingsOf(db, budget).settings.closing, recordedBills(db, budget)), given = command.snapshot.bills;
        if (given?.from !== bills.from || given.through !== bills.through) throw new AppDbConflictError("The target or another month changed meanwhile, and with it the card bills that belong to this month. Check the month again before you close.");
        const backup: CloseBackup | null = command.backup && { ...command.backup, state: "wanted", attempt: null, runId: null, startedAt: null, finishedAt: null, message: null };
        db.prepare("INSERT INTO period_closes (id, budget_sync_id, month, closed_at, snapshot, backup) VALUES (?, ?, ?, ?, ?, ?)").run(command.id, budget, month, at, JSON.stringify(command.snapshot), backup && JSON.stringify(backup));
        break;
      }
      case "reopen": {
        const changed = db.prepare("UPDATE period_closes SET reopened_at = ?, reopen_reason = ? WHERE id = ? AND budget_sync_id = ? AND month = ? AND reopened_at IS NULL").run(at, command.reason, command.id, budget, month);
        if (!changed.changes) throw new AppDbConflictError("This month was reopened already.");
        break;
      }
      case "accept": {
        const row = openClose(db, budget, month);
        if (!row || row.id !== command.id) throw new AppDbConflictError("This close was reopened or replaced.");
        if (toRecord(db, row).accepts.length !== command.seen) throw new AppDbConflictError("Changes of this month were accepted in another tab. Look at it again.");
        const { entries, balances, changes } = command;
        if (entries?.some((e) => e[1].slice(0, 7) !== month)) throw new AppDbValidationError("The entries are of another month");
        db.prepare("INSERT INTO period_close_accepts (close_id, accepted_at, body) VALUES (?, ?, ?)").run(row.id, at, JSON.stringify({ entries, balances, changes }));
        break;
      }
      case "backup-start":
        setBackup(command.id, (backup) => {
          const silent = backup.state === "running" && !!backup.startedAt && now.getTime() - Date.parse(backup.startedAt) > BACKUP_SILENT_MS;
          if (backup.state === "verified") throw new AppDbConflictError("The backup of this close was made already.");
          if (backup.state === "running" && !silent) throw new AppDbConflictError("A backup of this close is running already.");
          return { ...backup, state: "running", attempt: command.attempt, runId: null, startedAt: at, finishedAt: null, message: null };
        });
        break;
      case "backup-run": setBackup(command.id, (backup) => ({ ...running(backup, command.attempt), runId: command.runId })); break;
      case "backup-end": setBackup(command.id, (backup) => ({ ...running(backup, command.attempt), state: command.verified ? "verified" : "failed", finishedAt: at, message: command.message })); break;
    }
    return readPeriodClose(db, budget, month);
  })();
}
