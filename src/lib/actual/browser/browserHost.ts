import type { ActualRuntimeHost } from "../runtime/types";

/** Loaded when a Direct budget is first used, so code that also runs in a worker thread never pulls in the tab's runtime. */
const runtime = () => import("./runtime");

/**
 * The Direct transport's host in a browser tab: the tab's one
 * `@actual-app/api` runtime, as it has always been (RD-095 M3).
 */
export const browserHost: ActualRuntimeHost = {
  getRuntime: async (connection) => (await runtime()).getBrowserApiRuntime(connection),
  sync: async (connection) => (await runtime()).syncBrowserApiRuntime(connection),
  exportBudget: async (connection) => new Uint8Array(await (await runtime()).exportBrowserApiBudgetZip(connection)),
};
