import type { Skill } from "@/lib/ai/skills/skill";
import type { StartsHere } from "./pageStarts";

/** What a new conversation offers: a question to ask or a skill to run. To the user both are just a way to begin. */
export type Start = { question: string } | { skill: Skill };

const AT_MOST = 5;
/** Bench's own suggestions on the assistant's page, in this order: a skill by its command, or a question. */
const USUAL: ({ skill: string } | { question: string })[] = [{ skill: "monthly-review" }, { skill: "can-i-afford" }, { question: "What is due in the next 30 days?" }, { skill: "subscription-audit" }, { skill: "tidy-up" }];
/** Fit any page. */
const GENERAL = ["How did my spending change last month?", "Compare this year with last year", "What is due in the next 30 days?", "How long would my cash last?"];

type Offered = { /** Questions the user keeps. */ saved: readonly string[]; skills?: readonly Skill[]; /** What fits the page it was opened from. */ here: StartsHere; /** On the assistant's own page, not beside another. */ onPage?: boolean };

/**
 * What the user keeps comes first, then what fits the page, then what fits everybody. Beside a page the page counts for more: there are always
 * at least two for it, however many questions are saved. On its own page the user's own skills are offered too.
 */
export function startWith({ saved, skills = [], here, onPage }: Offered): Start[] {
  const on = skills.filter((s) => s.on), ask = (question: string): Start => ({ question });
  const run = (name: string): Start[] => { const skill = on.find((s) => s.builtIn && s.name === name); return skill ? [{ skill }] : []; };
  const own = saved.map(ask), page = here.questions.map(ask), fitting = here.skills.flatMap(run), general = GENERAL.map(ask);
  const all = onPage
    ? [...own, ...on.filter((s) => !s.builtIn).map((skill): Start => ({ skill })), ...page.slice(0, 2), ...fitting.slice(0, 1), ...USUAL.flatMap((one) => ("question" in one ? [one] : run(one.skill))), ...general]
    : [...own, ...page.slice(0, 3), ...fitting, ...general];
  const text = (s: Start) => ("skill" in s ? s.skill.title : s.question).toLowerCase();
  return all.filter((s, i) => all.findIndex((other) => text(other) === text(s)) === i).slice(0, onPage ? AT_MOST : Math.max(AT_MOST, saved.length + 2));
}
