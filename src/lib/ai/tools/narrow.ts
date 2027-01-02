import { escapeLike } from "@/lib/actual/like";
import { money } from "@/features/financial-insights/format";
import { SPECIAL_ROW, SPECIAL_ROW_ID, type CategoryInfo } from "@/lib/financial-insights/breakdowns";
import { isUncategorized } from "./shared";
import { categoryScope, eachName, fold, groupsApart, isWholeName, LIST_MARK, listed, notFound, payeesNamed } from "./names";
import { ToolError, type EntryCondition, type ToolSource } from "./source";

/**
 * Which entries count: by payee, tag, note, amount and state, and what to leave out. The same reading for every lookup that can tell
 * single entries apart, so "without the Lisbon trip" means the same in a total, a comparison and a list. The conditions go into the
 * reads themselves (`ToolSource.factsBetween`), and the calculators then work on fewer entries, unchanged.
 */

export type Names = { category?: string; account?: string; payee?: string; tag?: string };
export type EntryOptions = Names & { notes?: string | string[]; state?: "cleared" | "not-cleared" | "reconciled" | "not-reconciled"; min_amount?: string; max_amount?: string; without?: Names };

/** Something a note says or does not say. Kept apart because the parts of a split receipt have notes of their own. */
type Mark = { has: EntryCondition; lacks: EntryCondition; /** Whether entries with it are the ones that count. */ wanted: boolean; words: string; /** The tags asked for by name. */ tags?: string[] };

export type Narrowing = {
  /** What an entry has to fit. */
  conditions: EntryCondition[];
  /** What takes out the payees and tags to leave out. */
  leavingOut: EntryCondition[];
  /** The payees asked for: by id, and in words. */
  payees: Map<string, string> | null;
  payeeLabel: string | null;
  /** The other conditions in words, such as "tagged #trip". */
  said: string[];
  /** The payees and tags left out, in words. */
  without: string[];
  notes: string[];
  marks: Mark[];
};

// ─── Notes and tags ──────────────────────────────────────────────────────────

/** A tag in a note, whole: #trip is not #tripod. The pattern is the one Actual itself uses. */
export const tagPattern = (tag: string, written = (pattern: string) => pattern) => `(?<!#)#${written(tag.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))}([\\s#]|$)`;
const ANY_TAG = "(?<!#)#[^#\\s]+";
export const tagsIn = (notes: string | null): string[] => [...new Set([...(notes ?? "").matchAll(/(?<!#)#([^#\s]+)/g)].map((m) => m[1]))];
export const likeText = (text: string) => `%${escapeLike(text.trim())}%`;

/** The same tag in large and small letters, which Actual's pattern tells apart. */
const anyCase = (pattern: string) => pattern.replace(/\p{L}/gu, (c) => { const both = [...new Set([c, c.toLowerCase(), c.toUpperCase()])].filter((l) => l.length === c.length); return both.length > 1 ? `[${both.join("")}]` : c; });

const typedTag = (name: string) => name.trim().replace(/^#/, "");
/** Tags as the budget writes them, for each way the text can be read. One that is not in Actual's list of tags can still be in a note. */
async function tagsNamed(source: ToolSource, text: string): Promise<string[]> {
  const listedTags = (await source.tags()).map((t) => t.name), found = new Map<string, string[]>();
  const lists = text.replaceAll(LIST_MARK, "\n");
  for (const typed of new Set([text, ...lists.split(/[;\n]/), ...lists.split(/[;,\n]/)].map(typedTag))) {
    let same = listedTags.filter((t) => fold(t) === fold(typed));
    // A tag ends at a space or at the next #, so what has one inside is no tag.
    if (!same.length && typed && !/[\s#]/.test(typed)) {
      const rows = await source.query<{ notes: string | null }>({ table: "transactions", options: { splits: "all" }, filter: { notes: { $regexp: tagPattern(typed, anyCase) } }, select: ["notes"] });
      same = [...new Set(rows.flatMap((r) => tagsIn(r.notes)).filter((t) => fold(t) === fold(typed)))];
    }
    if (same.length) found.set(typed, same);
  }
  return [...new Set(eachName(text, (n) => found.has(typedTag(n)), (n) => { const tags = found.get(typedTag(n)); if (!tags) throw notFound("tag", n, listedTags.map((t) => `#${t}`)); return tags; }).flat())];
}

async function tagMark(source: ToolSource, text: string, wanted: boolean): Promise<Mark> {
  const plain = fold(text);
  if (plain === "any" || plain === "none") return { has: { notes: { $regexp: ANY_TAG } }, lacks: { notes: { $notregexp: ANY_TAG } }, wanted: plain === "any" ? wanted : !wanted, words: "a tag" };
  const tags = await tagsNamed(source, text);
  return {
    has: { $or: tags.map((t) => ({ notes: { $regexp: tagPattern(t) } })) }, lacks: { $and: tags.map((t) => ({ notes: { $notregexp: tagPattern(t) } })) }, wanted,
    words: tags.map((t) => `#${t}`).join(" or "), tags,
  };
}

function noteMark(text: string | string[]): Mark {
  if (Array.isArray(text)) {
    const phrases = [...new Set(text)];
    return {
      has: { $or: phrases.map((phrase) => ({ notes: { $like: likeText(phrase) } })) },
      lacks: { $or: [{ notes: null }, { $and: phrases.map((phrase) => ({ notes: { $notlike: likeText(phrase) } })) }] },
      wanted: true,
      words: `${phrases.map((phrase) => JSON.stringify(phrase)).join(" or ")} in its note`,
    };
  }
  const plain = fold(text);
  if (plain === "with" || plain === "without") return { has: { $and: [{ notes: { $ne: null } }, { notes: { $ne: "" } }] }, lacks: { $or: [{ notes: null }, { notes: "" }] }, wanted: plain === "with", words: "a note" };
  return { has: { notes: { $like: likeText(text) } }, lacks: { $or: [{ notes: null }, { notes: { $notlike: likeText(text) } }] }, wanted: true, words: `"${text}" in its note` };
}

// ─── Amount and state ────────────────────────────────────────────────────────

export const toMinor = (text: string): number => {
  const [whole, decimals = ""] = text.replace("-", "").split(".");
  return Number(whole) * 100 + Number(decimals.padEnd(2, "0"));
};

/** Between two amounts, whichever way the money went, or only one way. */
export function amountBetween({ min_amount, max_amount }: Pick<EntryOptions, "min_amount" | "max_amount">, way?: "in" | "out"): { conditions: EntryCondition[]; said: string[] } {
  const min = min_amount === undefined ? null : toMinor(min_amount), max = max_amount === undefined ? null : toMinor(max_amount);
  if (min !== null && max !== null && min > max) throw new ToolError("min_amount is larger than max_amount");
  const incoming = { $and: [{ amount: { $gte: min ?? 0 } }, ...(max === null ? [] : [{ amount: { $lte: max } }])] };
  const outgoing = { $and: [{ amount: { $lte: 0 - (min ?? 0) } }, ...(max === null ? [] : [{ amount: { $gte: 0 - max } }])] };
  const asked = min !== null || max !== null;
  return {
    conditions: way === "in" ? [incoming, { amount: { $gt: 0 } }] : way === "out" ? [outgoing, { amount: { $lt: 0 } }] : asked ? [{ $or: [incoming, outgoing] }] : [],
    said: asked ? [min !== null && max !== null ? `between ${money(min)} and ${money(max)}` : min !== null ? `of ${money(min)} or more` : `of ${money(max!)} or less`] : [],
  };
}

const STATES: Record<NonNullable<EntryOptions["state"]>, { condition: EntryCondition; said: string }> = {
  cleared: { condition: { cleared: true }, said: "cleared" }, "not-cleared": { condition: { cleared: false }, said: "not cleared" },
  reconciled: { condition: { reconciled: true }, said: "reconciled" }, "not-reconciled": { condition: { reconciled: false }, said: "not reconciled" },
};
export const stateOf = (state: NonNullable<EntryOptions["state"]>) => STATES[state];

// ─── Everything about single entries ─────────────────────────────────────────

export const idIn = (field: string, ids: readonly string[]): EntryCondition => ({ [field]: ids.length === 1 ? ids[0] : { $oneof: [...ids] } });

/** `transfers`: also the payees Actual keeps for the user's own accounts. Amounts are left to a lookup that asks for a direction as well. */
export async function narrowEntries(source: ToolSource, input: EntryOptions, { transfers = false } = {}): Promise<Narrowing> {
  const out: Narrowing = { conditions: [], leavingOut: [], payees: null, payeeLabel: null, said: [], without: [], notes: [], marks: [] };
  const known = input.payee || input.without?.payee ? (await source.payees()).filter((p) => transfers || !p.transferAccountId) : [];
  if (input.payee) {
    const read = payeesNamed(known, input.payee);
    out.payees = new Map(read.flatMap((r) => r.found.map((p) => [p.id, p.name] as const)));
    out.payeeLabel = listed(read.map((r) => (r.found.length === 1 ? r.found[0].name : `"${r.name}"`)));
    out.conditions.push(idIn("payee", [...out.payees.keys()]));
    const similar = [...new Set(read.flatMap((r) => r.similar).filter((p) => !out.payees!.has(p.id)).map((p) => p.name))];
    if (similar.length) out.notes.push(`Not counted, with a similar name: ${listed(similar, 7)}.`);
  }
  if (input.tag) {
    const mark = await tagMark(source, input.tag, true);
    out.marks.push(mark); out.conditions.push(mark.wanted ? mark.has : mark.lacks); out.said.push(mark.words === "a tag" ? (mark.wanted ? "with a tag" : "without a tag") : `tagged ${mark.words}`);
  }
  if (input.notes) {
    const mark = noteMark(input.notes);
    out.marks.push(mark); out.conditions.push(mark.wanted ? mark.has : mark.lacks); out.said.push(`${mark.wanted ? "with" : "without"} ${mark.words}`);
  }
  if (input.state) { out.conditions.push(STATES[input.state].condition); out.said.push(STATES[input.state].said); }
  if (input.without?.payee) {
    const read = payeesNamed(known, input.without.payee), left = new Map(read.flatMap((r) => r.found.map((p) => [p.id, p.name] as const)));
    const similar = [...new Set(read.flatMap((r) => r.similar).filter((p) => !left.has(p.id) && (!out.payees || out.payees.has(p.id))).map((p) => p.name))];
    if (similar.length) out.notes.push(`Not left out, with a similar name: ${listed(similar, 7)}.`);
    // An entry without a payee is not left out: "not this one" is also true of none at all.
    out.leavingOut.push(...[...left.keys()].map((id) => ({ payee: { $ne: id } })));
    out.without.push(...read.map((r) => (r.found.length <= 4 ? listed(r.found.map((p) => p.name)) : `${r.found.length} payees with "${r.name}"`)));
  }
  if (input.without?.tag) {
    const mark = await tagMark(source, input.without.tag, false);
    out.marks.push(mark); out.leavingOut.push(mark.wanted ? mark.has : mark.lacks);
    out.without.push(mark.words === "a tag" ? (mark.wanted ? "entries without a tag" : "entries with a tag") : mark.words);
  }
  return out;
}

/** Whether single entries have to be told apart, so that the sums of whole months will not do. */
export const isNarrowed = (n: Narrowing) => n.conditions.length + n.leavingOut.length > 0;

/** One entry, as far as it takes to say what it adds to a figure. */
export type EntryRow = { id: string; category: string | null; account: string; amount: number; "payee.transfer_acct": string | null };
const AT_ONCE = 400;
/** For a split by tag, where no tag was asked for. */
export const anyTag: Mark = { has: { notes: { $regexp: ANY_TAG } }, lacks: { notes: { $notregexp: ANY_TAG } }, wanted: false, words: "a tag" };

/**
 * Actual counts the parts of a split receipt, and each part has a note of its own. A tag set on the receipt as a whole is therefore on
 * none of what is counted. The figures follow Actual, but never without saying which receipts that is about.
 */
export async function splitNotes(source: ToolSource, { marks, conditions, leavingOut }: Narrowing, /** What a receipt as a whole can be found by: its days and account. It has no category. */ base: readonly EntryCondition[], /** What else a part has to fit. */ more: readonly EntryCondition[], /** What a part adds to the figure; null when it would not be in it. */ valueOf: (part: EntryRow) => number | null): Promise<string[]> {
  const notes: string[] = [];
  for (const mark of marks) {
    const parents = (await source.query<{ id: string }>({ table: "transactions", options: { splits: "none" }, filter: { $and: [...base, { is_parent: true }, mark.has] }, select: ["id"] })).map((r) => r.id);
    const others = [...conditions, ...leavingOut].filter((c) => c !== mark.has && c !== mark.lacks), values: number[] = [];
    for (let i = 0; i < parents.length; i += AT_ONCE) {
      const rows = await source.query<EntryRow>({ table: "transactions", options: { splits: "inline" }, filter: { $and: [...base, { parent_id: { $oneof: parents.slice(i, i + AT_ONCE) } }, mark.lacks, ...others, ...more] }, select: ["id", "category", "account", "amount", "payee.transfer_acct"] });
      values.push(...rows.flatMap((r) => valueOf(r) ?? []));
    }
    if (!values.length) continue;
    const parts = `${values.length} ${values.length === 1 ? "part" : "parts"} of split transactions, ${money(values.reduce((a, b) => a + b, 0))} together`;
    notes.push(mark.wanted ? `Not counted: ${parts}. Only the whole transaction has ${mark.words}, not the part itself, and Actual counts the parts.` : `Still counted: ${parts}. The whole transaction has ${mark.words}, but the part itself does not, and Actual counts the parts.`);
  }
  return notes;
}

// ─── Categories ──────────────────────────────────────────────────────────────

export type Kind = "spending" | "income";
/** Rows of a breakdown by id: a category, null for no category, or one of the rows Bench adds itself, such as loan interest. */
export type CategoryChoice = { ids: ReadonlySet<string | null>; label: string; notes: string[] };

const SPECIAL = (Object.keys(SPECIAL_ROW) as (keyof typeof SPECIAL_ROW)[]).map((key) => ({ ...SPECIAL_ROW[key], id: SPECIAL_ROW_ID[key], kind: key === "offBudgetIncome" ? "income" as const : "spending" as const }));

const wrongKind = (name: string, kind: Kind) => new ToolError(kind === "income" ? `${name} is for spending, not income. Use kind "spending".` : `${name} is for income, not spending. Use kind "income".`);

/** The categories and groups meant by one name or several, of one kind or of both. */
export function chooseCategories(categories: ReadonlyMap<string, CategoryInfo>, text: string | undefined, kind: Kind | null, /** Whether the rows Bench adds itself can be asked for. */ withSpecial = true): CategoryChoice | null {
  if (!text?.trim()) return null;
  const all = [...categories.values()], fits = (c: CategoryInfo) => kind === null || c.isIncome === (kind === "income");
  const special = withSpecial ? SPECIAL.filter((s) => kind === null || s.kind === kind) : [];
  const read = eachName(groupsApart(all, text), (n) => isWholeName(all, n), (name): { ids: (string | null)[]; label: string; notes: string[] } => {
    if (isUncategorized(name)) return { ids: [null], label: "no category", notes: [] };
    const group = fold(name.replace(/\s*>+\s*all\s*$/i, "")), asked = fold(name.replace(/\s*>\s*/, " > "));
    // What Bench adds itself, such as loan interest, is no category of the budget. A group of the same name can hold both.
    const own = special.filter((s) => fold(s.name) === asked || fold(`${s.group} > ${s.name}`) === asked || fold(s.group) === group), byGroup = own.some((s) => fold(s.group) === group);
    const alike = all.some((c) => fits(c) && fold(byGroup ? c.groupName : c.name) === (byGroup ? group : asked));
    if (own.length && !alike) return { ids: own.map((s) => s.id), label: byGroup ? own[0].group : own[0].name, notes: [] };
    let found = categoryScope(all, name)!;
    if (!found.items.some(fits)) throw wrongKind(found.label, kind!);
    // A name that also fits categories of the other kind means the ones of this kind.
    if (!found.items.every(fits)) found = categoryScope(all.filter(fits), name)!;
    return { ids: [...found.items.map((c) => c.id), ...own.map((s) => s.id)], label: found.label, notes: found.notes };
  });
  return { ids: new Set(read.flatMap((r) => r.ids)), label: listed([...new Set(read.map((r) => r.label))]), notes: read.flatMap((r) => r.notes) };
}
