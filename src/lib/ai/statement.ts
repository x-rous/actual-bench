import { CONVERSATION_MAX_BYTES } from "./chatTypes";
import { DEFAULT_MATCH_CONFIG } from "@/lib/reconciliation/match/config";
import { match, shiftDate } from "@/lib/reconciliation/match/matcher";
import { diagnoseInvertedSigns } from "@/lib/reconciliation/session/invertedSigns";
import { detectParseConfig, hasAmbiguousDates, parseStatement } from "@/lib/reconciliation/statement/source";
import type { ActualTransactionSnapshot, StatementRow } from "@/lib/reconciliation/types";

/**
 * A statement file given to the assistant: read by the same parser as Bank Reconciliation and compared with an account by the same
 * matcher. The model never sees the file itself. It asks for a comparison, and Bench adds what is missing from its own rows.
 */

export const MAX_STATEMENT_ENTRIES = 1_000;
export const STATEMENT_MAX_BYTES = 2_000_000;

export type StatementEntry = { /** Its row in the file. */ n: number; date: string; /** Hundredths, negative is money out. */ minor: number; text: string; notes?: string; /** The bank's own number for it (OFX), which stands for this entry alone. */ id?: string; /** A reference column: a cheque number, or anything else a bank puts there. */ ref?: string; /** What was paid in another currency, in hundredths. */ original?: { minor: number; currency?: string } };
export type StatementFile = {
  name: string; entries: StatementEntry[];
  /** Rows that could not be read. */
  unread: number;
  /** The format itself says which way the money went, so its signs are never turned around. */
  signed?: boolean;
  /** Two columns of amounts without a heading that says which one is money out. */
  guessed?: boolean;
  /** Its dates can be read as day first or as month first; read as `dates`. */
  eitherWay?: boolean;
};
/** The part of a message that holds a file. It stays in the conversation; only its summary is ever sent on. */
export const STATEMENT_PART = "data-statement";

export class StatementError extends Error {}

/** Reads the text of a CSV, TSV, OFX, QFX or QIF file. */
export function readStatement(name: string, text: string): StatementFile {
  if (/^\s*%PDF/.test(text)) throw new StatementError("A PDF has to be checked row by row. Open it in Bank Reconciliation instead.");
  const source = { text, fileName: name };
  let parsed: ReturnType<typeof parseStatement>, eitherWay = false, signed = false, guessed = false;
  try {
    const config = detectParseConfig(source);
    parsed = parseStatement(source, config, (i) => String(i)); eitherWay = hasAmbiguousDates(source, config); const { debit = -1, credit = -1 } = config.columns, headed = (at: number, names: RegExp) => names.test(parsed.table?.headers?.[at] ?? "");
    signed = config.format !== "delimited" || (config.signConvention === "debit-credit" && headed(debit, /debit|withdrawal|money out/i) && headed(credit, /credit|deposit|money in/i));
    guessed = !signed && config.signConvention === "debit-credit";
  } catch { throw new StatementError("This file could not be read as a bank statement."); }
  if (!parsed.rows.length) throw new StatementError("No entries with a date and an amount were found in this file. Bank Reconciliation lets you choose the columns yourself.");
  if (parsed.rows.length > MAX_STATEMENT_ENTRIES) throw new StatementError(`This file has ${parsed.rows.length} entries, and the assistant takes up to ${MAX_STATEMENT_ENTRIES}. Use a shorter period, or Bank Reconciliation.`);
  return {
    name: name.replace(/\s+/g, " ").trim().slice(0, 120) || "statement", unread: parsed.errors.length, ...(eitherWay ? { eitherWay } : {}), ...(signed ? { signed } : {}), ...(guessed ? { guessed } : {}),
    entries: parsed.rows.map((r) => ({ n: r.sourceRowNumber, date: r.postedDate, minor: r.amount, text: r.importedPayee.trim().slice(0, 300), ...(r.bankNotes?.trim() ? { notes: r.bankNotes.trim().slice(0, 500) } : {}), ...(r.externalId ? { id: r.externalId.slice(0, 200) } : {}), ...(r.bankReference ? { ref: r.bankReference.slice(0, 200) } : {}), ...(r.originalAmount != null ? { original: { minor: r.originalAmount, ...(r.originalCurrency ? { currency: r.originalCurrency } : {}) } } : {}) })),
  };
}

/** Whether a conversation can still be saved with this file in it, and with the answers about it. */
export const hasRoomFor = (messages: readonly unknown[], file: StatementFile) => new Blob([JSON.stringify(messages), JSON.stringify(file)]).size < CONVERSATION_MAX_BYTES * 0.75;

export const spanOf = (entries: readonly StatementEntry[]) => { const days = entries.map((e) => e.date).sort(); return { from: days[0], to: days[days.length - 1] }; };

export type Comparison = {
  entries: StatementEntry[]; from: string; to: string;
  inActual: number;
  /** Which entry of the account each of those is. */
  matched: { entry: StatementEntry; id: string }[];
  missing: StatementEntry[];
  /** One entry in the file, and what in Actual may be it: a person has to say. */
  unsure: { entry: StatementEntry; maybe: ActualTransactionSnapshot[]; /** The same payment by its text and day, with another amount. Not said when only the bank's reference is the same: banks use those again. */ amountDiffers?: boolean }[];
  /** In the account during the statement's days, and not in the file. */
  notInFile: ActualTransactionSnapshot[];
  /** What the account had when this was compared. */
  there: ActualTransactionSnapshot[];
  /** The file writes money out as positive, so its signs were turned around. */
  turned: boolean;
  /** Its amounts would fit with the signs the other way round, but the texts do not bear that out. */
  signsUnclear: boolean;
  /** Day and month were the other way round than first read. */
  swapped: boolean;
};

const rowsOf = (entries: readonly StatementEntry[]): StatementRow[] => entries.map((e, i) => ({ id: String(i), sourceRowNumber: e.n, postedDate: e.date, amount: e.minor, importedPayee: e.text, bankNotes: e.notes, externalId: e.id, bankReference: e.ref, originalAmount: e.original?.minor, originalCurrency: e.original?.currency, raw: null, fingerprint: String(e.n) }));
const swap = (day: string) => `${day.slice(0, 5)}${day.slice(8)}-${day.slice(5, 7)}`;
/** An entry this many days away can still be the same one. */
export const DAYS_APART = DEFAULT_MATCH_CONFIG.dateToleranceDays;
const AROUND = DAYS_APART + 1;
const turnedAround = (e: StatementEntry): StatementEntry => ({ ...e, minor: -e.minor, ...(e.original ? { original: { ...e.original, minor: -e.original.minor } } : {}) });
/** Amounts alone can agree by chance: a direction is only taken from the account when the bank's text or number says the same for most of them. */
function bornOut({ matched }: ReturnType<typeof match>): boolean {
  const same = matched.filter((m) => m.reasons.some((r) => r.kind === "reference" || (r.kind === "text" && r.similarity >= 0.5))).length;
  return same >= 2 && same * 2 >= matched.length;
}

export async function compareStatement(file: StatementFile, load: (from: string, to: string) => Promise<ActualTransactionSnapshot[]>): Promise<Comparison> {
  const attempt = async (entries: StatementEntry[]) => {
    const { from, to } = spanOf(entries), actual = await load(shiftDate(from, -AROUND), shiftDate(to, AROUND));
    const one = (list: StatementEntry[]) => { const rows = rowsOf(list); return { rows, list, graph: match({ statementRows: rows, actualTransactions: actual, config: DEFAULT_MATCH_CONFIG }) }; };
    // Columns without a heading say nothing about the direction, so there the texts have to, one way and not the other.
    const plain = one(entries), asRead = !!file.guessed && bornOut(plain.graph), maybe = file.guessed || (!file.signed && diagnoseInvertedSigns({ statementRows: plain.rows, transactions: actual, matched: plain.graph.matched.length }));
    const other = maybe ? one(entries.map(turnedAround)) : null, turned = !!other && !asRead && bornOut(other.graph);
    return { from, to, actual, turned, signsUnclear: file.guessed ? !turned && !(asRead && !bornOut(other!.graph)) : !!other && !turned, ...(turned ? other! : plain) };
  };
  let best = await attempt(file.entries), swapped = false;
  // Only one of the two readings of 03/04 fits what is in the account.
  if (file.eitherWay && best.graph.matched.length < file.entries.length) {
    const other = await attempt(file.entries.map((e) => ({ ...e, date: swap(e.date) })));
    if (other.graph.matched.length > best.graph.matched.length) { best = other; swapped = true; }
  }
  const { graph, list, from, to, actual, turned, signsUnclear } = best, byId = new Map(actual.map((t) => [t.id, t])), offered = new Set(graph.ambiguous.flatMap((a) => a.candidates.map((c) => c.actualTransactionId)));
  return {
    entries: list, from, to, there: actual, turned, signsUnclear, swapped, inActual: graph.matched.length, matched: graph.matched.map((m) => ({ entry: list[Number(m.statementRowId)], id: m.actualTransactionId })),
    missing: graph.unmatchedStatementRowIds.map((id) => list[Number(id)]).sort((a, b) => a.date.localeCompare(b.date) || a.n - b.n),
    unsure: graph.ambiguous.map((a) => ({ entry: list[Number(a.statementRowId)], maybe: a.candidates.flatMap((c) => byId.get(c.actualTransactionId) ?? []), ...(a.why === "amount-mismatch" && !a.candidates.some((c) => c.reasons.some((r) => r.kind === "reference")) ? { amountDiffers: true } : {}) })),
    notInFile: graph.unmatchedActualTransactionIds.flatMap((id) => { const t = byId.get(id); return t && t.date >= from && t.date <= to && !offered.has(id) ? [t] : []; }).sort((a, b) => a.date.localeCompare(b.date)),
  };
}

/** Every entry left out is named on the card, so there is an end to how many there can be. */
const MAX_UNSURE = 40;
/** Why nothing of this file can be added from here, when too much of it needs a look. */
export const tooManyUnsure = (found: Pick<Comparison, "unsure">): string | null => found.unsure.length <= MAX_UNSURE ? null : `${found.unsure.length} entries of this file may be in the account already, with another date or amount. That is too many to leave out: use Bank Reconciliation, or a shorter period.`;
