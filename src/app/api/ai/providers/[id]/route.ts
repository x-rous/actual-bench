import { NextResponse } from "next/server";
import { aiUnavailableResponse } from "@/lib/ai/server/open";
import { deleteAiProvider, updateAiProvider } from "@/lib/app-db/aiProviderRepository";
import { getAppDb } from "@/lib/app-db/connection";
import { appDbErrorResponse, readJsonBody } from "@/lib/app-db/routeResponses";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

type Context = { params: Promise<{ id: string }> };

export async function PATCH(request: Request, { params }: Context) {
  const off = aiUnavailableResponse();
  if (off) return off;
  try {
    const provider = updateAiProvider(getAppDb(), (await params).id, await readJsonBody(request));
    return provider ? NextResponse.json({ provider }) : NextResponse.json({ error: "This AI provider no longer exists" }, { status: 404 });
  } catch (error) {
    return appDbErrorResponse(error);
  }
}

/** Removes the provider and its key. Conversations stay. */
export async function DELETE(_request: Request, { params }: Context) {
  const off = aiUnavailableResponse();
  if (off) return off;
  try {
    deleteAiProvider(getAppDb(), (await params).id);
    return NextResponse.json({ ok: true });
  } catch (error) {
    return appDbErrorResponse(error);
  }
}
