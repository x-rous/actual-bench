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

it("answers what was waiting when a thread dies, and starts a new one next time", async () => {
  const first = runKeptTask("a", "t", null);
  Thread.all[0].silent = true;
  setTimeout(() => Thread.all[0].emit("error", Object.assign(new Error("x"), { code: "ERR_WORKER_OUT_OF_MEMORY" })), 10);
  expect(await first).toMatchObject({ status: "failed", message: expect.stringContaining("memory") });
  expect(await runKeptTask("a", "t", null)).toEqual({ status: "done", output: 1 });
  expect(Thread.all).toHaveLength(2);
});
