import { z } from "zod";

/** What the assistant should know about one budget, in the user's words, and the questions they ask again and again. Shared by the page, the server and the changes. */

export const MAX_FACTS = 40, MAX_QUESTIONS = 12;
/** One fact on one line, so it cannot pass for more than it is. */
const line = (max: number) => z.string().transform((text) => text.replace(/\s+/g, " ").trim()).pipe(z.string().min(1, "Write something first").max(max, `Keep it to ${max} characters`));
export const factText = line(200);
export const questionText = line(300);

/** One entry at a time, so what another tab, or an applied change, saved meanwhile is never written over. */
export const memoryInput = z.union([
  z.object({ do: z.enum(["add", "remove"]), list: z.literal("facts"), text: factText }).strict(),
  z.object({ do: z.enum(["add", "remove"]), list: z.literal("questions"), text: questionText }).strict(),
]);
export type MemoryInput = z.infer<typeof memoryInput>;
export type AiMemory = { facts: string[]; questions: string[] };

/** The facts as a model reads them. */
export const factsText = (facts: readonly string[]): string => (facts.length ? `What the user wants you to know about this budget:\n${facts.map((f) => `- ${f}`).join("\n")}` : "");
