import { NextResponse } from "next/server";
import { z } from "zod";
import { getAppDb } from "@/lib/app-db/connection";
import { AppDbValidationError } from "@/lib/app-db/errors";
import { giveCode } from "@/lib/app-db/mcpSignInRepository";
import { appDbErrorResponse, readJsonBody } from "@/lib/app-db/routeResponses";
import { answerUrl, readSignInRequest } from "@/lib/mcp/signIn";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const input = z.object({ query: z.string().max(10_000), allow: z.boolean() });

/** The user's answer on the sign-in page of an app. Behind Bench's own sign-in, and refused from other sites, as every API route. */
export async function POST(request: Request) {
  try {
    const parsed = input.safeParse(await readJsonBody(request));
    if (!parsed.success) throw new AppDbValidationError("Invalid answer");
    const db = getAppDb(), asked = readSignInRequest(db, new URLSearchParams(parsed.data.query));
    if (asked.kind === "invalid") throw new AppDbValidationError(asked.message);
    const url = asked.kind === "refuse" ? asked.url
      : answerUrl(asked.client, asked.redirectUri, asked.state, parsed.data.allow ? { code: giveCode(db, asked.client.id, asked.redirectUri, asked.challenge) } : { error: "access_denied" });
    return NextResponse.json({ url }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return appDbErrorResponse(error);
  }
}
