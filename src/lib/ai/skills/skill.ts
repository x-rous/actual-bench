import { z } from "zod";

/**
 * Skills: requests written once and run again, with what to look up and how to answer. Bench brings some and the user writes others. The assistant
 * runs them in the chat and connected apps list them as prompts. A skill is only text for a model: nothing in it is ever run, and it opens no more
 * than the assistant or the app may do anyway.
 */

export const MAX_SKILLS = 50, MAX_SKILL_TEXT = 12_000, MAX_SKILL_INPUT = 1000, MAX_SKILL_GROUP = 60;
/** Stands in the text where what the user adds belongs. */
export const INPUT_MARK = "{input}";

const line = (name: string, max: number) => z.string().transform((text) => text.replace(/\s+/g, " ").trim()).pipe(z.string().min(1, `${name} is missing`).max(max, `${name}: keep it to ${max} characters`));

/** As in the SKILL.md format, so a skill keeps its name in other apps. */
export const skillName = z.string().trim().max(64, "Command: keep it to 64 characters").regex(/^[a-z0-9]+(-[a-z0-9]+)*$/, "Command: use small letters a to z, digits and single hyphens, such as monthly-review");

export const skillInput = z.strictObject({
  name: skillName,
  title: line("Name", 80),
  description: line("What it does", 1024),
  text: z.string().transform((text) => text.replace(/\r\n?/g, "\n").trim()).pipe(z.string().min(1, "Instructions are missing").max(MAX_SKILL_TEXT, `Instructions: keep them to ${MAX_SKILL_TEXT.toLocaleString("en-US")} characters`)),
  /** What the user can add when they run it, and whether it cannot run without. */
  input: z.strictObject({ label: line("What to ask for", 120), needed: z.boolean() }).optional(),
  /** Changes may be prepared while it runs, where the assistant or the app may do that at all. */
  changes: z.boolean(),
  /** The assistant is told of it with every question and may use it by itself where it fits. */
  auto: z.boolean(),
  /** The heading it stands under in the list: one of Bench's or any other. Without one it is under "Your own". */
  group: line("Group", MAX_SKILL_GROUP).optional(),
});
export type SkillInput = z.infer<typeof skillInput>;
export type Skill = SkillInput & { builtIn: boolean; on: boolean; /** Of the user's own. */ updatedAt?: string };

/** `was`: the name it had, to change one that is there. `expected`: what it was when the change was checked; anything else there now stays. */
const saved = { skill: skillInput, was: z.string().max(64).optional(), expected: skillInput.optional() };
/** One thing at a time, so what another tab saved meanwhile stays. */
export const skillAction = z.discriminatedUnion("do", [
  z.strictObject({ do: z.literal("save"), ...saved }),
  /** Several from files: all of them, or none when one cannot be saved. */
  z.strictObject({ do: z.literal("import"), skills: z.array(z.strictObject(saved)).min(1).max(MAX_SKILLS) }),
  z.strictObject({ do: z.literal("remove"), name: z.string().max(64), expected: skillInput.optional() }),
  z.strictObject({ do: z.literal("switch"), name: z.string().max(64), on: z.boolean() }),
]);
export type SkillAction = z.input<typeof skillAction>;

/** A command from a title: "Close the month" becomes close-the-month. Empty when the title has no letters a command can have. */
export const commandFrom = (title: string): string => title.replaceAll("ß", "ss").normalize("NFKD").replace(/[\u0300-\u036f'’]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").slice(0, 64).replace(/^-+|-+$/g, "");

/** One that is still free, from a title. */
export function freeCommand(title: string, skills: readonly Skill[]): string {
  const wanted = commandFrom(title).slice(0, 60).replace(/-+$/, "") || "my-skill";
  for (let n = 1; ; n += 1) { const name = n === 1 ? wanted : `${wanted}-${n}`; if (!skills.some((s) => s.name === name)) return name; }
}

/** Only what the user writes, always in the same order. */
export const inputOfSkill = ({ name, title, description, text, input, changes, auto, group }: SkillInput): SkillInput => ({ name, title, description, text, ...(input ? { input: { label: input.label, needed: input.needed } } : {}), changes, auto, ...(group ? { group } : {}) });

/** What the model reads when it runs. `able`: changes can be prepared where it runs. `chosen`: the user runs it; otherwise the assistant took it up for a question, which can ask for more. */
export function skillRequest({ text, changes }: Pick<Skill, "text" | "changes">, input = "", able = true, chosen = true): string {
  const added = input.trim();
  // A function, because a text such as "$&" would mean something as a replacement.
  const filled = text.includes(INPUT_MARK) ? text.replaceAll(INPUT_MARK, () => added || "(nothing was given)") : added ? `${text}\n\nThe user adds: ${added}` : text;
  if (!changes) return `${filled}\n\n${chosen ? "This request only looks things up: prepare no change unless the user asks for one afterwards." : "This skill only looks things up: prepare a change only if the user's question itself asks for one."}`;
  return able ? filled : `${filled}\n\nNo change can be prepared here. Where this asks for one, say where to make it instead.`;
}

/** How a skill is asked for as a page of the guide, which is how the assistant reads one by itself. */
export const SKILL_TOPIC = "skill:";
const LISTED_AT_MOST = 4_000;
/** The skills the assistant may choose from, as it hears of them. The user's own come first, so they stay when there is no room for all. */
export function skillsText(skills: readonly Skill[]): string {
  let left = LISTED_AT_MOST;
  const list = skills.filter((s) => s.on && s.auto).map((s) => `- ${SKILL_TOPIC}${s.name}: ${s.title}. ${s.description.slice(0, 240)}`).filter((text) => (left -= text.length + 1) >= 0);
  return list.length ? `Skills, some written by the user, for tasks of several steps. When the question asks for one of these tasks, read it first with read_guide, giving its name as the topic, and follow it. For a single figure or a simple question do not.\n${list.join("\n")}` : "";
}

/** A skill that was run, as it was at that moment, kept with the question. */
export const SKILL_PART = "data-skill";
export type SkillRun = { name: string; title: string; request: string; changes: boolean };
export const skillRun = (skill: Skill, input: string): SkillRun => ({ name: skill.name, title: skill.title, request: skillRequest(skill, input), changes: skill.changes });
/** The question as the user sees it. */
export const runTitle = (skill: Skill, input: string): string => (input ? `${skill.title}${/[?!.:]$/.test(skill.title) ? "" : ":"} ${input}` : skill.title);

/** The skill a typed line runs: "/can-i-afford a laptop for 1500". Null when it is an ordinary question. */
export function runTyped(skills: readonly Skill[], typed: string): { skill: Skill; input: string } | null {
  const [, name, input] = /^\/([a-z0-9-]+)(?:\s+([\s\S]*))?$/i.exec(typed.trim()) ?? [];
  const skill = name && skills.find((s) => s.on && s.name === name.toLowerCase());
  return skill ? { skill, input: (input ?? "").trim() } : null;
}

/** Those a command being typed can mean, the ones that begin with it first. Null when no command is being typed. */
export function skillsTyped(skills: readonly Skill[], typed: string): Skill[] | null {
  const wanted = /^\/([^\s/]*)$/.exec(typed)?.[1]?.toLowerCase();
  if (wanted === undefined) return null;
  const on = skills.filter((s) => s.on), exact = on.filter((s) => s.name === wanted), begins = [...exact, ...on.filter((s) => s.name !== wanted && s.name.startsWith(wanted))];
  return [...begins, ...on.filter((s) => !begins.includes(s) && (s.name.includes(wanted) || s.title.toLowerCase().includes(wanted)))];
}
