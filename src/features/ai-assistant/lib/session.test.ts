import type { ToolSource } from "@/lib/ai/tools/source";
import { checkFigures, claimsDone, createSession, skillOf, textOf, toSave, type AssistantMessage } from "./session";
import { conversationText, fileName, resultCsv } from "./exports";
import { blocksOf, spansOf } from "./answerBlocks";

const stream = (chunks: object[]) => new Response(chunks.map((c) => `data: ${JSON.stringify(c)}\n\n`).join("") + "data: [DONE]\n\n", { headers: { "content-type": "text/event-stream", "x-vercel-ai-ui-message-stream": "v1" } });
const step = (...chunks: object[]) => [{ type: "start" }, { type: "start-step" }, ...chunks, { type: "finish-step" }, { type: "finish" }];
const lookup = (id: string, expression: string) => ({ type: "tool-input-available", toolCallId: id, toolName: "calculate", input: { expression } });
const text = (value: string) => [{ type: "text-start", id: "t" }, { type: "text-delta", id: "t", delta: value }, { type: "text-end", id: "t" }];

function start(answers: (object[] | Response | (() => Promise<Response>))[], messages: AssistantMessage[] = [], reads = {} as ToolSource, prepare?: Parameters<typeof createSession>[0]["prepare"]) {
  const bodies: { messages: AssistantMessage[]; providerId: string; baseUrl: string }[] = [];
  const settled: AssistantMessage[][] = [], asked: string[][] = [];
  const using: { providerId: string; model: string; baseUrl: string; page?: string; record?: string } = { providerId: "p", model: "m", baseUrl: "http://one" };
  const session = createSession({
    id: "c", messages, today: () => "2026-06-15", source: () => reads, settings: () => ({ ...using, budgetName: "B", hasUnsavedChanges: false, ...(prepare ? { changes: true } : {}) }), ...(prepare ? { prepare } : {}), onSettled: (m) => settled.push(m), onAsked: (m) => asked.push(m.map((x) => x.role)),
    fetch: (async (_url: string, init: RequestInit) => {
      bodies.push(JSON.parse(init.body as string));
      const next = answers.shift();
      if (!next) throw new Error("asked too often");
      return typeof next === "function" ? next() : next instanceof Response ? next : stream(next);
    }) as typeof fetch,
  });
  return { session, bodies, settled, asked, using };
}
const until = async (done: () => boolean) => { for (let i = 0; i < 200 && !done(); i += 1) await new Promise((r) => setTimeout(r, 5)); expect(done()).toBe(true); };

it("runs the lookups, sends the results back and settles once, on the answer", async () => {
  const { session, bodies, settled, asked } = start([step(lookup("a", "1 + 1"), lookup("b", "1 / 0")), step(...text("It is 2.00"))]);
  void session.ask("What is it?");
  await until(() => settled.length === 1);
  expect(bodies).toHaveLength(2);
  const sent = bodies[1].messages[1].parts as { type: string; state?: string; output?: { totals: object }; errorText?: string }[];
  expect(sent.find((p) => p.state === "output-available")?.output?.totals).toEqual({ result: "2.00" });
  expect(sent.find((p) => p.state === "output-error")?.errorText).toBe("Division by zero");
  expect(textOf(settled[0][1])).toBe("It is 2.00");
  expect(settled[0]).toHaveLength(2);
  // The question alone was reported before anything was answered, and only once.
  expect(asked).toEqual([["user"]]);
});

it("keeps what was open when the question was asked for the whole answer", async () => {
  const { session, bodies, settled, using } = start([() => { using.record = "Card B"; return Promise.resolve(stream(step(lookup("a", "1 + 1")))); }, step(...text("It is 2.00")), step(...text("Yes"))]);
  Object.assign(using, { page: "Credit Cards", record: "Card A" });
  void session.ask("What do I owe on this?");
  await until(() => settled.length === 1);
  void session.ask("And this?");
  await until(() => settled.length === 2);
  expect(bodies.map((b) => (b as { record?: string }).record)).toEqual(["Card A", "Card A", "Card B"]);
});

it("sends an answer with a figure from nowhere back once, and shows only the new one", async () => {
  const again = [{ type: "start", messageMetadata: { rewritten: 2 } }, { type: "start-step" }, ...text("It is 2.00"), { type: "finish-step" }, { type: "finish" }];
  const { session, bodies, settled } = start([step(lookup("a", "1 + 1")), step(...text("It is 74,082.50")), again]);
  void session.ask("What is it?");
  await until(() => settled.length === 1);
  expect(bodies.map((b) => (b as { unfounded?: string[] }).unfounded)).toEqual([undefined, undefined, ["74,082.50"]]);
  expect(textOf(settled[0][1])).toBe("It is 2.00");
  // The old words went along to be corrected, and are neither kept nor sent on after that; the lookup is.
  expect(JSON.stringify(bodies[2].messages)).toContain("It is 74,082.50");
  expect(JSON.stringify(toSave(settled[0]))).not.toContain("74,082.50"); expect(JSON.stringify(toSave(settled[0]))).toContain("tool-calculate");
  // Wrong again: it is not asked a third time, and the page points the figure out.
  const second = start([step(lookup("a", "1 + 1")), step(...text("It is 74,082.50")), [{ type: "start", messageMetadata: { rewritten: 2 } }, { type: "start-step" }, ...text("It is 999.50"), { type: "finish-step" }, { type: "finish" }]]);
  void second.session.ask("What is it?");
  await until(() => second.settled.length === 1);
  expect(second.bodies).toHaveLength(3); expect([...checkFigures(second.settled[0]).values()]).toEqual([["999.50"]]);
});

it("prepares no change while a skill runs that only looks things up, and does again for the next question", async () => {
  const call = { type: "tool-input-available", toolCallId: "a", toolName: "change_budget", input: {} }, prepare = jest.fn(async () => ({ ok: true as const, result: { title: "Change", change: "x" } as never }));
  const { session, bodies, settled } = start([step(call), step(...text("Nothing to prepare, 50.00 was the target.")), step(...text("Yes."))], [], undefined, prepare);
  void session.ask("Check", null, { name: "check", title: "Check", request: "Look, with 50.00 as the target.", changes: false });
  await until(() => settled.length === 1);
  expect(prepare).not.toHaveBeenCalled(); expect(bodies.map((b) => (b as { changes?: boolean }).changes)).toEqual([false, false]);
  expect(JSON.stringify(bodies[0].messages)).toContain("with 50.00 as the target");
  // A figure of the skill is known, as one of a question is.
  expect(checkFigures(settled[0]).size).toBe(0);
  void session.ask("And now?");
  await until(() => settled.length === 2);
  expect((bodies[2] as { changes?: boolean }).changes).toBe(true);
});

it("sends an answer that names a tool back once, but not when the user named it", async () => {
  const { session, bodies, settled } = start([step(...text("I can use change_budget to fill it.")), [{ type: "start", messageMetadata: { rewritten: 1 } }, { type: "start-step" }, ...text("Here is a draft."), { type: "finish-step" }, { type: "finish" }]]);
  void session.ask("Draft next month's budget");
  await until(() => settled.length === 1);
  expect(bodies.map((b) => (b as { named?: string[] }).named)).toEqual([undefined, ["change_budget"]]);
  expect(textOf(settled[0][1])).toBe("Here is a draft.");
  const second = start([step(...text("get_budget reads the budget."))]);
  void second.session.ask("What does get_budget do?");
  await until(() => second.settled.length === 1);
  expect(second.bodies).toHaveLength(1);
});

it("sends an answer back that says a change is made which is only prepared", async () => {
  expect(["I've set the budget to 500.", "I have now updated it.", "The budget has been changed."].map(claimsDone)).toEqual([true, true, true]);
  expect(["I've prepared the change.", "You have set 500 before.", "It will be set when you apply it."].map(claimsDone)).toEqual([false, false, false]);
  const change = step({ type: "tool-input-available", toolCallId: "p", toolName: "change_budget", input: {} });
  const { session, bodies, settled } = start([change, step(...text("I've set the budget.")), step(...text("It is prepared. Apply it to make it so."))], [], {} as ToolSource, async () => ({ ok: true, result: { title: "Budget" } }));
  void session.ask("Set my budget");
  await until(() => settled.length === 1);
  expect(bodies.map((b) => (b as { claimed?: boolean }).claimed)).toEqual([undefined, undefined, true]);
});

it("sends an answer back that read how to prepare a change and prepared none", async () => {
  const read = step({ type: "tool-input-available", toolCallId: "p", toolName: "prepare_change", input: { subject: "budget" } });
  const { session, bodies, settled } = start([read, step(...text("Which amounts do you want?")), step(...text("It cannot be done."))]);
  void session.ask("Draft my budget");
  await until(() => settled.length === 1);
  expect(bodies.map((b) => (b as { unprepared?: boolean }).unprepared)).toEqual([undefined, undefined, true]);
});

it("finishes an answer whose step says something after its lookup, with the provider it was asked with", async () => {
  const { session, bodies, settled, using } = start([step(lookup("a", "1 + 1"), ...text("Let me see.")), step(...text("It is 2.00"))]);
  void session.ask("Q");
  using.providerId = "other"; using.baseUrl = "http://two";
  await until(() => settled.length === 1);
  expect(bodies.map((b) => b.providerId)).toEqual(["p", "p"]);
  expect(bodies.map((b) => b.baseUrl)).toEqual(["http://one", "http://one"]);
  expect(textOf(settled[0][1])).toContain("It is 2.00");
});

it("does not carry on after Stop, even when a lookup finishes later", async () => {
  let release = () => {};
  const { session, bodies, settled } = start([() => new Promise<Response>((resolve) => { release = () => resolve(stream(step(lookup("a", "1 + 1")))); })]);
  void session.ask("Q");
  await until(() => bodies.length === 1);
  release(); session.stop();
  await new Promise((r) => setTimeout(r, 60));
  expect(bodies).toHaveLength(1);
  expect(settled.length).toBeLessThanOrEqual(1);
});

it("does not make a question wait for a lookup of the one stopped before it", async () => {
  const never = { today: "2026-06-15", insights: () => new Promise(() => {}) } as unknown as ToolSource;
  const { session, settled } = start([step({ type: "tool-input-available", toolCallId: "x", toolName: "find", input: { text: "a", kind: "account" } }), step(lookup("a", "1 + 1")), step(...text("It is 2.00"))], [], never);
  void session.ask("One");
  await until(() => session.chat.status === "ready" && session.chat.messages.length === 2);
  session.stop();
  void session.ask("Two");
  await until(() => settled.length === 2);
  expect(textOf(settled[1].at(-1)!)).toBe("It is 2.00");
});

it("has nothing to stop or save before the first question", () => {
  const { session, settled } = start([]);
  session.stop();
  expect(settled).toHaveLength(0);
});

it("ends with an error when a step fails, and can be asked again", async () => {
  const { session, settled } = start([step({ type: "error", errorText: "No credit" }), step(...text("Fine now"))]);
  void session.ask("Q");
  await until(() => session.chat.status === "error");
  expect(session.chat.error?.message).toBe("No credit");
  void session.retry();
  await until(() => settled.length === 2);
  expect(textOf(settled[1][settled[1].length - 1])).toBe("Fine now");
});

it("saves without the model's reasoning, and checks each answer against lookups before it", () => {
  const messages = [
    { id: "1", role: "user", parts: [{ type: "text", text: "Q" }] },
    { id: "2", role: "assistant", parts: [{ type: "reasoning", text: "secret", providerMetadata: { x: { signature: "s" } } }, { type: "tool-get_spending", toolCallId: "a", state: "output-available", input: {}, output: { title: "S", totals: { total: "310.00" } }, callProviderMetadata: { y: {} } }, { type: "text", text: "310.00, not 999.00" }] },
  ] as unknown as AssistantMessage[];
  expect(JSON.stringify(toSave(messages))).not.toMatch(/secret|signature|roviderMetadata/);
  expect([...checkFigures(messages)]).toEqual([["2", ["999.00"]]]);
});

it("leaves out what a model says beside a lookup that failed, once it has answered", () => {
  const failed = [{ type: "step-start" }, { type: "text", text: "I have trouble with the date." }, { type: "tool-run_query", toolCallId: "a", state: "output-error", input: {}, errorText: "Bad date" }];
  const answer = (parts: object[]) => textOf({ id: "1", role: "assistant", parts } as unknown as AssistantMessage);
  expect(answer([...failed, { type: "step-start" }, { type: "text", text: "You have 5." }])).toBe("You have 5.");
  expect(answer(failed)).toBe("I have trouble with the date.");
});

it("turns links and images in an answer into plain text", () => {
  expect(spansOf("See [your bank](https://evil.example/?d=1) ![x](http://evil.example/a.png) <https://evil.example>").map((s) => s.text).join("")).toBe("See your bank x https://evil.example");
  expect(blocksOf("**Total** 5\n\n| Payee | Spent |\n|---|---:|\n| Shop | 1,200.00 |\n\n1. One\n2. Two")).toMatchObject([{ kind: "paragraph" }, { kind: "table", right: [false, true] }, { kind: "list", ordered: true, items: [{}, {}] }]);
  // Rows without the divider Markdown asks for are a table too; a sentence with one bar in it is not.
  expect(blocksOf("Here:\nDate | Payee | Amount\n02 May 2026 | Shop | -5.00\n03 May 2026 | - | -4.00")).toMatchObject([{ kind: "paragraph" }, { kind: "table", rows: [{}, {}], right: [false, false, true] }]);
  expect(blocksOf("This | that\nOne | two")).toMatchObject([{ kind: "paragraph" }]);
});

it("replaces a question and its answer when it is edited", async () => {
  const { session, bodies, settled } = start([step(...text("Old")), step(...text("New"))]);
  void session.ask("Frist");
  await until(() => settled.length === 1);
  expect(session.isWorking()).toBe(false);
  void session.edit(settled[0][0].id, "First");
  await until(() => settled.length === 2);
  expect(settled[1].map(textOf)).toEqual(["First", "New"]);
  expect(bodies[1].messages).toHaveLength(1);
});

it("runs a skill when a question is edited into one", async () => {
  const { session, bodies, settled } = start([step(...text("Old")), step(...text("New"))]), skill = { name: "debt-check", title: "Check my debts", request: "Look at my debts.", changes: false };
  void session.ask("Debts?");
  await until(() => settled.length === 1);
  void session.edit(settled[0][0].id, skill.title, skill);
  await until(() => settled.length === 2);
  expect(skillOf(settled[1][0])).toEqual(skill);
  expect(bodies[1]).toMatchObject({ runsSkill: true });
});

it("does not save a conversation that was deleted while it was being answered", async () => {
  let release = () => {};
  const { session, bodies, settled } = start([() => new Promise<Response>((resolve) => { release = () => resolve(stream(step(...text("Late")))); })]);
  void session.ask("Q");
  await until(() => bodies.length === 1);
  session.discard(); release();
  await new Promise((r) => setTimeout(r, 60));
  expect(settled).toHaveLength(0);
});

it("posts only what the model will read, and keeps the rest", async () => {
  const rows = Array.from({ length: 50 }, (_, i) => [`c${i}`, "1.00"]);
  const saved = Array.from({ length: 5 }, (_, i) => [
    { id: `q${i}`, role: "user", parts: [{ type: "text", text: `Q${i}` }] },
    { id: `a${i}`, role: "assistant", parts: [{ type: "tool-get_spending", toolCallId: `t${i}`, state: "output-available", input: {}, output: { title: "S", rows } }, { type: "text", text: "A" }] },
  ]).flat() as unknown as AssistantMessage[];
  const { session, bodies, settled } = start([step(...text("Fine"))], saved);
  void session.ask("Next");
  await until(() => settled.length === 1);
  const sent = bodies[0].messages.flatMap((m) => m.parts) as { output?: { rows: unknown[] } }[];
  expect(sent.flatMap((p) => (p.output ? [p.output.rows.length] : []))).toEqual([11, 11]);
  expect(settled[0]).toHaveLength(12);
  expect((settled[0][1].parts[0] as { output?: { rows: unknown[] } }).output?.rows).toHaveLength(50);
});

it("writes a conversation and a result to files", () => {
  const output = { title: "Spending by payee, 2026-05", columns: ["payee", "amount", "share"], rows: [["=Shop|1", "1,310.00", "97.0%"], ["Cafe", "-40.50", null]], display: "table" as const };
  const messages = [
    { id: "1", role: "user", parts: [{ type: "text", text: "Where did\nit go?" }] },
    { id: "2", role: "assistant", metadata: { model: "m/x" }, parts: [{ type: "tool-get_spending", toolCallId: "a", state: "output-available", input: {}, output }, { type: "text", text: "Mostly 1,310.00, not 999.00" }] },
  ] as unknown as AssistantMessage[];
  const text = conversationText("My title", "Home", "2026-06-15", messages);
  for (const part of ["# My title", "## Where did it go?", "| =Shop/1 | 1,310.00 | 97.0% |", "> Not found in the data that was looked up: 999.00", "Sources: Spending by payee, May 2026", "Model: m/x"]) expect(text).toContain(part);
  expect(resultCsv(output)).toEqual([["Payee", "Amount", "Share"], ["=Shop|1", "1310.00", "97.0%"], ["Cafe", "-40.50", null]]);
  expect(fileName("Größte: Käufe / 2026?", "2026-06-15", "csv")).toMatch(/^Gro.*ufe-2026-2026-06-15\.csv$/);
});
