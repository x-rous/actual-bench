import { NextResponse } from "next/server";
import { aiUnavailableResponse } from "@/lib/ai/server/open";
import { CHANGE_MAX_BYTES, clearAiChanges, countPendingChanges, countWaitingChanges, listAiChanges, saveAiChange } from "@/lib/app-db/aiChangeRepository";
import { getAppDb } from "@/lib/app-db/connection";
import { AppDbValidationError } from "@/lib/app-db/errors";
import { appDbErrorResponse } from "@/lib/app-db/routeResponses";
import { BodyTooLargeError, readBoundedBody } from "@/lib/http/boundedBody";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const query = (request: Request) => new URL(request.url).searchParams;
/** The latest changes of a conversation that a new one is compared with. */
const MOST_EARLIER = 20;
const budgetOf = (request: Request) => query(request).get("budgetSyncId") ?? "";

/** The changes prepared for one budget, `limit` of them. With `count`, only how many wait: `waiting` are suggestions of apps, `pending` all of them. */
export function GET(request: Request) {
  const off = aiUnavailableResponse();
  if (off) return off;
  try {
    const counts = { waiting: countWaitingChanges(getAppDb(), budgetOf(request)), pending: countPendingChanges(getAppDb(), budgetOf(request)) };
    return NextResponse.json(query(request).has("count") ? counts : { ...counts, changes: listAiChanges(getAppDb(), budgetOf(request), Number(query(request).get("limit")) || undefined) });
  } catch (error) {
    return appDbErrorResponse(error);
  }
}

/** Keeps a change the AI Assistant prepared. Nothing is written to the budget. */
export async function POST(request: Request) {
  const off = aiUnavailableResponse();
  if (off) return off;
  try {
    let plan: unknown;
    try {
      plan = JSON.parse(new TextDecoder().decode(await readBoundedBody(request, CHANGE_MAX_BYTES + 10_000)));
    } catch (error) {
      throw new AppDbValidationError(error instanceof BodyTooLargeError ? "This change is too large. Prepare it in parts." : "Invalid JSON body");
    }
    return NextResponse.json({ change: saveAiChange(getAppDb(), budgetOf(request), plan, null, query(request).getAll("earlier").slice(-MOST_EARLIER)) }, { status: 201 });
  } catch (error) {
    return appDbErrorResponse(error);
  }
}

/** Forgets the changes that are over. */
export function DELETE(request: Request) {
  const off = aiUnavailableResponse();
  if (off) return off;
  try {
    return NextResponse.json({ deleted: clearAiChanges(getAppDb(), budgetOf(request)) });
  } catch (error) {
    return appDbErrorResponse(error);
  }
}
