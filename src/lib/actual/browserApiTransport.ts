import type { BrowserApiConnection } from "@/store/connection";
import { browserHost } from "./browser/browserHost";
import { threadHost } from "./runtime/threadHost";
import { createActualRuntimeTransport } from "./runtimeTransport";
import type { ActualBenchTransport } from "./transport";

/** The Direct transport in a browser tab: the shared transport on the tab's runtime, or in a worker thread on its own. */
export function createBrowserApiTransport(connection: BrowserApiConnection): ActualBenchTransport {
  return createActualRuntimeTransport(connection, threadHost() ?? browserHost);
}
