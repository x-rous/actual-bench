"use client";

/**
 * Lists the budgets on an Actual Server from the browser, for the connect
 * form's Direct mode. Three plain requests, the same ones Actual's own client
 * makes: sign in, then the file list and the server version together.
 *
 * It deliberately doesn't start Actual's browser runtime. That runtime is one
 * per tab and serves the open budget: starting it just to read a list cost
 * seconds (a large worker and SQLite's WebAssembly), was repeated when the
 * budget was then opened, and shut down whatever budget the tab had open.
 * Direct mode already needs the browser to reach the server with CORS, which
 * is all these requests need too.
 */

import { assertDirectBrowserApiEnvironment } from "./environment";
import { normalizeUrl } from "./setup";
import { apiKeyRefusedMessage, isActualApiKey } from "../serverAuth";

export type BrowserApiBudgetListInput = {
  serverUrl: string;
  serverPassword: string;
};

export type BrowserApiBudget = {
  id?: string;
  cloudFileId?: string;
  name?: string;
  state?: string;
  groupId?: string;
  encryptKeyId?: string | null;
  hasKey?: boolean;
  owner?: string;
};

export type BrowserApiBudgetListResult = {
  budgets: BrowserApiBudget[];
  serverVersion: string | null;
};

type ServerAnswer<T> = { status: "ok"; data: T } | { status: "error"; reason?: string; details?: string };

type RemoteFile = {
  deleted?: boolean | number;
  fileId: string;
  groupId: string | null;
  name: string;
  encryptKeyId?: string | null;
  owner?: string | null;
};

const REQUEST_TIMEOUT_MS = 15_000;

class ServerUnreachableError extends Error {}

/**
 * Every message here is already in plain words, so the connect form shows it as it is (`userFacing`) instead of
 * putting "Cannot reach the server" in front of a wrong password or a refused API key.
 */
function plainError(message: string): Error {
  return Object.assign(new Error(message), { userFacing: true });
}

async function ask<T>(url: string, init?: RequestInit): Promise<{ status: number; body: T | null }> {
  let response: Response;
  try {
    response = await fetch(url, { ...init, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
  } catch {
    throw new ServerUnreachableError();
  }
  const body = (await response.json().catch(() => null)) as T | null;
  return { status: response.status, body };
}

function signInError(status: number, body: ServerAnswer<unknown> | null): Error {
  if (status === 429) {
    return Object.assign(plainError("Too many sign-in attempts on the Actual Server. Wait a few minutes and try again."), {
      rateLimited: true,
    });
  }
  const reason = body?.status === "error" ? body.reason : undefined;
  if (reason === "invalid-password") return plainError("Incorrect Actual Server password.");
  // A server that signs in with OpenID only has no password to give; an API key works there.
  return plainError(
    `The Actual Server did not accept the sign-in${reason ? ` (${reason})` : ""}. ` +
      "If it signs in with OpenID, use an API key from Actual instead (Settings → General → Security → API keys)."
  );
}

async function signIn(serverUrl: string, password: string): Promise<string> {
  const { status, body } = await ask<ServerAnswer<{ token?: string }>>(`${serverUrl}/account/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ loginMethod: "password", password }),
  });
  if (body?.status === "ok" && body.data.token) return body.data.token;
  throw signInError(status, body);
}

async function listFiles(serverUrl: string, token: string): Promise<RemoteFile[]> {
  const { status, body } = await ask<ServerAnswer<RemoteFile[]>>(`${serverUrl}/sync/list-user-files`, {
    headers: { "X-ACTUAL-TOKEN": token },
  });
  if (body?.status === "ok" && Array.isArray(body.data)) return body.data;
  if (isActualApiKey(token) && (status === 401 || status === 403)) {
    throw Object.assign(plainError(apiKeyRefusedMessage()), { keyRefused: true });
  }
  const reason = body?.status === "error" ? body.reason : undefined;
  throw plainError(`The Actual Server did not list its budgets${reason ? ` (${reason})` : ""}.`);
}

function isRateLimited(error: unknown): boolean {
  return typeof error === "object" && error !== null && (error as { rateLimited?: unknown }).rateLimited === true;
}

function isKeyRefusal(error: unknown): boolean {
  return typeof error === "object" && error !== null && (error as { keyRefused?: unknown }).keyRefused === true;
}

async function readVersion(serverUrl: string): Promise<string | null> {
  try {
    const { body } = await ask<{ build?: { version?: string } }>(`${serverUrl}/info`);
    return body?.build?.version ?? null;
  } catch {
    return null;
  }
}

/** One entry per budget: live files only, each sync id once. */
function toBudgets(files: RemoteFile[]): BrowserApiBudget[] {
  const seen = new Set<string>();
  return files.flatMap((file) => {
    if (file.deleted || !file.groupId || seen.has(file.groupId)) return [];
    seen.add(file.groupId);
    return [
      {
        cloudFileId: file.fileId,
        name: file.name,
        state: "remote",
        groupId: file.groupId,
        encryptKeyId: file.encryptKeyId ?? null,
        // Whether this browser holds the budget's key: it never does before
        // the budget is opened; the encryption password is asked for then.
        hasKey: false,
        owner: file.owner ?? undefined,
      },
    ];
  });
}

export async function loadBrowserApiBudgetList(
  input: BrowserApiBudgetListInput
): Promise<BrowserApiBudgetListResult> {
  const serverUrl = normalizeUrl(input.serverUrl);
  if (!serverUrl) throw plainError("Actual Server URL is required.");
  if (!input.serverPassword) throw plainError("Actual Server password or API key is required.");
  // Listing works without it, but opening the budget won't: say so now.
  assertDirectBrowserApiEnvironment();

  try {
    // An API key lists the one budget it was made for, with no sign-in. A secret that only looks like one is a
    // password starting with `actual_`: refused as a key, it signs in as a password instead.
    const looksLikeKey = isActualApiKey(input.serverPassword);
    const [files, serverVersion] = await Promise.all([
      looksLikeKey
        ? listFiles(serverUrl, input.serverPassword.trim()).catch(async (error: unknown) => {
            if (!isKeyRefusal(error)) throw error;
            // Refused as a password too: the key message is the one that helps. Anything else (too many attempts,
            // the server unreachable) is what actually stopped the sign-in, so it is shown as it is.
            const token = await signIn(serverUrl, input.serverPassword).catch((signInFailure: unknown) => {
              throw signInFailure instanceof ServerUnreachableError || isRateLimited(signInFailure) ? signInFailure : error;
            });
            return listFiles(serverUrl, token);
          })
        : signIn(serverUrl, input.serverPassword).then((token) => listFiles(serverUrl, token)),
      readVersion(serverUrl),
    ]);
    return { budgets: toBudgets(files), serverVersion };
  } catch (error) {
    if (error instanceof ServerUnreachableError) {
      throw plainError(
        `Cannot reach the Actual Server at ${serverUrl}. Check the address, that it is running, and that it allows this browser to connect (CORS).`
      );
    }
    throw error;
  }
}

export async function listBrowserApiBudgets(input: BrowserApiBudgetListInput): Promise<BrowserApiBudget[]> {
  return (await loadBrowserApiBudgetList(input)).budgets;
}
