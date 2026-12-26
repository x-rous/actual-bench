import { NextResponse } from "next/server";
import { z } from "zod";
import { aiUnavailableResponse } from "@/lib/ai/server/open";
import { claimAiChange, finishAiChange, getAiChange } from "@/lib/app-db/aiChangeRepository";
import { getAppDb } from "@/lib/app-db/connection";
import { AppDbValidationError } from "@/lib/app-db/errors";
import { appDbErrorResponse, readJsonBody } from "@/lib/app-db/routeResponses";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

type Context = { params: Promise<{ id: string }> };
const budgetOf = (request: Request) => new URL(request.url).searchParams.get("budgetSyncId") ?? "";
const gone = () => NextResponse.json({ error: "This change is not kept any more" }, { status: 404 });
const action = z.discriminatedUnion("action", [z.strictObject({ action: z.enum(["apply", "undo", "decline"]) }), z.strictObject({ action: z.literal("finish"), outcome: z.unknown() })]);

export async function GET(request: Request, { params }: Context) {
  const off = aiUnavailableResponse();
  if (off) return off;
  try {
    const change = getAiChange(getAppDb(), budgetOf(request), (await params).id);
    return change ? NextResponse.json({ change }) : gone();
  } catch (error) {
    return appDbErrorResponse(error);
  }
}

/** Takes a change up to apply or undo it, declines it, or records what came of it. The page does the writing, with its own connection. */
export async function POST(request: Request, { params }: Context) {
  const off = aiUnavailableResponse();
  if (off) return off;
  try {
    const parsed = action.safeParse(await readJsonBody(request)), db = getAppDb(), budget = budgetOf(request), { id } = await params;
    if (!parsed.success) throw new AppDbValidationError("Unknown action");
    const change = parsed.data.action === "finish" ? finishAiChange(db, budget, id, parsed.data.outcome) : claimAiChange(db, budget, id, parsed.data.action);
    return change ? NextResponse.json({ change }) : gone();
  } catch (error) {
    return appDbErrorResponse(error);
  }
}
