import { aiAvailable } from "@/lib/ai/server/open";
import { getAppDb } from "@/lib/app-db/connection";
import { clientOfToken } from "@/lib/app-db/mcpClientRepository";
import { BodyTooLargeError, readBoundedBody } from "@/lib/http/boundedBody";
import { logger } from "@/lib/logger";
import { isExpired } from "@/lib/mcp/clients";
import { answerMcp } from "@/lib/mcp/server";
import { resourceMetadataUrl, signInAddress } from "@/lib/mcp/signIn";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const MAX_BYTES = 1_000_000;

const refuse = (status: number, message: string, headers: Record<string, string> = {}) => Response.json({ jsonrpc: "2.0", id: null, error: { code: status === 401 ? -32001 : -32600, message } }, { status, headers });

/**
 * The MCP endpoint. It is outside the sign-in: a cookie means nothing here, only the token of a connected app does, or one it
 * got by signing in. An app without either is told where it can sign in, if one that does was set up. Apps are
 * programs, so a request made by a web page is refused whatever it carries.
 */
async function serve(request: Request): Promise<Response> {
  if (!aiAvailable()) return refuse(404, "Not available on this server.");
  if (request.headers.has("origin")) return refuse(403, "Web pages cannot use this address.");
  const token = /^Bearer\s+(\S+)$/i.exec(request.headers.get("authorization") ?? "")?.[1];
  try {
    const db = getAppDb(), client = token ? clientOfToken(db, token) : null;
    const address = client ? null : signInAddress(db, request.headers);
    if (!client) return refuse(401, "Connect with the access token of an app set up in Actual Bench, under AI Assistant, Settings.", { "WWW-Authenticate": `Bearer realm="Actual Bench"${address ? `, resource_metadata="${resourceMetadataUrl(address)}"${token ? ', error="invalid_token"' : ""}` : ""}` });
    if (isExpired(client)) return refuse(401, `The access of this app ended with ${client.expiresOn}. The user can connect it again in Actual Bench, under AI Assistant, Settings, Connected apps.`, { "WWW-Authenticate": 'Bearer realm="Actual Bench", error="invalid_token"' });
    if (request.method !== "POST") return refuse(405, "Method not allowed.", { Allow: "POST" });
    const body = await readBoundedBody(request, MAX_BYTES);
    return await answerMcp(new Request(request.url, { method: "POST", headers: request.headers, body: body as BodyInit }), client);
  } catch (error) {
    if (error instanceof BodyTooLargeError) return refuse(413, "The request is too large.");
    logger.warn(`[mcp] a request failed: ${error instanceof Error ? error.name : "unknown error"}`);
    return refuse(500, "Bench could not answer.");
  }
}

export { serve as GET, serve as POST, serve as DELETE };
