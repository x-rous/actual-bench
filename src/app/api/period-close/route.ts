import { NextResponse } from "next/server";
import { getAppDb } from "@/lib/app-db/connection";
import { changePeriodClose, readPeriodClose } from "@/lib/app-db/periodCloseRepository";
import { appDbErrorResponse, readJsonBody } from "@/lib/app-db/routeResponses";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const param = (request: Request, name: string) => new URL(request.url).searchParams.get(name) ?? "";

/** What Bench keeps about one month of one budget. The checks themselves are worked out in the browser from Actual. */
export function GET(request: Request) {
  try { return NextResponse.json(readPeriodClose(getAppDb(), param(request, "budgetSyncId"), param(request, "month"))); } catch (error) { return appDbErrorResponse(error); }
}

export async function POST(request: Request) {
  try { return NextResponse.json(changePeriodClose(getAppDb(), param(request, "budgetSyncId"), await readJsonBody(request))); } catch (error) { return appDbErrorResponse(error); }
}
