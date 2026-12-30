import { getAppDb } from "@/lib/app-db/connection";
import { serverMetadata, signInAddress } from "@/lib/mcp/signIn";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** RFC 8414: how to sign in. There is none until an app that signs in is connected. */
export function GET(request: Request) {
  const address = signInAddress(getAppDb(), request.headers), headers = { "Cache-Control": "no-store" };
  return address ? Response.json(serverMetadata(address), { headers }) : Response.json({ error: "not_found" }, { status: 404, headers });
}
