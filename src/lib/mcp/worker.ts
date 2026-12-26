import { z } from "zod";
import type { ToolSource } from "@/lib/ai/tools/source";
import { classifyActualError, actualErrorMessage } from "@/lib/actual/runtime/errors";
import { getAppDb } from "@/lib/app-db/connection";
import type { ConnectionInstance } from "@/store/connection";

/**
 * What the worker thread does for an AI app: opens the budget it was given with the enrolment's own credentials and runs one lookup.
 * The thread stays for a while, with the budget open, because an app asks several things in a row (`keptWorkers.ts`).
 *
 * The lookups and everything they read are the AI Assistant's own, loaded when first needed: other jobs never carry them.
 */

export const MCP_KEPT_TASK = "mcp.lookup";

export const mcpLookupInput = z.object({ connectionFingerprint: z.string().min(1), today: z.string(), tool: z.string(), input: z.unknown() });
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
  kept = { key, at: now, source: createBudgetSource(connection, today, new QueryClient({ defaultOptions: { queries: { retry: false } } })) };
  return kept.source;
}

const reasonOf = (error: unknown) => { const code = classifyActualError(error); return code && actualErrorMessage(code); };

async function lookup(raw: unknown): Promise<McpAnswer> {
  const { connectionFingerprint, today, tool, input } = mcpLookupInput.parse(raw);
  const { resolveServerConnection } = await import("@/lib/actual/serverTransport");
  const connection = resolveServerConnection(getAppDb(), connectionFingerprint);
  if (!connection) return { ok: false, text: "Bench can no longer open this budget for apps. The owner can allow it again in the AI Assistant's settings." };
  try {
    const [{ runAiTool }, { resultText }] = await Promise.all([import("@/lib/ai/tools/run"), import("@/lib/ai/tools/readable")]);
    const answer = await runAiTool(await sourceFor(connection, today), tool, input, { drawn: false, explain: reasonOf });
    // Read again next time: what failed may be over by then.
    if (!answer.ok) kept = null;
    return answer.ok ? { ok: true, text: resultText(answer.result) } : { ok: false, text: answer.error };
  } catch (error) {
    kept = null;
    const reason = reasonOf(error);
    if (reason) return { ok: false, text: reason };
    throw error;
  }
}

export const mcpTaskHandlers = {
  [MCP_KEPT_TASK]: lookup,
  /** The last task of a kept worker: the task host closes the budget after it. */
  "mcp.close": async () => { kept = null; return { ok: true }; },
};
