import { addMonths } from "@/lib/financial-models/calendar/dates";
import { monthLabel } from "@/lib/financial-insights/period";
import { ToolError } from "./tools/source";

/**
 * The dashboards of Actual's Reports page: what its cards are called there and here, how they are kept, and where they stand. Actual
 * works the figures of a card out itself; Bench only says what a card is about.
 */

/** A condition as Actual's own filters keep it. */
export type CardCondition = { field: string; op: string; value: unknown };
export type CardMeta = Record<string, unknown>;
/** Twelve columns wide; a row is 100 pixels high. */
export type Box = { x: number; y: number; width: number; height: number };
export type DashboardCard = Box & { id: string; dashboardId: string; type: string; meta: CardMeta | null };
export type Dashboard = { id: string; name: string; cards: DashboardCard[] };
export type DashboardWrites = {
  createPage(name: string): Promise<string>;
  renamePage(id: string, name: string): Promise<void>;
  /** With its cards. Actual keeps the last page. */
  deletePage(id: string): Promise<void>;
  addCard(card: Omit<DashboardCard, "id">): Promise<string>;
  updateCard(id: string, patch: Partial<Pick<DashboardCard, "meta" | keyof Box>>): Promise<void>;
  removeCard(id: string): Promise<void>;
};

type Kind = {
  type: string;
  /** What Actual calls a card without a name of its own. */
  title: string;
  /** What it shows, in a few words. */
  shows: string;
  width: number; height: number;
  /** Never smaller, as in Actual. */
  least: [width: number, height: number];
  /** The period when none is given; null when it has none. */
  period: string | null;
  /** It can be narrowed to accounts, categories or payees. */
  narrows: boolean;
  /** An experimental feature of Actual, by its key and the name in its settings. Without it the place of the card stays empty. */
  flag?: [key: string, name: string, only?: "before 27.1.0"];
};
export const CARD_KINDS = {
  total: { type: "summary-card", title: "Summary", shows: "one figure", width: 3, height: 2, least: [2, 2], period: "this-month", narrows: true },
  spending: { type: "spending-card", title: "Monthly Spending", shows: "spending day by day", width: 6, height: 3, least: [3, 2], period: null, narrows: true },
  "net-worth": { type: "net-worth-card", title: "Net Worth", shows: "net worth over time", width: 6, height: 3, least: [3, 2], period: "last-12-months", narrows: true },
  "cash-flow": { type: "cash-flow-card", title: "Cash Flow", shows: "money in and out", width: 6, height: 3, least: [2, 2], period: "this-month", narrows: true },
  calendar: { type: "calendar-card", title: "Calendar", shows: "income and spending on each day", width: 6, height: 4, least: [3, 2], period: "this-month", narrows: true },
  "age-of-money": { type: "age-of-money-card", title: "Age of Money", shows: "how old the money is when it is spent", width: 6, height: 3, least: [3, 2], period: "last-12-months", narrows: true },
  budget: { type: "budget-analysis-card", title: "Budget Analysis", shows: "budgeted, spent and balance by month", width: 6, height: 3, least: [3, 2], period: "last-6-months", narrows: true, flag: ["budgetAnalysisReport", "Budget Analysis Report"] },
  "money-flow": { type: "sankey-card", title: "Sankey", shows: "where the money goes, as a flow", width: 12, height: 4, least: [3, 3], period: "this-month", narrows: true, flag: ["sankeyReport", "Sankey report", "before 27.1.0"] },
  forecast: { type: "balance-forecast-card", title: "Balance Forecast", shows: "balances ahead, from the schedules", width: 6, height: 3, least: [3, 2], period: "next-12-months", narrows: true, flag: ["balanceForecastReport", "Balance Forecast Report"] },
  text: { type: "markdown-card", title: "Text", shows: "text", width: 12, height: 1, least: [2, 1], period: null, narrows: false },
  report: { type: "custom-report", title: "Custom report", shows: "a custom report", width: 6, height: 3, least: [2, 1], period: null, narrows: false },
} as const satisfies Record<string, Kind>;
export type CardKind = keyof typeof CARD_KINDS;
export const CARD_KIND_NAMES = Object.keys(CARD_KINDS) as [CardKind, ...CardKind[]];
export const kindOf = (type: string): Kind | undefined => Object.values<Kind>(CARD_KINDS).find((k) => k.type === type);

/** What a card keeps. Nothing for one that cannot be read, so that it does not hold up the others. */
function metaIn(kept: unknown): CardMeta | null {
  if (typeof kept !== "string") return kept as CardMeta | null;
  try { return JSON.parse(kept) as CardMeta | null; } catch { return null; }
}

type Query = <T>(query: Record<string, unknown>) => Promise<T[]>;
/** Every dashboard with its cards, from the top left on. Read by a query, so both kinds of connection can. */
export async function readDashboards(query: Query): Promise<Dashboard[]> {
  type Row = { id: string; dashboard_page_id: string; type: string; x: number; y: number; width: number; height: number; meta: unknown };
  const [pages, rows] = await Promise.all([
    query<{ id: string; name: string | null }>({ table: "dashboard_pages", select: ["id", "name"] }),
    query<Row>({ table: "dashboard", select: ["id", "dashboard_page_id", "type", "x", "y", "width", "height", "meta"] }),
  ]);
  const cards = rows.map(({ dashboard_page_id, meta, ...r }): DashboardCard => ({ ...r, dashboardId: dashboard_page_id, meta: metaIn(meta) })).sort((a, b) => a.y - b.y || a.x - b.x || a.id.localeCompare(b.id));
  return pages.map((p) => ({ id: p.id, name: p.name ?? "", cards: cards.filter((c) => c.dashboardId === p.id) }));
}

/** The experimental features of Actual that are on. */
export async function readFlags(query: Query): Promise<Set<string>> {
  const rows = await query<{ id: string; value: unknown }>({ table: "preferences", select: ["id", "value"] });
  return new Set(rows.flatMap((r) => (r.id.startsWith("flags.") && String(r.value) === "true" ? [r.id.slice(6)] : [])));
}
/** Actual's own custom reports. */
export const readReports = (query: Query) => query<{ id: string; name: string }>({ table: "custom_reports", select: ["id", "name"] });

// ─── Periods ─────────────────────────────────────────────────────────────────

export type CardPeriod = { start: string; end: string; mode: string };
const NAMED: Record<string, string> = { "last-month": "lastMonth", "this-quarter": "currentQuarter", "last-quarter": "previousQuarter", "this-year": "yearToDate", "last-year": "lastYear" };
export const PERIOD_WORDS = "this-month, last-month, last-6-months (with this one), this-quarter, last-quarter, this-year, last-year, all, or 2026-01 to 2026-06. forecast: next-3-, next-6- or next-12-months";

/** A period as a card keeps it. One that moves on keeps moving in Actual; `firstMonth` is where all begins. */
export function cardPeriod(text: string, today: string, firstMonth: string | null): CardPeriod {
  const month = today.slice(0, 7), asked = text.trim().toLowerCase(), some = /^last-(\d{1,3})-months$/.exec(asked), fixed = /^(\d{4}-(?:0[1-9]|1[0-2]))(?: to (\d{4}-(?:0[1-9]|1[0-2])))?$/.exec(asked);
  const back = (n: number) => addMonths(`${month}-01`, -n).slice(0, 7);
  if (asked === "this-month") return { start: month, end: month, mode: "sliding-window" };
  if (some && Number(some[1]) >= 1) return { start: back(Number(some[1]) - 1), end: month, mode: "sliding-window" };
  // Actual works these out from the day it is; the months only have to be there.
  if (NAMED[asked]) return { start: back(asked === "last-month" ? 1 : 0), end: back(asked === "last-month" ? 1 : 0), mode: NAMED[asked] };
  if (asked === "all") return { start: firstMonth && firstMonth < month ? firstMonth : month, end: month, mode: "full" };
  if (fixed && (fixed[2] ?? fixed[1]) >= fixed[1]) return { start: fixed[1], end: fixed[2] ?? fixed[1], mode: "static" };
  throw new ToolError(`A card's period is one of: ${PERIOD_WORDS}.`);
}

const monthsBetween = (a: string, b: string) => (Number(b.slice(0, 4)) - Number(a.slice(0, 4))) * 12 + Number(b.slice(5, 7)) - Number(a.slice(5, 7));
export function periodText(frame: Partial<CardPeriod> | undefined): string | null {
  if (!frame?.mode) return null;
  const named = Object.entries(NAMED).find(([, mode]) => mode === frame.mode);
  if (named) return named[0].replace("-", " ");
  const { start = "", end = "" } = frame;
  if (frame.mode === "full") return "all time";
  if (frame.mode === "sliding-window") { const n = monthsBetween(start, end) + 1; return start.length > 7 ? "the last days" : n <= 1 ? "this month" : `last ${n} months`; }
  if (frame.mode !== "static") return null;
  return start.slice(0, 7) === end.slice(0, 7) ? monthLabel(start.slice(0, 7)) : `${monthLabel(start.slice(0, 7))} to ${monthLabel(end.slice(0, 7))}`;
}

// ─── What a card is called and says ──────────────────────────────────────────

const plainLine = (text: string) => (text.split("\n").find((l) => l.trim()) ?? "").replace(/^[#>*\-\s]+/, "").replace(/[*_`]/g, "").trim();
/** The name to know a card by. `reports`: the names of the custom reports. */
export function cardName(card: Pick<DashboardCard, "type" | "meta">, reports: ReadonlyMap<string, string>): string {
  const meta = card.meta ?? {};
  if (card.type === "custom-report") return reports.get(String(meta.id)) ?? "A custom report that is gone";
  if (card.type === "markdown-card") return plainLine(String(meta.content ?? "")).slice(0, 60) || "Text";
  return (typeof meta.name === "string" && meta.name.trim()) || kindOf(card.type)?.title || card.type.replace(/-card$/, "").replaceAll("-", " ");
}

const SUMS: Record<string, string> = { sum: "total", avgPerMonth: "average a month", avgPerYear: "average a year", avgPerTransact: "average an entry", percentage: "a share in percent" };
const contentType = (meta: CardMeta): string => { try { return String((JSON.parse(String(meta.content)) as { type?: unknown }).type ?? "sum"); } catch { return "sum"; } };

function conditionText({ field, op, value }: CardCondition, names: ReadonlyMap<string, string>): string {
  if (field === "transfer") return value ? "only transfers" : "no transfers";
  if (field === "account" && (op === "onBudget" || op === "offBudget")) return op === "onBudget" ? "accounts on budget" : "accounts off budget";
  if (field === "amount" && value === 0) return op === "lt" || op === "lte" ? "money out" : "money in";
  const list = (Array.isArray(value) ? value : [value]).map((v) => names.get(String(v)) ?? String(v)), said = list.length > 4 ? `${list.slice(0, 3).join(", ")} and ${list.length - 3} more` : list.join(", ");
  return op === "is" || op === "oneOf" ? said : op === "isNot" || op === "notOneOf" ? `not ${said}` : `${field.replaceAll("_", " ")} ${op} ${said}`;
}

/** What it is narrowed to. The three conditions of a plain "money out" are one thing to a reader. */
function conditionsText(meta: CardMeta, names: ReadonlyMap<string, string>): string[] {
  const all = Array.isArray(meta.conditions) ? (meta.conditions as CardCondition[]) : [], has = (field: string) => all.find((c) => c.field === field);
  if (meta.conditionsOp === "or") return all.length ? [all.map((c) => conditionText(c, names)).join(" or ")] : [];
  const amount = has("amount"), plain = !!amount && amount.value === 0 && has("transfer")?.value === false && has("account")?.op === "onBudget";
  const rest = plain ? all.filter((c) => c !== amount && c.field !== "transfer" && c.op !== "onBudget") : all;
  return [...(plain ? [conditionText(amount!, names)] : []), ...rest.map((c) => conditionText(c, names))];
}

/** What a card shows, as one line. `names`: of accounts, categories, groups and payees, by id. */
export function cardText(card: Pick<DashboardCard, "type" | "meta">, names: ReadonlyMap<string, string>): string {
  const meta = card.meta ?? {}, kind = kindOf(card.type), parts: (string | null)[] = [];
  if (card.type === "summary-card") parts.push(SUMS[contentType(meta)] ?? "one figure");
  else parts.push(kind?.shows ?? card.type);
  if (card.type === "spending-card") {
    const range = meta.averageRange as { mode?: string; months?: number } | undefined;
    parts.push(meta.mode === "budget" ? "against the budget" : meta.mode === "average" ? `against the average of ${range?.mode === "all-time" ? "all months" : range?.mode === "year-to-date" ? "this year" : `${range?.months ?? 3} months`}`
      : typeof meta.compare === "string" && typeof meta.compareTo === "string" && monthsBetween(meta.compareTo, meta.compare) === 12 ? "against the same month last year" : "against the month before");
  }
  if (card.type === "balance-forecast-card") {
    if (typeof meta.monthsFromToday === "number") parts.push(`next ${meta.monthsFromToday} months`);
    if (Array.isArray(meta.accounts)) parts.push(meta.accounts.map((id) => names.get(String(id)) ?? "an account that is gone").join(", "));
  }
  if (card.type !== "custom-report" && card.type !== "markdown-card") {
    parts.push(periodText(meta.timeFrame as CardPeriod | undefined), ...conditionsText(meta, names));
  }
  return parts.filter(Boolean).join(", ");
}

// ─── Where they stand ────────────────────────────────────────────────────────

export const COLUMNS = 12;
/** Puts cards in rows in the order they come, each row filled to the full width and with one height, so nothing is left ragged. */
export function laidOut(sizes: readonly { width: number; height: number }[], top = 0): Box[] {
  const rows: { width: number; height: number }[][] = [];
  for (const size of sizes) {
    const row = rows.at(-1), width = Math.min(size.width, COLUMNS);
    if (row && row.reduce((s, c) => s + c.width, 0) + width <= COLUMNS) row.push({ ...size, width }); else rows.push([{ ...size, width }]);
  }
  let y = top;
  return rows.flatMap((row) => {
    const taken = row.reduce((s, c) => s + c.width, 0), height = Math.max(...row.map((c) => c.height)), widths = row.map((c) => Math.floor((c.width * COLUMNS) / taken));
    for (let i = 0, left = COLUMNS - widths.reduce((s, w) => s + w, 0); left > 0; left--, i++) widths[i % widths.length] += 1;
    let x = 0;
    const boxes = widths.map((width) => { const box = { x, y, width, height }; x += width; return box; });
    y += height;
    return boxes;
  });
}
