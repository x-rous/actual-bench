/** In the place of `src/lib/workers/keptWorkers.ts`: the same work, in this thread. */
export async function runKeptTask(_key, kind, input) {
  const { mcpTaskHandlers } = await import("../../src/lib/mcp/worker.ts");
  try { return { status: "done", output: await mcpTaskHandlers[kind](input) }; } catch (error) { return { status: "failed", message: error instanceof Error ? error.message : String(error) }; }
}
export const keptWorkerInUse = () => false;
export const retireKeptWorker = async () => undefined;
