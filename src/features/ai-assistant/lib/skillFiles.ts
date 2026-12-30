import { readSkillFile, SKILL_FILE_MAX_BYTES, skillFile } from "@/lib/ai/skills/file";
import { commandFrom, freeCommand, inputOfSkill, MAX_SKILLS, skillInput, type Skill, type SkillInput } from "@/lib/ai/skills/skill";

/** Only when an archive is read or written, so the page does not load it otherwise. */
const zipping = () => import("fflate");

const ZIP_MAX_BYTES = 10_000_000;
const isZip = (name: string) => /\.zip$/i.test(name);
/** The instructions of a skill in an archive. What else belongs to a skill, such as its scripts, is not read. */
const isSkill = (path: string) => /(^|[/.])skill\.md$/i.test(path) && !path.startsWith("__MACOSX/");

/** Skills as one archive with a folder for each, the way other AI apps keep them. */
export async function skillArchive(skills: readonly SkillInput[]): Promise<Uint8Array> {
  const { strToU8, zipSync } = await zipping();
  return zipSync(Object.fromEntries(skills.map((s) => [`${s.name}/SKILL.md`, strToU8(skillFile(s))])));
}

/** What was read from one file: a skill to check, or why there is none. */
export type ReadSkill = { from: string; skill: SkillInput | null; problem: string | null };

const failed = (from: string, problem: string): ReadSkill => ({ from, skill: null, problem });

function checked(from: string, content: string): ReadSkill {
  const read = readSkillFile(content);
  // Other apps are freer with names than a command can be.
  const parsed = skillInput.safeParse({ ...read, name: commandFrom(read.name || read.title) });
  return parsed.success ? { from, skill: inputOfSkill(parsed.data), problem: null } : { from, skill: { ...read, title: read.title || from }, problem: parsed.error.issues[0].message };
}

async function archived(from: string, bytes: Uint8Array): Promise<ReadSkill[]> {
  const { strFromU8, unzipSync } = await zipping();
  const large: string[] = [];
  let count = 0;
  try {
    const found = Object.entries(unzipSync(bytes, { filter: ({ name, originalSize }) => {
      if (!isSkill(name)) return false;
      if (originalSize > SKILL_FILE_MAX_BYTES) { large.push(name); return false; }
      return (count += 1) <= MAX_SKILLS;
    } }));
    if (!found.length && !large.length) return [failed(from, "There is no SKILL.md in it")];
    return [...found.map(([path, content]) => checked(path, strFromU8(content))), ...large.map((path) => failed(path, "Too large for a skill")), ...(count > MAX_SKILLS ? [failed(from, `Only the first ${MAX_SKILLS} skills in it were read`)] : [])];
  } catch { return [failed(from, "This archive could not be read")]; }
}

/** Reads SKILL.md files, and archives with several. Nothing is saved. */
export async function readSkillFiles(files: readonly File[]): Promise<ReadSkill[]> {
  const read = await Promise.all(files.map(async (file): Promise<ReadSkill[]> => {
    if (file.size > (isZip(file.name) ? ZIP_MAX_BYTES : SKILL_FILE_MAX_BYTES)) return [failed(file.name, "Too large for a skill")];
    try { return isZip(file.name) ? await archived(file.name, new Uint8Array(await file.arrayBuffer())) : [checked(file.name, await file.text())]; } catch { return [failed(file.name, "This file could not be read")]; }
  }));
  return read.flat();
}

export const sameSkill = (a: SkillInput, b: SkillInput) => JSON.stringify(inputOfSkill(a)) === JSON.stringify(inputOfSkill(b));

/** How a skill from a file is taken in. `own`: the one of the user's with the same command. */
export type Incoming = { from: string; problem: string | null; skill: SkillInput | null; own: Skill | null; same: boolean };
export const incoming = (read: readonly ReadSkill[], all: readonly Skill[]): Incoming[] => read.map(({ from, skill, problem }) => {
  const own = (skill && !problem && all.find((s) => !s.builtIn && s.name === skill.name)) || null;
  return { from, problem, skill, own, same: !!own && !!skill && sameSkill(own, skill) };
});

/** What is saved for the chosen ones. One that takes the place of the user's own keeps the command; any other gets one that is free. */
export function toSave(rows: readonly Incoming[], choice: (row: number) => "leave" | "add" | "replace", all: readonly Skill[]): Map<number, { skill: SkillInput; was?: string; expected?: SkillInput }> {
  const saved = new Map<number, { skill: SkillInput; was?: string; expected?: SkillInput }>(), taken: Skill[] = [...all], replaced = new Set<string>();
  rows.forEach(({ skill, own, problem }, row) => {
    const chosen = choice(row);
    if (!skill || problem || chosen === "leave") return;
    // Two files with the same command: only the first can take the place of the one there.
    if (chosen === "replace" && own && !replaced.has(own.name)) { replaced.add(own.name); saved.set(row, { skill, was: own.name, expected: inputOfSkill(own) }); return; }
    const named = { ...skill, name: taken.some((s) => s.name === skill.name) ? freeCommand(skill.name, taken) : skill.name };
    taken.push({ ...named, builtIn: false, on: true });
    saved.set(row, { skill: named });
  });
  return saved;
}
