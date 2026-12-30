import type { Skill } from "@/lib/ai/skills/skill";

/** What a new conversation offers under the question box: a question to ask or a skill to run. To the user both are just a way to begin. */
export type Start = { question: string } | { skill: Skill };

const AT_MOST = 5;
/** Bench's own suggestions, in this order: a skill by its command, or a question. */
const USUAL: ({ skill: string } | { question: string })[] = [{ skill: "monthly-review" }, { skill: "can-i-afford" }, { question: "What is due in the next 30 days?" }, { skill: "subscription-audit" }, { skill: "tidy-up" }];

/** The user's saved questions and own skills first, then Bench's suggestions, and other questions where a skill is switched off. */
export function startWith(saved: readonly string[], skills: readonly Skill[], questions: readonly string[]): Start[] {
  const on = skills.filter((s) => s.on), ask = (question: string): Start => ({ question });
  const usual = USUAL.flatMap((one): Start[] => { if ("question" in one) return [one]; const skill = on.find((s) => s.builtIn && s.name === one.skill); return skill ? [{ skill }] : []; });
  const all = [...saved.map(ask), ...on.filter((s) => !s.builtIn).map((skill): Start => ({ skill })), ...usual, ...questions.map(ask)];
  const text = (s: Start) => ("skill" in s ? s.skill.title : s.question).toLowerCase();
  return all.filter((s, i) => all.findIndex((other) => text(other) === text(s)) === i).slice(0, AT_MOST);
}
