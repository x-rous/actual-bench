import { NextResponse } from "next/server";
import { aiUnavailableResponse } from "@/lib/ai/server/open";
import { CONVERSATION_MAX_BYTES } from "@/lib/ai/chatTypes";
import { deleteAiConversation, getAiConversation, saveAiConversation, updateAiConversation } from "@/lib/app-db/aiConversationRepository";
import { getAppDb } from "@/lib/app-db/connection";
import { AppDbValidationError } from "@/lib/app-db/errors";
import { appDbErrorResponse, readJsonBody } from "@/lib/app-db/routeResponses";
import { BodyTooLargeError, readBoundedBody } from "@/lib/http/boundedBody";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

type Context = { params: Promise<{ id: string }> };
const budgetOf = (request: Request) => new URL(request.url).searchParams.get("budgetSyncId") ?? "";

export async function GET(request: Request, { params }: Context) {
  const off = aiUnavailableResponse();
  if (off) return off;
  try {
    const conversation = getAiConversation(getAppDb(), budgetOf(request), (await params).id);
    return conversation ? NextResponse.json({ conversation }) : NextResponse.json({ error: "This conversation no longer exists" }, { status: 404 });
  } catch (error) {
    return appDbErrorResponse(error);
  }
}

export async function PUT(request: Request, { params }: Context) {
  const off = aiUnavailableResponse();
  if (off) return off;
  try {
    let body: unknown;
    try {
      body = JSON.parse(new TextDecoder().decode(await readBoundedBody(request, CONVERSATION_MAX_BYTES + 10_000)));
    } catch (error) {
      throw new AppDbValidationError(error instanceof BodyTooLargeError ? "This conversation is too long to save. Start a new one." : "Invalid JSON body");
    }
    const conversation = saveAiConversation(getAppDb(), budgetOf(request), (await params).id, body);
    return conversation ? NextResponse.json({ conversation }) : NextResponse.json({ error: "It was deleted." }, { status: 404 });
  } catch (error) {
    return appDbErrorResponse(error);
  }
}

/** Renames or pins it. */
export async function PATCH(request: Request, { params }: Context) {
  const off = aiUnavailableResponse();
  if (off) return off;
  try {
    const conversation = updateAiConversation(getAppDb(), budgetOf(request), (await params).id, await readJsonBody(request));
    return conversation ? NextResponse.json({ conversation }) : NextResponse.json({ error: "This conversation no longer exists" }, { status: 404 });
  } catch (error) {
    return appDbErrorResponse(error);
  }
}

export async function DELETE(request: Request, { params }: Context) {
  const off = aiUnavailableResponse();
  if (off) return off;
  try {
    deleteAiConversation(getAppDb(), budgetOf(request), (await params).id);
    return NextResponse.json({ ok: true });
  } catch (error) {
    return appDbErrorResponse(error);
  }
}
