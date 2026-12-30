import { BUILT_IN_SKILLS } from "@/lib/ai/skills/builtIn";
import type { Skill } from "@/lib/ai/skills/skill";
import { FEATURES } from "@/lib/features/catalogue";
import { startsFor } from "./pageStarts";
import { startWith, type Start } from "./startWith";

const bench: Skill[] = BUILT_IN_SKILLS.map((s) => ({ ...s, builtIn: true, on: true }));
const own = (title: string, on = true): Skill => ({ name: title.toLowerCase(), title, description: "x", text: "x", changes: false, auto: true, builtIn: false, on });
const said = (starts: Start[]) => starts.map((s) => ("skill" in s ? s.skill.title : s.question));
const nowhere = startsFor(undefined);

describe("on the assistant's own page", () => {
  const start = (saved: string[], skills: Skill[], here = nowhere) => said(startWith({ saved, skills, here, onPage: true }));

  it("offers five ways to begin, questions and skills together", () => {
    expect(start([], bench)).toEqual(["Review my month", "Can I afford it?", "What is due in the next 30 days?", "Check my subscriptions", "Tidy up my budget"]);
  });

  it("puts what the user saved and wrote first, and never offers more than five or the same twice", () => {
    expect(start(["My question", "What is due in the next 30 days?"], [own("Mine"), own("Off", false), ...bench])).toEqual(["My question", "What is due in the next 30 days?", "Mine", "Review my month", "Can I afford it?"]);
    expect(start(["1", "2", "3", "4", "5", "6"], bench)).toEqual(["1", "2", "3", "4", "5"]);
  });

  it("fills up with questions when skills are off or not read yet", () => {
    expect(start([], [])).toEqual(["What is due in the next 30 days?", "How did my spending change last month?", "Compare this year with last year", "How long would my cash last?"]);
  });

  it("offers what fits the page it was opened from before what fits everybody", () => {
    expect(start([], bench, startsFor("/loans"))).toEqual(["How much do I owe on all my loans?", "How much interest will I pay in the next 12 months?", "Check my debts", "Review my month", "Can I afford it?"]);
  });
});

describe("beside a page", () => {
  const start = (saved: string[], here = startsFor("/loans"), skills = bench) => said(startWith({ saved, skills, here }));

  it("offers the questions and skills of the page", () => {
    expect(start([])).toEqual(["How much do I owe on all my loans?", "How much interest will I pay in the next 12 months?", "When will each loan be paid off?", "Check my debts", "Get ready for a loan application"]);
    expect(start([], startsFor("/loans"), bench.map((s) => ({ ...s, on: false })))).toContain("Compare this year with last year");
  });

  it("asks about the one that is open", () => {
    expect(start([], startsFor("/loans", "Car loan"))[0]).toBe("What is left of Car loan, and when is it paid off?");
    // Not every page has one thing open.
    expect(startsFor("/rules", "Car loan")).toEqual(startsFor("/rules"));
  });

  it("keeps room for the page beside many saved questions", () => {
    expect(start(["1", "2", "3", "4", "5", "6"])).toEqual(["1", "2", "3", "4", "5", "6", "How much do I owe on all my loans?", "How much interest will I pay in the next 12 months?"]);
  });
});

it("has questions for every page of Bench, and only skills there are", () => {
  for (const { href } of FEATURES) {
    const { questions, skills } = startsFor(href);
    expect([href, questions.length]).toEqual([href, expect.any(Number)]); expect(questions.length).toBeGreaterThanOrEqual(2);
    for (const name of skills) expect(BUILT_IN_SKILLS.map((s) => s.name)).toContain(name);
  }
});
