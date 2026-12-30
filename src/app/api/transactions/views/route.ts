import { NextResponse } from "next/server";
import { getAppDb } from "@/lib/app-db/connection";
import { appDbErrorResponse, readJsonBody } from "@/lib/app-db/routeResponses";
import { deleteTransactionView, listTransactionViews, saveTransactionView } from "@/lib/app-db/transactionWorkspaceRepository";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const param = (request: Request, name: string) => new URL(request.url).searchParams.get(name) ?? "";

/** The saved views of the Transactions page of one budget. */
export function GET(request: Request) {
  try { return NextResponse.json({ views: listTransactionViews(getAppDb(), param(request, "budgetSyncId")) }); } catch (error) { return appDbErrorResponse(error); }
}

/** Saves a view; with `id`, the one that is there. */
export async function PUT(request: Request) {
  try { return NextResponse.json(saveTransactionView(getAppDb(), param(request, "budgetSyncId"), param(request, "id") || null, await readJsonBody(request))); } catch (error) { return appDbErrorResponse(error); }
}

export function DELETE(request: Request) {
  try { return NextResponse.json({ views: deleteTransactionView(getAppDb(), param(request, "budgetSyncId"), param(request, "id")) }); } catch (error) { return appDbErrorResponse(error); }
}
