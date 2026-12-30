import type { McpServer, ServerContext } from "@modelcontextprotocol/server";
import { z } from "zod";
import { planResult, readChange } from "@/lib/ai/changes/plan";
import { CHANGE_TOOLS } from "@/lib/ai/changes/tools";
import { canUndo, waitsForPerson, type ChangeRecord, type ChangeSubject } from "@/lib/ai/changes/types";
import { resultText } from "@/lib/ai/tools/readable";
import { claimAiChange, endAiChange, finishAiChange, getAppChange, listAppChanges, reportAiChange, saveAiChange, undoMark } from "@/lib/app-db/aiChangeRepository";
import { getAppDb } from "@/lib/app-db/connection";
import { AppDbValidationError } from "@/lib/app-db/errors";
import { listMcpClients } from "@/lib/app-db/mcpClientRepository";
import { logger } from "@/lib/logger";
import { runKeptTask } from "@/lib/workers/keptWorkers";
import { checkedByBench, inTime, waitingFor, words } from "./answers";
import { dayIn, type McpAccess, type McpClient } from "./clients";
import { confirmed } from "./confirm";
import { MCP_APPLY_TASK, MCP_PREPARE_TASK, type McpPrepared } from "./worker";
import { IN_FULL, ON_REQUEST, wordsFor } from "./wording";

/**
 * Changes for connected apps. An app describes what it wants in names and gets back what Bench would do; it never sends a write of
 * its own. What it may apply is only what Bench prepared and kept, by its id, and only what can be undone.
 */

const STATES: Record<ChangeRecord["state"], string> = {
  waiting: "waiting for the user in Actual Bench", applying: "being applied", applied: "applied", partly: "partly applied", failed: "not applied", declined: "declined by the user", replaced: "replaced by a later one", undoing: "being undone", undone: "undone",
};

function recordText(record: ChangeRecord): string {
  const { items = [], notes = [] } = record.outcome ?? {};
  const failed = items.flatMap((outcome, i) => (outcome.ok ? [] : [`Not done: ${record.plan.items[i]?.what ?? "one line"}. ${outcome.reason}`]));
  return [`Change ${record.id}: ${record.plan.title}`, `State: ${STATES[record.state]}`, ...(items.length ? [`Done: ${items.filter((i) => i.ok).length} of ${items.length}`] : []), ...failed.slice(0, 30), ...notes.map((n) => `Note: ${n}`), ...(canUndo(record) ? ["It can be undone."] : [])].join("\n");
}

const LATEST = 20;
/** What this app prepared lately. Only its own: other apps and the assistant are not its business. */
function latestText(client: McpClient): string {
  const records = listAppChanges(getAppDb(), client.id, LATEST), at = (time: string) => dayIn(client.timeZone, new Date(time));
  if (!records.length) return "This app has not prepared any change yet.";
  return [`The latest changes prepared by this app, the newest first${records.length === LATEST ? ` (${LATEST} at most)` : ""}:`, ...records.map((r) => `${r.id}: ${r.plan.title}. Prepared ${at(r.createdAt)}, ${STATES[r.state]}${r.decidedAt ? ` ${at(r.decidedAt)}` : ""}.`), "Changes by the user, the assistant in Bench or other apps are not listed. Call get_change with an id for what was not done."].join("\n");
}

async function prepare(client: McpClient, subject: ChangeSubject, input: unknown, tools: readonly string[]) {
  const given = readChange(subject, input);
  if (!given.ok) return words(wordsFor(given.error, tools), true);
  const outcome = await inTime(runKeptTask(client.connectionFingerprint, MCP_PREPARE_TASK, { connectionFingerprint: client.connectionFingerprint, today: dayIn(client.timeZone), timeZone: client.timeZone, subject, input }), `preparing ${subject}`, waitingFor(client.connectionFingerprint));
  if (!outcome.ok) return words(outcome.text, true);
  const prepared = outcome.output as McpPrepared;
  if (!prepared.ok) return words(wordsFor(prepared.text, tools) || prepared.text, true);
  if (!listMcpClients(getAppDb()).some((c) => c.id === client.id)) return words("This app is not connected any more.", true);
  const record = saveAiChange(getAppDb(), prepared.budgetSyncId, prepared.plan, { id: client.id, label: client.label });
  const next = client.access === "change" && !waitsForPerson(record.plan) ? "Nothing is written yet. Show this to the user, and call apply_change with this id once they agree." : `Nothing is written yet.${client.access === "change" ? " An app may not apply this one: it cannot be undone, or it changes every month of the budget, a loan's payments, what the assistant knows, or an automation." : ""} The user applies or declines it in Actual Bench, under AI Assistant, Changes.`;
  return words(`${resultText(planResult(record.plan, STATES.waiting))}\nChange id: ${record.id}\n${next}`);
}

function ownChange(client: McpClient, id: string): ChangeRecord {
  const record = getAppChange(getAppDb(), client.id, id);
  if (!record) throw new AppDbValidationError("There is no change with this id from this app.");
  return record;
}

const RECORD_AGAIN_MS = 1_000, RECORD_LATER_MS = 30_000, RECORD_LATER_TIMES = 120;

/** The database could not be written to: goes on trying for an hour, so the way back is not lost with this answer. Nothing is written to the budget. */
function recordLater(record: () => void, left = RECORD_LATER_TIMES): void {
  setTimeout(() => {
    try { record(); logger.info("[mcp] the outcome of a change was recorded late"); }
    catch (error) { if (left > 1 && !(error instanceof AppDbValidationError)) recordLater(record, left - 1); }
  }, RECORD_LATER_MS).unref?.();
}

async function carryOut(client: McpClient, id: string, action: "apply" | "undo", ctx: ServerContext) {
  const db = getAppDb(), own = ownChange(client, id);
  if (action === "apply" && waitsForPerson(own.plan)) return words("This change cannot be undone, has more statement rows than you were shown, or changes a loan's payments, what the assistant knows or an automation, so only the user can apply it, in Actual Bench, under AI Assistant, Changes.", true);
  if (action === "undo" && !canUndo(own)) return words(`There is nothing to undo: this change is ${STATES[own.state]}.`, true);
  if (action === "undo" && waitsForPerson(own.plan)) return words("The user applied this change in Actual Bench, so only they can take it back, under AI Assistant, Changes.", true);
  // One that is on its way or done already is refused below, without asking first.
  if (action === "undo" || own.state === "waiting") {
    const answer = await confirmed(ctx, client, own, action);
    if (!answer.go) return "ask" in answer ? answer.ask : words(answer.said);
  }
  const { budgetSyncId, decidedAt, plan, outcome: applied } = claimAiChange(db, own.budgetSyncId, id, action, action === "undo" ? undoMark(own) : undefined)!, run = decidedAt!;
  const items = action === "apply" ? plan.items : applied!.undo;
  const alive = setInterval(() => { try { reportAiChange(db, budgetSyncId, id, run); } catch { /* The next one may get through. */ } }, 60_000);
  alive.unref?.();
  // What came of it is recorded even when the app has stopped waiting for the answer.
  const task = runKeptTask(client.connectionFingerprint, MCP_APPLY_TASK, { connectionFingerprint: client.connectionFingerprint, today: dayIn(client.timeZone), items, clientId: client.id, budgetSyncId, id, run }).then(async (outcome) => {
    clearInterval(alive);
    // When it never began, or stopped in the middle, what was reported until then counts.
    const record = () => { if (outcome.status === "done") finishAiChange(db, budgetSyncId, id, outcome.output, run); else endAiChange(db, budgetSyncId, id, run); };
    for (let left = 3; left > 0; left--) try {
      record();
      return outcome;
    } catch (error) {
      logger.warn(`[mcp] the outcome of a change could not be recorded: ${error instanceof Error ? error.message : "unknown error"}`);
      if (left > 1) await new Promise((resolve) => setTimeout(resolve, RECORD_AGAIN_MS));
    }
    recordLater(record);
    return { status: "failed" as const, message: "the work ended, but what came of it could not be recorded. Do not repeat it: look at it in Actual Bench, under AI Assistant, Changes, in about 10 minutes" };
  });
  const outcome = await inTime(task, `${action} of a change`, () => `This takes longer than usual and is still going on. Use get_change with ${id} to see what came of it; do not ${action} it again.`);
  let now: ChangeRecord | null = null;
  // Not to be read is no reason to leave the app without the words above.
  try { now = getAppChange(db, client.id, id) ?? null; } catch (error) { if (outcome.ok) throw error; }
  if (!outcome.ok) return words([outcome.text, ...(now && ["applied", "partly", "undone"].includes(now.state) ? [recordText(now)] : [])].join("\n"), true);
  return now ? words(recordText(now), now.state === "failed") : words("The change is not kept any more.", true);
}

/** Problems Bench has words for are answered; anything else goes to the server's own handling. */
async function said<T>(work: () => Promise<T>) {
  try { return await work(); } catch (error) { if (error instanceof AppDbValidationError) return words(error.message, true); throw error; }
}

/** How one kind of change is written, as the model would have been told with a tool of its own. */
function formOf(subject: ChangeSubject, tools: readonly string[]): string {
  const form = { ...(z.toJSONSchema(CHANGE_TOOLS[subject].input, { io: "input" }) as Record<string, unknown>), $schema: undefined };
  return `${wordsFor(CHANGE_TOOLS[subject].guidance, tools)}\nCall prepare_change again with subject "${subject}" and change in this form (JSON Schema):\n${JSON.stringify(form).replaceAll('"additionalProperties":false,', "").replaceAll(',"additionalProperties":false', "")}`;
}
/** Some models write an object inside an object as text. */
function asObject(change: unknown): unknown { if (typeof change !== "string") return change; try { return JSON.parse(change); } catch { return change; } }

/** The tools for changes an app with this right gets. */
export const changeToolNames = (access: McpAccess, everyday: boolean): string[] => (access === "read" ? [] : [...IN_FULL.map((subject) => CHANGE_TOOLS[subject].name), ...(everyday ? [] : ["prepare_change"]), "get_change", ...(access === "change" ? ["apply_change", "undo_change"] : [])]);

const preparedInput = z.strictObject({ subject: z.enum(ON_REQUEST as [ChangeSubject, ...ChangeSubject[]]), change: z.union([z.record(z.string(), z.unknown()), z.string().max(300_000)]).optional() });

export function registerChangeTools(server: McpServer, client: McpClient, tools: readonly string[], everyday = false): void {
  for (const subject of IN_FULL) {
    const { name, title, description, guidance, input } = CHANGE_TOOLS[subject];
    server.registerTool(name, { title, description: wordsFor(`${description} ${guidance}`, tools), inputSchema: checkedByBench(input as z.ZodObject), annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false } }, (value: unknown) => said(() => prepare(client, subject, value, tools)));
  }
  if (!everyday) server.registerTool("prepare_change", {
    title: "Prepare another change",
    description: "Prepare any other change. Call it with the subject alone first: it answers with the form. Then call it with change filled in. Nothing is written until it is applied. names: accounts, categories, groups, payees, tags, notes. schedules. rules. settings: account types, cash buffer, saved queries, facts to remember, skills, automations. cards. plans: cashflow plans. assets. loans. tidy: categories, payees and rules cleaned up in one go.",
    inputSchema: checkedByBench(preparedInput),
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  }, (value) => said(async () => {
    // An empty change is a question for the form.
    const given = preparedInput.safeParse(Object.fromEntries(Object.entries(value).filter(([, v]) => v !== null && v !== "")));
    if (!given.success) return words(`Invalid input. Call prepare_change with subject, one of ${ON_REQUEST.join(", ")}, and then with change as well, in the form it answers with.`, true);
    const { subject, change } = given.data;
    return change === undefined ? words(formOf(subject, tools)) : prepare(client, subject, asObject(change), tools);
  }));
  const id = z.strictObject({ id: z.string().min(1).max(100).describe("The change id you were given") });
  server.registerTool("get_change", { title: "See what became of a change", description: "Whether a prepared change was applied, declined or still waits, and what was not done. Without id: your latest changes.", inputSchema: id.partial(), annotations: { readOnlyHint: true, openWorldHint: false } }, (value) => said(async () => words(value.id ? recordText(ownChange(client, value.id)) : latestText(client))));
  if (client.access !== "change") return;
  server.registerTool("apply_change", { title: "Apply a change", description: "Write a prepared change to the budget, after the user agreed to it. Values that were changed meanwhile are left alone and reported.", inputSchema: id, annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false } }, (value, ctx) => said(() => carryOut(client, value.id, "apply", ctx)));
  server.registerTool("undo_change", { title: "Undo a change", description: "Take back a change that was applied. What was changed again since then stays.", inputSchema: id, annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false } }, (value, ctx) => said(() => carryOut(client, value.id, "undo", ctx)));
}
