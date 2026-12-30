import { getAppDb } from "@/lib/app-db/connection";
import { resourceMetadata, signInAddress } from "@/lib/mcp/signIn";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** RFC 9728: where an app that has to sign in can do so. There is none until such an app is connected. */
export function GET(request: Request) {
  const address = signInAddress(getAppDb(), request.headers), headers = { "Cache-Control": "no-store" };
  return address ? Response.json(resourceMetadata(address), { headers }) : Response.json({ error: "not_found" }, { status: 404, headers });
}
