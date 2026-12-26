import { money } from "@/features/financial-insights/format";
import { compareStatement, readStatement, StatementError, type Comparison, type StatementFile } from "../statement";
import type { ToolResult } from "./definitions";
import { cut, fold, pick, shorten, sum, type Runner } from "./shared";
import { ToolError, type ToolSource } from "./source";

/** A statement file beside an account: what is there already, what is missing, and what the file does not have. */

export type StatementAsked = { file?: string; text?: string; account: string };

/** The file that is meant: the one named, else the newest attached one, else the text that was given. */
export function statementOf(source: ToolSource, { file, text }: Pick<StatementAsked, "file" | "text">): StatementFile {
  if (text?.trim()) { try { return readStatement(file ?? "Statement", text); } catch (error) { throw error instanceof StatementError ? new ToolError(error.message) : error; } }
  const attached = source.statements?.() ?? [];
  if (!attached.length) throw new ToolError("No file is attached. Give the statement's rows in text, or ask the user to attach a CSV, OFX or QIF file with the paper clip beside the question.");
  return file ? attached.findLast((f) => fold(f.name) === fold(file)) ?? pick(attached, file, (f) => f.name, "attached file") : attached[attached.length - 1];
}

export async function comparedStatement(source: ToolSource, asked: StatementAsked): Promise<{ file: StatementFile; account: { id: string; name: string; offBudget: boolean }; found: Comparison }> {
  const file = statementOf(source, asked), account = pick((await source.accounts()).filter((a) => !a.closed), asked.account, (a) => a.name, "open account");
  return { file, account, found: await compareStatement(file, (from, to) => source.accountEntries(account.id, from, to)) };
}

/** How the file was read, where that was a choice. */
export function readingNotes(file: StatementFile, found: Comparison): string[] {
  return [
    ...(found.turned ? ["The file writes money out as positive, so the signs were turned around to match the account."] : []),
    ...(found.swapped ? ["Its dates could be read with the day or the month first. The reading that fits the account was taken."] : file.eitherWay ? [`Its dates could be read with the day or the month first. Read as ${found.from} to ${found.to}.`] : []),
    ...(file.unread ? [`${file.unread} ${file.unread === 1 ? "row" : "rows"} of the file could not be read, such as headings or totals.`] : []),
  ];
}

export const checkStatement: Runner<"check_statement"> = async (source, input): Promise<ToolResult> => {
  const { file, account, found } = await comparedStatement(source, input);
  const rows = [
    ...found.missing.map((e) => ["missing in Actual", e.date, money(e.minor), shorten([e.text, e.notes].filter(Boolean).join(" / "), 140), null]),
    ...found.unsure.map(({ entry: e, maybe }) => ["not sure", e.date, money(e.minor), shorten(e.text || e.notes, 140), maybe.slice(0, 3).map((t) => `${t.date} ${money(t.amount)} ${t.payeeName ?? "no payee"}`).join(" / ")]),
    ...found.notInFile.map((t) => ["not in the file", t.date, money(t.amount), null, shorten(`${t.payeeName ?? "no payee"}${t.notes ? `, ${t.notes}` : ""}`, 140)]),
  ];
  const shown = cut(rows, 80);
  return {
    title: `${file.name} beside ${account.name}`, period: { from: found.from, to: found.to },
    totals: { entries_in_file: file.entries.length, already_in_actual: found.inActual, missing_in_actual: found.missing.length, missing_total: money(sum(found.missing.map((e) => e.minor))), not_sure: found.unsure.length, in_actual_not_in_file: found.notInFile.length },
    columns: ["what", "date", "amount", "bank's text", "entry in Actual"], ...shown,
    notes: ["Matched like in Bank Reconciliation: the same amount, a date within 7 days, and the text.", ...readingNotes(file, found), ...(found.missing.length + found.unsure.length + found.notInFile.length ? [] : ["Everything matches."])],
    ...(found.missing.length ? { hints: ["To add what is missing, use change_transactions with add_missing: Bench takes the entries from the file itself, so never type them out in add. Leave what is not sure to the user, in Bank Reconciliation."] } : {}),
  };
};
