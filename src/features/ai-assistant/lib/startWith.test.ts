import { BUILT_IN_SKILLS } from "@/lib/ai/skills/builtIn";
import type { Skill } from "@/lib/ai/skills/skill";
import { startWith, type Start } from "./startWith";

const bench: Skill[] = BUILT_IN_SKILLS.map((s) => ({ ...s, builtIn: true, on: true }));
const own = (title: string, on = true): Skill => ({ name: title.toLowerCase(), title, description: "x", text: "x", changes: false, auto: true, builtIn: false, on });
const said = (starts: Start[]) => starts.map((s) => ("skill" in s ? s.skill.title : s.question));

it("offers five ways to begin, questions and skills together", () => {
  expect(said(startWith([], bench, ["Compare this year with last year"]))).toEqual(["Review my month", "Can I afford it?", "What is due in the next 30 days?", "Check my subscriptions", "Tidy up my budget"]);
});

it("puts what the user saved and wrote first, and never offers more than five or the same twice", () => {
  expect(said(startWith(["My question", "What is due in the next 30 days?"], [own("Mine"), own("Off", false), ...bench], []))).toEqual(["My question", "What is due in the next 30 days?", "Mine", "Review my month", "Can I afford it?"]);
  expect(said(startWith(["1", "2", "3", "4", "5", "6"], bench, []))).toEqual(["1", "2", "3", "4", "5"]);
});

it("fills up with questions when skills are off or not read yet", () => {
  expect(said(startWith([], [], ["a", "What is due in the next 30 days?", "b"]))).toEqual(["What is due in the next 30 days?", "a", "b"]);
});
