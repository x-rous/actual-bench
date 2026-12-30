import { NextResponse } from "next/server";
import { getAppDb } from "@/lib/app-db/connection";
import { appDbErrorResponse, readJsonBody } from "@/lib/app-db/routeResponses";
import { addTransactionHistory, clearTransactionHistory, listTransactionHistory, markTransactionHistoryUndone } from "@/lib/app-db/transactionWorkspaceRepository";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const param = (request: Request, name: string) => new URL(request.url).searchParams.get(name) ?? "";

/** What was changed from the Transactions page, with `entryId` only what touched that entry. */
export function GET(request: Request) {
  try { return NextResponse.json({ history: listTransactionHistory(getAppDb(), param(request, "budgetSyncId"), param(request, "entryId") || null) }); } catch (error) { return appDbErrorResponse(error); }
}

export async function POST(request: Request) {
  try { return NextResponse.json({ record: addTransactionHistory(getAppDb(), param(request, "budgetSyncId"), await readJsonBody(request)) }); } catch (error) { return appDbErrorResponse(error); }
}

/** Marks a change as taken back. */
export function PATCH(request: Request) {
  try { markTransactionHistoryUndone(getAppDb(), param(request, "budgetSyncId"), param(request, "id")); return NextResponse.json({ ok: true }); } catch (error) { return appDbErrorResponse(error); }
}

export function DELETE(request: Request) {
  try { clearTransactionHistory(getAppDb(), param(request, "budgetSyncId")); return NextResponse.json({ history: [] }); } catch (error) { return appDbErrorResponse(error); }
}
