import { NextResponse } from "next/server";
import type { SqliteDatabase } from "@/lib/app-db/types";
import { isPassphraseSet, verifyPassphrase } from "@/lib/connectionVault/passphrase";
import {
  recordUnlockFailure,
  recordUnlockSuccess,
  throttleClientKey,
  unlockRetryAfterMs,
} from "@/lib/connectionVault/throttle";

/**
 * Exporting hands over everything Bench holds, and importing replaces it, so
 * both ask for Bench's password again even in a signed-in session: a browser
 * left open is not the owner. Counted with sign-in's own throttle. With no
 * password set there is nothing to ask for.
 *
 * Returns the response to send when the check fails, or null when it passes.
 */
export function confirmOwner(
  db: SqliteDatabase,
  headers: { get(name: string): string | null },
  password: unknown
): NextResponse | null {
  if (!isPassphraseSet(db)) return null;
  const client = throttleClientKey(headers);
  const retryMs = unlockRetryAfterMs(client);
  if (retryMs > 0) {
    return NextResponse.json(
      { error: "Too many attempts. Try again later." },
      { status: 429, headers: { "Retry-After": String(Math.ceil(retryMs / 1000)) } }
    );
  }
  if (typeof password !== "string" || !password) {
    return NextResponse.json({ error: "Enter your Actual Bench password." }, { status: 400 });
  }
  if (!verifyPassphrase(db, password)) {
    recordUnlockFailure(client);
    return NextResponse.json({ error: "Incorrect Actual Bench password." }, { status: 401 });
  }
  recordUnlockSuccess(client);
  return null;
}
