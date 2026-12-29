import { createMcpHandler, McpServer, type AuthInfo } from "@modelcontextprotocol/server";
import { z } from "zod";
import { AI_TOOLS, descriptionOf, inputFor, readInput, type AiToolName } from "@/lib/ai/tools/definitions";
import { BUILT_IN_SKILLS } from "@/lib/ai/skills/builtIn";
import { MAX_SKILL_INPUT, skillRequest, type Skill } from "@/lib/ai/skills/skill";
import { TOOL_TITLES } from "@/lib/ai/tools/titles";
import { readAiMemory } from "@/lib/app-db/aiMemoryRepository";
import { listAiSkills } from "@/lib/app-db/aiSkillRepository";
import { getAppDb } from "@/lib/app-db/connection";
import { listSyncCredentialMeta } from "@/lib/credentials/unattendedCredentials";
import { runKeptTask } from "@/lib/workers/keptWorkers";
import { changeToolNames, registerChangeTools } from "./changeTools";
import { dayIn, type McpClient } from "./clients";
import { mcpInstructions } from "./instructions";
import { logCalls } from "./callLog";
import { checkedByBench, inTime, waitingFor, words } from "./answers";
import { MCP_KEPT_TASK, type McpAnswer } from "./worker";

/**
 * Bench's MCP server: the AI Assistant's lookups and prepared changes, for the AI app of the user's choice. It keeps no session. Each request carries the
 * token of one app, which decides the budget; the lookup itself runs in that budget's worker thread.
 */

/** Enough for daily questions. Every tool takes room in the model's memory, and a small model chooses better among few. Chosen by the address, so nothing has to be connected again. */
export const EVERYDAY: readonly AiToolName[] = ["list_accounts", "find", "get_spending", "get_income_and_spending", "get_budget", "get_account_balance", "get_upcoming", "get_briefing", "search_transactions"];

async function answer(client: McpClient, tool: AiToolName, input: unknown, tools: readonly string[]) {
  const given = readInput(tool, input, "app");
  if (!given.ok) return words(given.error, true);
  const outcome = await inTime(runKeptTask(client.connectionFingerprint, MCP_KEPT_TASK, { connectionFingerprint: client.connectionFingerprint, today: dayIn(client.timeZone), tool, input: given.data, tools }), tool, waitingFor(client.connectionFingerprint));
  if (!outcome.ok) return words(outcome.text, true);
  const { ok, text } = outcome.output as McpAnswer;
  return words(text, !ok);
}

/** What the user wants known about the app's budget, and the skills that are on. Without them an app still works, so a problem reading them is no reason to refuse. */
function keptFor(client: McpClient): { facts: string[]; skills: Skill[] } {
  try {
    const db = getAppDb(), budget = listSyncCredentialMeta(db).find((b) => b.connectionFingerprint === client.connectionFingerprint)?.budgetSyncId;
    if (budget) return { facts: readAiMemory(db, budget).facts, skills: listAiSkills(db, budget).filter((s) => s.on) };
  } catch { /* As without a budget. */ }
  return { facts: [], skills: BUILT_IN_SKILLS.map((s) => ({ ...s, builtIn: true, on: true })) };
}

function serverFor(client: McpClient, everyday: boolean): McpServer {
  const { facts, skills } = keptFor(client);
  const server = new McpServer({ name: "actual-bench", title: "Actual Bench", version: process.env.NEXT_PUBLIC_APP_VERSION ?? "0.0.0" }, { instructions: mcpInstructions(client.access, facts, everyday) });
  logCalls(server, client.id);
  const lookups = everyday ? EVERYDAY : (Object.keys(AI_TOOLS) as AiToolName[]), tools = [...lookups, ...changeToolNames(client.access, everyday)];
  for (const name of lookups) {
    server.registerTool(name, { title: TOOL_TITLES[name], description: descriptionOf(name, "app"), inputSchema: checkedByBench(inputFor(name, "app")), annotations: { readOnlyHint: true, openWorldHint: false } }, (input: unknown) => answer(client, name, input, tools));
  }
  if (client.access !== "read") registerChangeTools(server, client, tools, everyday);
  // Bench's own skills need all the lookups. What the user's need, only they know.
  for (const skill of skills.filter((s) => !everyday || !s.builtIn)) {
    const said = (input?: string) => ({ messages: [{ role: "user" as const, content: { type: "text" as const, text: skillRequest(skill, input, client.access !== "read") } }] });
    const about = { title: skill.title, description: skill.description };
    if (!skill.input) { server.registerPrompt(skill.name, about, () => said()); continue; }
    const input = z.string().max(MAX_SKILL_INPUT).describe(skill.input.label);
    server.registerPrompt(skill.name, { ...about, argsSchema: z.object({ input: skill.input.needed ? input : input.optional() }) }, (given) => said(given.input));
  }
  return server;
}

const handler = createMcpHandler(({ authInfo }) => serverFor(authInfo!.extra!.client as McpClient, authInfo!.extra!.everyday === true));

export const answerMcp = (request: Request, client: McpClient): Promise<Response> => {
  const authInfo: AuthInfo = { token: "", clientId: client.id, scopes: [client.access], extra: { client, everyday: new URL(request.url).searchParams.get("tools") === "everyday" } };
  return handler.fetch(request, { authInfo });
};
