import { NextResponse, type NextRequest } from "next/server";
import { getAppDb } from "@/lib/app-db/connection";
import { AppDbValidationError } from "@/lib/app-db/errors";
import { appDbErrorResponse } from "@/lib/app-db/routeResponses";
import { ARCHIVE_LIMITS } from "@/lib/backup/verify";
import { confirmOwner } from "@/lib/benchData/confirmOwner";
import { importBenchData } from "@/lib/benchData/transfer";
import { enrolmentInProgress } from "@/lib/credentials/enrolments";
import { BodyTooLargeError, MissingBodyError, declaredLengthExceeds, readBoundedBody } from "@/lib/http/boundedBody";
import { clearSessionCookie } from "@/lib/connectionVault/cookies";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** The export, bounded like a backup archive, plus room for the form around it. */
const MAX_REQUEST_BYTES = ARCHIVE_LIMITS.maxArchiveBytes + 64 * 1024;

async function readForm(request: NextRequest): Promise<FormData> {
  if (!(request.headers.get("content-type") ?? "").toLowerCase().includes("multipart/form-data")) {
    throw new AppDbValidationError("Send the export as a file upload.");
  }
  if (declaredLengthExceeds(request, MAX_REQUEST_BYTES)) {
    throw new AppDbValidationError(new BodyTooLargeError(MAX_REQUEST_BYTES).message);
  }
  try {
    const body = await readBoundedBody(request, MAX_REQUEST_BYTES);
    return await new Request(request.url, { method: "POST", headers: request.headers, body }).formData();
  } catch (error) {
    if (error instanceof BodyTooLargeError || error instanceof MissingBodyError) {
      throw new AppDbValidationError(error.message);
    }
    throw error;
  }
}

/**
 * Replace everything this install holds with an export from another (#513).
 * Multipart: `file`, `passphrase` (the file's), `password` (this install's
 * Bench password, to confirm the owner). Answers with what to check next, and
 * signs this browser out: the password is now the exported install's.
 */
export async function POST(request: NextRequest) {
  try {
    const form = await readForm(request);
    const db = getAppDb();
    const refused = confirmOwner(db, request.headers, form.get("password"));
    if (refused) return refused;

    const file = form.get("file");
    const passphrase = form.get("passphrase");
    if (!(file instanceof File) || file.size === 0) {
      return NextResponse.json({ error: "Choose the exported file." }, { status: 400 });
    }
    if (typeof passphrase !== "string" || !passphrase) {
      return NextResponse.json({ error: "Enter the file's passphrase." }, { status: 400 });
    }

    const summary = importBenchData(db, { bytes: new Uint8Array(await file.arrayBuffer()), passphrase, enrolmentInProgress });
    const response = NextResponse.json({ summary });
    clearSessionCookie(request, response);
    return response;
  } catch (error) {
    return appDbErrorResponse(error);
  }
}
