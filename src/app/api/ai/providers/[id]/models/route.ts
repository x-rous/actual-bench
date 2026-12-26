import { NextResponse } from "next/server";
import { aiUnavailableResponse, openProvider, providerOffResponse } from "@/lib/ai/server/open";
import { describeAiError } from "@/lib/ai/server/errors";
import { listModels } from "@/lib/ai/server/model";
import { appDbErrorResponse } from "@/lib/app-db/routeResponses";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** The models a provider offers. */
export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const off = aiUnavailableResponse();
  if (off) return off;
  try {
    const opened = openProvider((await params).id);
    if (!opened) return NextResponse.json({ error: "This AI provider no longer exists" }, { status: 404 });
    const switchedOff = providerOffResponse(opened.provider);
    if (switchedOff) return switchedOff;
    try {
      return NextResponse.json({ models: await listModels(opened.provider, opened.apiKey) });
    } catch (error) {
      const { code, message } = describeAiError(error, opened.provider);
      return NextResponse.json({ error: message, code }, { status: 502 });
    }
  } catch (error) {
    return appDbErrorResponse(error);
  }
}
