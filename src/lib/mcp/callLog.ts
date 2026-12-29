import type { McpServer } from "@modelcontextprotocol/server";
import { getAppDb } from "@/lib/app-db/connection";
import { logMcpCall } from "@/lib/app-db/mcpClientRepository";
import { logger } from "@/lib/logger";

type Answer = { content?: readonly { type: string; text?: string }[]; isError?: boolean };

/**
 * Notes every call of the tools registered from here on, for the app this server answers: when, which tool, whether it worked, the
 * size of the answer and the time it took. What was asked and answered is not looked at beyond its length.
 */
export function logCalls(server: McpServer, clientId: string): void {
  const register = server.registerTool.bind(server) as (name: string, config: unknown, run: (...args: unknown[]) => unknown) => unknown;
  server.registerTool = ((name: string, config: unknown, run: (...args: unknown[]) => unknown) => register(name, config, async (...args) => {
    const started = Date.now();
    const note = (ok: boolean, sizeBytes: number) => {
      // The log is for the user to look at: that it cannot be written is no reason to keep the answer back.
      try { logMcpCall(getAppDb(), clientId, { at: new Date(started).toISOString(), tool: name, ok, sizeBytes, tookMs: Date.now() - started }); }
      catch (error) { logger.warn(`[mcp] a call could not be noted: ${error instanceof Error ? error.name : "unknown error"}`); }
    };
    try {
      const answer = (await run(...args)) as Answer;
      note(!answer.isError, (answer.content ?? []).reduce((n, part) => n + Buffer.byteLength(part.text ?? ""), 0));
      return answer;
    } catch (error) { note(false, 0); throw error; }
  })) as unknown as McpServer["registerTool"];
}
