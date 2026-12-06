import { NextResponse, type NextRequest } from "next/server";
import { getAppDb } from "@/lib/app-db/connection";
import { appDbErrorResponse, readJsonBody } from "@/lib/app-db/routeResponses";
import { confirmOwner } from "@/lib/benchData/confirmOwner";
import { exportBenchData } from "@/lib/benchData/transfer";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/**
 * Download everything this install holds as one encrypted file, to import into
 * another install (#513). Body: `{ passphrase, password }`: the passphrase the
 * file is encrypted with, and Bench's own password to confirm the owner.
 */
export async function POST(request: NextRequest) {
  try {
    const body = (await readJsonBody(request)) as { passphrase?: unknown; password?: unknown } | null;
    const db = getAppDb();
    const refused = confirmOwner(db, request.headers, body?.password);
    if (refused) return refused;
    if (typeof body?.passphrase !== "string") {
      return NextResponse.json({ error: "Choose a passphrase for the file." }, { status: 400 });
    }

    const { bytes, fileName } = exportBenchData(db, { passphrase: body.passphrase });
    return new NextResponse(new Uint8Array(bytes), {
      headers: {
        "Content-Type": "application/octet-stream",
        "Content-Disposition": `attachment; filename="${fileName}"`,
        "Content-Length": String(bytes.length),
        "Cache-Control": "no-store",
      },
    });
  } catch (error) {
    return appDbErrorResponse(error);
  }
}
