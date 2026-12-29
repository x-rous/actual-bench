import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { AppSignIn } from "@/features/ai-assistant/components/AppSignIn";
import { getAppDb } from "@/lib/app-db/connection";
import { listSyncCredentialMeta } from "@/lib/credentials/unattendedCredentials";
import { readSignInRequest } from "@/lib/mcp/signIn";

export const dynamic = "force-dynamic";

export const metadata: Metadata = { title: "Let an app sign in - Actual Bench" };

/** The authorization endpoint for apps that sign in (OAuth). Behind Bench's own sign-in: `proxy.ts` sends a signed-out visitor there first. */
export default async function AuthorizePage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const query = new URLSearchParams(Object.entries(await searchParams).flatMap(([key, value]) => (value === undefined ? [] : [value].flat().map((v) => [key, v]))));
  const db = getAppDb(), asked = readSignInRequest(db, query);
  if (asked.kind === "invalid") return <AppSignIn problem={asked.message} />;
  if (asked.kind === "refuse") redirect(asked.url);
  const budget = listSyncCredentialMeta(db).find((b) => b.connectionFingerprint === asked.client.connectionFingerprint);
  if (!budget) return <AppSignIn problem="The budget of this app is no longer enrolled. Enrol it again under AI Assistant, Settings, Connected apps." />;
  return <AppSignIn label={asked.client.label} budget={budget.label || budget.budgetSyncId} access={asked.client.access} query={query.toString()} />;
}
