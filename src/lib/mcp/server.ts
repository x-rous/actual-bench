import { createMcpHandler, McpServer, type AuthInfo } from "@modelcontextprotocol/server";
import { z } from "zod";
import { AI_TOOLS, type AiToolName } from "@/lib/ai/tools/definitions";

import { runKeptTask } from "@/lib/workers/keptWorkers";
import { dayIn, type McpClient } from "./clients";
import { MCP_INSTRUCTIONS } from "./instructions";
import { MCP_PROMPTS } from "./prompts";
import { MCP_KEPT_TASK, type McpAnswer } from "./worker";

/**
 * Bench's MCP server: the AI Assistant's lookups, for the AI app of the user's choice. It keeps no session. Each request carries the
 * token of one app, which decides the budget; the lookup itself runs in that budget's worker thread.
 */

/** Apps give up on a call after about a minute, so a slow one is answered before that. The thread carries on, and the next try finds the budget open. */
const ANSWER_WITHIN_MS = 45_000;

const TITLES: Record<AiToolName, string> = {
  list_accounts: "List accounts", find: "Find names", get_spending: "Spending", get_income_and_spending: "Income and spending", compare_periods: "Compare periods", get_net_worth: "Net worth", get_cash_buffer: "Cash buffer",
  get_budget_month: "Budget month", get_upcoming: "What is due", list_schedules: "Schedules", get_loans: "Loans", get_credit_cards: "Credit cards", get_assets: "Assets", get_cashflow_plan: "Cashflow plan",
  search_transactions: "Search transactions", list_rules: "Rules", run_query: "Run an ActualQL query", calculate: "Calculate", read_guide: "Read the guide",
};

/** The options of a lookup, without the one that only concerns how Bench draws a result. */
function inputOf(name: AiToolName) {
  return z.strictObject(Object.fromEntries(Object.entries(AI_TOOLS[name].input.shape as Record<string, z.ZodType>).filter(([option]) => option !== "show")));
}

const words = (text: string, isError = false) => ({ content: [{ type: "text" as const, text }], ...(isError ? { isError } : {}) });

async function answer(client: McpClient, tool: string, input: unknown) {
  const waited = Symbol();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const slow = new Promise<typeof waited>((resolve) => { timer = setTimeout(() => resolve(waited), ANSWER_WITHIN_MS); });
  const outcome = await Promise.race([runKeptTask(client.connectionFingerprint, MCP_KEPT_TASK, { connectionFingerprint: client.connectionFingerprint, today: dayIn(client.timeZone), tool, input }), slow]);
  clearTimeout(timer);
  if (outcome === waited) return words("The budget is still being opened, which can take a few minutes the first time. Call this again in a little while.", true);
  if (outcome.status === "busy") return words("Bench is busy with other budgets. Try again in a moment.", true);
  if (outcome.status === "failed") return words(`Bench could not do this: ${outcome.message}`, true);
  const { ok, text } = outcome.output as McpAnswer;
  return words(text, !ok);
}

function serverFor(client: McpClient): McpServer {
  const server = new McpServer({ name: "actual-bench", title: "Actual Bench", version: process.env.NEXT_PUBLIC_APP_VERSION ?? "0.0.0" }, { instructions: MCP_INSTRUCTIONS });
  for (const name of Object.keys(AI_TOOLS) as AiToolName[]) {
    server.registerTool(name, { title: TITLES[name], description: AI_TOOLS[name].description, inputSchema: inputOf(name), annotations: { readOnlyHint: true, openWorldHint: false } }, (input: unknown) => answer(client, name, input));
  }
  for (const prompt of MCP_PROMPTS) {
    const said = (text: string) => ({ messages: [{ role: "user" as const, content: { type: "text" as const, text } }] });
    const about = { title: prompt.title, description: prompt.description };
    if ("argument" in prompt) server.registerPrompt(prompt.name, { ...about, argsSchema: z.object({ [prompt.argument.name]: z.string().max(300).describe(prompt.argument.description) }) }, (args) => said(prompt.text.replace(`{${prompt.argument.name}}`, String(args[prompt.argument.name]))));
    else server.registerPrompt(prompt.name, about, () => said(prompt.text));
  }
  return server;
}

const handler = createMcpHandler(({ authInfo }) => serverFor(authInfo!.extra!.client as McpClient));

export const answerMcp = (request: Request, client: McpClient): Promise<Response> => {
  const authInfo: AuthInfo = { token: "", clientId: client.id, scopes: [client.access], extra: { client } };
  return handler.fetch(request, { authInfo });
};
