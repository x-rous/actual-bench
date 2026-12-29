import { NextResponse } from "next/server";
import { aiUnavailableResponse } from "@/lib/ai/server/open";
import { changeAiSkills, listAiSkills } from "@/lib/app-db/aiSkillRepository";
import { getAppDb } from "@/lib/app-db/connection";
import { appDbErrorResponse, readJsonBody } from "@/lib/app-db/routeResponses";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const budgetOf = (request: Request) => new URL(request.url).searchParams.get("budgetSyncId") ?? "";

/** The skills of one budget: the ones Bench brings and the user's own. */
export function GET(request: Request) {
  const off = aiUnavailableResponse();
  if (off) return off;
  try {
    return NextResponse.json({ skills: listAiSkills(getAppDb(), budgetOf(request)) });
  } catch (error) {
    return appDbErrorResponse(error);
  }
}

export async function PATCH(request: Request) {
  const off = aiUnavailableResponse();
  if (off) return off;
  try {
    return NextResponse.json({ skills: changeAiSkills(getAppDb(), budgetOf(request), await readJsonBody(request)) });
  } catch (error) {
    return appDbErrorResponse(error);
  }
}
