import { NextResponse } from "next/server";
import { aiUnavailableResponse } from "@/lib/ai/server/open";
import { addAiPin, listAiPins, removeAiPin } from "@/lib/app-db/aiPinRepository";
import { getAppDb } from "@/lib/app-db/connection";
import { appDbErrorResponse, readJsonBody } from "@/lib/app-db/routeResponses";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const param = (request: Request, name: string) => new URL(request.url).searchParams.get(name) ?? "";

/** The lookups pinned to the Overview of one budget. Only what is looked up is kept here; the page reads the figures. */
export function GET(request: Request) {
  const off = aiUnavailableResponse();
  if (off) return off;
  try {
    return NextResponse.json({ pins: listAiPins(getAppDb(), param(request, "budgetSyncId")) });
  } catch (error) {
    return appDbErrorResponse(error);
  }
}

export async function POST(request: Request) {
  const off = aiUnavailableResponse();
  if (off) return off;
  try {
    return NextResponse.json({ pins: addAiPin(getAppDb(), param(request, "budgetSyncId"), await readJsonBody(request)) });
  } catch (error) {
    return appDbErrorResponse(error);
  }
}

export function DELETE(request: Request) {
  const off = aiUnavailableResponse();
  if (off) return off;
  try {
    return NextResponse.json({ pins: removeAiPin(getAppDb(), param(request, "budgetSyncId"), param(request, "id")) });
  } catch (error) {
    return appDbErrorResponse(error);
  }
}
