import { NextResponse } from "next/server";
import { aiAvailable, aiUnavailableResponse } from "@/lib/ai/server/open";
import { getAppDb } from "@/lib/app-db/connection";
import { AppDbValidationError } from "@/lib/app-db/errors";
import { createMcpClient, listMcpClients } from "@/lib/app-db/mcpClientRepository";
import { appDbErrorResponse, readJsonBody } from "@/lib/app-db/routeResponses";
import { hasSyncCredential, listSyncCredentialMeta } from "@/lib/credentials/unattendedCredentials";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** The connected AI apps, each with the name of its budget; never a token. */
export function GET() {
  if (!aiAvailable()) return NextResponse.json({ clients: [] });
  try {
    const db = getAppDb(), budgets = new Map(listSyncCredentialMeta(db).map((b) => [b.connectionFingerprint, b]));
    return NextResponse.json({ clients: listMcpClients(db).map((c) => { const b = budgets.get(c.connectionFingerprint); return { ...c, budget: b ? b.label || b.budgetSyncId : null }; }) });
  } catch (error) {
    return appDbErrorResponse(error);
  }
}

/** Connects an app. The answer holds its token, for the only time. */
export async function POST(request: Request) {
  const off = aiUnavailableResponse();
  if (off) return off;
  try {
    const db = getAppDb(), body = await readJsonBody(request);
    const fingerprint = (body as { connectionFingerprint?: unknown } | null)?.connectionFingerprint;
    if (typeof fingerprint !== "string" || !hasSyncCredential(db, fingerprint)) throw new AppDbValidationError("Enrol this budget first, so the server can open it for the app.");
    return NextResponse.json(createMcpClient(db, body), { status: 201, headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return appDbErrorResponse(error);
  }
}
