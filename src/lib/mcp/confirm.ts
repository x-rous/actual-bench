import { randomBytes } from "node:crypto";
import { CLIENT_CAPABILITIES_META_KEY, createRequestStateCodec, inputRequired, type InputRequiredResult, type ServerContext } from "@modelcontextprotocol/server";
import type { ChangeItem, ChangeRecord } from "@/lib/ai/changes/types";
import { undoMark } from "@/lib/app-db/aiChangeRepository";
import type { McpClient } from "./clients";

/**
 * Asking the user inside the app before something is written. An app's own question shows little more than a tool and an id; this one
 * shows the lines. Only an app that says on the call that it can show a question is asked (protocol 2026-07-28); others go by their own.
 *
 * Bench keeps no session: the answer comes with a second call, together with a note Bench signed when it asked. It guards against a
 * model that goes ahead by itself, not against a dishonest app, which holds the right to change the budget either way.
 */

export type Action = "apply" | "undo";
/** What was asked about. `at`: when the change was last decided, so an answer does not count for a change that has moved on. */
type Asked = { app: string; id: string; action: Action; state: string; at: string | null; /** What undoing it would write. */ undoes: string };

/** Apps give somebody up to about four minutes, and may pass the answer on late. */
const VALID_SECONDS = 600;
const notes = createRequestStateCodec<Asked>({ key: randomBytes(32), ttlSeconds: VALID_SECONDS });
const KEY = "confirm";
/** Claude cuts a message at 4,000 characters. */
const MAX_TEXT = 3_500, MAX_LINE = 240;

const short = (text: string, max = MAX_LINE) => { const flat = text.replace(/\s+/g, " ").trim(); return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat; };
const line = ({ what, now, next }: ChangeItem) => (now === null && next === null ? short(what) : `${short(what)}: ${now === null ? short(next!) : `${short(now)} → ${next === null ? "none" : short(next)}`}`);

/** The question, as one plain paragraph: that is how apps show it. What does not fit is counted, never left out in silence. */
export function questionText({ plan, outcome }: Pick<ChangeRecord, "plan" | "outcome">, action: Action): string {
  const items = action === "apply" ? plan.items : (outcome?.undo ?? []), warnings = action === "apply" ? plan.warnings : [];
  let text = `${action === "apply" ? "Apply this change to your budget" : "Undo this change"}?${items.length === 1 ? "" : ` ${short(plan.title)} (${items.length} lines).`}${warnings.map((w) => ` Note: ${short(w)}`).join("").slice(0, 1_200)}`;
  let shown = 0;
  for (const item of items) { const next = ` ${items.length === 1 ? "" : `${shown + 1}) `}${line(item)}.`; if (text.length + next.length > MAX_TEXT) break; text += next; shown += 1; }
  return shown < items.length ? `${text} And ${items.length - shown} more, listed in Actual Bench under AI Assistant, Changes.` : text;
}

const canAsk = (ctx: ServerContext): boolean => {
  const able = (ctx.mcpReq.envelope as Record<string, { elicitation?: object } | undefined> | undefined)?.[CLIENT_CAPABILITIES_META_KEY]?.elicitation;
  // An empty declaration means forms; one that names only links does not.
  return !!able && ("form" in able || !("url" in able));
};

/** Go ahead, ask first, or what to tell the app when the answer was no. */
export type Confirmation = { go: true } | { go: false; ask: InputRequiredResult } | { go: false; said: string };

export async function confirmed(ctx: ServerContext, client: McpClient, record: ChangeRecord, action: Action): Promise<Confirmation> {
  const asked: Asked = { app: client.id, id: record.id, action, state: record.state, at: record.decidedAt, undoes: undoMark(record) };
  const { inputResponses } = ctx.mcpReq, note = ctx.mcpReq.requestState<string>();
  const still = action === "apply" ? "Nothing was written. The change still waits in Actual Bench, under AI Assistant, Changes." : "Nothing was undone.";
  if (inputResponses || note !== undefined) {
    const about = typeof note === "string" ? await notes.verify(note, ctx).catch(() => null) : null;
    if (!about || (Object.keys(asked) as (keyof Asked)[]).some((key) => about[key] !== asked[key])) return { go: false, said: `The answer came too late, or belongs to another change. ${still} Call ${action}_change again to ask the user again.` };
    const answer = (inputResponses?.[KEY] as { action?: unknown } | undefined)?.action;
    if (answer === "accept") return { go: true };
    return { go: false, said: answer === "decline" ? `The user said no. ${still} Do not ask again unless the user wants it.` : `The user did not answer. ${still} Tell the user, and ask again only if they want it.` };
  }
  if (!canAsk(ctx)) return { go: true };
  // No field to fill in: the app's own yes and no are the answer.
  const question = inputRequired.elicit({ message: questionText(record, action), requestedSchema: { type: "object", properties: {} } });
  return { go: false, ask: inputRequired({ inputRequests: { [KEY]: question }, requestState: await notes.mint(asked, ctx) }) };
}
