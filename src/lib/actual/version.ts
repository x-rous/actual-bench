import { isBrowserApiConnection, type ConnectionInstance } from "@/store/connection";

/**
 * Whether the engine behind a connection is 27.1.0 or later, which brought the rule conditions "has none of tags" and account group.
 * Direct runs the one in Bench. An HTTP API server runs its own, and its version is that of the Actual it contains.
 */
export function hasActual271(connection: ConnectionInstance | null | undefined): boolean {
  if (!connection) return false;
  if (isBrowserApiConnection(connection)) return true;
  return since271(connection.apiVersion);
}

/** Whether a version of Actual, such as 27.1.0, is 27.1.0 or later. */
export function since271(version: string | undefined): boolean {
  const [year, month] = (version ?? "").replace(/^v/, "").split(".").map(Number);
  return year > 27 || (year === 27 && month >= 1);
}
