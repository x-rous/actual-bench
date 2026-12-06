/**
 * How Bench signs in to an Actual server in Direct mode. The secret the user
 * gives is the server password or, since Actual 26.12.0, an API key made for
 * one budget (Actual: Settings → General → Security → API keys). An API key
 * also works on servers that sign in with OpenID only, where there is no
 * password to give.
 *
 * Actual's server makes every key as `actual_` followed by random text, so the
 * secret says which it is: no extra request, and nothing more to store. A key
 * is sent where a session token goes (`sessionToken` for `init()`, the
 * `X-ACTUAL-TOKEN` header for plain requests); a password signs in first.
 * Isomorphic: used by the browser runtime and by Node workers.
 */

const API_KEY_PREFIX = "actual_";

/** True when the Direct secret is an Actual API key rather than the server password. */
export function isActualApiKey(secret: string | null | undefined): boolean {
  return typeof secret === "string" && secret.trim().startsWith(API_KEY_PREFIX);
}

/** The sign-in part of `@actual-app/api`'s `init()` config for a Direct secret. */
export function actualSignIn(secret: string): { password: string } | { sessionToken: string } {
  return isActualApiKey(secret) ? { sessionToken: secret.trim() } : { password: secret };
}

/** What a failed sign-in with this secret most likely means, for messages. */
export function apiKeyRefusedMessage(): string {
  return (
    "The Actual server did not accept this API key. Check it was copied whole and has not been revoked " +
    "(Actual: Settings → General → Security → API keys). API keys need Actual 26.12.0 or later on the server."
  );
}
