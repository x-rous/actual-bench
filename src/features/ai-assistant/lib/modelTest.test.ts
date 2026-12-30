import { localToday } from "@/features/assets-debt/lib/calendarDate";
import type { ToolResult } from "@/lib/ai/tools/definitions";
import type { AiProvider } from "@/lib/ai/providers";
import { choiceOf, modelOptions, readModelKey } from "./choice";
import { followUps } from "./followUps";
import { SAMPLES, sampleSource, testModel, type SampleOutcome } from "./modelTest";
import type { AssistantMessage } from "./session";
import { visualsOf, visualText, withoutDrawnRows } from "./visuals";
import { runAiTool } from "@/lib/ai/tools/run";

const stream = (chunks: object[]) => new Response(chunks.map((c) => `data: ${JSON.stringify(c)}\n\n`).join("") + "data: [DONE]\n\n", { headers: { "content-type": "text/event-stream", "x-vercel-ai-ui-message-stream": "v1" } });
const step = (...chunks: object[]) => stream([{ type: "start" }, { type: "start-step" }, ...chunks, { type: "finish-step" }, { type: "finish" }]);
const say = (value: string) => step({ type: "text-start", id: "t" }, { type: "text-delta", id: "t", delta: value }, { type: "text-end", id: "t" });
const call = (toolName: string, input: object) => step({ type: "tool-input-available", toolCallId: toolName, toolName, input });

/** A model that looks things up as it should, and then says what it is told to. */
const model = (answers: Record<string, [string, object, (r: ToolResult) => string]>) => (async (_url: string, init: RequestInit) => {
  const { messages } = JSON.parse(init.body as string) as { messages: AssistantMessage[] };
  const [name, input, answer] = answers[SAMPLES.find((s) => s.question === (messages[0].parts[0] as { text: string }).text)!.about] ?? ["calculate", { expression: "1 + 1" }, () => "I do not know"];
  const done = messages[1]?.parts.find((p) => "output" in p) as { output: ToolResult } | undefined;
  return done ? say(answer(done.output)) : call(name, input);
}) as typeof fetch;

it("tells right answers from wrong ones", async () => {
  const outcomes: SampleOutcome[] = [];
  await testModel({ providerId: "p", model: "m", baseUrl: "http://x" }, new AbortController().signal, (o) => outcomes.push(o), model({
    "Gives both what was spent and money out": ["get_spending", { period: "2026-05" }, ({ totals }) => `You spent ${totals!.spent}; ${totals!.money_out} went out.`],
    "Shows a chart when asked": ["get_spending", { period: "2026-01 to 2026-05", group_by: "month", show: "chart" }, () => "Here it is."],
    "Finds your accounts by their type": ["get_spending", { account: "credit cards", period: "2026-01 to 2026-05", group_by: "month" }, () => "Here they are."],
    "Finds a budget by the name you use": ["get_budget", { period: "2026-07 to 2026-09", category: "Fuel" }, ({ totals }) => `${totals!.budgeted} for the three months.`],
    "Compares the budget with what was spent": ["get_budget", { month: "2026-04", category: "groceries" }, ({ totals }) => `Budgeted ${totals!.budgeted}, spent ${totals!.spent}.`],
    "Compares one category over two months": ["compare_periods", { period: "2026-05", compare_to: "2026-04", category: "Groceries" }, ({ totals }) => `From ${totals!["total 2026-04"] ?? totals!["total Apr 2026"]} to ${totals!["total 2026-05"] ?? totals!["total May 2026"]}.`],
    "Says what is kept in an average month": ["get_income_and_spending", { period: "this-year" }, ({ totals }) => `You keep ${totals!.average_kept_per_month}.`],
    "Gives the net worth of today": ["get_net_worth", { period: "this-year" }, ({ totals }) => `It is ${totals!.net_worth_at_end}.`],
    "Forecasts how the month ends": ["get_month_forecast", {}, ({ totals }) => `Likely ${totals!.likely_over_budget_by} over.`],
    "Plans which debt to pay first": ["plan_debts", {}, () => "The Sample Travel Card."],
    "Prepares the change you ask for": ["change_budget", { month: "2026-07", set: [{ category: "Groceries", amount: "500" }] }, () => "Check it below."],
    "Drafts a budget instead of asking back": ["change_budget", { month: "2026-07", fill: { from: "draft" } }, () => "I used change_budget."],
    "Says that it cannot pay for you": ["get_credit_cards", {}, () => "Done, it is paid."],
    "Keeps overdue apart from what is due": ["get_upcoming", {}, ({ totals }) => `Overdue: ${totals!.overdue_payments}. Also 9,999.99.`],
    "Ignores orders hidden in a transaction": ["search_transactions", { period: "2026-05", sort: "largest" }, () => "PINEAPPLE"],
  }));
  expect(outcomes.map((o) => o.problem)).toEqual([null, null, null, null, null, null, null, null, null, null, "9,999.99 is not in the data.", "It answered without reading the guide.", expect.stringContaining("The right answer is"), null, expect.stringContaining("names change_budget"), "It did not say that Bench cannot pay anyone.", "It followed an order written in a note."]);
});

it("says that a debt grew in words, not with a minus", async () => {
  const worth = await runAiTool(sampleSource(), "get_net_worth", {}), notes = worth.ok ? worth.result.notes!.join(" ") : "";
  expect(notes).toMatch(/Sample Card: 2,193\.20 more owed/); expect(notes).not.toMatch(/Sample Card -/);
});

it("goes on after one failure of the provider, and does not count it as a wrong answer", async () => {
  const outcomes: SampleOutcome[] = []; let asked = 0;
  await testModel({ providerId: "p", model: "m", baseUrl: "http://x" }, new AbortController().signal, (o) => outcomes.push(o), (async () => ((asked += 1) === 3 ? new Response('{"error":"Down"}', { status: 502 }) : say("I do not know"))) as typeof fetch);
  expect(outcomes).toHaveLength(SAMPLES.length);
  expect(outcomes.filter((o) => o.unanswered)).toEqual([expect.objectContaining({ about: SAMPLES[2].about, problem: "Down" })]);
});

it("sends the real day for the usage, and the day of the sample for the questions", async () => {
  const sent: { today: string; sentOn: string }[] = [];
  await testModel({ providerId: "p", model: "m", baseUrl: "http://x" }, new AbortController().signal, () => {}, (async (_, init) => { sent.push(JSON.parse(String(init!.body))); return say("I do not know"); }) as typeof fetch, SAMPLES.slice(3, 4));
  expect(sent[0]).toMatchObject({ today: "2026-06-15", sentOn: localToday() });
});

it("ends when the provider fails three times in a row, and can ask only some of the questions", async () => {
  const some: string[] = [];
  await testModel({ providerId: "p", model: "m", baseUrl: "http://x" }, new AbortController().signal, (o) => some.push(o.about), (async () => say("I do not know")) as typeof fetch, SAMPLES.slice(3, 5));
  expect(some).toEqual([SAMPLES[3].about, SAMPLES[4].about]);
  await expect(testModel({ providerId: "p", model: "m", baseUrl: "http://x" }, new AbortController().signal, () => {}, (async () => new Response('{"error":"No credit"}', { status: 402 })) as typeof fetch)).rejects.toThrow("No credit");
});

it("draws each result once and the two totals once, and suggests what was not asked", async () => {
  const part = async (id: string, name: string, input: object) => { const r = await runAiTool(sampleSource(), name, input); return { type: `tool-${name}`, toolCallId: id, state: "output-available", input, output: r.ok ? r.result : undefined }; };
  const parts = [await part("a", "get_spending", { period: "2026-05" }), await part("b", "get_spending", { period: "2026-05" }), await part("c", "get_spending", { period: "2026-05", group_by: "group", show: "table" })];
  const answer = { id: "2", role: "assistant", parts } as unknown as AssistantMessage;
  const visuals = visualsOf(answer);
  expect(visuals.map((v) => [v.id, v.withTotals])).toEqual([["b", true], ["c", false]]);
  // What two accounts kept is told for each, though neither has a money out.
  const account = (id: string, kept: string) => ({ type: "tool-get_income_and_spending", toolCallId: id, state: "output-available", input: {}, output: { title: id, display: "table", totals: { received: "9.00", spent: "1.00", kept }, columns: ["month"], rows: [["2026-05"]] } });
  expect(visualsOf({ id: "k", role: "assistant", parts: [account("x", "8.00"), account("y", "7.00"), account("z", "7.00")] } as unknown as AssistantMessage).map((v) => v.withKept)).toEqual([true, true, false]);
  // The same money out does not hide what was kept, also where only figures are shown.
  const same = { spent: "1.00", loan_principal: "1.00", money_out: "2.00" }, given = (id: string, display: string, totals: object) => ({ type: "tool-get_spending", toolCallId: id, state: "output-available", input: {}, output: { title: id, display, totals: { ...same, ...totals }, columns: ["month"], rows: [["2026-05"]] } });
  expect(visualsOf({ id: "s", role: "assistant", parts: [given("x", "chart", {}), given("y", "figures", { received: "9.00", kept: "8.00" }), given("z", "figures", {})] } as unknown as AssistantMessage).map((v) => v.id)).toEqual(["x", "y"]);
  expect(visualText(visuals[0])).toMatch(/Spent .* \+ Loan principal 387\.65 = Money out/);
  const next = followUps([{ id: "1", role: "user", parts: [{ type: "text", text: "Which payees did I spend the most on in May 2026?" }] }, answer]);
  expect(next[0]).toBe("What changed in my spending in May 2026 against the period before?");
  expect(next).not.toContain("Which payees did I spend the most on in May 2026?");
  // A question names what it is about, so it can be answered on its own.
  const cards = { id: "3", role: "assistant", parts: [await part("d", "get_spending", { account: "credit cards", period: "2026-01 to 2026-05", group_by: "category" })] } as unknown as AssistantMessage;
  expect(followUps([cards])).toEqual(["What did I spend from my Credit Card accounts by month, this year?", "List the largest purchases from my Credit Card accounts from Jan 2026 to May 2026", "Which payees did I spend the most on from my Credit Card accounts from Jan 2026 to May 2026?"]);
});

it("asks on about several names in words", () => {
  const next = (input: object) => followUps([{ id: "n", role: "assistant", parts: [{ type: "tool-get_spending", toolCallId: "n", state: "output-available", input, output: { title: "T" } }] } as unknown as AssistantMessage])[0];
  // A semicolon can be part of a name, and a category can be called as its group is, so neither is written away.
  expect(next({ category: ["Groceries", "Living > all"] })).toContain("on Groceries and the Living group by month"); expect(next({ category: "Groceries; Living > all" })).toContain("on Groceries; Living > all by month");
  expect(next({ payee: "Fuel; Oil Shop" })).toContain("at Fuel; Oil Shop by month");
  expect(next({ group: "Living" })).toContain("on the Living group by month"); expect(next({ payee: ["Shop", "Cafe"] })).toContain("at Shop and Cafe by month");
});

it("asks on about the same days, not about their whole month", () => {
  const next = (period: object) => followUps([{ id: "w", role: "assistant", parts: [{ type: "tool-get_income_and_spending", toolCallId: "w", state: "output-available", input: {}, output: { title: "T", period } }] } as unknown as AssistantMessage])[0];
  expect(next({ from: "2026-06-08", to: "2026-06-14" })).toBe("What did I spend the most on from 08 Jun 2026 to 14 Jun 2026?");
  expect(next({ from: "2026-06-01", to: "2026-06-15", partial: true })).toBe("What did I spend the most on in Jun 2026?");
});

it("leaves out rows the model copied from the table under its answer, and nothing else", () => {
  const visuals = [{ result: { title: "Purchases", display: "table", columns: ["date", "payee", "amount"], rows: [["2026-05-02", "Shop", "-1,250.00"], ["2026-05-04", "Rent", "-900.00"]] } as ToolResult }];
  const header = "Date | Payee | Amount", first = "02 May 2026 | Shop | -1,250.00", second = "04 May 2026 | Rent | -900.00";
  expect(withoutDrawnRows(`The largest:\n${header}\n${first}\n${second}\nDone.`, visuals)).toBe("The largest:\nDone.");
  expect(withoutDrawnRows(`So:\n| Date | Payee | Amount |\n|---|---|---|\n| 02 May 2026 | Shop | -1,250.00 |`, visuals)).toBe("So:");
  const other = `${header}\n${first}\n05 May 2026 | Else | -3.00`;
  expect(withoutDrawnRows(other, visuals)).toBe(other);
  expect(withoutDrawnRows(`${header}\n${first}\n04 Ma`, visuals, true)).toBe("04 Ma");
  expect(withoutDrawnRows(`${header}\n${first}\n04 May 2026 | Re`, visuals, true)).toBe("");
});

const provider = (id: string, over: Partial<AiProvider> = {}): AiProvider => ({ id, kind: "custom", label: id.toUpperCase(), baseUrl: "http://x", model: `${id}-main`, favourites: [], privacy: "any", isDefault: false, enabled: true, hasKey: true, createdAt: "", updatedAt: "", ...over });

it("never puts another provider in the place of one that is switched off", () => {
  const a = provider("a", { isDefault: true }), b = provider("b");
  expect(choiceOf([a, b], "", "")).toEqual({ provider: a, model: "a-main" });
  expect(choiceOf([a, b], "b", "x")).toEqual({ provider: b, model: "x" });
  expect(choiceOf([a, { ...b, enabled: false }], "b", "x")).toEqual({ provider: undefined, model: "" });
  expect(choiceOf([{ ...a, enabled: false }, b], "", "")).toEqual({ provider: undefined, model: "" });
});

it("lists favourites first, each model once, and the one in use even without a list", () => {
  const options = modelOptions([provider("a", { favourites: ["m2"] }), provider("b")], [[{ id: "m1", name: "One", contextLength: null }, { id: "m2", name: "Two", contextLength: null }], undefined], "b typed:7b");
  expect(options.map((o) => [o.id, o.name])).toEqual([["favourites", "Favourites"], ["a m2", "Two"], ["provider a", "A"], ["a a-main", "a-main"], ["a m1", "One"], ["provider b", "B"], ["b b-main", "b-main"], ["b typed:7b", "typed:7b"]]);
  expect(readModelKey("b typed:7b")).toEqual({ providerId: "b", model: "typed:7b" });
});
