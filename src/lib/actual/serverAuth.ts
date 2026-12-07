/**
 * How Bench signs in to an Actual server in Direct mode. The secret the user
 * gives is the server password or, since Actual 26.12.0, an API key made for
 * one budget (Actual: Settings → General → Security → API keys). An API key
 * also works on servers that sign in with OpenID only, where there is no
 * password to give.
 *
 * Actual's server makes every key as `actual_` followed by random text, so a
 * secret without that start is a password, with no extra request and nothing
 * more to store. A password may start that way too, though, so before it is
 * used as a key {@link resolveActualSignIn} asks the server whether it is one.
 * A key is sent where a session token goes (`sessionToken` for `init()`, the
 * `X-ACTUAL-TOKEN` header for plain requests); a password signs in first.
 * Isomorphic: used by the browser runtime and by Node workers.
 */

const API_KEY_PREFIX = "actual_";

/** True when the Direct secret looks like an Actual API key (it may still be a password: see {@link resolveActualSignIn}). */
export function isActualApiKey(secret: string | null | undefined): boolean {
  return typeof secret === "string" && secret.trim().startsWith(API_KEY_PREFIX);
}

export type ActualSignIn = { password: string } | { sessionToken: string };

/** True when the server refused `token` as a session token or API key. */
export async function actualRefusesToken(
  serverUrl: string,
  token: string,
  fetchImpl?: typeof fetch
): Promise<boolean> {
  try {
    const response = await (fetchImpl ?? fetch)(`${serverUrl.trim().replace(/\/+$/, "")}/sync/list-user-files`, {
      headers: { "X-ACTUAL-TOKEN": token },
      signal: AbortSignal.timeout(TOKEN_CHECK_TIMEOUT_MS),
    });
    if (response.status === 401 || response.status === 403) return true;
    const body = (await response.json().catch(() => null)) as { status?: unknown; reason?: unknown } | null;
    return body?.status === "error" && body.reason === "unauthorized";
  } catch {
    // Unreachable or slow: the sign-in that follows reports it.
    return false;
  }
}

const TOKEN_CHECK_TIMEOUT_MS = 15_000;

/**
 * The sign-in part of `@actual-app/api`'s `init()` config for a Direct secret. A secret that looks like an API key
 * is checked with the server first: one it refuses as a key is a password that happens to start with `actual_`.
 */
export async function resolveActualSignIn(
  serverUrl: string,
  secret: string,
  fetchImpl?: typeof fetch
): Promise<ActualSignIn> {
  if (!isActualApiKey(secret)) return { password: secret };
  return (await actualRefusesToken(serverUrl, secret.trim(), fetchImpl)) ? { password: secret } : { sessionToken: secret.trim() };
}

/** What a failed sign-in with this secret most likely means, for messages. */
export function apiKeyRefusedMessage(): string {
  return (
    "The Actual server did not accept this API key. Check it was copied whole and has not been revoked " +
    "(Actual: Settings → General → Security → API keys). API keys need Actual 26.12.0 or later on the server."
  );
}
