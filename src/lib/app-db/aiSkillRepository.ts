import { BUILT_IN_SKILLS } from "@/lib/ai/skills/builtIn";
import { inputOfSkill, MAX_SKILLS, skillAction, type Skill, type SkillInput } from "@/lib/ai/skills/skill";
import { AppDbConflictError, AppDbValidationError } from "./errors";
import type { SqliteDatabase } from "./types";

type Row = { name: string; title: string; description: string; text: string; input_label: string | null; input_needed: number; changes: number; auto: number; group_name: string | null; updated_at: string };

const isBuiltIn = (name: string) => BUILT_IN_SKILLS.some((s) => s.name === name);

/** The skills of a budget: the user's own first, then Bench's. One of the user's stands in for one of Bench's with the same name, which a later version of Bench can bring. */
export function listAiSkills(db: SqliteDatabase, budgetSyncId: string): Skill[] {
  const off = new Set(db.prepare("SELECT name FROM ai_skills_off WHERE budget_sync_id = ?").all<{ name: string }>(budgetSyncId).map((r) => r.name));
  const own = db.prepare("SELECT name, title, description, text, input_label, input_needed, changes, auto, group_name, updated_at FROM ai_skills WHERE budget_sync_id = ? ORDER BY title COLLATE NOCASE, name").all<Row>(budgetSyncId);
  const taken = new Set(own.map((r) => r.name));
  return [
    ...own.map((r): Skill => ({ name: r.name, title: r.title, description: r.description, text: r.text, ...(r.input_label ? { input: { label: r.input_label, needed: r.input_needed === 1 } } : {}), changes: r.changes === 1, auto: r.auto === 1, ...(r.group_name ? { group: r.group_name } : {}), builtIn: false, on: !off.has(r.name), updatedAt: r.updated_at })),
    ...BUILT_IN_SKILLS.filter((s) => !taken.has(s.name)).map((s): Skill => ({ ...s, builtIn: true, on: !off.has(s.name) })),
  ];
}

/** Saves, removes or switches one skill, or takes in several, and gives the skills as they are then. */
export function changeAiSkills(db: SqliteDatabase, budgetSyncId: string, input: unknown): Skill[] {
  const budget = budgetSyncId.trim();
  if (!budget) throw new AppDbValidationError("budgetSyncId is required");
  const parsed = skillAction.safeParse(input);
  if (!parsed.success) throw new AppDbValidationError(parsed.error.issues[0]?.message ?? "This could not be saved");
  const action = parsed.data;
  const isOwn = (name: string) => !!db.prepare("SELECT 1 FROM ai_skills WHERE budget_sync_id = ? AND name = ?").get(budget, name);
  const forget = (name: string) => {
    db.prepare("DELETE FROM ai_skills WHERE budget_sync_id = ? AND name = ?").run(budget, name);
    db.prepare("DELETE FROM ai_skills_off WHERE budget_sync_id = ? AND name = ?").run(budget, name);
  };
  const unchanged = (name: string, expected: SkillInput | undefined) => {
    const now = expected && listAiSkills(db, budget).find((s) => !s.builtIn && s.name === name);
    if (now && JSON.stringify(inputOfSkill(now)) !== JSON.stringify(inputOfSkill(expected))) throw new AppDbConflictError("This skill was changed meanwhile, so it stays as it is now. Open it again to see it.");
  };
  const save = ({ skill, was, expected }: { skill: SkillInput; was?: string; expected?: SkillInput }) => {
    if (was !== undefined && !isOwn(was)) throw new AppDbConflictError("This skill was deleted in another tab. Save it as a new one.");
    if (was !== undefined) unchanged(was, expected);
    if (skill.name !== was && (isOwn(skill.name) || isBuiltIn(skill.name))) throw new AppDbConflictError(`There is a skill with the command /${skill.name} already. Choose another command.`);
    if (was === undefined && db.prepare("SELECT count(*) AS n FROM ai_skills WHERE budget_sync_id = ?").get<{ n: number }>(budget)!.n >= MAX_SKILLS) throw new AppDbValidationError(`Bench keeps up to ${MAX_SKILLS} of your own skills for a budget`);
    const off = was !== undefined && !!db.prepare("SELECT 1 FROM ai_skills_off WHERE budget_sync_id = ? AND name = ?").get(budget, was);
    if (was !== undefined) forget(was);
    db.prepare("INSERT INTO ai_skills (budget_sync_id, name, title, description, text, input_label, input_needed, changes, auto, group_name, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .run(budget, skill.name, skill.title, skill.description, skill.text, skill.input?.label ?? null, skill.input?.needed ? 1 : 0, skill.changes ? 1 : 0, skill.auto ? 1 : 0, skill.group ?? null, new Date().toISOString());
    if (off) db.prepare("INSERT OR IGNORE INTO ai_skills_off (budget_sync_id, name) VALUES (?, ?)").run(budget, skill.name);
  };
  return db.transaction(() => {
    if (action.do === "remove") {
      unchanged(action.name, action.expected);
      if (isOwn(action.name)) forget(action.name);
    } else if (action.do === "switch") {
      if (!isOwn(action.name) && !isBuiltIn(action.name)) throw new AppDbConflictError("This skill was deleted in another tab");
      if (action.on) db.prepare("DELETE FROM ai_skills_off WHERE budget_sync_id = ? AND name = ?").run(budget, action.name);
      else db.prepare("INSERT OR IGNORE INTO ai_skills_off (budget_sync_id, name) VALUES (?, ?)").run(budget, action.name);
    } else if (action.do === "import") {
      for (const one of action.skills) save(one);
    } else save(action);
    return listAiSkills(db, budget);
  })();
}
