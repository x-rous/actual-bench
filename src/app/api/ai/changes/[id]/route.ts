import { NextResponse } from "next/server";
import { z } from "zod";
import { aiUnavailableResponse } from "@/lib/ai/server/open";
import { MAX_ITEMS } from "@/lib/ai/changes/types";
import { claimAiChange, endAiChange, finishAiChange, getAiChange, reportAiChange } from "@/lib/app-db/aiChangeRepository";
import { getAppDb } from "@/lib/app-db/connection";
import { AppDbValidationError } from "@/lib/app-db/errors";
import { appDbErrorResponse, readJsonBody } from "@/lib/app-db/routeResponses";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

type Context = { params: Promise<{ id: string }> };
const budgetOf = (request: Request) => new URL(request.url).searchParams.get("budgetSyncId") ?? "";
const gone = () => NextResponse.json({ error: "This change is not kept any more" }, { status: 404 });
const lineAt = z.number().int().min(0).max(MAX_ITEMS), id = z.string().min(1).max(100).nullable().optional(), text = z.string().max(5000);
const choice = z.strictObject({ left: z.array(lineAt).max(MAX_ITEMS).optional(), picks: z.array(z.strictObject({ at: lineAt, categoryId: id, payeeId: id, what: text.max(1000), now: text.nullable(), next: text.nullable() })).max(MAX_ITEMS).optional() });
const action = z.discriminatedUnion("action", [z.strictObject({ action: z.literal("release"), run: z.string().max(40) }), z.strictObject({ action: z.literal("apply"), choice: choice.optional() }), z.strictObject({ action: z.enum(["undo", "decline"]) }), z.strictObject({ action: z.literal("finish"), outcome: z.unknown(), run: z.string().max(40) }), z.strictObject({ action: z.literal("progress"), run: z.string().max(40), progress: z.unknown().optional() })]);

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

/** Takes a change up to apply or undo it, declines it, or records how far it is and what came of it. The page does the writing, with its own connection. */
export async function POST(request: Request, { params }: Context) {
  const off = aiUnavailableResponse();
  if (off) return off;
  try {
    const parsed = action.safeParse(await readJsonBody(request)), db = getAppDb(), budget = budgetOf(request), { id } = await params;
    if (!parsed.success) throw new AppDbValidationError("Unknown action");
    if (parsed.data.action === "progress") return NextResponse.json({ kept: reportAiChange(db, budget, id, parsed.data.run, parsed.data.progress) });
    const change = parsed.data.action === "release" ? endAiChange(db, budget, id, parsed.data.run) : parsed.data.action === "finish" ? finishAiChange(db, budget, id, parsed.data.outcome, parsed.data.run) : claimAiChange(db, budget, id, parsed.data.action, undefined, parsed.data.action === "apply" ? parsed.data.choice : undefined);
    return change ? NextResponse.json({ change }) : gone();
  } catch (error) {
    return appDbErrorResponse(error);
  }
}
