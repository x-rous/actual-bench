import {
  isHttpApiConnection,
  type ConnectionInstance,
} from "@/store/connection";
import { createBrowserApiTransport } from "./browserApiTransport";
import { createHttpApiTransport } from "./httpApiTransport";
import type { ActualBenchTransport } from "./transport";

export function getTransport(
  connection: ConnectionInstance
): ActualBenchTransport {
  return isHttpApiConnection(connection)
    ? createHttpApiTransport(connection)
    : createBrowserApiTransport(connection);
}

/** `fresh`: a Direct budget already open is opened again, so the server is asked even when nothing about the connection changed. */
export async function ensureTransportReady(
  connection: ConnectionInstance,
  options: { fresh?: boolean } = {}
): Promise<void> {
  if (isHttpApiConnection(connection)) return;
  const { ensureBrowserApiBudgetOpen } = await import("./browser/runtime");
  await ensureBrowserApiBudgetOpen(connection, options);
}

export { settleTransportWrites, syncTransportAfterChanges } from "./transport";
export type { ActualBenchTransport } from "./transport";
