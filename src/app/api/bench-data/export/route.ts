import { NextResponse, type NextRequest } from "next/server";
import { getAppDb } from "@/lib/app-db/connection";
import { AppDbValidationError } from "@/lib/app-db/errors";
import { appDbErrorResponse } from "@/lib/app-db/routeResponses";
import { BodyTooLargeError, MissingBodyError, declaredLengthExceeds, readBoundedBody } from "@/lib/http/boundedBody";
import { confirmOwner } from "@/lib/benchData/confirmOwner";
import { exportBenchData } from "@/lib/benchData/transfer";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** Two short strings: anything larger is refused before it is parsed, and before the password check. */
const MAX_BODY_BYTES = 64 * 1024;

async function readBody(request: NextRequest): Promise<{ passphrase?: unknown; password?: unknown } | null> {
  if (declaredLengthExceeds(request, MAX_BODY_BYTES)) {
    throw new AppDbValidationError(new BodyTooLargeError(MAX_BODY_BYTES).message);
  }
  let text: string;
  try {
    text = new TextDecoder().decode(await readBoundedBody(request, MAX_BODY_BYTES));
  } catch (error) {
    if (error instanceof BodyTooLargeError || error instanceof MissingBodyError) {
      throw new AppDbValidationError(error.message);
    }
    throw error;
  }
  try {
    const parsed = JSON.parse(text) as unknown;
    return parsed && typeof parsed === "object" ? (parsed as { passphrase?: unknown; password?: unknown }) : null;
  } catch {
    throw new AppDbValidationError("Invalid JSON body");
  }
}

/**
 * Download everything this install holds as one encrypted file, to import into
 * another install (#513). Body: `{ passphrase, password }`: the passphrase the
 * file is encrypted with, and Bench's own password to confirm the owner.
 */
export async function POST(request: NextRequest) {
  try {
    const body = await readBody(request);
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
