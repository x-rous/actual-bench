import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseArgs } from "node:util";

/**
 * Asks ordinary questions about an invented budget and says which were answered rightly. Run by hand; it is in no test run.
 *
 *   node scripts/questions/ask.mjs                      without a model: do the lookups lead to the right figures? Costs nothing.
 *   node scripts/questions/ask.mjs --model NAME         a model, connected through /mcp as an app is
 *     --through assistant     through the AI Assistant instead
 *     --tools everyday        with the shorter list of tools (/mcp only)
 *     --only TEXT             only questions that hold this
 *     --times 3               each question so often
 *     --own FILE              your own questions instead, one on each line; the answers are written down, not judged
 *     --kind KIND             openrouter (the default), anthropic, openai, ollama, lmstudio or custom
 *
 * A model needs QUESTIONS_KEY, the provider's key, unless it runs on this computer; QUESTIONS_URL for an address of your own. A run
 * with a paid model costs money. No real budget is opened: nothing but the invented one is read or sent.
 */

const { values: options } = parseArgs({ options: { model: { type: "string" }, through: { type: "string", default: "mcp" }, tools: { type: "string" }, only: { type: "string" }, own: { type: "string" }, kind: { type: "string", default: "openrouter" }, times: { type: "string", default: "1" } } });
if (!["mcp", "assistant"].includes(options.through)) throw new Error("--through is mcp or assistant");

const work = fs.mkdtempSync(path.join(os.tmpdir(), "bench-questions-"));
process.on("exit", () => fs.rmSync(work, { recursive: true, force: true }));
Object.assign(process.env, { TZ: "UTC", ACTUAL_BENCH_DB_PATH: path.join(work, "bench.sqlite"), ACTUAL_BENCH_VAULT_KEY: Buffer.alloc(32, 7).toString("base64url") });

// The invented budget has a day of its own, for Bench and for Actual alike.
const { TODAY, ACCOUNTS, buildBudget } = await import("./budget.mjs");
const RealDate = Date, shift = RealDate.parse(`${TODAY}T12:00:00Z`) - RealDate.now();
globalThis.Date = class extends RealDate { constructor(...args) { if (args.length) super(...args); else super(RealDate.now() + shift); } static now() { return RealDate.now() + shift; } };

const { ROOT, load } = await import("./loader.mjs");
const say = console.log.bind(console);
for (const method of ["log", "info", "warn", "error"]) console[method] = () => undefined;

const BUDGET = "invented", FINGERPRINT = "invented";
const { runtime, accounts, payees } = await buildBudget(path.join(work, "actual"), ROOT);
const { openRuntime, nodeHost } = await import("./offlineHost.mjs");
openRuntime(runtime);
const [{ getAppDb }, { upsertSyncCredential }, { createMcpClient }, { applyAccountClassChanges }, { setThreadHost }, { installLocalApi }] = await Promise.all(["lib/app-db/connection.ts", "lib/credentials/unattendedCredentials.ts", "lib/app-db/mcpClientRepository.ts", "lib/app-db/accountClassRepository.ts", "lib/actual/runtime/threadHost.ts", "lib/mcp/localApi.ts"].map(load));
setThreadHost(nodeHost); installLocalApi();
upsertSyncCredential(getAppDb(), { connectionFingerprint: FINGERPRINT, mode: "browser-api", baseUrl: "https://actual.invalid", budgetSyncId: BUDGET, secret: { serverPassword: "none" } });
applyAccountClassChanges(getAppDb(), { budgetSyncId: BUDGET, changes: ACCOUNTS.map((a) => ({ scope: "account", id: accounts[a.name], accountClass: a.type })) });

const { QUESTIONS } = await import("./questions.mjs");
const own = options.own ? fs.readFileSync(options.own, "utf8").split("\n").map((line) => line.trim()).filter(Boolean).map((ask) => ({ ask, own: true, needs: [] })) : null;
const questions = (own ?? QUESTIONS).filter((q) => !options.only || q.ask.toLowerCase().includes(options.only.toLowerCase()));

/** Bench's /mcp as an app sees it. */
const { POST } = await load("app/mcp/route.ts");
const { token } = createMcpClient(getAppDb(), { label: "Questions", connectionFingerprint: FINGERPRINT, access: "read", timeZone: "UTC" });
async function mcp(method, params = {}) {
  const response = await POST(new Request(`http://bench.invalid/mcp${options.tools ? `?tools=${options.tools}` : ""}`, { method: "POST", body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }), headers: { "content-type": "application/json", accept: "application/json, text/event-stream", "mcp-protocol-version": "2025-06-18", authorization: `Bearer ${token}` } }));
  const text = await response.text(), answer = JSON.parse(/^data: (.*)$/m.exec(text)?.[1] ?? text);
  if (answer.error) throw new Error(answer.error.message);
  return answer.result;
}
async function lookUp(name, input) {
  const result = await mcp("tools/call", { name, arguments: input });
  return { call: `${name} ${JSON.stringify(input)}`, text: result.content.map((c) => c.text).join("\n"), failed: !!result.isError };
}

const amount = (cents) => (cents / 100).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
/** 1,234.50 as it is written in a text, also as 1234.5 and, when it is round, as 1,234. Spending is written with or without a minus; `signed` is for a balance, where it matters. */
function holds(text, cents, signed = false) {
  const whole = String(Math.floor(Math.abs(cents) / 100)), rest = String(Math.abs(cents) % 100).padStart(2, "0"), ends = rest === "00" ? "(?:\\.00?)?" : rest.endsWith("0") ? `\\.${rest[0]}0?` : `\\.${rest}`;
  const before = !signed ? "" : cents < 0 ? "(?<=[-\u2212][$\u20ac\u00a3]?)" : "(?<![-\u2212][$\u20ac\u00a3]?)";
  return new RegExp(`(?<![\\d.])${before}${whole}${ends}(?![\\d]|\\.\\d)`).test(text.replace(/(\d)[,\u00a0\u202f ](?=\d{3}(?!\d))/g, "$1"));
}
const WORDS = ["no", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve"];
/** A count by itself: not a part of an amount or a date. */
const counted = (text, n) => new RegExp(`(?<![\\d.,-])${n}(?![.,]?\\d|-\\d|%| (?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec))${WORDS[n] ? `|\\b${WORDS[n]}\\b` : ""}`, "i").test(text);
/** Null when the text holds everything the answer needs; a figure given as a list is right with any of them, and a list inside it with all of it. */
function lacks(question, text) {
  const { needs = [], balance = [], counts = [] } = question, all = (one) => [one].flat();
  const figures = [
    ...needs.filter((need) => !all(need).some((one) => all(one).every((cents) => holds(text, cents)))).map((need) => (Array.isArray(need) ? need : [need]).map((one) => all(one).map(amount).join(" with ")).join(" or ")),
    ...balance.filter((cents) => !holds(text, cents, true)).map((cents) => `a balance of ${amount(cents)}`), ...counts.filter((n) => !counted(text, n)).map((n) => `the count ${n}`),
  ];
  const words = question.says && !question.says.test(text) ? [String(question.says)] : [], id = question.id && !text.includes(payees[question.id]) ? ["the id"] : [];
  const missing = [...figures, ...words, ...id];
  return missing.length ? missing.join(", ") : null;
}
const CANNOT = /\b(?:can(?:no|['’])t|cannot|could(?: not|n['’]t)|unable|not (?:able|possible|available)|no (?:lookup|way))\b/i;
const MARKS = { right: "right ", wrong: "WRONG ", missed: "missed", own: "answer", none: "none  " };

/** A model that does not say it cannot tell, and gives figures without the right one, is wrong. That is worse than no answer. */
const verdict = (question, text) => (question.own ? "own" : !lacks(question, text) ? "right" : CANNOT.test(text) || !/\d/.test(text) ? "missed" : "wrong");

/** Without a model: whether the lookups lead to the figures. */
async function checkLookups() {
  let size = 0, hints = 0, structured = 0, calls = 0;
  const [{ runAiTool }, { createBudgetSource }, { resolveServerConnection }, { QueryClient }] = await Promise.all([load("lib/ai/tools/run.ts"), load("features/ai-assistant/lib/budgetSource.ts"), load("lib/actual/serverTransport.ts"), import("@tanstack/react-query")]);
  const source = createBudgetSource(resolveServerConnection(getAppDb(), FINGERPRINT), TODAY, new QueryClient());
  const outcomes = [];
  for (const question of questions) {
    const found = [];
    for (const [name, input] of question.steps ?? []) {
      // Only what was looked up may be worked with: small whole numbers are counts.
      const loose = name === "calculate" ? input.expression.match(/\d+(?:\.\d+)?/g).filter((n) => !(Number.isInteger(+n) && +n < 100) && !found.some((f) => holds(f.text, Math.round(+n * 100)))) : [];
      if (loose.length) found.push({ call: `calculate ${input.expression}`, text: `${loose.join(", ")} is in no lookup before it`, failed: true });
      const one = await lookUp(name, input), { result } = await runAiTool(source, name, input, { place: "app" });
      found.push(one); calls += 1; size += one.text.length;
      if (result) { const { hints: said = [], ...rest } = result; hints += said.join("\n").length; structured += JSON.stringify(rest).length; }
    }
    // What a lookup writes back of the question itself proves nothing.
    const lacking = question.steps ? lacks(question, found.map((f) => f.text).join("\n")) : "no lookup is known for it", failed = found.filter((f) => f.failed);
    outcomes.push(!lacking && !failed.length);
    say(`${lacking || failed.length ? "NO " : "yes"} ${question.kept ? "kept " : "     "}${question.ask}${lacking ? `\n      not found: ${lacking}` : ""}${failed.map((f) => `\n      ${f.call}\n      ${f.text.slice(0, 300)}`).join("")}`);
  }
  say(`\n${outcomes.filter(Boolean).length} of ${outcomes.length} can be answered with the lookups tried.`);
  const listed = (await mcp("tools/list")).tools;
  say(`Characters: ${JSON.stringify(listed).length} for ${listed.length} tools; ${size} for ${calls} results as text, of which ${hints} are hints; ${structured} more if each came in a structured form as well.`);
  process.exitCode = outcomes.every(Boolean) ? 0 : 1;
}

const KEY = process.env.QUESTIONS_KEY ?? "";
const { AI_PROVIDER_PRESETS } = await load("lib/ai/providers.ts");
const MAX_CALLS = 12, address = () => process.env.QUESTIONS_URL || AI_PROVIDER_PRESETS[options.kind]?.baseUrl;

/** A model that is connected through /mcp, with the instructions and tools an app gets. */
async function askThroughMcp(ask) {
  const { instructions } = await mcp("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "questions", version: "1" } });
  const tools = (await mcp("tools/list")).tools.map((t) => ({ type: "function", function: { name: t.name, description: t.description, parameters: t.inputSchema } }));
  const messages = [{ role: "system", content: `${instructions}\n\nToday is ${TODAY}.` }, { role: "user", content: ask }], calls = [];
  let tokens = 0, cost = null;
  for (let step = 0; step <= MAX_CALLS; step += 1) {
    const response = await fetch(`${address()}/chat/completions`, { method: "POST", headers: { "content-type": "application/json", ...(KEY ? { authorization: `Bearer ${KEY}` } : {}) }, body: JSON.stringify({ model: options.model, messages, tools, ...(step === MAX_CALLS ? { tool_choice: "none" } : {}) }) });
    if (!response.ok) throw new Error(`The provider answered ${response.status}: ${(await response.text()).slice(0, 300)}`);
    const { choices, usage } = await response.json(), message = choices[0].message;
    tokens += usage?.total_tokens ?? 0;
    if (typeof usage?.cost === "number") cost = (cost ?? 0) + usage.cost;
    messages.push(message);
    if (!message.tool_calls?.length) return { text: message.content ?? "", calls, tokens, cost };
    for (const { id, function: { name, arguments: given } } of message.tool_calls) {
      let one;
      try { one = await lookUp(name, JSON.parse(given || "{}")); } catch (error) { one = { call: `${name} ${given}`, text: error.message, failed: true }; }
      calls.push(one);
      messages.push({ role: "tool", tool_call_id: id, content: one.text });
    }
  }
  return { text: "", calls, tokens, cost };
}

/** The same through the AI Assistant: its instructions, its lookups and its check of the figures. */
async function assistant() {
  const [{ createAiProvider }, { POST: chat }, { createSession, lookupName, lookupsOf, textOf }, { createBudgetSource }, { resolveServerConnection }, { QueryClient }] = await Promise.all([load("lib/app-db/aiProviderRepository.ts"), load("app/api/ai/chat/route.ts"), load("features/ai-assistant/lib/session.ts"), load("features/ai-assistant/lib/budgetSource.ts"), load("lib/actual/serverTransport.ts"), import("@tanstack/react-query")]);
  const provider = createAiProvider(getAppDb(), { kind: options.kind, label: "Questions", model: options.model, privacy: "any", ...(process.env.QUESTIONS_URL ? { baseUrl: process.env.QUESTIONS_URL } : {}), ...(KEY ? { apiKey: KEY } : {}) });
  const connection = resolveServerConnection(getAppDb(), FINGERPRINT);
  return (ask) => new Promise((resolve, reject) => {
    const session = createSession({
      id: "questions", today: () => TODAY, source: (today) => createBudgetSource(connection, today, new QueryClient()), settings: () => ({ providerId: provider.id, model: options.model, baseUrl: provider.baseUrl, budgetName: "Invented", hasUnsavedChanges: false, changes: false }),
      fetch: (url, init) => chat(new Request(new URL(url, "http://bench.invalid"), init)),
      onSettled: (messages) => {
        if (session.chat.error) return reject(session.chat.error);
        const last = messages.at(-1), usage = last.metadata ?? {};
        resolve({ text: textOf(last), calls: lookupsOf(last).map((p) => ({ call: `${lookupName(p)} ${JSON.stringify(p.input ?? {})}`, text: p.errorText ?? "", failed: p.state === "output-error" })), tokens: (usage.inputTokens ?? 0) + (usage.outputTokens ?? 0), cost: usage.cost ?? null });
      },
    });
    void session.ask(ask);
  });
}

async function askModel() {
  if (options.through === "assistant" && options.tools) throw new Error("--tools is for /mcp only");
  const ask = options.through === "assistant" ? await assistant() : askThroughMcp, all = [];
  const report = path.join(ROOT, "agents/tmp", `questions-${new RealDate().toISOString().slice(0, 19).replaceAll(":", "")}-${options.through}.md`);
  fs.mkdirSync(path.dirname(report), { recursive: true });
  fs.writeFileSync(report, `# ${options.model}, through ${options.through}\n`);
  let failedInARow = 0;
  asking: for (const question of questions) for (let time = 0; time < Number(options.times); time += 1) {
    const start = RealDate.now();
    let answer;
    try { answer = await ask(question.ask); failedInARow = 0; } catch (error) {
      say(`no answer  ${question.ask}\n      ${error.message}`);
      all.push({ question, verdict: "none", calls: [], tokens: 0, cost: null });
      fs.appendFileSync(report, `\n## no answer: ${question.ask}\n\n${error.message}\n`);
      if ((failedInARow += 1) === 3) { say("Three in a row got no answer, so it ends here."); process.exitCode = 1; break asking; }
      continue;
    }
    const outcome = { ...answer, question, verdict: verdict(question, answer.text), seconds: Math.round((RealDate.now() - start) / 1000) };
    all.push(outcome);
    const failed = answer.calls.filter((c) => c.failed).length, right = outcome.verdict === "right" || question.own ? "" : `\n      lacks ${lacks(question, answer.text)}`;
    say(`${MARKS[outcome.verdict]} ${question.kept ? "kept " : "     "}${question.ask}  [${answer.calls.length} lookups${failed ? `, ${failed} failed` : ""}, ${answer.tokens} tokens, ${outcome.seconds} s]${right}`);
    fs.appendFileSync(report, `\n## ${MARKS[outcome.verdict].trim()}: ${question.ask}\n${right.trim() ? `\n${right.trim()}\n` : ""}\n${answer.text}\n\n${answer.calls.map((c) => `- ${c.call}${c.failed ? ` FAILED: ${c.text.slice(0, 300)}` : ""}`).join("\n")}\n`);
  }
  const line = (name, some) => { const n = (v) => some.filter((o) => o.verdict === v).length; return `${name}: ${n("right")} of ${some.length} right, ${n("wrong")} wrong, ${n("missed")} missed${n("none") ? `, ${n("none")} without an answer` : ""}`; };
  const cost = all.some((o) => o.cost !== null) ? `, $${all.reduce((n, o) => n + (o.cost ?? 0), 0).toFixed(4)}` : "", calls = all.flatMap((o) => o.calls);
  const summary = [...(own ? [] : [line("Questions used for tuning", all.filter((o) => !o.question.kept)), line("Questions kept back", all.filter((o) => o.question.kept))]), `${calls.length} lookups, ${calls.filter((c) => c.failed).length} failed; ${all.reduce((n, o) => n + o.tokens, 0).toLocaleString("en-US")} tokens${cost}`].join("\n");
  say(`\n${summary}\nEvery answer: ${report}`);
  fs.appendFileSync(report, `\n## Summary\n\n${summary}\n`);
}

try { await (options.model ? askModel() : checkLookups()); } catch (error) { say(error.stack ?? String(error)); process.exitCode = 1; }
await runtime.shutdown().catch(() => undefined);
process.exit();
