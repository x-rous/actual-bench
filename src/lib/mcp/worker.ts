import { z } from "zod";
import { CHANGE_SUBJECTS, type ChangeItem, type ChangeOutcome, type ChangePlan, type ChangeProgress } from "@/lib/ai/changes/types";
import type { ToolSource } from "@/lib/ai/tools/source";
import { failureOf } from "@/lib/ai/failure";
import { getAppDb } from "@/lib/app-db/connection";
import type { ConnectionInstance } from "@/store/connection";

/**
 * What the worker thread does for an AI app: opens the budget it was given with the enrolment's own credentials and runs one lookup.
 * The thread stays for a while, with the budget open, because an app asks several things in a row (`keptWorkers.ts`).
 *
 * The lookups and everything they read are the AI Assistant's own, loaded when first needed: other jobs never carry them.
 */

export const MCP_KEPT_TASK = "mcp.lookup";
/** Prepares a change without writing; carries one out. */
export const MCP_PREPARE_TASK = "mcp.prepare";
export const MCP_APPLY_TASK = "mcp.apply";
/** After these the budget stays open for the next one: closing it means signing in and downloading it again. */
export const MCP_OPEN_TASKS: ReadonlySet<string> = new Set([MCP_KEPT_TASK, MCP_PREPARE_TASK, MCP_APPLY_TASK]);

export const mcpLookupInput = z.object({ connectionFingerprint: z.string().min(1), today: z.string(), tool: z.string(), input: z.unknown(), /** The tools the app has, so that no other is recommended to it. */ tools: z.array(z.string()).default([]) });
export type McpAnswer = { ok: boolean; text: string };

/** How long what was read is used again. Long enough for one line of questions, short enough that a change in Actual shows. */
const FRESH_MS = 30_000;

let kept: { key: string; at: number; source: ToolSource } | null = null;

async function sourceFor(connection: ConnectionInstance, today: string, now = Date.now()): Promise<ToolSource> {
  const key = `${connection.id} ${today}`;
  if (kept && kept.key === key && now - kept.at < FRESH_MS) return kept.source;
  const [{ createBudgetSource }, { QueryClient }, { openServerTransport }, { nodeHost, nodeRuntimeIsOpen }, { setThreadHost }, { installLocalApi }] = await Promise.all([
    import("@/features/ai-assistant/lib/budgetSource"), import("@tanstack/react-query"), import("@/lib/actual/serverTransport"), import("@/lib/actual/runtime/nodeHost"), import("@/lib/actual/runtime/threadHost"), import("./localApi"),
  ]);
  installLocalApi();
  setThreadHost(nodeHost);
  // A budget that was just opened is up to date; one left open since the last question may not be.
  if (connection.mode === "browser-api" && nodeRuntimeIsOpen()) await openServerTransport(connection).sync();
  kept = { key, at: now, source: { ...createBudgetSource(connection, today, new QueryClient({ defaultOptions: { queries: { retry: false } } })), savedQueries: undefined } };
  return kept.source;
}

/** In words where the budget could not be reached; null for anything else. */
const reasonOf = (error: unknown) => { const { kind, text } = failureOf(error); return kind === "connection" ? text : null; };

const GONE = "Bench can no longer open this budget for apps. The owner can allow it again in the AI Assistant's settings.";

const prepareInput = z.object({ connectionFingerprint: z.string().min(1), today: z.string(), timeZone: z.string().default(""), subject: z.enum(CHANGE_SUBJECTS), input: z.unknown() });
export type McpPrepared = { ok: true; budgetSyncId: string; plan: ChangePlan } | { ok: false; text: string };

async function prepare(raw: unknown): Promise<McpPrepared> {
  const { connectionFingerprint, today, timeZone, subject, input } = prepareInput.parse(raw);
  const { resolveServerConnection, openServerTransport } = await import("@/lib/actual/serverTransport");
  const connection = resolveServerConnection(getAppDb(), connectionFingerprint);
  if (!connection) return { ok: false, text: GONE };
  try {
    const [{ planChange }, { createState }, { createBench }] = await Promise.all([import("@/lib/ai/changes/plan"), import("@/lib/ai/changes/state"), import("@/lib/ai/changes/bench")]);
    // Not from what was kept: what is shown before a change has to be what is there now.
    kept = null;
    const source = await sourceFor(connection, today);
    // What the server can do depends on its version. One that does not say is only warned about.
    const apiVersion = connection.mode === "http-api" ? await import("@/lib/api/client").then(({ apiRequest }) => apiRequest<{ data?: { version?: string } }>({ ...connection, budgetSyncId: "" }, "/v1/actualhttpapiversion")).then((answer) => answer.data?.version, () => undefined) : undefined;
    const answer = await planChange({ today, timeZone, source, state: createState(openServerTransport(connection), { ...connection, ...(apiVersion ? { apiVersion } : {}) }), bench: createBench(connection.budgetSyncId) }, subject, input);
    return answer.ok ? { ok: true, budgetSyncId: connection.budgetSyncId, plan: answer.plan } : { ok: false, text: answer.error };
  } catch (error) {
    kept = null;
    const reason = reasonOf(error);
    if (reason) return { ok: false, text: reason };
    throw error;
  }
}

const applyInput = z.object({ connectionFingerprint: z.string().min(1), today: z.string(), items: z.array(z.unknown()), clientId: z.string().min(1), budgetSyncId: z.string().min(1), id: z.string().min(1), run: z.string().min(1) });

/** Carries out a change that was prepared here and kept by Bench; an app only ever names it. */
async function apply(raw: unknown): Promise<ChangeOutcome> {
  const { connectionFingerprint, today, items, clientId, budgetSyncId, id, run } = applyInput.parse(raw);
  const { resolveServerConnection, openServerTransport } = await import("@/lib/actual/serverTransport");
  const connection = resolveServerConnection(getAppDb(), connectionFingerprint);
  if (!connection) throw new Error(GONE);
  const [{ applyItems }, { createBench }, { whileWriting }, { isAiChangeRunning, reportAiChange }, { listMcpClients }] = await Promise.all([import("@/lib/ai/changes/apply"), import("@/lib/ai/changes/bench"), import("./localApi"), import("@/lib/app-db/aiChangeRepository"), import("@/lib/app-db/mcpClientRepository")]);
  const [{ hasSyncCredential }, { closeNodeRuntime }] = await Promise.all([import("@/lib/credentials/unattendedCredentials"), import("@/lib/actual/runtime/nodeHost")]);
  kept = null;
  let settled = false;
  try {
    await sourceFor(connection, today);
    // It may have waited behind another task, and the user may disconnect the app at any time, or somebody may have given up on this run.
    const mayWrite = () => {
      if (listMcpClients(getAppDb()).find((c) => c.id === clientId)?.access !== "change") throw new Error("this app is not connected any more.");
      if (!hasSyncCredential(getAppDb(), connectionFingerprint)) throw new Error("Bench may not open this budget for apps any more.");
      if (!isAiChangeRunning(getAppDb(), budgetSyncId, id, run)) throw new Error("Bench had given up on this by then.");
    };
    mayWrite();
    const onProgress = (progress: ChangeProgress) => { if (!reportAiChange(getAppDb(), budgetSyncId, id, run, progress)) throw new Error("Nobody waits for this any more."); };
    const outcome = await whileWriting(() => applyItems(openServerTransport(connection), items as ChangeItem[], { bench: createBench(connection.budgetSyncId), onProgress, mayWrite, mustArrive: true }));
    settled = !outcome.unsent;
    return outcome;
  } finally {
    kept = null;
    // What the server did not confirm must not go out later with the sync of somebody's lookup, so this copy of the budget goes now.
    if (!settled) await closeNodeRuntime().catch(() => undefined);
  }
}

async function lookup(raw: unknown): Promise<McpAnswer> {
  const { connectionFingerprint, today, tool, input, tools } = mcpLookupInput.parse(raw);
  const { resolveServerConnection } = await import("@/lib/actual/serverTransport");
  const connection = resolveServerConnection(getAppDb(), connectionFingerprint);
  if (!connection) return { ok: false, text: GONE };
  try {
    const [{ runAiTool }, { resultText }, { resultFor, wordsFor }] = await Promise.all([import("@/lib/ai/tools/run"), import("@/lib/ai/tools/readable"), import("./wording")]);
    const answer = await runAiTool(await sourceFor(connection, today), tool, input, { place: "app" });
    // Read again next time: what failed may be over by then. A question that was wrong says nothing about what was read.
    if (!answer.ok && answer.kind !== "asked") kept = null;
    return answer.ok ? { ok: true, text: resultText(resultFor(answer.result, tools), { withLinks: true }) } : { ok: false, text: wordsFor(answer.error, tools) || answer.error };
  } catch (error) {
    kept = null;
    const reason = reasonOf(error);
    if (reason) return { ok: false, text: reason };
    throw error;
  }
}

export const mcpTaskHandlers = {
  [MCP_KEPT_TASK]: lookup, [MCP_PREPARE_TASK]: prepare, [MCP_APPLY_TASK]: apply,
  /** The last task of a kept worker. The budget is closed before the answer, because the thread is ended on it. */
  "mcp.close": async () => { kept = null; const { closeNodeRuntime } = await import("@/lib/actual/runtime/nodeHost"); await closeNodeRuntime().catch(() => undefined); return { ok: true }; },
};
