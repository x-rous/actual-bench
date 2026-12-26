import { NextResponse } from "next/server";
import { aiAvailable, aiUnavailableResponse } from "@/lib/ai/server/open";
import { createAiProvider, listAiProviders } from "@/lib/app-db/aiProviderRepository";
import { getAppDb } from "@/lib/app-db/connection";
import { appDbErrorResponse, readJsonBody } from "@/lib/app-db/routeResponses";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** The connected AI providers, without their keys. `available: false` where AI is switched off, so the page can hide it. */
export function GET() {
  if (!aiAvailable()) return NextResponse.json({ available: false, providers: [] });
  try {
    return NextResponse.json({ available: true, providers: listAiProviders(getAppDb()) });
  } catch (error) {
    return appDbErrorResponse(error);
  }
}

export async function POST(request: Request) {
  const off = aiUnavailableResponse();
  if (off) return off;
  try {
    return NextResponse.json({ provider: createAiProvider(getAppDb(), await readJsonBody(request)) }, { status: 201 });
  } catch (error) {
    return appDbErrorResponse(error);
  }
}
