import type { SqliteDatabase } from "@/lib/app-db/types";
import { deleteSecret, getSecret, hasSecret, putSecret, secretRefs, type SecretAccess } from "./store";

/**
 * The API keys of AI providers, in the operator domain: a request to a provider is made by the server. Only this module opens
 * them, and nothing here returns one to a route's response.
 *
 * Node-only; must never be imported into client code.
 */
const OPERATOR: SecretAccess = { domain: "operator" };

export function putAiProviderKey(db: SqliteDatabase, providerId: string, apiKey: string, label: string): void {
  putSecret(db, OPERATOR, { ref: secretRefs.aiProvider(providerId), kind: "ai-provider", plaintext: apiKey, label });
}

export function getAiProviderKey(db: SqliteDatabase, providerId: string): string | null {
  return getSecret(db, OPERATOR, secretRefs.aiProvider(providerId))?.plaintext ?? null;
}

export function hasAiProviderKey(db: SqliteDatabase, providerId: string): boolean {
  return hasSecret(db, "operator", secretRefs.aiProvider(providerId));
}

export function deleteAiProviderKey(db: SqliteDatabase, providerId: string): void {
  deleteSecret(db, "operator", secretRefs.aiProvider(providerId));
}
