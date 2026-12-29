import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { readFactsBetween } from "@/features/financial-insights/lib/insightsData";
import type { FinancialFacts } from "@/lib/financial-insights/measures";
import { readLoanCostRows, readMovement, readPayeeRows, readStartingBalances, readTransfersIn, readUncategorizedIn } from "@/lib/financial-insights/reads";
import type { ConnectionInstance } from "@/store/connection";
import { runAiTool } from "./run";
import type { ToolSource } from "./source";

/** What counts without a category in accounts off budget: interest a lender charged, and income in savings. On Actual's own engine. */

const mockRun = jest.fn();
jest.mock("@/lib/api/query", () => ({ runQuery: (_connection: unknown, body: { ActualQLquery: Record<string, unknown> }) => mockRun(body.ActualQLquery) }));

type Query = { [method: string]: (value: unknown) => Query };
// eslint-disable-next-line @typescript-eslint/no-require-imports
const api = require("@actual-app/api") as { init(o: object): Promise<unknown>; shutdown(): Promise<void>; runImport(name: string, run: () => Promise<void>): Promise<void>; createAccount(a: object, balance: number): Promise<string>; getPayees(): Promise<{ id: string; name: string; transfer_acct?: string }[]>; addTransactions(id: string, entries: object[]): Promise<unknown>; updateTransaction(id: string, fields: object): Promise<unknown>; q(table: string): Query; aqlQuery(q: Query): Promise<{ data: unknown[] }> };

const TODAY = "2026-06-15", none = {} as ConnectionInstance, dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "offbudget-")), MAY = { period: "2026-05" };
let source: ToolSource, charge: string;

beforeAll(async () => {
  for (const method of ["log", "info", "warn", "error"] as const) jest.spyOn(console, method).mockImplementation(() => undefined);
  await api.init({ dataDir, verbose: false });
  const id: Record<string, string> = {};
  await api.runImport("Invented", async () => {
    id.bank = await api.createAccount({ name: "Bank" }, 0); id.loan = await api.createAccount({ name: "Loan", offbudget: true }, 0); id.savings = await api.createAccount({ name: "Savings", offbudget: true }, 0);
    await api.addTransactions(id.bank, [{ date: "2026-05-02", amount: -700, payee_name: "Lender" }]);
    await api.addTransactions(id.loan, [{ date: "2026-05-03", amount: -1_000, payee_name: "Lender" }]);
    await api.addTransactions(id.savings, [{ date: "2026-05-04", amount: 500, payee_name: "Saver", notes: "#interest" }, { date: "2026-05-05", amount: 200, payee_name: "Saver" }, { date: "2026-05-06", amount: -90, payee_name: "Saver" }]);
  });
  mockRun.mockImplementation(async (asked: Record<string, unknown>) => {
    let query = api.q(asked.table as string);
    for (const part of ["options", "filter", "select", "groupBy"]) if (asked[part] !== undefined) query = query[part](asked[part]);
    return { data: (await api.aqlQuery(query)).data };
  });
  charge = ((await mockRun({ table: "transactions", filter: { amount: -1_000 }, select: ["id"] })) as { data: { id: string }[] }).data[0].id;
  const facts: FinancialFacts = {
    accounts: [{ id: id.bank, name: "Bank", accountClass: "bank", offBudget: false }, { id: id.loan, name: "Loan", accountClass: "loan", offBudget: true }, { id: id.savings, name: "Savings", accountClass: "savings", offBudget: true }],
    excluded: new Set(), incomeCategories: new Set(), movement: await readMovement(none, TODAY), startingBalances: await readStartingBalances(none, TODAY), uncategorizedIn: await readUncategorizedIn(none, TODAY), transfersIn: await readTransfersIn(none, TODAY),
    loanCosts: await readLoanCostRows(none, [{ id: charge, loanAccountId: id.loan, kind: "interest", charged: true }], TODAY), reclassified: [],
  };
  const payees = (await api.getPayees()).map((p) => ({ id: p.id, name: p.name, transferAccountId: p.transfer_acct ?? null }));
  source = {
    today: TODAY, insights: async () => ({ facts, categories: new Map(), excluded: [], notes: [] }), factsBetween: (from, to, where) => readFactsBetween(none, facts, from, to, where), firstDayOfWeek: async () => 0, tags: async () => [],
    payees: async () => payees, payeeRows: (from, to, where) => readPayeeRows(none, from, to, TODAY, where), query: async (asked) => (await mockRun(asked)).data,
  } as Partial<ToolSource> as ToolSource;
}, 60_000);
afterAll(async () => { await api.shutdown(); fs.rmSync(dataDir, { recursive: true, force: true }); });

async function ask(input: object) {
  const answer = await runAiTool(source, "get_spending", { ...MAY, ...input });
  if (!answer.ok) throw new Error(answer.error);
  return answer.result;
}

it("lists what a lender charged under its payee", async () => {
  const all = await ask({ payee: "Lender", group_by: "payee" }), interest = await ask({ payee: "Lender", group_by: "payee", category: "Loans" });
  expect([all.totals!.total, all.totals!.transactions, all.rows]).toEqual(["17.00", 2, [["Lender", "17.00", 2]]]);
  expect([interest.totals!.total, interest.rows]).toEqual(["10.00", [["Lender", "10.00", 1]]]);
});

it("counts income in savings by payee, tag and month", async () => {
  const income = (more: object) => ask({ kind: "income", ...more });
  const payee = await income({ payee: "Saver", group_by: "payee" }), tag = await income({ group_by: "tag" }), month = await income({ state: "cleared", group_by: "month" });
  expect([payee.totals!.total, payee.rows]).toEqual(["7.00", [["Saver", "7.00", 2]]]);
  expect(tag.rows!.map((r) => [r[0], r[1], r[3]])).toEqual([["#interest", "5.00", 1], ["No tag", "2.00", 1]]);
  expect(month.rows!.map((r) => r.slice(-2))).toEqual([["7.00", 2]]);
});

it("counts a charge as it is now, not as it was when everything was read", async () => {
  await api.updateTransaction(charge, { amount: -2_000 });
  try { expect((await ask({ payee: "Lender" })).totals!.total).toBe("27.00"); expect((await ask({ period: "2026-05-01 to 2026-05-10" })).totals!.spent).toBe("27.00"); }
  finally { await api.updateTransaction(charge, { amount: -1_000 }); }
});
