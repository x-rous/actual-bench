import { accountClassLabel } from "@/lib/account-class";
import { money } from "@/features/financial-insights/format";
import { buildLedger } from "@/lib/financial-insights/measures";
import { formatDay, monthOf } from "@/lib/financial-insights/period";
import { shiftDate } from "@/lib/reconciliation/match/matcher";
import type { ToolCell, ToolResult } from "./definitions";
import { monthsPeriod } from "./periods";
import { cut, dayOfStamp, isLinked, listNames } from "./shared";
import type { ToolSource } from "./source";

/** Where Bench, Actual and a bank say different things. Both figures are given, and never which one is wrong: only the user can know. */

/** A balance worked out from terms is seldom right to the cent. The Loans page uses the same amount where a loan has none of its own. */
const LOAN_TOLERANCE_MINOR = 100;
const VALUE_OLD_DAYS = 365, SYNC_OLD_DAYS = 7;

export async function checkFigures(source: ToolSource): Promise<ToolResult> {
  const { facts, notes: accountNotes } = await source.insights(), ledger = buildLedger(facts), month = monthOf(source.today);
  const rows: ToolCell[][] = [], notes: string[] = [], failed: string[] = [];
  const check = async (what: string, run: () => Promise<void>) => { try { await run(); } catch { failed.push(what); } };
  const found = (problem: string, which: string, one: string | null, other: string | null, difference: number | null, where: string) => rows.push([problem, which, one, other, difference === null ? null : money(Math.abs(difference)), where]);
  const missing = (accountClass: string, known: ReadonlySet<string>, page: string) => {
    for (const a of ledger.account.values()) if (a.accountClass === accountClass && !a.closed && !known.has(a.id)) {
      const balance = ledger.balanceAt(a.id, month);
      if (balance !== 0) found(`not added to the ${page} page`, a.name, `type ${accountClassLabel(a.accountClass)}`, `balance ${money(balance)}`, null, `${page}: add it, or change its type on the Accounts page`);
    }
  };

  let plans: readonly string[] | null = null;
  await check("credit cards", async () => {
    const { cards, unreadable, planAccountIds = [] } = await source.cards(), open: string[] = [];
    plans = planAccountIds;
    for (const c of cards) {
      const match = c.bill?.match;
      if (c.limitMinor !== null && c.owedMinor !== null && c.owedMinor > c.limitMinor) found("more owed than the credit limit", c.name, `limit ${money(c.limitMinor)}`, `owed ${money(c.owedMinor)}${c.inPlansMinor ? `, of that ${money(c.inPlansMinor)} in plans` : ""}`, c.owedMinor - c.limitMinor, "Credit Cards: the limit of the card, or its entries in Actual");
      if (match?.state === "differs") found("the last statement does not fit the entries", `${c.name}, statement of ${formatDay(c.bill!.closingDate)}`, `the bank ${money(c.bill!.balanceMinor)}`, `Actual ${money(match.calculatedMinor!)}`, c.bill!.balanceMinor - match.calculatedMinor!, "Credit Cards: review that statement");
      if (match?.state === "open") open.push(`${c.name} (${match.label})`);
      if (!c.bill) open.push(`${c.name} (no statement entered)`);
      if (c.owedMinor === null) notes.push(`What is owed on ${c.name} could not be read, so its limit was not checked.`);
    }
    if (open.length) notes.push(`The last statement could not be compared yet: ${listNames(open, 8)}.`);
    // A card whose record cannot be read is not missing from the page.
    if (unreadable) notes.push(`${unreadable} saved credit card ${unreadable === 1 ? "record" : "records"} could not be read, so cards that are not added were not looked for.`);
    else missing("credit-card", new Set([...cards.map((c) => c.accountId), ...planAccountIds]), "Credit Cards");
  });

  await check("loans", async () => {
    const loans = await source.loans(), unread: string[] = [];
    for (const l of loans) {
      if (!l.accountId || l.state === "draft" || l.owedMinor === null) continue;
      if (l.tracked) {
        const read = l.id ? await source.trackedLoan?.(l.id).catch(() => null) : null;
        if (read?.state !== "ready") { unread.push(l.name); continue; }
        if (read.loan.agrees) continue;
        const { calculatedMinor, owedInActualMinor, differenceMinor, counts } = read.loan.plan.figures, cents = (minor: number) => Math.round(minor * 10 ** (2 - (l.digits ?? 2)));
        const todo = [counts.unrecorded ? `${counts.unrecorded} not recorded yet` : "", counts.check ? `${counts.check} to look at` : "", counts.missing ? `${counts.missing} missing` : ""].filter(Boolean).join(", ");
        found("the loan differs from its account", l.name, `Bench expects ${money(cents(calculatedMinor))}`, `Actual ${money(cents(owedInActualMinor))}`, cents(differenceMinor), `Loans, Repayments of the loan${todo ? `: payments ${todo}` : ""}`);
      } else if (l.calculatedMinor == null || l.trackingUnread) unread.push(l.name);
      else if (Math.abs(l.owedMinor - l.calculatedMinor) > LOAN_TOLERANCE_MINOR) found("the loan differs from its account", l.name, l.state === "paid off" ? "Bench has it as paid off" : `its terms say ${money(l.calculatedMinor)}`, `Actual ${money(l.owedMinor)}`, l.owedMinor - l.calculatedMinor, "Loans: its terms, or link it to its payments in Actual; or the entries of the account");
    }
    if (unread.length) notes.push(`Could not be compared with Actual: ${listNames(unread, 8)}. The Loans page says why.`);
    if (plans === null) notes.push("Loan accounts that are not added were not looked for: one may belong to a card, and the cards could not be read.");
    else missing("loan", new Set([...loans.flatMap((l) => (l.accountId ? [l.accountId] : [])), ...plans]), "Loans");
  });

  await check("assets", async () => {
    const { rows: assets, valuedOn } = await source.assets(monthsPeriod("this-month", source.today, ledger.firstMonth)), old = shiftDate(source.today, -VALUE_OLD_DAYS);
    for (const a of assets) {
      if (a.kind === "unregistered") {
        if (a.reason) { failed.push("assets"); return; }
        if (a.closingMinor !== 0) found("not added to the Assets page", a.name, `type ${accountClassLabel(a.accountClass)}`, `balance ${money(a.closingMinor)}`, null, "Assets: add it, or change its type on the Accounts page");
      } else if (a.state === "unavailable") notes.push(`${a.name}: ${a.reason}.`);
      else if (a.bridge.closingMinor !== 0) {
        const on = valuedOn?.get(a.assetId) ?? null;
        if (!on || on < old) found("the value is old", a.name, on ? `last set ${formatDay(on)}` : "never set", `value ${money(a.bridge.closingMinor)}`, null, "Assets, Update value");
      }
    }
  });

  await check("bank links and reconciling", async () => {
    const accounts = await source.query<{ id: string; name: string; offbudget: boolean; last_reconciled: string | null; last_sync: string | null; account_sync_source: string | null; account_id: string | null }>({ table: "accounts", filter: { closed: false }, select: ["id", "name", "offbudget", "last_reconciled", "last_sync", "account_sync_source", "account_id"] });
    const never = accounts.filter((a) => !a.offbudget && !a.last_reconciled && ledger.account.get(a.id)?.accountClass !== "cash" && ledger.balanceAt(a.id, month) !== 0), since = Date.parse(`${shiftDate(source.today, -SYNC_OLD_DAYS)}T00:00:00Z`);
    if (never.length) found("never reconciled in Actual", listNames(never.map((a) => a.name), 15), null, null, null, "Reconcile each with its bank");
    for (const a of accounts.filter(isLinked)) if (!a.last_sync || Number(a.last_sync) < since) found("not synced for over a week", a.name, `last bank sync ${dayOfStamp(a.last_sync) ?? "never"}`, null, null, "Sync it in Actual");
  });

  const shown = cut(rows, 60);
  return {
    title: "Figures that disagree or need a look", totals: { findings: rows.length }, columns: ["problem", "which", "one figure", "the other", "difference", "where to put it right"], ...shown,
    notes: [
      ...(failed.length ? [`Not checked, because they could not be read: ${[...new Set(failed)].join(", ")}.`] : rows.length ? [] : ["Nothing was found."]), ...notes,
      `Loans may differ by ${money(LOAN_TOLERANCE_MINOR)}, or by what is set for a loan that follows its payments. A value is old after a year. For reconciling only accounts on budget are looked at, without cash and empty ones.`, ...accountNotes,
    ],
    hints: ["Give both figures and where to look. Do not say which one is wrong: that is not known."],
  };
}
