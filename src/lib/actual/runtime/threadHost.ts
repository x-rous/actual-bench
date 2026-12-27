import type { ActualRuntimeHost } from "./types";

/**
 * The Direct host of this thread, when it is not a browser tab. A worker thread that runs the pages' own readers sets it once
 * (`src/lib/mcp/worker.ts`); `getTransport` then opens Direct budgets through it. Never set in a tab.
 */
let host: ActualRuntimeHost | null = null;
export const setThreadHost = (next: ActualRuntimeHost | null): void => { host = next; };
export const threadHost = (): ActualRuntimeHost | null => host;
