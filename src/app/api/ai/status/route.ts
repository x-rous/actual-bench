import { NextResponse } from "next/server";
import { benchStatus } from "@/lib/ai/server/benchStatus";
import { aiUnavailableResponse } from "@/lib/ai/server/open";
import { getAppDb } from "@/lib/app-db/connection";
import { appDbErrorResponse } from "@/lib/app-db/routeResponses";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** The automations, backups, syncs and open reconciliations of one budget, for the assistant and its briefing. */
export function GET(request: Request) {
  const off = aiUnavailableResponse();
  if (off) return off;
  const asked = new URL(request.url).searchParams, budgetSyncId = asked.get("budgetSyncId");
  if (!budgetSyncId) return NextResponse.json({ error: "budgetSyncId is required" }, { status: 400 });
  try {
    return NextResponse.json(benchStatus(getAppDb(), budgetSyncId, asked.get("connection")));
  } catch (error) {
    return appDbErrorResponse(error);
  }
}
