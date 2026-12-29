import type { ToolResult } from "./tools/definitions";

/**
 * Checks the figures and dates in an answer against what the lookups returned. It is plain matching, not another model's opinion: an amount
 * or percentage that appears in no result, and was not in the user's own question, is reported. It cannot tell whether a true
 * figure was used for the wrong thing, so it backs up the sources listed under an answer rather than replacing them.
 */

export type Lookup = { name: string; input?: unknown; result?: ToolResult };

/** Numbers as people and tools write them, with a sign, thousands separators, decimals and a following %. */
const NUMBER = /(?<![\p{L}\p{N}.,:/-])[-−+]?(?:\d{1,3}(?:([,.\u00a0\u202f'])\d{3})(?:\1\d{3})*(?:[.,]\d{1,2})?|\d+(?:[.,]\d+)?)(?![\p{L}\p{N}])(?:\s?%)?/gu;

type Figure = { text: string; /** The size of the number; the sign is left out, since "spent 50" and "-50" say the same. */ value: number; decimals: number; percent: boolean; grouped: boolean; /** Written with a currency sign, or with the budget's currency. */ money?: boolean };

function parse(token: string): Figure {
  const percent = /%$/.test(token);
  const text = token.trim();
  let digits = text.replace(/%$/, "").replace(/^[-−+]/, "").trim();
  const decimal = /([.,])(\d+)$/.exec(digits);
  const separators = digits.match(/[,.\u00a0\u202f']/g) ?? [];
  // "1,234" and "1.234" are thousands; "12.5" and "1,234.56" end in decimals.
  const isDecimal = !!decimal && (decimal[2].length !== 3 || (separators.length === 1 && digits.startsWith("0")) || new Set(separators).size > 1);
  const decimals = isDecimal ? decimal[2].length : 0;
  if (isDecimal) digits = `${digits.slice(0, digits.length - decimals - 1).replace(/\D/g, "")}.${decimal[2]}`;
  else digits = digits.replace(/\D/g, "");
  return { text, value: Number(digits), decimals, percent, grouped: separators.length - (isDecimal ? 1 : 0) > 0 };
}

const besideCurrency = (before: string, after: string, code?: string) => /\p{Sc}\s?[-−+]?$/u.test(before) || /^\s?\p{Sc}/u.test(after) || (!!code && (new RegExp(`\\b${code}\\s?[-−+]?$`).test(before) || new RegExp(`^\\s?${code}\\b`).test(after)));
const figuresIn = (text: string, code?: string): Figure[] => [...text.matchAll(NUMBER)].map((m) => ({ ...parse(m[0]), money: besideCurrency(text.slice(0, m.index), text.slice(m.index + m[0].length), code) }));

/** Dates and times hold numbers that are not figures. */
const withoutDates = (text: string) => text.replace(/\b\d{4}-\d{2}(-\d{2})?\b|\b\d{1,2}[/.]\d{1,2}[/.]\d{2,4}\b|\b\d{1,2}:\d{2}\b/g, " ");

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const MONTH = "(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)";
const DAY = new RegExp(`\\b(\\d{4})-(\\d{2})-(\\d{2})\\b|\\b(\\d{1,2})(?:st|nd|rd|th)?\\s+(?:of\\s+)?${MONTH}\\b|\\b${MONTH}\\.?\\s+(\\d{1,2})(?:st|nd|rd|th)?\\b(?![,.]?\\d)`, "gi");
/** The days named in a text, as written and as month-day: a year is often left out. English names of months, and ISO dates. */
const daysIn = (text: string) => [...text.matchAll(DAY)].map((m) => {
  const month = m[2] ? Number(m[2]) : MONTHS.indexOf((m[5] ?? m[6]).slice(0, 3).toLowerCase()) + 1;
  return { text: m[0], day: `${month}-${Number(m[3] ?? m[4] ?? m[7])}` };
});

const key = (value: number) => value.toFixed(4);

class Known {
  private exact = new Set<string>();
  private values: number[] = [];
  add(value: number) { const k = key(value); if (!this.exact.has(k)) { this.exact.add(k); this.values.push(value); } }
  isExact(value: number): boolean { return this.exact.has(key(value)); }
  /** The figure itself, or the same figure rounded to the decimals it is written with. */
  has(figure: Figure): boolean {
    if (this.exact.has(key(figure.value))) return true;
    if (figure.decimals >= 2) return false;
    const step = 10 ** -figure.decimals;
    return this.values.some((v) => Math.abs(v - figure.value) <= step / 2 + 1e-9);
  }
}

/** Counts such as "12 months", and the 100 of a percentage, are not claims about the budget. "$75" is one. */
const isPlain = (f: Figure) => !f.money && !f.grouped && f.decimals === 0 && (f.percent ? f.value === 0 || f.value === 100 : f.value <= 100 || f.value === 365 || f.value === 366);

function addResult(known: Known, result: ToolResult) {
  const cells = [...Object.values(result.totals ?? {}), ...(result.rows ?? []).flat(), ...(result.notes ?? []), ...(result.text ? [result.text] : [])];
  if (result.listed) known.add(result.listed.of);
  for (const cell of cells) {
    if (typeof cell === "number") known.add(Math.abs(cell));
    else if (typeof cell === "string") for (const figure of figuresIn(withoutDates(cell))) known.add(figure.value);
  }
}

/** Follows a conversation in its order, so each question and lookup is read once however long it gets. */
export class FigureCheck {
  private known = new Known();
  private days = new Set<string>();
  private currency?: string;
  /** Days are only checked against lookups that had any. */
  private hasDays = false;
  question(text: string): void { for (const d of daysIn(text)) this.days.add(d.day); for (const figure of figuresIn(withoutDates(text))) this.known.add(figure.value); }
  lookup({ name, input, result }: Lookup): void {
    const known = this.known;
    this.currency = result?.currency ?? this.currency;
    if (!result) return;
    if (name === "calculate") {
      // A result is only as good as what went in: a sum of made-up numbers stays unmatched.
      const expression = String((input as { expression?: unknown } | undefined)?.expression ?? "");
      const operands = [...expression.matchAll(/\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?/g)].map((m): Figure => { /* In a calculation a point is always a decimal. */ const digits = m[0].replaceAll(",", ""); return { text: m[0], value: Number(digits), decimals: digits.split(".")[1]?.length ?? 0, percent: false, grouped: m[0].includes(",") }; });
      // 17.5% is also written as 0.175, or as 1.175 or 0.825 with what it is added to or taken from.
      const isPart = (o: Figure) => o.value < 2 && o.decimals > 0 && [o.value, Math.abs(o.value - 1)].some((part) => known.isExact(part * 100) || Math.abs(part * 100 - Math.round(part * 100)) < 1e-9);
      if (!operands.every((o) => isPlain(o) || known.has(o) || isPart(o))) return;
      for (const value of Object.values(result.totals ?? {})) if (typeof value === "string") for (const figure of figuresIn(value)) known.add(figure.value);
      return;
    }
    addResult(known, result);
    // Of a prepared change, how much more or less a line gets is plain from the two amounts beside each other.
    if (result.columns?.[1] === "now" && result.columns[2] === "will be") for (const row of result.rows ?? []) {
      const [now, next] = [row[1], row[2]].map((cell) => { const figure = typeof cell === "string" ? figuresIn(cell)[0] : undefined; return figure && (String(cell).trimStart().startsWith("-") ? -figure.value : figure.value); });
      if (now !== undefined && next !== undefined) known.add(Math.abs(next - now));
    }
    const { period, totals = {}, rows = [], notes = [], text = "" } = result;
    for (const cell of [period?.from, period?.to, ...Object.values(totals), ...rows.flat(), ...notes, text]) if (typeof cell === "string") for (const d of daysIn(cell)) { this.days.add(d.day); this.hasDays = true; }
  }
  /** The figures and days in `answer` that neither the lookups nor the user's own words account for so far, as written, each once. */
  unmatched(answer: string): string[] {
    const text = withoutDates(answer.replace(/```[\s\S]*?```/g, " "));
    const missing = figuresIn(text, this.currency).filter((f) => !isPlain(f) && !isYear(f) && !this.known.has(f));
    const days = this.hasDays ? daysIn(answer).filter((d) => !this.days.has(d.day)) : [];
    return [...new Set([...missing, ...days].map((f) => f.text))];
  }
}

const isYear = (f: Figure) => !f.grouped && !f.percent && f.decimals === 0 && f.value >= 1900 && f.value <= 2100;
