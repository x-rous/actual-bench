import { createInterface } from "node:readline";
import { removeThreadWorkspaces } from "@/lib/actual/runtime/workspace";
import { redactSecrets } from "@/lib/automation/runLogger";
import { logger } from "@/lib/logger";
import { generateId } from "@/lib/uuid";
import { workerToParentMessage } from "./protocol";
import { spawnBenchWorker } from "./spawnBenchWorker";
import type { SupervisedWorker } from "./supervisor";

/**
 * Worker threads that stay for a while (lifetime policy `kept`). An AI app asks several things in a row about one budget, and a
 * Direct budget takes seconds to open, so its thread waits a few minutes for the next question instead of ending after each.
 *
 * One thread per key, one task at a time in it. These threads have a limit of their own: an app that is in use must not keep a
 * scheduled backup from starting, nor the other way round.
 */

const MAX_KEPT = 2;
const IDLE_MS = 5 * 60_000;
/** Opening a large Direct budget for the first time can take minutes; anything beyond this is stuck. */
const TASK_LIMIT_MS = 10 * 60_000;
const CLOSE_LIMIT_MS = 60_000;
/** For the thread itself to come up, before it opens anything. */
const START_LIMIT_MS = 2 * 60_000;

export type KeptOutcome = { status: "done"; output: unknown } | { status: "failed"; message: string } | { status: "busy" };

type Waiting = { resolve: (outcome: KeptOutcome) => void; timer: ReturnType<typeof setTimeout> };
type Kept = { key: string; worker: SupervisedWorker; threadId: number | undefined; ready: Promise<boolean>; tasks: Map<string, Waiting>; queue: Promise<unknown>; working: number; /** A task has ended in it, so its budget is open. */ used: boolean; lastUsed: number; idle: ReturnType<typeof setTimeout> | null; ended: boolean; gone: Promise<void>; left: () => void };
type State = { kept: Map<string, Kept>; /** Closing, and still using memory. */ leaving: Set<Kept>; heapMb: number; idleMs: number; startMs: number; spawn?: (options: { heapMb: number }) => SupervisedWorker };

const STATE_KEY = Symbol.for("actual-bench.keptWorkers");

function state(): State {
  const holder = globalThis as { [STATE_KEY]?: State };
  const heap = Number.parseInt(process.env.ACTUAL_BENCH_WORKER_HEAP_MB ?? "", 10);
  holder[STATE_KEY] ??= { kept: new Map(), leaving: new Set(), heapMb: heap > 0 ? heap : 512, idleMs: IDLE_MS, startMs: START_LIMIT_MS };
  return holder[STATE_KEY];
}

function end(key: string, one: Kept, message: string): void {
  if (one.ended) return;
  one.ended = true;
  const { kept, leaving } = state();
  if (kept.get(key) === one) kept.delete(key);
  leaving.add(one);
  if (one.idle) clearTimeout(one.idle);
  for (const { resolve, timer } of one.tasks.values()) { clearTimeout(timer); resolve({ status: "failed", message }); }
  one.tasks.clear();
  void one.worker.terminate().catch(() => undefined).finally(() => {
    try { if (one.threadId !== undefined) removeThreadWorkspaces(one.threadId); } catch (error) { logger.warn(`[workers] could not remove a kept worker's budget copies: ${error instanceof Error ? error.message : String(error)}`); }
    leaving.delete(one);
    one.left();
  });
}

function start(key: string): Kept {
  const { kept, heapMb, startMs, spawn } = state();
  const worker = (spawn ?? spawnBenchWorker)({ heapMb });
  let up: (ready: boolean) => void = () => {}, left = () => {};
  const gone = new Promise<void>((resolve) => { left = resolve; });
  const one: Kept = { key, worker, threadId: worker.threadId, ready: new Promise((resolve) => { up = resolve; }), tasks: new Map(), queue: Promise.resolve(), working: 0, used: false, lastUsed: Date.now(), idle: null, ended: false, gone, left };
  const late = setTimeout(() => { up(false); end(key, one, "The budget's worker could not start."); }, startMs);
  late.unref?.();
  const announce = (ready: boolean) => { clearTimeout(late); up(ready); };
  for (const [stream, level] of [[worker.stdout, "info"], [worker.stderr, "warn"]] as const) {
    if (stream) createInterface({ input: stream, crlfDelay: Infinity }).on("line", (line) => { if (line.trim()) logger[level](`[worker] ${redactSecrets(line)}`); });
  }
  worker.on("message", (raw) => {
    const parsed = workerToParentMessage.safeParse(raw);
    if (!parsed.success) return;
    const message = parsed.data;
    if (message.type === "ready") { announce(true); return; }
    if (message.type === "phase") return;
    const waiting = one.tasks.get(message.taskId);
    if (!waiting) return;
    one.tasks.delete(message.taskId);
    clearTimeout(waiting.timer);
    waiting.resolve(message.type === "result" ? { status: "done", output: message.output } : { status: "failed", message: message.message });
  });
  worker.on("error", (error) => { announce(false); end(key, one, error.code === "ERR_WORKER_OUT_OF_MEMORY" ? "This budget needs more memory than Bench may use for it. Raise ACTUAL_BENCH_WORKER_HEAP_MB." : "The budget's worker stopped unexpectedly."); });
  worker.on("exit", () => { announce(false); end(key, one, "The budget's worker stopped unexpectedly."); });
  kept.set(key, one);
  return one;
}

function send(key: string, one: Kept, kind: string, input: unknown, limitMs: number): Promise<KeptOutcome> {
  return new Promise((resolve) => {
    if (one.ended) { resolve({ status: "failed", message: "The budget's worker stopped." }); return; }
    const taskId = generateId();
    const timer = setTimeout(() => end(key, one, "This took too long and was stopped."), limitMs);
    timer.unref?.();
    one.tasks.set(taskId, { resolve, timer });
    one.worker.postMessage({ type: "task", taskId, kind, input });
  });
}

/** Closes the budget in it properly, then ends the thread. */
async function retire(key: string, one: Kept): Promise<void> {
  const { kept, leaving } = state();
  if (kept.get(key) === one) kept.delete(key);
  if (!one.ended) leaving.add(one);
  if (one.idle) clearTimeout(one.idle);
  // What it is working on is finished first; each task has a limit of its own.
  await one.queue;
  if (await one.ready) await send(key, one, "mcp.close", null, CLOSE_LIMIT_MS);
  end(key, one, "Closed.");
}

/** Runs one task in the thread kept for `key`, starting one when there is none. Tasks for the same key run one after another. */
export async function runKeptTask(key: string, kind: string, input: unknown): Promise<KeptOutcome> {
  const { kept, leaving, idleMs } = state();
  // A thread that is closing may still be finishing a change and still uses its memory, so a new one waits: always for the
  // one that had the same budget, and for any other when there is no room.
  while (!kept.has(key)) {
    const before = [...leaving].find((k) => k.key === key);
    if (before) { await before.gone; continue; }
    if (kept.size + leaving.size < MAX_KEPT) break;
    if (!leaving.size) {
      const spare = [...kept].filter(([, k]) => k.working === 0).sort((a, b) => a[1].lastUsed - b[1].lastUsed)[0];
      if (!spare) return { status: "busy" };
      void retire(...spare);
    }
    await Promise.race([...leaving].map((k) => k.gone));
  }
  let one = kept.get(key);
  if (!one) {
    try { one = start(key); } catch (error) { return { status: "failed", message: `A worker could not be started: ${redactSecrets(error instanceof Error ? error.message : String(error))}` }; }
  }
  const mine = one;
  mine.working += 1;
  if (mine.idle) { clearTimeout(mine.idle); mine.idle = null; }
  const run = mine.queue.then(async (): Promise<KeptOutcome> => ((await mine.ready) ? send(key, mine, kind, input, TASK_LIMIT_MS) : { status: "failed", message: "The budget's worker could not start." }));
  mine.queue = run;
  const outcome = await run;
  mine.working -= 1;
  if (outcome.status === "done") mine.used = true;
  mine.lastUsed = Date.now();
  if (mine.working === 0 && !mine.ended) { mine.idle = setTimeout(() => void retire(key, mine), idleMs); mine.idle.unref?.(); }
  return outcome;
}

/** Whether the thread kept for `key` has done something already. Until then a wait is for the budget to open. */
export const keptWorkerInUse = (key: string): boolean => state().kept.get(key)?.used ?? false;

/** Ends the thread kept for a budget that apps may no longer use. */
export async function retireKeptWorker(key: string): Promise<void> {
  const one = state().kept.get(key);
  if (one) await retire(key, one);
}

/** Test-only: a fake thread, and no waiting. */
export function __configureKeptWorkersForTests(overrides: Partial<Pick<State, "spawn" | "idleMs" | "startMs">>): void {
  (globalThis as { [STATE_KEY]?: State })[STATE_KEY] = { kept: new Map(), leaving: new Set(), heapMb: 512, idleMs: IDLE_MS, startMs: START_LIMIT_MS, ...overrides };
}
