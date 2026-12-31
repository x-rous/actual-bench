/**
 * Typed API functions for the Tags entity.
 * Available since Actual Budget v26.3.0.
 *
 * Note: the API field for the tag label is "tag" (not "name").
 * Normalization maps raw.tag → Tag.name for internal consistency.
 */

import { apiRequest } from "./client";
import type { ConnectionInstance } from "@/store/connection";
import type { ApiTag, ApiTagInput, ApiListResponse, ApiSingleResponse } from "@/types/api";
import type { Tag } from "@/types/entities";

// ─── Normalization ────────────────────────────────────────────────────────────

export function normalizeTag(raw: ApiTag): Tag {
  return {
    id: raw.id,
    name: raw.tag,
    color: raw.color ?? undefined,
    description: raw.description ?? undefined,
  };
}

/** Only the fields given: a change of color or description alone must not send a name, or Actual would blank it. */
function denormalizeTag(tag: Partial<Pick<Tag, "name" | "color" | "description">>): Partial<ApiTagInput> {
  const input: Partial<ApiTagInput> = {};
  if (tag.name !== undefined) input.tag = tag.name;
  if ("color" in tag) input.color = tag.color ?? null;
  if ("description" in tag) input.description = tag.description ?? null;
  return input;
}

// ─── API functions ────────────────────────────────────────────────────────────

export async function getTags(connection: ConnectionInstance): Promise<Tag[]> {
  const response = await apiRequest<ApiListResponse<ApiTag>>(connection, "/tags");
  return response.data.map(normalizeTag);
}

export async function createTag(
  connection: ConnectionInstance,
  input: Pick<Tag, "name"> & Partial<Pick<Tag, "color" | "description">>
): Promise<Tag> {
  // actual-http-api answers with the new id alone, as for payees. An object body is still read.
  const response = await apiRequest<ApiSingleResponse<string | ApiTag>>(
    connection,
    "/tags",
    { method: "POST", body: { tag: denormalizeTag(input) } }
  );
  if (typeof response.data === "string") return { ...input, id: response.data };
  return normalizeTag(response.data);
}

export async function updateTag(
  connection: ConnectionInstance,
  id: string,
  patch: Partial<Pick<Tag, "name" | "color" | "description">>
): Promise<void> {
  await apiRequest<void>(connection, `/tags/${id}`, {
    method: "PATCH",
    body: { tag: denormalizeTag(patch) },
  });
}

export async function deleteTag(
  connection: ConnectionInstance,
  id: string
): Promise<void> {
  await apiRequest<void>(connection, `/tags/${id}`, { method: "DELETE" });
}
