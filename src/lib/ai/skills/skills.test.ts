import { CHANGE_TOOLS, PREPARE_TOOL } from "@/lib/ai/changes/tools";
import { AI_TOOLS } from "@/lib/ai/tools/definitions";
import { runAiTool } from "@/lib/ai/tools/run";
import type { ToolSource } from "@/lib/ai/tools/source";
import { messagesToSend } from "@/lib/ai/window";
import { BUILT_IN_SKILLS } from "./builtIn";
import { readSkillFile, skillFile } from "./file";
import { commandFrom, inputOfSkill, runTyped, SKILL_PART, skillInput, skillRequest, skillRun, skillsText, skillsTyped, type Skill } from "./skill";

const skill = (over: Partial<Skill> = {}): Skill => ({ name: "one", title: "One", description: "It does one", text: "Do it.", changes: false, auto: true, builtIn: false, on: true, ...over });

it("brings skills that are valid and name only lookups there are", () => {
  const known = new Set<string>([...Object.keys(AI_TOOLS), ...Object.values(CHANGE_TOOLS).map((t) => t.name), PREPARE_TOOL, "save_skill"]);
  for (const s of BUILT_IN_SKILLS) {
    expect(skillInput.parse(inputOfSkill(s))).toEqual(inputOfSkill(s)); expect(s.text.length).toBeLessThan(2_200);
    expect((s.text.match(/\b[a-z]+(?:_[a-z]+)+\b/g) ?? []).filter((name) => !known.has(name))).toEqual([]);
    if (s.text.includes("prepare_change")) expect(s.changes).toBe(true);
    // The mark is filled in wherever it stands, so one is there only where what the user adds belongs.
    if (s.text.includes("{input}")) expect(s.text).not.toMatch(/put \{input\}/i);
  }
  expect(new Set(BUILT_IN_SKILLS.map((s) => s.name)).size).toBe(BUILT_IN_SKILLS.length);
});

it("comes back from its own file as it was", () => {
  const own = { name: "one-two", title: 'Say "hi": now # here', description: "First\\second: third", text: "Line\n\n---\nname: not-this\n---\n\n- a\n- b", input: { label: "Which month?", needed: true }, changes: true, auto: true, group: "Work: \"mine\"" };
  expect(readSkillFile(skillFile(own))).toEqual(own); expect(readSkillFile(skillFile(own).replaceAll("\n", "\r\n"))).toEqual(own);
  for (const s of BUILT_IN_SKILLS) expect(readSkillFile(skillFile(s))).toEqual(inputOfSkill(s));
});

it("reads files other apps wrote, and never takes from one that changes may be prepared unless it says so", () => {
  expect(readSkillFile("---\nname: pdf-tools\ndescription: >-\n  Reads files:\n  all of them.\nlicense: 'MIT'\nallowed-tools:\n  - Bash\nmetadata:\n  author: someone\n  version: \"1.0\"\n---\n\n# Title\nRun it.\n")).toEqual({ name: "pdf-tools", title: "Pdf tools", description: "Reads files: all of them.", text: "# Title\nRun it.", changes: false, auto: true });
  expect(readSkillFile("---\nname: a\ndescription: It's plain # a remark\n---\nText")).toMatchObject({ description: "It's plain", text: "Text" });
  expect(readSkillFile("---\nname: a\ndescription: b\ndisable-model-invocation: true\n---\nText").auto).toBe(false);
  expect(readSkillFile("Only words")).toEqual({ name: "", title: "", description: "", text: "Only words", changes: false, auto: true });
});

it("puts what the user adds where it belongs, and never offers a change for one that only looks things up", () => {
  expect(skillRequest({ text: "Buy {input}, really {input}", changes: true }, " $& ")).toBe("Buy $&, really $&");
  expect(skillRequest({ text: "Look", changes: true }, "March")).toBe("Look\n\nThe user adds: March");
  expect(skillRequest({ text: "Look", changes: false })).toContain("prepare no change");
});

it("knows a command from a question", () => {
  const all = [skill({ name: "month", title: "Month" }), skill({ name: "month-end", title: "Close" }), skill({ name: "off", on: false }), skill({ name: "last-month", title: "Before" })];
  expect(runTyped(all, "/month  March 2026 ")).toMatchObject({ skill: { name: "month" }, input: "March 2026" });
  expect(runTyped(all, "/Month-End")).toMatchObject({ skill: { name: "month-end" }, input: "" });
  for (const text of ["/off", "/nothing", "month", "1/month", "/ month"]) expect(runTyped(all, text)).toBeNull();
  expect(skillsTyped(all, "/month")?.map((s) => s.name)).toEqual(["month", "month-end", "last-month"]);
  expect(skillsTyped(all, "/")).toHaveLength(3); expect(skillsTyped(all, "/zzz")).toEqual([]); expect(skillsTyped(all, "/month x")).toBeNull(); expect(skillsTyped(all, "What?")).toBeNull();
  expect(commandFrom("Größe & Café's  Übersicht!")).toBe("grosse-cafes-ubersicht"); expect(commandFrom("ميزانية")).toBe("");
});

it("tells the model the whole skill, with the statement that came with it", () => {
  const run = skillRun(skill({ text: "Compare {input}." }), "the card");
  const sent = messagesToSend([{ role: "user", parts: [{ type: "text", text: "One: the card" }, { type: SKILL_PART, data: run }] as unknown as { type: string }[] }]);
  expect(sent[0].parts).toEqual([{ type: "text", text: "One: the card" }, { type: "text", text: run.request }]);
});

it("tells the assistant of the skills it may use by itself, the user's own first, and gives it one when it asks", async () => {
  const mine = skill({ name: "mine", title: "Mine", text: "About {input}.", auto: true }), all: Skill[] = [mine, skill({ name: "by-hand", auto: false }), skill({ name: "off", on: false }), ...BUILT_IN_SKILLS.map((s) => ({ ...s, builtIn: true, on: true }))];
  const text = skillsText(all), named = [...text.matchAll(/^- skill:([a-z-]+):/gm)].map((m) => m[1]);
  expect(named[0]).toBe("mine"); expect(named).toEqual(["mine", ...BUILT_IN_SKILLS.filter((s) => s.auto).map((s) => s.name)]);
  expect(skillsText([skill({ auto: false })])).toBe("");
  // Many long ones: what goes with every question stays small.
  expect(skillsText(Array.from({ length: 50 }, (_, i) => skill({ name: `s${i}`, description: "x".repeat(1000), auto: true }))).length).toBeLessThan(4_500);
  const source = { skills: async () => all } as unknown as ToolSource, read = (topic: string) => runAiTool(source, "read_guide", { topic });
  expect(await read("skill:mine")).toMatchObject({ ok: true, result: { title: "Skill: Mine", text: expect.stringContaining("About (what the user's question names).") } });
  expect(await read("skill:off")).toMatchObject({ ok: false, error: expect.stringContaining("skill:mine") });
  // One the user kept for themselves is not taken up, nor named.
  const byHand = await read("skill:by-hand"), none = await read("skill:none");
  expect(!byHand.ok && byHand.error).toContain("only when the user chooses it, with /by-hand"); expect(!none.ok && none.error).toContain("skill:mine"); expect(!none.ok && none.error).not.toContain("by-hand");
  // Taken up for a question, it leaves room for a change that question asks for.
  const mineRead = await read("skill:mine"); expect(mineRead.ok && mineRead.result.text).toContain("only if the user's question itself asks for one");
  expect(await read("loans")).toMatchObject({ ok: true });
});

it("names nothing of the chat page in a skill, which a connected app is given too", () => { for (const s of BUILT_IN_SKILLS) expect(s.text).not.toMatch(/paper clip|button|beside the question/i); });
