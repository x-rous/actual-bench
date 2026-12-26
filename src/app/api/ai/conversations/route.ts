import { NextResponse } from "next/server";
import { aiUnavailableResponse } from "@/lib/ai/server/open";
import { deleteAllAiConversations, listAiConversations } from "@/lib/app-db/aiConversationRepository";
import { getAppDb } from "@/lib/app-db/connection";
import { appDbErrorResponse } from "@/lib/app-db/routeResponses";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const budgetOf = (request: Request) => new URL(request.url).searchParams.get("budgetSyncId") ?? "";

/** The saved conversations of one budget, without their messages. */
export function GET(request: Request) {
  const off = aiUnavailableResponse();
  if (off) return off;
  try {
    return NextResponse.json({ conversations: listAiConversations(getAppDb(), budgetOf(request)) });
  } catch (error) {
    return appDbErrorResponse(error);
  }
}

/** Deletes every saved conversation of one budget. */
export function DELETE(request: Request) {
  const off = aiUnavailableResponse();
  if (off) return off;
  try {
    return NextResponse.json({ deleted: deleteAllAiConversations(getAppDb(), budgetOf(request)) });
  } catch (error) {
    return appDbErrorResponse(error);
  }
}
