import { NextResponse } from "next/server";
import { getAppDb } from "@/lib/app-db/connection";
import { deleteMcpClient, listMcpClients } from "@/lib/app-db/mcpClientRepository";
import { appDbErrorResponse } from "@/lib/app-db/routeResponses";
import { retireKeptWorker } from "@/lib/workers/keptWorkers";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** Disconnects an app: its token stops working at once, and the budget is closed if no other app uses it. */
export async function DELETE(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const db = getAppDb(), { id } = await params;
    const client = listMcpClients(db).find((c) => c.id === id);
    const deleted = deleteMcpClient(db, id);
    if (client && !listMcpClients(db).some((c) => c.connectionFingerprint === client.connectionFingerprint)) void retireKeptWorker(client.connectionFingerprint);
    return NextResponse.json({ deleted });
  } catch (error) {
    return appDbErrorResponse(error);
  }
}
