import { NextResponse } from "next/server";
import { aiUnavailableResponse, keepUse, openProvider, providerOffResponse } from "@/lib/ai/server/open";
import { CHAT_MAX_BYTES, chatRequest, chatResponse } from "@/lib/ai/server/chat";
import { languageModel } from "@/lib/ai/server/model";
import { readAiMemory } from "@/lib/app-db/aiMemoryRepository";
import { listAiSkills } from "@/lib/app-db/aiSkillRepository";
import { getAppDb } from "@/lib/app-db/connection";
import { AppDbValidationError } from "@/lib/app-db/errors";
import { appDbErrorResponse } from "@/lib/app-db/routeResponses";
import { BodyTooLargeError, readBoundedBody } from "@/lib/http/boundedBody";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

async function readChat(request: Request) {
  let body: unknown;
  try {
    body = JSON.parse(new TextDecoder().decode(await readBoundedBody(request, CHAT_MAX_BYTES)));
  } catch (error) {
    throw new AppDbValidationError(error instanceof BodyTooLargeError ? "This conversation is too long. Start a new one." : "Invalid JSON body");
  }
  const parsed = chatRequest.safeParse(body);
  if (!parsed.success) throw new AppDbValidationError("The question could not be read");
  return parsed.data;
}

/** One model step of the AI Assistant, streamed. The key is added here; the budget is read in the browser. */
export async function POST(request: Request) {
  const off = aiUnavailableResponse();
  if (off) return off;
  try {
    const input = await readChat(request);
    const opened = openProvider(input.providerId);
    if (!opened) return NextResponse.json({ error: "This AI provider no longer exists. Choose another one in the AI Assistant's settings." }, { status: 404 });
    const switchedOff = providerOffResponse(opened.provider);
    if (switchedOff) return switchedOff;
    // Changed in another tab, also between two steps of one answer: nothing goes to an address nobody agreed to.
    if (input.baseUrl !== opened.provider.baseUrl) return NextResponse.json({ error: `The address of ${opened.provider.label} was changed. Reload the page and ask again.` }, { status: 409 });
    const db = getAppDb();
    return await chatResponse({ ...input, facts: readAiMemory(db, input.budgetSyncId).facts, skills: input.runsSkill ? [] : listAiSkills(db, input.budgetSyncId), onUse: (use, isQuestion) => keepUse(opened.provider, input.model, input.sentOn ?? input.today, use, isQuestion) }, opened.provider, languageModel(opened.provider, opened.apiKey, input.model), request.signal);
  } catch (error) {
    return appDbErrorResponse(error);
  }
}
