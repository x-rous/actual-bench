import { NextResponse } from "next/server";
import { getAppDb } from "@/lib/app-db/connection";
import { listMcpCalls } from "@/lib/app-db/mcpClientRepository";
import { appDbErrorResponse } from "@/lib/app-db/routeResponses";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** The latest calls of one connected app: when, which tool, and whether it worked. */
export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    return NextResponse.json({ calls: listMcpCalls(getAppDb(), (await params).id) }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return appDbErrorResponse(error);
  }
}
