/** @jest-environment node */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { proxy } from "@/proxy";
import { NextRequest } from "next/server";
import { AI_TOOLS } from "@/lib/ai/tools/definitions";
import { getAppDb, resetAppDbForTests } from "@/lib/app-db/connection";
import { repointConnectionReferences } from "@/lib/app-db/connectionReferences";
import { createMcpClient, deleteMcpClient, listMcpClients } from "@/lib/app-db/mcpClientRepository";
import { runKeptTask } from "@/lib/workers/keptWorkers";
import { POST } from "@/app/mcp/route";
import { dayIn } from "./clients";

jest.mock("@/lib/workers/keptWorkers", () => ({ runKeptTask: jest.fn(async () => ({ status: "done", output: { ok: true, text: "Spent: 5.00" } })) }));

let root: string;
beforeEach(() => { root = mkdtempSync(join(tmpdir(), "bench-mcp-")); process.env.ACTUAL_BENCH_DB_PATH = join(root, "db.sqlite"); resetAppDbForTests(); jest.mocked(runKeptTask).mockClear(); });
afterEach(() => { resetAppDbForTests(); delete process.env.ACTUAL_BENCH_DB_PATH; rmSync(root, { recursive: true, force: true }); });

const connect = (connectionFingerprint = "budget-a") => createMcpClient(getAppDb(), { label: "Laptop", connectionFingerprint, timeZone: "Asia/Dubai" });
const send = (token: string | null, method: string, params: object = {}, headers: Record<string, string> = {}) => POST(new Request("http://bench.test/mcp", {
  method: "POST", body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  headers: { "content-type": "application/json", accept: "application/json, text/event-stream", "mcp-protocol-version": "2025-06-18", ...(token ? { authorization: `Bearer ${token}` } : {}), ...headers },
}));
const resultOf = async (response: Response) => { const text = await response.text(); return JSON.parse(/^data: (.*)$/m.exec(text)?.[1] ?? text).result; };

it("answers only to a token of its own, and not to a web page", async () => {
  const { token, client } = connect();
  expect((await send(null, "tools/list")).status).toBe(401);
  expect((await send(`${token}x`, "tools/list")).status).toBe(401);
  expect((await send(token, "tools/list", {}, { origin: "http://bench.test" })).status).toBe(403);
  expect((await send(token, "tools/list")).status).toBe(200);
  deleteMcpClient(getAppDb(), client.id);
  expect((await send(token, "tools/list")).status).toBe(401);
});

it("keeps only the hash of a token", () => {
  const { token } = connect();
  expect(JSON.stringify(getAppDb().prepare("SELECT * FROM mcp_clients").all())).not.toContain(token.slice(6));
  expect(JSON.stringify(listMcpClients(getAppDb()))).not.toContain("hash");
});

it("offers every lookup as read-only, and runs one on the app's own budget whatever it asks for", async () => {
  const { token } = connect();
  const { tools } = await resultOf(await send(token, "tools/list"));
  expect(tools.map((t: { name: string }) => t.name).sort()).toEqual(Object.keys(AI_TOOLS).sort());
  expect(tools.every((t: { annotations: { readOnlyHint: boolean }; inputSchema: { properties: object } }) => t.annotations.readOnlyHint && !("show" in t.inputSchema.properties))).toBe(true);
  const result = await resultOf(await send(token, "tools/call", { name: "get_spending", arguments: { period: "last-month" } }));
  expect(result.content[0].text).toBe("Spent: 5.00");
  expect(runKeptTask).toHaveBeenCalledWith("budget-a", "mcp.lookup", expect.objectContaining({ connectionFingerprint: "budget-a", tool: "get_spending" }));
  expect((await resultOf(await send(token, "tools/call", { name: "get_spending", arguments: { connectionFingerprint: "budget-b" } }))).isError).toBe(true);
});

it("follows its budget when the enrolment moves to the other connection mode", () => {
  connect();
  repointConnectionReferences(getAppDb(), "budget-a", "budget-a-direct");
  expect(listMcpClients(getAppDb())[0].connectionFingerprint).toBe("budget-a-direct");
});

it("is reached without a sign-in, unlike everything around it", () => {
  expect(proxy(new NextRequest("http://bench.test/mcp", { method: "POST" })).headers.get("location")).toBeNull();
  expect(proxy(new NextRequest("http://bench.test/mcp/other")).headers.get("location")).toContain("/login");
});

it("takes the day from the user's time zone", () => {
  expect(dayIn("Asia/Dubai", new Date("2026-06-30T21:30:00Z"))).toBe("2026-07-01");
  expect(dayIn("America/New_York", new Date("2026-06-30T21:30:00Z"))).toBe("2026-06-30");
});
