import { createMcpHandler, McpServer, type AuthInfo } from "@modelcontextprotocol/server";
import { z } from "zod";
import { AI_TOOLS, descriptionOf, inputFor, readInput, type AiToolName } from "@/lib/ai/tools/definitions";
import { readAiMemory } from "@/lib/app-db/aiMemoryRepository";
import { getAppDb } from "@/lib/app-db/connection";
import { listSyncCredentialMeta } from "@/lib/credentials/unattendedCredentials";
import { runKeptTask } from "@/lib/workers/keptWorkers";
import { changeToolNames, registerChangeTools } from "./changeTools";
import { dayIn, type McpClient } from "./clients";
import { mcpInstructions } from "./instructions";
import { MCP_PROMPTS } from "./prompts";
import { logCalls } from "./callLog";
import { checkedByBench, inTime, waitingFor, words } from "./answers";
import { MCP_KEPT_TASK, type McpAnswer } from "./worker";

/**
 * Bench's MCP server: the AI Assistant's lookups and prepared changes, for the AI app of the user's choice. It keeps no session. Each request carries the
 * token of one app, which decides the budget; the lookup itself runs in that budget's worker thread.
 */

const TITLES: Record<AiToolName, string> = {
  list_accounts: "List accounts", find: "Find names", get_spending: "Spending", get_income_and_spending: "Income and spending", compare_periods: "Compare periods", get_net_worth: "Net worth", get_cash_buffer: "Cash buffer",
  get_budget: "Budget and actual", get_account_balance: "Account balance", get_month_forecast: "How the month may end", get_statement: "Financial statement", plan_debts: "Plan debts", simulate_loan: "Try changes to a loan", get_details: "Details", get_upcoming: "What is due", list_schedules: "Schedules", get_loans: "Loans", get_credit_cards: "Credit cards", get_assets: "Assets", get_cashflow_plan: "Cashflow plan",
  get_briefing: "Briefing for this month", check_payments: "Check payments", check_statement: "Compare a bank statement", check_upkeep: "Check rules, payees, automations and figures", search_transactions: "Search transactions", list_rules: "Rules", run_query: "Run an ActualQL query", calculate: "Calculate", read_guide: "Read the guide",
};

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

/** What the user wants known about the app's budget. Without it an app still works, so a problem reading it is no reason to refuse. */
function factsFor(client: McpClient): string[] {
  try {
    const db = getAppDb(), budget = listSyncCredentialMeta(db).find((b) => b.connectionFingerprint === client.connectionFingerprint)?.budgetSyncId;
    return budget ? readAiMemory(db, budget).facts : [];
  } catch { return []; }
}

function serverFor(client: McpClient, everyday: boolean): McpServer {
  const server = new McpServer({ name: "actual-bench", title: "Actual Bench", version: process.env.NEXT_PUBLIC_APP_VERSION ?? "0.0.0" }, { instructions: mcpInstructions(client.access, factsFor(client), everyday) });
  logCalls(server, client.id);
  const lookups = everyday ? EVERYDAY : (Object.keys(AI_TOOLS) as AiToolName[]), tools = [...lookups, ...changeToolNames(client.access, everyday)];
  for (const name of lookups) {
    server.registerTool(name, { title: TITLES[name], description: descriptionOf(name, "app"), inputSchema: checkedByBench(inputFor(name, "app")), annotations: { readOnlyHint: true, openWorldHint: false } }, (input: unknown) => answer(client, name, input, tools));
  }
  if (client.access !== "read") registerChangeTools(server, client, tools, everyday);
  // The ready-made requests need all the lookups.
  for (const prompt of everyday ? [] : MCP_PROMPTS) {
    const said = (text: string) => ({ messages: [{ role: "user" as const, content: { type: "text" as const, text } }] });
    const about = { title: prompt.title, description: prompt.description };
    if ("argument" in prompt) server.registerPrompt(prompt.name, { ...about, argsSchema: z.object({ [prompt.argument.name]: z.string().max(300).describe(prompt.argument.description) }) }, (args) => said(prompt.text.replace(`{${prompt.argument.name}}`, String(args[prompt.argument.name]))));
    else server.registerPrompt(prompt.name, about, () => said("changes" in prompt && client.access !== "read" ? prompt.text + prompt.changes : prompt.text));
  }
  return server;
}

const handler = createMcpHandler(({ authInfo }) => serverFor(authInfo!.extra!.client as McpClient, authInfo!.extra!.everyday === true));

export const answerMcp = (request: Request, client: McpClient): Promise<Response> => {
  const authInfo: AuthInfo = { token: "", clientId: client.id, scopes: [client.access], extra: { client, everyday: new URL(request.url).searchParams.get("tools") === "everyday" } };
  return handler.fetch(request, { authInfo });
};
