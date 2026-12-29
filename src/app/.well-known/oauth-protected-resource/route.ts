import { GET as describe } from "./mcp/route";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** The same without the path, for apps that look here first. */
export const GET = describe;
