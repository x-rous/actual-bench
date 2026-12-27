import { NextResponse } from "next/server";
import { aiUnavailableResponse } from "@/lib/ai/server/open";
import { readAiMemory, saveAiMemory } from "@/lib/app-db/aiMemoryRepository";
import { getAppDb } from "@/lib/app-db/connection";
import { appDbErrorResponse, readJsonBody } from "@/lib/app-db/routeResponses";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const budgetOf = (request: Request) => new URL(request.url).searchParams.get("budgetSyncId") ?? "";

/** What the assistant should know about one budget, and the user's saved questions. */
export function GET(request: Request) {
  const off = aiUnavailableResponse();
  if (off) return off;
  try {
    return NextResponse.json(readAiMemory(getAppDb(), budgetOf(request)));
  } catch (error) {
    return appDbErrorResponse(error);
  }
}

export async function PATCH(request: Request) {
  const off = aiUnavailableResponse();
  if (off) return off;
  try {
    return NextResponse.json(saveAiMemory(getAppDb(), budgetOf(request), await readJsonBody(request)));
  } catch (error) {
    return appDbErrorResponse(error);
  }
}
