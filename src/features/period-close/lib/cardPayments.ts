import type { ActivityRow } from "@/features/credit-cards/lib/activity";
import type { CardEntry } from "@/features/credit-cards/components/cardEntry";
import { isPlanAccountTransfer, peerOf } from "@/features/credit-cards/lib/derive/planAccounts";
import { transactionType } from "@/features/credit-cards/lib/derive/types";
import type { Workspace } from "@/features/credit-cards/lib/models";
import { isLiability, type AccountClass } from "@/lib/account-class";
import { daysBetween } from "@/lib/financial-models/calendar/dates";
import { formatDay } from "@/lib/financial-insights/period";
import { meantFor, pairId } from "./planning";
import type { Candidate } from "./tasks";

/** How long after a payment money that goes back can still be the return of it. */
const RETURNED_WITHIN = 60;

/**
 * Real payments to a card, from what the Credit Cards page knows about each entry. A refund, cashback, a waived fee, an installment plan or money
 * moved from another card is no payment, whatever it is called. What only looks like one, or cannot be proven, carries a doubt and is left to the user.
 */
export function cardPayments({ card, name, snapshot }: Pick<CardEntry, "card" | "name" | "snapshot">, workspace: Workspace, classes: ReadonlyMap<string, AccountClass | null>, funding: readonly string[]): Candidate[] {
  if (!snapshot) throw new Error(`The transactions of ${name} could not be read.`);
  if (snapshot.issues.length) throw new Error(`The transactions of ${name} did not read completely.`);
  const cards = new Set(workspace.cards.map((c) => c.accountId)), names = new Map(snapshot.accounts?.map((a) => [a.id, a.name]));
  const typeOf = (row: ActivityRow) => transactionType(row, card, workspace, snapshot), other = (row: ActivityRow) => peerOf(row, snapshot);
  // Money from another card or a loan moves the debt, and pays nothing.
  const isDebt = (accountId: string) => cards.has(accountId) || isLiability(classes.get(accountId) ?? null);
  if (funding.length && funding.every(isDebt)) throw new Error("It is set to be paid from a card or a loan. That only moves the debt. Choose another account in the task.");
  const found = snapshot.rows.flatMap((row): { row: ActivityRow; from: string | null; doubt: string | null }[] => {
    if (row.amountMinor <= 0 || isPlanAccountTransfer(row, snapshot, workspace)) return [];
    const type = typeOf(row), peer = other(row), from = peer?.accountId ?? null;
    if (type.kind !== "payment") return [];
    if (type.changed) return [{ row, from, doubt: "It was changed after you called it a payment" }];
    if (row.transferId) {
      if (!peer) return funding.length || type.source !== "user" ? [{ row, from, doubt: "The account it came from could not be read" }] : [{ row, from, doubt: null }];
      if (isDebt(peer.accountId)) return [];
      if (funding.length) return funding.includes(peer.accountId) ? [{ row, from, doubt: null }] : [];
      if (type.source === "user") return [{ row, from, doubt: null }];
      const kind = classes.get(peer.accountId) ?? null;
      return [{ row, from, doubt: kind ? null : `The type of ${names.get(peer.accountId) ?? "the account it came from"} is not set, so it may be another card` }];
    }
    if (funding.length) return [{ row, from, doubt: "It is no linked transfer, so the account it came from is not known" }];
    return [{ row, from, doubt: type.source === "user" ? null : "It is only called a payment, and is no linked transfer" }];
  });
  // Money that went back: the whole of a payment undoes it, and anything less certain is asked about.
  const back = snapshot.rows.filter((r) => r.amountMinor < 0 && (typeOf(r).kind === "payment" || (r.transferId && typeOf(r).kind === "transfer" && found.some((f) => f.from && f.from === other(r)?.accountId))));
  const undone = new Set<ActivityRow>();
  for (const r of back) {
    const before = found.filter((f) => !undone.has(f.row) && f.row.date <= r.date && daysBetween(f.row.date, r.date) <= RETURNED_WITHIN && (!r.transferId || !f.from || f.from === other(r)?.accountId)), whole = before.filter((f) => f.row.amountMinor === 0 - r.amountMinor);
    if (whole.length === 1) undone.add(whole[0].row);
    else for (const f of whole.length ? whole : before) f.doubt = `Money went back on ${formatDay(r.date)}, which may be a return of it`;
  }
  return found.filter((f) => !undone.has(f.row)).map(({ row, from, doubt }) => {
    const posted = [...new Set(workspace.decisions.filter((d) => d.cardId === card.id && d.transactionId === row.id && d.sourceHash === row.fingerprint).flatMap((d) => d.bankPostingDate ?? []))];
    return { id: pairId(row.id, row.transferId), ids: row.transferId ? [row.id, row.transferId] : [row.parentId ?? row.id], date: row.date, amountMinor: row.amountMinor, cleared: row.cleared === true, doubt, text: `${from ? names.get(from) ?? "Another account" : row.label} → ${name}${posted.length === 1 && posted[0] !== row.date ? ` · on the bank's statement on ${formatDay(posted[0])}` : ""}`, meant: meantFor(row.date, row.notes), sign: [row.fingerprint, from ?? ""].join("|") };
  });
}
