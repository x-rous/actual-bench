import { NextResponse } from "next/server";
import { getAppDb } from "@/lib/app-db/connection";
import { appDbErrorResponse, readJsonBody } from "@/lib/app-db/routeResponses";
import {
  deleteAutomation,
  getAutomation,
  resumeAutomation,
  updateAutomation,
} from "@/lib/app-db/automationRepository";
import { stillHolds } from "@/lib/automation/editable";
import { isAutomationRunning } from "@/lib/automation/engine";
import { describeSchedule } from "@/lib/automation/schedule";

type RouteContext = { params: Promise<{ automationId: string }> };

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET(_request: Request, context: RouteContext) {
  try {
    const { automationId } = await context.params;
    const automation = getAutomation(getAppDb(), automationId);
    if (!automation) return NextResponse.json({ error: "Automation not found" }, { status: 404 });
    return NextResponse.json({
      automation: {
        ...automation,
        scheduleLabel: describeSchedule(automation),
        running: isAutomationRunning(automation),
      },
    });
  } catch (error) {
    return appDbErrorResponse(error);
  }
}

/** Refuses a write whose caller saw something else. Nothing runs between this and the write. */
function changedSince(db: ReturnType<typeof getAppDb>, automationId: string, expected: unknown) {
  const automation = expected === undefined ? null : getAutomation(db, automationId);
  return automation && !stillHolds(automation, expected)
    ? NextResponse.json({ error: "The automation was changed in the meantime." }, { status: 409 })
    : null;
}

/**
 * Edit an automation. `expected` holds what the caller saw, when it matters.
 * `resume: true` is handled separately from `enabled: true`
 * on purpose: resuming clears the auto-pause and the failure streak, which is a
 * decision the user is making about a broken automation, not a config edit.
 */
export async function PATCH(request: Request, context: RouteContext) {
  try {
    const { automationId } = await context.params;
    const db = getAppDb();
    const body = await readJsonBody(request);
    // `null` is valid JSON. Reading `resume` off it would throw before the
    // repository could validate anything, turning a bad request into a 500.
    if (typeof body !== "object" || body === null || Array.isArray(body)) {
      return NextResponse.json({ error: "Automation payload must be an object" }, { status: 400 });
    }
    const payload = body as Record<string, unknown>;

    if (payload.resume === true) {
      const resumed = resumeAutomation(db, automationId);
      if (!resumed) return NextResponse.json({ error: "Automation not found" }, { status: 404 });
      return NextResponse.json({ automation: resumed });
    }

    const changed = changedSince(db, automationId, payload.expected);
    if (changed) return changed;
    const automation = updateAutomation(db, automationId, payload);
    if (!automation) return NextResponse.json({ error: "Automation not found" }, { status: 404 });
    return NextResponse.json({ automation });
  } catch (error) {
    return appDbErrorResponse(error);
  }
}

/** A body is optional: `{ expected }` deletes only what the caller saw. */
export async function DELETE(request: Request, context: RouteContext) {
  try {
    const { automationId } = await context.params;
    const db = getAppDb(), body = request.headers.get("content-type")?.includes("application/json") ? await readJsonBody(request) : null;
    const changed = changedSince(db, automationId, (body as { expected?: unknown } | null)?.expected);
    if (changed) return changed;
    const deleted = deleteAutomation(db, automationId);
    if (!deleted) return NextResponse.json({ error: "Automation not found" }, { status: 404 });
    return new NextResponse(null, { status: 204 });
  } catch (error) {
    return appDbErrorResponse(error);
  }
}
