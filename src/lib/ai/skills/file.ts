import type { SkillInput } from "./skill";

/** Skills as SKILL.md files, the format other AI apps use: a few named lines between two rows of ---, then the instructions. */

export const SKILL_FILE_MAX_BYTES = 200_000;

/** What the format has no line of its own for. It allows any names under `metadata`, with text as values. */
const TITLE = "title", INPUT = "input", INPUT_NEEDED = "input-needed", CHANGES = "prepares-changes", GROUP = "group";
/** As other apps write it for a skill that the model does not choose by itself. */
const ONLY_BY_HAND = "disable-model-invocation";

export function skillFile({ name, title, description, text, input, changes, auto, group }: SkillInput): string {
  const said = (value: string) => JSON.stringify(value);
  return [
    "---", `name: ${name}`, `description: ${said(description)}`, ...(auto ? [] : [`${ONLY_BY_HAND}: true`]), "metadata:", `  ${TITLE}: ${said(title)}`, ...(group ? [`  ${GROUP}: ${said(group)}`] : []),
    ...(input ? [`  ${INPUT}: ${said(input.label)}`, `  ${INPUT_NEEDED}: "${input.needed}"`] : []), `  ${CHANGES}: "${changes}"`,
    "---", "", text, "",
  ].join("\n");
}

function value(raw: string): string {
  const text = raw.trim();
  if (text.startsWith('"')) { const end = /^"(?:[^"\\]|\\.)*"/.exec(text)?.[0]; if (end) try { return String(JSON.parse(end)); } catch { return end.slice(1, -1); } }
  if (text.startsWith("'")) { const end = /^'(?:[^']|'')*'/.exec(text)?.[0]; if (end) return end.slice(1, -1).replaceAll("''", "'"); }
  return text.replace(/(^|\s)#.*$/, "").trim();
}

/** The named lines at the top: text, text over several lines, and one level below a name, as "metadata.title". Anything else is passed over. */
function namedLines(head: string): Map<string, string> {
  const found = new Map<string, string>(), lines = head.split("\n");
  const indent = (text: string) => text.length - text.trimStart().length;
  let above = "";
  for (let i = 0; i < lines.length; i += 1) {
    const [, space, name, rest] = /^(\s*)([\w-]+):(?:\s+(.*)|\s*)$/.exec(lines[i]) ?? [];
    if (name === undefined) continue;
    if (!space) above = name;
    const more: string[] = [];
    const block = /^[|>][+-]?\d?\s*$/.test((rest ?? "").trim());
    // What goes on in the lines below it, further in. Without a block sign, only when the line had begun to say something.
    if (block || rest?.trim()) while (i + 1 < lines.length && (indent(lines[i + 1]) > space.length || !lines[i + 1].trim())) more.push(lines[(i += 1)].trim());
    const text = block ? more.join(rest!.trim().startsWith("|") ? "\n" : " ").trim() : value([rest ?? "", ...more].join(" "));
    if (text) found.set(space ? `${above}.${name}` : name, text);
  }
  return found;
}

/** What a file says, for the user to check before it is saved. What is missing stays empty. */
export function readSkillFile(content: string): SkillInput {
  const text = content.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
  const [, head = "", body = text] = /^\s*---[ \t]*\n([\s\S]*?)\n---[ \t]*(?:\n([\s\S]*))?$/.exec(text) ?? [];
  const lines = namedLines(head), meta = (key: string) => lines.get(`metadata.${key}`), name = lines.get("name") ?? "";
  const spoken = name.replace(/[-_]+/g, " ").trim(), label = meta(INPUT), group = meta(GROUP);
  return {
    name, title: meta(TITLE) ?? (spoken && spoken[0].toUpperCase() + spoken.slice(1)), description: (lines.get("description") ?? "").replace(/\s+/g, " "), text: (head ? body ?? "" : text).trim(),
    ...(label ? { input: { label, needed: meta(INPUT_NEEDED) === "true" } } : {}), changes: meta(CHANGES) === "true", auto: lines.get(ONLY_BY_HAND) !== "true", ...(group ? { group } : {}),
  };
}
