import { strToU8, zipSync } from "fflate";
import { BUILT_IN_SKILLS } from "@/lib/ai/skills/builtIn";
import { skillFile } from "@/lib/ai/skills/file";
import { inputOfSkill, type Skill } from "@/lib/ai/skills/skill";
import { incoming, readSkillFiles, skillArchive, toSave } from "./skillFiles";

const skill = (over: Partial<Skill> = {}): Skill => ({ name: "one", title: "One", description: "It does one", text: "Do it.", changes: false, auto: true, builtIn: false, on: true, ...over });
const file = (name: string, content: string | Uint8Array) => ({ name, size: content.length, text: async () => content as string, arrayBuffer: async () => { const bytes = typeof content === "string" ? strToU8(content) : content; return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength); } }) as unknown as File;

it("brings all skills back from their archive as they were", async () => {
  const all = [skill({ group: "Every week" }), skill({ name: "two", input: { label: "Which month", needed: true }, changes: true, auto: false })];
  const read = await readSkillFiles([file("skills.zip", await skillArchive(all))]);
  expect(read.map((r) => r.skill)).toEqual(all.map(inputOfSkill)); expect(read.every((r) => !r.problem)).toBe(true);
});

it("reads only the instructions of a skill from an archive, and says what it could not read", async () => {
  const zip = zipSync({ "a/SKILL.md": strToU8(skillFile(skill())), "a/reference.md": strToU8("More"), "a/run.py": strToU8("print()"), "__MACOSX/a/SKILL.md": strToU8("x"), "big/SKILL.md": strToU8("x".repeat(200_001)) });
  const read = await readSkillFiles([file("a.zip", zip), file("b.md", "---\nname: PDF Tools\ndescription: Reads\n---\nRead."), file("c.md", "Only words"), file("d.zip", "not a zip"), file("e.zip", zipSync({ "readme.txt": strToU8("x") }))]);
  expect(read.map((r) => [r.from, r.skill?.name ?? null, !!r.problem])).toEqual([["a/SKILL.md", "one", false], ["big/SKILL.md", null, true], ["b.md", "pdf-tools", false], ["c.md", "", true], ["d.zip", null, true], ["e.zip", null, true]]);
});

it("never takes a command that is in use, unless the user's own skill is to be replaced", () => {
  const all: Skill[] = [skill(), skill({ name: "two", title: "Two" }), ...BUILT_IN_SKILLS.map((s) => ({ ...s, builtIn: true, on: true }))];
  const read = [skill(), skill({ text: "Newer" }), skill({ name: "two", text: "Newer" }), skill({ name: "two", text: "Newest" }), skill({ name: "tidy-up" }), skill({ name: "new" }), skill({ name: "new" })].map((s, i) => ({ from: `${i}`, skill: inputOfSkill(s), problem: null }));
  const rows = incoming(read, all);
  expect(rows.map((r) => [r.own?.name ?? null, r.same])).toEqual([["one", true], ["one", false], ["two", false], ["two", false], [null, false], [null, false], [null, false]]);
  const saved = toSave(rows, (i) => (["leave", "add", "replace", "replace", "add", "add", "add"] as const)[i], all);
  expect([...saved].map(([i, s]) => [i, s.skill.name, s.was, s.expected?.text])).toEqual([[1, "one-2", undefined, undefined], [2, "two", "two", "Do it."], [3, "two-2", undefined, undefined], [4, "tidy-up-2", undefined, undefined], [5, "new", undefined, undefined], [6, "new-2", undefined, undefined]]);
});
