import { authMode } from "@/lib/auth/authMode";
import { aiAvailable } from "@/lib/ai/server/open";
import { listMcpClients } from "@/lib/app-db/mcpClientRepository";
import { signInClient } from "@/lib/app-db/mcpSignInRepository";
import type { SqliteDatabase } from "@/lib/app-db/types";
import { isExpired, type McpClient } from "./clients";

/**
 * Sign-in for apps that cannot carry a token (OAuth 2.1), which today is ChatGPT on the web. No app can register itself: the user
 * makes its id and secret in Connected apps, and allows it on a page behind Bench's own password. It ends at ChatGPT or nowhere.
 */

export const SIGN_IN_SCOPE = "budget";

/** Without a password anybody who reaches Bench could press Allow, so then there is no sign-in to give. */
export const signInAvailable = (): boolean => aiAvailable() && authMode() === "password";

/** ChatGPT's own two return addresses: the usual one, and the one it uses for a single connection. */
export const isChatGptRedirect = (uri: string): boolean => uri === "https://chatgpt.com/connector_platform_oauth_redirect" || /^https:\/\/chatgpt\.com\/connector\/oauth\/[A-Za-z0-9_-]{1,200}$/.test(uri);

export const resourceOf = (address: string): string => `${address}/mcp`;
export const resourceMetadataUrl = (address: string): string => `${address}/.well-known/oauth-protected-resource/mcp`;

/**
 * The address to describe the sign-in with: one the user gave when connecting an app, never one taken from the request. A reverse
 * proxy may pass on another host name, so the only address there is counts as meant.
 */
export function signInAddress(db: SqliteDatabase, headers: Headers): string | null {
  if (!signInAvailable()) return null;
  const known = [...new Set(listMcpClients(db).flatMap((c) => (c.address ? [c.address] : [])))];
  const hosts = [headers.get("x-forwarded-host"), headers.get("host")].flatMap((h) => (h ?? "").split(",")).map((h) => h.trim().toLowerCase());
  return known.find((address) => hosts.includes(new URL(address).host)) ?? (known.length === 1 ? known[0] : null);
}

export const resourceMetadata = (address: string) => ({ resource: resourceOf(address), authorization_servers: [address], scopes_supported: [SIGN_IN_SCOPE], bearer_methods_supported: ["header"], resource_name: "Actual Bench" });

export const serverMetadata = (address: string) => ({
  issuer: address, authorization_endpoint: `${address}/oauth/authorize`, token_endpoint: `${address}/oauth/token`, authorization_response_iss_parameter_supported: true,
  response_types_supported: ["code"], response_modes_supported: ["query"], grant_types_supported: ["authorization_code", "refresh_token"], code_challenge_methods_supported: ["S256"],
  token_endpoint_auth_methods_supported: ["client_secret_post", "client_secret_basic"], scopes_supported: [SIGN_IN_SCOPE],
});

/** Whether the app means this Bench. One that names no resource can only mean the one it was set up for. */
export function isResource(address: string, resource: string | null): boolean {
  if (resource === null) return true;
  try { const url = new URL(resource); return url.origin === address && url.pathname === "/mcp" && !url.hash; } catch { return false; }
}

/** The way back to the app. Every answer names who gave it (`iss`), so the app can tell it from another server's. */
export function answerUrl(client: McpClient, redirectUri: string, state: string | null, answer: Record<string, string>): string {
  const url = new URL(redirectUri);
  for (const [key, value] of Object.entries({ ...answer, ...(state === null ? {} : { state }), iss: client.address! })) url.searchParams.set(key, value);
  return url.toString();
}

export type SignInRequest =
  /** Nothing is sent back: who asks, or where it would go, is not certain. */
  | { kind: "invalid"; message: string }
  | { kind: "refuse"; url: string }
  | { kind: "ask"; client: McpClient; redirectUri: string; state: string | null; challenge: string };

/** Reads what an app asks for when it sends the user to sign in. The page and the answer to it both go by this. */
export function readSignInRequest(db: SqliteDatabase, query: URLSearchParams): SignInRequest {
  const invalid = (message: string): SignInRequest => ({ kind: "invalid", message });
  if (!signInAvailable()) return invalid("Apps can sign in only when Actual Bench has a password.");
  if ([...new Set(query.keys())].some((key) => query.getAll(key).length > 1)) return invalid("The app sent a request Bench does not understand.");
  const client = signInClient(db, query.get("client_id") ?? ""), redirectUri = query.get("redirect_uri") ?? "", state = query.get("state");
  if (!client) return invalid("Bench does not know this app. It may have been disconnected. Connect it again under AI Assistant, Settings, Connected apps, and give the app its new client ID and secret.");
  if (!isChatGptRedirect(redirectUri)) return invalid("The app wants to be answered at an address that is not ChatGPT's, so nothing was sent.");
  if (isExpired(client)) return invalid(`The access of this app ended with ${client.expiresOn}. Connect it again under AI Assistant, Settings, Connected apps.`);
  const refuse = (error: string): SignInRequest => ({ kind: "refuse", url: answerUrl(client, redirectUri, state, { error }) });
  if (query.get("response_type") !== "code") return refuse("unsupported_response_type");
  const challenge = query.get("code_challenge") ?? "";
  if (query.get("code_challenge_method") !== "S256" || !/^[A-Za-z0-9_-]{43}$/.test(challenge)) return refuse("invalid_request");
  if (!isResource(client.address!, query.get("resource"))) return refuse("invalid_target");
  return { kind: "ask", client, redirectUri, state, challenge };
}
