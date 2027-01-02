/**
 * Base typed API client for the jhonderson/actual-http-api wrapper.
 *
 * All requests are routed through the Next.js proxy at /api/proxy so that
 * the browser never makes a cross-origin fetch (no CORS issues). The proxy
 * forwards to: {baseUrl}/v1/budgets/{budgetSyncId}/{resource}
 */

import { isHttpApiConnection, type ConnectionInstance, type HttpApiConnection } from "@/store/connection";
import { budgetCodeOf, type ApiError } from "@/types/errors";
import { getServerRequestGate } from "@/lib/http/serverRequestGate";

// ─── Connection mode guard ─────────────────────────────────────────────────────

function requireHttpApiConnection(connection: ConnectionInstance): HttpApiConnection {
  if (isHttpApiConnection(connection)) return connection;
  const error: ApiError = {
    kind: "api",
    status: 400,
    message: "Direct Actual Server transport is not active for app pages yet.",
  };
  throw error;
}

// ─── Request helpers ──────────────────────────────────────────────────────────

type RequestOptions = {
  method?: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  body?: unknown;
};

/**
 * Core fetch wrapper. Routes through /api/proxy (server-side) so that
 * CORS is never an issue regardless of where actual-http-api is hosted.
 * Throws a structured ApiError on non-2xx responses.
 */
/**
 * Server-side direct forward to actual-http-api (RD-058). Mirrors the proxy's
 * URL + auth-header construction, but runs in the Node server for unattended
 * sync where there is no browser. Never used on the client.
 *
 * It goes through the same per-server lock as the proxy (F-189). Two requests
 * against one actual-http-api at once can wedge the budget, so a scheduled
 * sync must wait for a user's save exactly as the user's own requests do. The
 * lock lives in a server-only module this file cannot import (it also runs in
 * the browser), so it is reached through the gate that module installs when it
 * loads. A missing gate is an error, not a reason to skip the lock.
 */
const UNATTENDED_REQUEST_TIMEOUT_MS = 30_000;

type ForwardOutcome<T> = { status: number; data?: T; error?: ApiError };

async function forwardDirectToActualHttpApi<T>(
  connection: HttpApiConnection,
  path: string,
  method: string,
  body: unknown
): Promise<T> {
  const gate = getServerRequestGate();
  if (!gate) {
    throw {
      kind: "api",
      status: 500,
      message: "The server request lock is not loaded, so this request was not sent.",
    } satisfies ApiError;
  }

  const base = connection.baseUrl.replace(/\/$/, "");
  const url = connection.budgetSyncId
    ? `${base}/v1/budgets/${connection.budgetSyncId}${path}`
    : `${base}${path}`;
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    "x-api-key": connection.apiKey,
    "budget-encryption-password": connection.encryptionPassword ?? "",
  };

  // The operation reports its status instead of throwing, so the lock can tell
  // a server error (which may leave the budget half-open and is followed by a
  // best-effort close) from an ordinary 4xx (which is not).
  const outcome = await gate<ForwardOutcome<T>>(
    connection,
    `unattended-${Math.random().toString(36).slice(2, 9)}`,
    async () => {
      let response: Response;
      try {
        response = await fetch(url, {
          method,
          headers,
          body: body !== undefined ? JSON.stringify(body) : undefined,
          signal: AbortSignal.timeout(UNATTENDED_REQUEST_TIMEOUT_MS),
        });
      } catch (err) {
        return {
          status: 0,
          error: {
            kind: "api",
            status: 0,
            message: err instanceof Error ? err.message : "Network error reaching the API server",
          },
        };
      }

      if (response.status === 204) return { status: 204, data: undefined as T };
      if (!response.ok) {
        let message = `HTTP ${response.status}`;
        let code = {};
        try {
          const json = (await response.json()) as { error?: string; message?: string; code?: unknown };
          message = json.error ?? json.message ?? message;
          code = budgetCodeOf(json);
        } catch {
          // ignore parse errors
        }
        return { status: response.status, error: { kind: "api", status: response.status, message, ...code } };
      }
      return { status: response.status, data: (await response.json()) as T };
    },
    // The request timeout plus the budget-close cleanup plus margin.
    { leaseTtlMs: UNATTENDED_REQUEST_TIMEOUT_MS + 15_000 }
  ).catch((error: unknown): ForwardOutcome<T> => {
    // Another realm held the server for longer than a request may wait; the
    // request was never sent, so "busy, try again" is the truth. Matched by
    // name because this file cannot import the server-only class. Anything
    // else - a response body that would not parse, say - is a real failure and
    // must reach the caller as itself, not dressed up as a retryable 503.
    if (error instanceof Error && error.name === "ServerBusyError") {
      return { status: 503, error: { kind: "api", status: 503, message: error.message } };
    }
    throw error;
  });

  if (outcome.error) throw outcome.error;
  return outcome.data as T;
}

export async function apiRequest<T>(
  connection: ConnectionInstance,
  path: string,
  options: RequestOptions = {}
): Promise<T> {
  const { method = "GET", body } = options;
  const httpConnection = requireHttpApiConnection(connection);

  // Server context (unattended sync, RD-058): there is no browser proxy to hit
  // and the relative "/api/proxy" URL would not resolve, so forward straight to
  // actual-http-api. The client path (below) still goes through the proxy.
  if (typeof window === "undefined") {
    return forwardDirectToActualHttpApi<T>(httpConnection, path, method, body);
  }

  let response: Response;

  try {
    response = await fetch("/api/proxy", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ connection: httpConnection, path, method, body }),
    });
  } catch (err) {
    // Network-level failure (e.g. server not running)
    const error: ApiError = {
      kind: "api",
      status: 0,
      message:
        err instanceof Error ? err.message : "Network error - is the dev server running?",
    };
    throw error;
  }

  // 204 No Content
  if (response.status === 204) {
    return undefined as T;
  }

  if (!response.ok) {
    let message = `HTTP ${response.status}`;
    let code = {};
    try {
      const json = (await response.json()) as { error?: string; message?: string; code?: unknown };
      message = json.error ?? json.message ?? message;
      code = budgetCodeOf(json);
    } catch {
      // ignore parse errors
    }

    const error: ApiError = {
      kind: "api",
      status: response.status,
      message,
      ...code,
    };
    throw error;
  }

  return response.json() as Promise<T>;
}

/**
 * Test connectivity by fetching the accounts list through the proxy.
 * Resolves on success, throws ApiError on failure.
 */
export async function testConnection(
  connection: ConnectionInstance
): Promise<void> {
  await apiRequest<unknown>(connection, "/accounts", { method: "GET" });
}

// ─── Binary download ──────────────────────────────────────────────────────────

export type DownloadResult = {
  bytes: ArrayBuffer;
  filename: string | null;
  contentType: string;
};

/**
 * Parse RFC 5987 / RFC 6266 filename from a Content-Disposition header.
 * Prefers filename*= (UTF-8) and falls back to the unquoted filename=.
 */
function parseContentDispositionFilename(disposition: string): string | null {
  const encoded = /filename\*\s*=\s*([^']+)'([^']*)'([^;]+)/i.exec(disposition);
  if (encoded?.[3]) {
    try {
      return decodeURIComponent(encoded[3].trim());
    } catch {
      // fall through to plain filename=
    }
  }
  const quoted = /filename\s*=\s*"([^"]*)"/i.exec(disposition);
  if (quoted?.[1]) return quoted[1].trim();

  const plain = /filename\s*=\s*([^;]+)/i.exec(disposition);
  return plain?.[1]?.trim() ?? null;
}

/**
 * Download a binary resource through the proxy. Used by features that need
 * raw bytes (e.g. the budget export ZIP). Routes through /api/proxy/download
 * so the per-server request queue is honored and CORS stays server-side.
 *
 * Throws a structured ApiError on non-2xx responses.
 */
export async function apiDownload(
  connection: ConnectionInstance,
  path: string,
  options: { signal?: AbortSignal } = {}
): Promise<DownloadResult> {
  const httpConnection = requireHttpApiConnection(connection);
  let response: Response;

  try {
    response = await fetch("/api/proxy/download", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ connection: httpConnection, path, method: "GET" }),
      signal: options.signal,
    });
  } catch (err) {
    // A cancel is the caller's own doing, not a network error.
    if (options.signal?.aborted) throw err;
    const error: ApiError = {
      kind: "api",
      status: 0,
      message:
        err instanceof Error ? err.message : "Network error - is the dev server running?",
    };
    throw error;
  }

  if (!response.ok) {
    let message = `HTTP ${response.status}`;
    try {
      const json = (await response.json()) as { error?: string; message?: string };
      message = json.error ?? json.message ?? message;
    } catch {
      // ignore parse errors
    }

    const error: ApiError = {
      kind: "api",
      status: response.status,
      message,
    };
    throw error;
  }

  const bytes = await response.arrayBuffer();
  const contentType = response.headers.get("content-type") ?? "application/octet-stream";
  const disposition = response.headers.get("content-disposition");
  const filename = disposition ? parseContentDispositionFilename(disposition) : null;

  return { bytes, filename, contentType };
}

// ─── Version endpoints ────────────────────────────────────────────────────────

/**
 * Returns the actual-http-api wrapper version.
 * Server-level endpoint — no budgetSyncId required.
 * Path: GET /v1/actualhttpapiversion
 */
export async function getApiVersion(
  baseUrl: string,
  apiKey: string
): Promise<string> {
  const response = await fetch("/api/proxy", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      connection: { baseUrl, apiKey },
      path: "/v1/actualhttpapiversion",
      method: "GET",
    }),
  });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const data = (await response.json()) as { data?: { version?: string } };
  if (!data.data?.version) throw new Error("No version in response");
  return data.data.version;
}

/**
 * Returns the Actual Budget server version.
 * Budget-scoped endpoint — requires an open budget connection.
 * Path: GET /budgets/{id}/actualserverversion
 */
export async function getServerVersion(
  baseUrl: string,
  apiKey: string,
  budgetSyncId: string
): Promise<string> {
  const response = await fetch("/api/proxy", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      connection: { baseUrl, apiKey, budgetSyncId },
      path: "/actualserverversion",
      method: "GET",
    }),
  });

  if (!response.ok) {
    let message = `HTTP ${response.status}`;
    try {
      const json = (await response.json()) as { error?: string; message?: string };
      message = json.error ?? json.message ?? message;
    } catch {}
    const error: ApiError = { kind: "api", status: response.status, message };
    throw error;
  }

  const data = (await response.json()) as { data?: { version?: string } };
  if (!data.data?.version) throw new Error("No version in response");
  return data.data.version;
}

// ─── Budget listing ───────────────────────────────────────────────────────────

export type BudgetFile = {
  cloudFileId: string;
  name: string;
  state?: string;
  groupId?: string;
  encryptKeyId?: string | null;
  hasKey?: boolean;
  owner?: string;
};

/**
 * Lists remote budget files available on the server.
 * Uses GET /v1/budgets/ — a server-level endpoint that doesn't require a
 * budgetSyncId, so no budget is opened on the actual-http-api side.
 * Filters to state === "remote" and deduplicates by groupId (Sync ID).
 */
export async function listBudgets(
  baseUrl: string,
  apiKey: string
): Promise<BudgetFile[]> {
  const response = await fetch("/api/proxy", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      connection: { baseUrl, apiKey },
      path: "/v1/budgets/",
      method: "GET",
    }),
  });

  if (!response.ok) {
    let message = `HTTP ${response.status}`;
    try {
      const json = (await response.json()) as { error?: string; message?: string };
      message = json.error ?? json.message ?? message;
    } catch { /* ignore */ }
    const error: ApiError = { kind: "api", status: response.status, message };
    throw error;
  }

  const payload = (await response.json()) as { data: BudgetFile[] } | BudgetFile[];
  const all: BudgetFile[] = Array.isArray(payload) ? payload : (payload.data ?? []);

  // Keep only remote budgets that have a groupId, deduplicate by groupId (Sync ID).
  // groupId is the server-assigned unique identifier and is guaranteed unique
  // among state === "remote" entries. cloudFileId is NOT guaranteed unique.
  const seen = new Set<string>();
  return all.filter((b) => {
    if (b.state !== "remote") return false;
    if (!b.groupId) return false;
    if (seen.has(b.groupId)) return false;
    seen.add(b.groupId);
    return true;
  });
}
