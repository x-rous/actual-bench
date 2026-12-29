import { getAppDb } from "@/lib/app-db/connection";
import { clientWithSecret, tradeCode, tradeRefresh } from "@/lib/app-db/mcpSignInRepository";
import { BodyTooLargeError, MissingBodyError, readBoundedBody } from "@/lib/http/boundedBody";
import { logger } from "@/lib/logger";
import { isResource, SIGN_IN_SCOPE, signInAvailable } from "@/lib/mcp/signIn";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const MAX_BYTES = 20_000;
const answer = (body: object, status = 200, headers: Record<string, string> = {}) => Response.json(body, { status, headers: { "Cache-Control": "no-store", Pragma: "no-cache", ...headers } });
const refuse = (error: string, status = 400, headers = {}) => answer({ error }, status, headers);

/** The id and secret, from the header or from the form; both at once is not allowed. */
function credentials(request: Request, form: URLSearchParams): { id: string; secret: string } | null {
  const basic = /^Basic\s+(\S+)$/i.exec(request.headers.get("authorization") ?? "")?.[1];
  if (!basic) return { id: form.get("client_id") ?? "", secret: form.get("client_secret") ?? "" };
  if (form.has("client_secret")) return null;
  const text = Buffer.from(basic, "base64").toString("utf8"), at = text.indexOf(":");
  try { return at < 0 ? null : { id: decodeURIComponent(text.slice(0, at)), secret: decodeURIComponent(text.slice(at + 1)) }; } catch { return null; }
}

/** The token endpoint. Outside the sign-in: the app shows its own secret here, and a code or token the user allowed it to have. */
export async function POST(request: Request) {
  if (!signInAvailable()) return refuse("not_found", 404);
  if (request.headers.has("origin")) return refuse("invalid_request", 403);
  try {
    const form = new URLSearchParams(new TextDecoder().decode(await readBoundedBody(request, MAX_BYTES)));
    if ([...new Set(form.keys())].some((key) => form.getAll(key).length > 1)) return refuse("invalid_request");
    const db = getAppDb(), shown = credentials(request, form), client = shown && clientWithSecret(db, shown.id, shown.secret);
    if (!client) return refuse("invalid_client", 401, { "WWW-Authenticate": 'Basic realm="Actual Bench"' });
    if (!isResource(client.address!, form.get("resource"))) return refuse("invalid_target");
    const grant = form.get("grant_type");
    if (grant !== "authorization_code" && grant !== "refresh_token") return refuse("unsupported_grant_type");
    const tokens = grant === "refresh_token" ? tradeRefresh(db, client, form.get("refresh_token") ?? "")
      : tradeCode(db, client, { code: form.get("code") ?? "", redirectUri: form.get("redirect_uri") ?? "", verifier: form.get("code_verifier") ?? "" });
    if (!tokens) return refuse("invalid_grant");
    return answer({ access_token: tokens.accessToken, token_type: "Bearer", expires_in: tokens.expiresIn, refresh_token: tokens.refreshToken, scope: SIGN_IN_SCOPE });
  } catch (error) {
    if (error instanceof BodyTooLargeError) return refuse("invalid_request", 413);
    if (error instanceof MissingBodyError) return refuse("invalid_request");
    logger.warn(`[mcp] a sign-in failed: ${error instanceof Error ? error.name : "unknown error"}`);
    return refuse("server_error", 500);
  }
}
