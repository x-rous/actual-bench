import { actualErrorMessage, classifyActualError } from "@/lib/actual/runtime/errors";
import { logger } from "@/lib/logger";
import { ToolError } from "./tools/source";

/**
 * What went wrong while a lookup ran or a change was prepared.
 *
 * - `asked`: something in the question, such as a name that does not exist. Said in Bench's own words; nothing is broken.
 * - `connection`: the budget could not be reached.
 * - `bench`: a mistake in Bench's code.
 * - `unknown`: anything else, most often a read that failed.
 */
export type FailureKind = "asked" | "connection" | "bench" | "unknown";
export type Failure = { kind: FailureKind; /** Safe to show and to send; null where there is only a general thing to say. */ text: string | null };

const REFUSED = "The HTTP API server refused the API key. Update it on the connection.";
const UNREACHABLE = "The HTTP API server could not be reached or is busy. Check that it is running, then try again.";

/** Errors of the HTTP API client are plain objects with a status, 0 where there was no answer. */
function httpStatus(error: unknown): number | null {
  const { kind, status } = (error ?? {}) as { kind?: unknown; status?: unknown };
  return kind === "api" && typeof status === "number" ? status : null;
}

function connectionText(error: unknown): string | null {
  const code = classifyActualError(error);
  if (code) return actualErrorMessage(code);
  const status = httpStatus(error);
  if (status === 401 || status === 403) return REFUSED;
  return status !== null && [0, 408, 429, 502, 503, 504].includes(status) ? UNREACHABLE : null;
}

/** `fetch` reports a server that does not answer as a TypeError too. */
const isMistake = (error: unknown) => (error instanceof TypeError && !/fetch|network|load failed/i.test(error.message)) || error instanceof ReferenceError || error instanceof RangeError;

export function failureOf(error: unknown): Failure {
  if (error instanceof ToolError) return { kind: "asked", text: error.message };
  const text = connectionText(error);
  if (text) return { kind: "connection", text };
  return isMistake(error) ? { kind: "bench", text: "Something in Bench itself went wrong here, not in the budget or in what was asked." } : { kind: "unknown", text: null };
}

/**
 * Leaves a trace of a failure: what was running, the kind of error and the place in the code. Never the message, which can hold names or
 * figures of the budget, and never what was asked.
 */
export function logFailure(what: string, error: unknown, { kind }: Failure): void {
  if (kind === "asked") return;
  const status = httpStatus(error), name = error instanceof Error && /^\w{1,60}$/.test(error.name) ? error.name : status !== null ? `HTTP ${status}` : "unknown error";
  const at = error instanceof Error ? /^\s*at (.{1,300})$/m.exec(error.stack?.slice(error.stack.search(/\n\s*at /)) ?? "")?.[1] : undefined;
  logger.warn(`[ai] ${what} failed`, { kind, error: name, ...(at ? { at } : {}) });
}
