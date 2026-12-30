import { NextResponse } from "next/server";
import { aiUnavailableResponse, keepUse, openProvider, providerOffResponse } from "@/lib/ai/server/open";
import { testModel } from "@/lib/ai/server/model";
import { AppDbValidationError } from "@/lib/app-db/errors";
import { appDbErrorResponse, readJsonBody } from "@/lib/app-db/routeResponses";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** Asks the model one small question, without any budget data, to see that it answers and can use a tool. */
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const off = aiUnavailableResponse();
  if (off) return off;
  try {
    const body = (await readJsonBody(request)) as { model?: unknown } | null;
    const opened = openProvider((await params).id);
    if (!opened) return NextResponse.json({ error: "This AI provider no longer exists" }, { status: 404 });
    const switchedOff = providerOffResponse(opened.provider);
    if (switchedOff) return switchedOff;
    const model = typeof body?.model === "string" && body.model.trim() ? body.model.trim().slice(0, 200) : opened.provider.model;
    if (!model) throw new AppDbValidationError("Choose a model first");
    return NextResponse.json(await testModel(opened.provider, opened.apiKey, model, undefined, (use) => keepUse(opened.provider, model, new Date().toISOString(), use, false)));
  } catch (error) {
    return appDbErrorResponse(error);
  }
}
