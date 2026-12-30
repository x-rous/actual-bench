import { NextResponse } from "next/server";
import { aiUnavailableResponse } from "@/lib/ai/server/open";
import { listAiUsage } from "@/lib/app-db/aiUsageRepository";
import { getAppDb } from "@/lib/app-db/connection";
import { appDbErrorResponse } from "@/lib/app-db/routeResponses";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** What the AI Assistant used, by month and model, over all budgets. */
export function GET() {
  const off = aiUnavailableResponse();
  if (off) return off;
  try {
    return NextResponse.json({ usage: listAiUsage(getAppDb()) });
  } catch (error) {
    return appDbErrorResponse(error);
  }
}
