import { NextResponse } from "next/server";
import { getAiProvider } from "@/lib/app-db/aiProviderRepository";
import { getAppDb } from "@/lib/app-db/connection";
import { getAiProviderKey } from "@/lib/credentials/aiProviderSecrets";
import type { AiProvider } from "../providers";

/** AI is off where Bench is not one person's own server: the public demo and Vercel previews, which have no sign-in and nowhere to keep a key. */
export function aiAvailable(env: Record<string, string | undefined> = process.env): boolean {
  return env.DEMO_MODE !== "1" && !env.VERCEL;
}

/** The answer of every AI route while AI is off, or null when it is on. */
export function aiUnavailableResponse(): NextResponse | null {
  return aiAvailable() ? null : NextResponse.json({ error: "The AI Assistant is not available on this server.", code: "AI_UNAVAILABLE" }, { status: 404 });
}

/** A saved provider with its key, for a request made here on the server. Never put the result in a response. */
export function openProvider(id: string): { provider: AiProvider; apiKey: string | null } | null {
  const db = getAppDb();
  const provider = getAiProvider(db, id);
  return provider ? { provider, apiKey: provider.hasKey ? getAiProviderKey(db, id) : null } : null;
}

/** Nothing is sent to a provider that is switched off, whichever page still has it selected. */
export const providerOffResponse = (provider: AiProvider) =>
  provider.enabled ? null : NextResponse.json({ error: `${provider.label} is switched off. Switch it on in the AI Assistant's settings, or choose another model.` }, { status: 409 });
