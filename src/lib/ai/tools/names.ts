import { SPECIAL_ROW, type CategoryInfo } from "@/lib/financial-insights/breakdowns";
import { ToolError } from "./source";

/**
 * Finds things by the name a person says. Names in a budget carry codes, emoji and prefixes that nobody says ("[L3] Transportation",
 * "🚗 T:Fuel"), so what is asked for is compared with the words of a name, the closest way first.
 */

export const fold = (text: string) => text.trim().toLocaleLowerCase();

const wordsOf = (text: string): string[] => fold(text).normalize("NFKD").replace(/\p{M}/gu, "").match(/[\p{L}\p{N}]+/gu) ?? [];
/** The words that say something: without a code such as L3 or T, unless there is nothing else. */
const spoken = (text: string): string[] => { const all = wordsOf(text), said = all.filter((w) => w.length > 2 || (w.length === 2 && /^\p{L}+$/u.test(w))); return said.length ? said : all; };
/** "utility" and "Utilities", but not "car" and "care". */
const sameWord = (a: string, b: string): boolean => {
  if (a === b) return true;
  const [short, long] = a.length < b.length ? [a, b] : [b, a];
  return short.length >= 4 && (long.startsWith(short) || (short.length >= 5 && long.length - short.length <= 3 && long.startsWith(short.slice(0, -1))));
};

/** 0 the same name, 1 the same words, 2 a part of the name, 3 every word is in it; null for no match. */
function closeness(name: string, wanted: string): number | null {
  if (fold(name) === fold(wanted)) return 0;
  // "Joes Diner" is how people write "Joe's Diner".
  const plain = [name, wanted].map((n) => n.replace(APOSTROPHES, ""));
  const asWritten = closenessOf(name, wanted), without = plain[0] === name && plain[1] === wanted ? null : fold(plain[0]) === fold(plain[1]) ? 1 : closenessOf(plain[0], plain[1]);
  return asWritten === null ? without : without === null ? asWritten : Math.min(asWritten, without);
}
const APOSTROPHES = /['\u2018\u2019\u02bc`\u00b4]/g;
function closenessOf(name: string, wanted: string): number | null {
  const a = spoken(name), b = spoken(wanted);
  if (b.length && a.join(" ") === b.join(" ")) return 1;
  if (fold(wanted) && fold(name).includes(fold(wanted))) return 2;
  return b.length && b.every((w) => a.some((x) => sameWord(x, w))) ? 3 : null;
}

/** Whether a search for this text should list the name. */
export const fits = (name: string, wanted: string): boolean => !wanted.trim() || closeness(name, wanted) !== null;

/** The items whose name fits best. Only the closest kind of match counts, so an exact name never brings others along. */
export function matching<T>(items: readonly T[], wanted: string, labelOf: (item: T) => string): { found: T[]; level: number } {
  let level = Infinity, found: T[] = [];
  for (const item of items) {
    const at = closeness(labelOf(item), wanted);
    if (at === null || at > level) continue;
    if (at < level) { level = at; found = []; }
    found.push(item);
  }
  return { found, level };
}

/** Names that share a word or the start of one: what may have been meant. */
function similar(names: readonly string[], wanted: string): string[] {
  const starts = spoken(wanted).filter((w) => w.length >= 3).map((w) => w.slice(0, 4));
  return [...new Set(names)].filter((n) => wordsOf(n).some((w) => starts.some((s) => w.startsWith(s) || (w.length >= 3 && s.startsWith(w))))).slice(0, 12);
}
export function notFound(what: string, name: string, names: readonly string[]): ToolError {
  const near = similar(names, name), few = near.length ? near : names.length <= 40 ? [...new Set(names)] : [];
  return new ToolError(`There is no ${what} called "${name}". ${few.length ? `${near.length ? "Close to it" : "There are"}: ${few.join("; ")}. Call again with one of them if it is meant.` : "Use find to look for it."}`);
}

/** The one item a name refers to. Several, or none, is an error that lists the choices. */
export function pick<T>(items: readonly T[], name: string, labelOf: (item: T) => string, what: string): T {
  const { found } = matching(items, name, labelOf);
  if (found.length === 1) return found[0];
  if (found.length === 0) throw notFound(what, name, items.map(labelOf));
  throw new ToolError(`"${name}" matches more than one ${what}: ${found.slice(0, 10).map(labelOf).join("; ")}. Ask for one of them.`);
}

export const fullName = (c: Pick<CategoryInfo, "name" | "groupName">) => `${c.groupName} > ${c.name}`;

/** One category, for a change: when several fit, it has to be said which. */
export function pickCategory<T extends Pick<CategoryInfo, "name" | "groupName">>(categories: readonly T[], name: string): T {
  if (name.includes(">")) return pick(categories, name.replace(/\s*>\s*/, " > "), fullName, "category");
  const { found, level } = matching(categories, name, (c) => c.name), group = matching(categories, name, (c) => c.groupName);
  // "Transportation" is the group of that name, not the category "Public transport" that is only like it.
  const groupMeant = group.found.length > 0 && group.level < level;
  if (found.length === 1 && !groupMeant) return found[0];
  // Two categories with the same name are told apart by their group.
  if (found.length && !groupMeant) throw new ToolError(`"${name}" matches more than one category: ${found.slice(0, 10).map(fullName).join("; ")}. Ask for one of them.`);
  if (group.found.length) throw new ToolError(`"${name}" is a category group, not a category. In it: ${group.found.slice(0, 40).map((c) => c.name).join("; ")}.`);
  throw notFound("category", name, categories.map((c) => c.name));
}

type Named = Pick<CategoryInfo, "name" | "groupName">;
export type CategoryScope<T extends Named> = { items: T[]; label: string; /** What to say about how the name was read. */ notes: string[] };

const quoted = (names: readonly string[], max: number) => `${names.slice(0, max).join("; ")}${names.length > max ? "; and more" : ""}`;

/** Between the names of a list that was sent as one. Nobody can type it, so ["Fuel", "Oil"] is never taken for the one name "Fuel; Oil". */
export const LIST_MARK = "\u001f";

const partsOf = (text: string, mark: string | RegExp) => [...new Set(text.split(mark).map((n) => n.trim()).filter(Boolean))];

/**
 * The names in one option: "Rent; Fuel" is two, as are two lines. A name that is written with a semicolon or a line break itself is
 * tried first. Commas are only looked at when the whole text fits nothing, because names have them too ("Food, Drinks"). A text without
 * any name in it, such as ";", is refused: it must not count as nothing asked for.
 */
export function eachName<R>(text: string, known: (name: string) => boolean, read: (name: string) => R): R[] {
  if (!/[^;,\s]/.test(text.replaceAll(LIST_MARK, ""))) throw new ToolError(`There is no name in "${text.replaceAll(LIST_MARK, "; ").trim()}". Give a name, or leave the option out.`);
  if (text.includes(LIST_MARK)) return partsOf(text, LIST_MARK).flatMap((n) => eachName(n, known, read));
  if (/[;\n]/.test(text) && !known(text)) return partsOf(text, /[;\n]/).map(read);
  if (!text.includes(",")) return [read(text.trim())];
  try { return [read(text.trim())]; } catch (error) {
    const names = partsOf(text, ",");
    if (!(error instanceof ToolError) || names.length < 2) throw error;
    return names.map(read);
  }
}

/** Whether a text is the whole name of a category or group, also as "Living > Fuel". Such a name is never taken apart at its semicolons. */
export function isWholeName(all: readonly Named[], text: string): boolean {
  const asked = [fold(text), fold(text.replace(/\s*>\s*/, " > "))];
  return all.some((c) => [c.name, c.groupName, fullName(c), `${c.groupName} > all`, `${c.groupName}${EACH_GROUP}`].some((name) => asked.includes(fold(name))));
}

/** What `group` was turned into. It always means the whole group, also where a category in it is called "All". */
export const EACH_GROUP = " >> all";
/** Between a group and names that were asked for in it, where these can be one name or several. */
export const IN_GROUP = " >> ";
/** Between those groups, when several were given: a name is looked for in all of them together. */
export const GROUP_MARK = "\u001e";
/** Several names in one text, or one that is written like that: which it is, the names in the budget tell. */
export const groupsApart = (all: readonly Named[], text: string): string => text.split(LIST_MARK).flatMap((part) => {
  const at = part.indexOf(IN_GROUP);
  if (at < 0 || isWholeName(all, part)) return part;
  const first = part.slice(0, at).trim(), rest = part.slice(at + IN_GROUP.length).trim(), groupNames = [...new Set(all.map((c) => c.groupName))];
  const apart = (names: string, near: boolean) => (/[;\n]/.test(names) ? partsOf(names, /[;\n]/) : names.includes(",") && !near ? partsOf(names, ",") : [names]);
  // Groups Bench adds itself, such as the loans, are not among those of the budget.
  const isGroup = (g: string) => groupNames.some((n) => fits(n, g)) || Object.values(SPECIAL_ROW).some((s) => fold(s.group) === fold(g)) || fold(g) === "uncategorized";
  if (part.endsWith(EACH_GROUP) && first.includes(GROUP_MARK)) return first.split(GROUP_MARK).filter(Boolean).flatMap((g) => (groupNames.some((n) => fold(n) === fold(g)) ? g : apart(g, isGroup(g)))).map((g) => {
    if (!isGroup(g)) throw notFound("category group", g, groupNames);
    return fold(g) === "uncategorized" ? g : `${g}${EACH_GROUP}`;
  });
  if (part.endsWith(EACH_GROUP)) return apart(first, all.some((c) => fits(c.groupName, first) || fits(c.name, first))).map((n) => (n.includes(">") || fold(n) === "uncategorized" ? n : `${n}${EACH_GROUP}`));
  const asked = first.split(GROUP_MARK).flatMap((g) => (groupNames.some((n) => fold(n) === fold(g)) ? g : apart(g, groupNames.some((n) => fits(n, g))))), strict = asked.length > 1 || /[;,\n]/.test(asked[0]);
  const groups = asked.flatMap((g) => { const { found } = matching(groupNames, g, (n) => n); if (strict && !found.length) throw notFound("category group", g, groupNames); return found; });
  const own = all.filter((c) => groups.includes(c.groupName)), exact = own.filter((c) => fold(c.name) === fold(rest) || fold(fullName(c)) === fold(rest));
  return exact.length ? exact.map(fullName) : apart(rest, own.some((c) => fits(c.name, rest))).flatMap((n) => {
    if (n.includes(">") || !strict) return n.includes(">") ? n : `${asked[0]} > ${n}`;
    const { found } = matching(own, n, (c) => c.name);
    if (!found.length) throw notFound("category in those groups", n, own.map((c) => c.name));
    return found.map(fullName);
  });
}).join(LIST_MARK);

/**
 * The categories meant by one name, for reading. Money is budgeted for categories and people also think in groups, and a model does not
 * know which of the two a name is: both are looked at, and the category comes first when both fit equally well. A name that fits
 * several categories means all of them, and the answer says which. "Living > Fuel" is one in a group, "Living > all" the whole group.
 */
function oneName<T extends Named>(all: readonly T[], name: string): CategoryScope<T> {
  const groupNames = [...new Set(all.map((c) => c.groupName))];
  const inGroups = (found: readonly string[], asked: string, notes: string[]): CategoryScope<T> => {
    const wanted = new Set(found);
    return { items: all.filter((c) => wanted.has(c.groupName)), label: found.length > 3 ? `${found.length} groups with "${asked}"` : found.join(", "), notes: [...notes, ...(found.length > 1 ? [`"${asked}" fits ${found.length} category groups, all counted: ${quoted(found, 15)}.`] : [])] };
  };
  const at = name.indexOf(">");
  if (at > 0 && !all.some((c) => fold(c.name) === fold(name))) {
    const first = name.slice(0, at).trim(), rest = name.slice(at + 1).trim(), groups = matching(groupNames, first, (g) => g).found;
    const own = all.filter((c) => groups.includes(c.groupName)), found = matching(own, rest, (c) => c.name).found;
    // "all" is the whole group before it is a part of "Allowance", unless a category is called just that.
    const whole = !rest || name.endsWith(EACH_GROUP) || (fold(rest) === "all" && !own.some((c) => fold(c.name) === "all"));
    if (!whole && found.length) return told(found, rest);
    if (whole) {
      if (groups.length) return inGroups(groups, first, []);
      // A model can call a category a group.
      return { ...oneName(all, first) };
    }
    const elsewhere = oneName(all, rest);
    return { ...elsewhere, notes: [`There is no "${rest}" in ${groups.length ? quoted(groups, 3) : `a group called "${first}"`}, so it was looked for in all groups.`, ...elsewhere.notes] };
  }
  const categories = matching(all, name, (c) => c.name), groups = matching(groupNames, name, (g) => g);
  if (groups.found.length && groups.level < categories.level) return inGroups(groups.found, name, [`"${name}" is a category group, so all its categories are counted.`]);
  if (!categories.found.length) throw notFound("category or category group", name, all.flatMap((c) => [c.name, c.groupName]));
  const scope = told(categories.found, name), twin = groups.level <= 1 && groups.level === categories.level ? groups.found[0] : null;
  return twin && all.some((c) => c.groupName === twin && !scope.items.includes(c)) ? { ...scope, notes: [...scope.notes, `There is also a category group called ${twin}. Only the category is counted; the whole group is "${twin} > all".`] } : scope;
}
function told<T extends Named>(found: T[], name: string): CategoryScope<T> {
  if (found.length === 1) return { items: found, label: found[0].name, notes: [] };
  return { items: found, label: `${found.length} categories with "${name}"`, notes: [`"${name}" fits ${found.length} categories, all counted: ${quoted(found.map(fullName), 15)}.`] };
}

/** The same for one name or several. */
export function categoryScope<T extends Named>(all: readonly T[], text: string | undefined): CategoryScope<T> | null {
  if (!text?.trim()) return null;
  const read = eachName(groupsApart(all, text), (n) => isWholeName(all, n), (n) => oneName(all, n));
  return { items: [...new Set(read.flatMap((r) => r.items))], label: listed([...new Set(read.map((r) => r.label))]), notes: read.flatMap((r) => r.notes) };
}

/** Names in a title: a few of them, then how many more. */
export const listed = (names: readonly string[], max = 4): string => (names.length <= 1 ? names[0] ?? "" : names.length <= max ? `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}` : `${names.slice(0, max - 1).join(", ")} and ${names.length - max + 1} more`);

export type NamedPayee = { id: string; name: string; transferAccountId?: string | null };

/** The payees meant by a name, found the way categories are. Also returned: others with a similar name, which are not counted. */
export function payeesNamed<T extends NamedPayee>(payees: readonly T[], text: string): { name: string; found: T[]; similar: T[] }[] {
  return eachName(text, (n) => payees.some((p) => fold(p.name) === fold(n)), (name) => {
    const { found } = matching(payees, name, (p) => p.name);
    if (!found.length) {
      const near = similar(payees.map((p) => p.name), name);
      throw new ToolError(`There is no payee with "${name}" in its name. ${near.length ? `Close to it: ${near.join("; ")}. ` : ""}Try a shorter part of it, or search_transactions with text, which also looks in notes.`);
    }
    return { name, found, similar: payees.filter((p) => !found.includes(p) && fits(p.name, name)) };
  });
}
