import { NextResponse } from "next/server";
import { getAppDb } from "@/lib/app-db/connection";
import { appDbErrorResponse, readJsonBody } from "@/lib/app-db/routeResponses";
import { decideTransactionFinding, listTransactionDecisions, reopenTransactionFindings } from "@/lib/app-db/transactionWorkspaceRepository";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const param = (request: Request, name: string) => new URL(request.url).searchParams.get(name) ?? "";

/** What was decided about the findings of one budget. The findings themselves are worked out in the browser and not kept. */
export function GET(request: Request) {
  try { return NextResponse.json({ decisions: listTransactionDecisions(getAppDb(), param(request, "budgetSyncId")) }); } catch (error) { return appDbErrorResponse(error); }
}

export async function PUT(request: Request) {
  try { return NextResponse.json({ decisions: decideTransactionFinding(getAppDb(), param(request, "budgetSyncId"), await readJsonBody(request)) }); } catch (error) { return appDbErrorResponse(error); }
}

/** Opens one finding again, or all of them without a key. */
export function DELETE(request: Request) {
  try { return NextResponse.json({ decisions: reopenTransactionFindings(getAppDb(), param(request, "budgetSyncId"), param(request, "key") || null) }); } catch (error) { return appDbErrorResponse(error); }
}
