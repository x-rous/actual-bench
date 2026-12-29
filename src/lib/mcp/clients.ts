import { z } from "zod";

/**
 * What an AI app may do with the budget it was given. An app is given one budget, and one level; the server decides both from the
 * app's token, never from what the app asks for.
 *
 * `suggest` prepares changes that wait in Bench for somebody to apply them. `change` may apply its own, but not one that cannot be
 * undone: that always waits for a person.
 */
export const MCP_ACCESS = ["read", "suggest", "change"] as const;
export type McpAccess = (typeof MCP_ACCESS)[number];

export type McpClient = {
  id: string;
  label: string;
  connectionFingerprint: string;
  access: McpAccess;
  /** The time zone of the browser it was set up in, which decides what "today" is. */
  timeZone: string;
  createdAt: string;
  lastUsedAt: string | null;
  /** The last day it works, YYYY-MM-DD, through the end of that day in its time zone. Null: until it is disconnected. */
  expiresOn: string | null;
};

/** One call of an app, for the user to see what it does. Nothing of what was asked or answered is kept. */
export type McpCall = { id: number; at: string; tool: string; ok: boolean; sizeBytes: number; tookMs: number };

/** How many of its latest calls are kept for an app. */
export const MCP_CALLS_KEPT = 500;

export const isTimeZone = (zone: string): boolean => {
  try { new Intl.DateTimeFormat("en", { timeZone: zone }); return true; } catch { return false; }
};

export const mcpClientInput = z.object({
  label: z.string().trim().min(1, "Give the app a name").max(60, "Use a shorter name"),
  connectionFingerprint: z.string().min(1).max(200),
  access: z.enum(MCP_ACCESS).default("suggest"),
  expiresOn: z.string().refine((d) => /^\d{4}-\d{2}-\d{2}$/.test(d) && !Number.isNaN(Date.parse(d)) && new Date(d).toISOString().startsWith(d), "Choose a date that exists").nullable().default(null),
  timeZone: z.string().max(60).default("").refine((zone) => zone === "" || isTimeZone(zone), "Unknown time zone"),
});
export type McpClientInput = z.input<typeof mcpClientInput>;

/** The calendar day in a time zone, YYYY-MM-DD; the server's own day when no zone is known. */
export function dayIn(zone: string, now = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", { year: "numeric", month: "2-digit", day: "2-digit", ...(zone && isTimeZone(zone) ? { timeZone: zone } : {}) }).format(now);
}

export const isExpired = (client: Pick<McpClient, "expiresOn" | "timeZone">, now = new Date()): boolean => client.expiresOn !== null && dayIn(client.timeZone, now) > client.expiresOn;
