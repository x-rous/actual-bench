/** @jest-environment node */
import { EventEmitter } from "node:events";
import { __configureKeptWorkersForTests, retireKeptWorker, runKeptTask } from "./keptWorkers";

/** A thread that answers each task with how many it has had. */
class Thread extends EventEmitter {
  static all: Thread[] = [];
  got: string[] = []; ended = false; silent = false;
  constructor() { super(); Thread.all.push(this); setImmediate(() => this.emit("message", { type: "ready", protocol: 1, nodeVersion: "v24", heapLimitMb: 1 })); }
  postMessage({ taskId, kind }: { taskId: string; kind: string }) { this.got.push(kind); if (!this.silent) setImmediate(() => this.emit("message", { type: "result", taskId, output: this.got.length })); }
  async terminate() { this.ended = true; return 0; }
}
beforeEach(() => { Thread.all = []; __configureKeptWorkersForTests({ spawn: () => new Thread() as never }); });

it("keeps one thread for a budget and runs its tasks one after another", async () => {
  expect(await Promise.all([runKeptTask("a", "t", 1), runKeptTask("a", "t", 2)])).toEqual([{ status: "done", output: 1 }, { status: "done", output: 2 }]);
  expect(Thread.all).toHaveLength(1);
  await retireKeptWorker("a");
  expect(Thread.all[0].got.at(-1)).toBe("mcp.close");
  expect(Thread.all[0].ended).toBe(true);
});

it("makes room for a third budget by closing the one used longest ago", async () => {
  for (const key of ["a", "b", "c"]) { await runKeptTask(key, "t", null); await new Promise((r) => setTimeout(r, 5)); }
  await new Promise((r) => setTimeout(r, 20));
  expect(Thread.all.map((t) => t.ended)).toEqual([true, false, false]);
});

it("never has more than two threads, also while one takes its time to close", async () => {
  for (const key of ["a", "b"]) await runKeptTask(key, "t", null);
  const slow = Thread.all.map((t) => { let done = () => {}; const end = t.terminate.bind(t); t.terminate = async () => { await new Promise<void>((r) => { done = r; }); return end(); }; return () => done(); });
  const later = [runKeptTask("c", "t", null), runKeptTask("d", "t", null)];
  await new Promise((r) => setTimeout(r, 20));
  expect(Thread.all).toHaveLength(2);
  slow[0](); expect(await later[0]).toMatchObject({ status: "done" });
  await new Promise((r) => setTimeout(r, 20));
  expect(Thread.all).toHaveLength(3); slow[1]();
  expect(await later[1]).toMatchObject({ status: "done" });
});

it("waits for the thread that had the same budget, so two never work on it at once", async () => {
  await runKeptTask("a", "t", null);
  Thread.all[0].silent = true;
  const change = runKeptTask("a", "change", null);
  await new Promise((r) => setTimeout(r, 5));
  const closed = retireKeptWorker("a"), next = runKeptTask("a", "t", null);
  await new Promise((r) => setTimeout(r, 20));
  expect(Thread.all).toHaveLength(1);
  Thread.all[0].ended = true; Thread.all[0].emit("exit");
  expect(await change).toMatchObject({ status: "failed" });
  await closed;
  expect(await next).toEqual({ status: "done", output: 1 });
  expect(Thread.all).toHaveLength(2);
});

it("gives up on a thread that never comes up, for everybody who waits for it", async () => {
  __configureKeptWorkersForTests({ startMs: 20, spawn: () => { const t = new Thread(); t.emit = () => false; return t as never; } });
  expect(await Promise.all([runKeptTask("a", "t", 1), runKeptTask("a", "t", 2)])).toEqual(Array(2).fill({ status: "failed", message: expect.stringContaining("could not start") }));
  expect(Thread.all.map((t) => t.ended)).toEqual([true]);
});

it("answers what was waiting when a thread dies, and starts a new one next time", async () => {
  const first = runKeptTask("a", "t", null);
  Thread.all[0].silent = true;
  setTimeout(() => Thread.all[0].emit("error", Object.assign(new Error("x"), { code: "ERR_WORKER_OUT_OF_MEMORY" })), 10);
  expect(await first).toMatchObject({ status: "failed", message: expect.stringContaining("memory") });
  expect(await runKeptTask("a", "t", null)).toEqual({ status: "done", output: 1 });
  expect(Thread.all).toHaveLength(2);
});
