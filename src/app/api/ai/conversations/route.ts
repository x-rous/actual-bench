import { NextResponse } from "next/server";
import { aiUnavailableResponse } from "@/lib/ai/server/open";
import { conversationOfChange, deleteAllAiConversations, listAiConversations, searchAiConversations } from "@/lib/app-db/aiConversationRepository";
import { getAppDb } from "@/lib/app-db/connection";
import { appDbErrorResponse } from "@/lib/app-db/routeResponses";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const budgetOf = (request: Request) => new URL(request.url).searchParams.get("budgetSyncId") ?? "";

/** The saved conversations of one budget, without their messages; with `search`, the ones that say it; with `change`, the one a change was prepared in. */
export async function GET(request: Request) {
  const off = aiUnavailableResponse();
  if (off) return off;
  try {
    const params = new URL(request.url).searchParams, search = params.get("search"), change = params.get("change");
    if (change !== null) return NextResponse.json({ conversation: await conversationOfChange(getAppDb(), budgetOf(request), change) });
    if (search !== null) return NextResponse.json({ found: await searchAiConversations(getAppDb(), budgetOf(request), search) });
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
