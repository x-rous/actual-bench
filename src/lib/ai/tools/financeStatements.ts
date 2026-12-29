import { money } from "@/features/financial-insights/format";
import { buildBalanceSheet, type BalanceSheetGroup } from "@/lib/financial-insights/balanceSheet";
import { formatDay } from "@/lib/financial-insights/period";
import type { StatementGroup, Statements } from "@/lib/financial-insights/statements";
import type { ToolCell, ToolResult } from "./definitions";
import { monthsPeriod, periodLabel } from "./periods";
import { periodNotes, range, readLedger, type Runner } from "./shared";
import { ToolError } from "./source";

/** The three statements of the Statements tab of Financial Insights. Every figure and every line is that tab's own; here they are only written out as rows. */

const reviewNotes = (model: Statements): string[] => [
  ...model.unresolved.map((l) => `Not certain, ${l.ids.length} ${l.ids.length === 1 ? "entry" : "entries"} of ${money(l.amountMinor)} together: ${l.label}. ${l.detail ?? ""}`.trim()),
  ...(model.pnl.basisIssue ? [`The result needs a look first: ${model.pnl.basisIssue}.`] : []),
];

function income(model: Statements): Pick<ToolResult, "totals" | "columns" | "rows" | "notes"> {
  const { pnl, investmentActivity } = model;
  const rowsOf = (section: string, groups: readonly StatementGroup[]): ToolCell[][] => groups.flatMap((g) => [
    ...g.rows.map((r) => [section, g.label, r.label, money(r.amountMinor)]),
    ...(g.rows.length > 1 ? [[section, g.label, "All of the group", money(g.amountMinor)]] : []),
  ]);
  return {
    totals: { total_income: money(pnl.incomeMinor), total_expenses: money(0 - pnl.expensesMinor), [pnl.surplusMinor < 0 ? "net_deficit" : "net_surplus"]: pnl.basisIssue ? `not certain, ${money(pnl.surplusMinor)} so far` : money(pnl.surplusMinor) },
    columns: ["section", "group", "line", "amount"], rows: [...rowsOf("Income", pnl.income), ...rowsOf("Expenses", pnl.expenses)],
    notes: [
      "In the rows expenses have a minus; one without it is a refund larger than what was spent. Transfers, loan principal, money invested and starting balances are no income or expense.",
      ...(investmentActivity.ids.length ? [`Not part of the result: ${money(investmentActivity.amountMinor)} recorded inside investment and retirement accounts, such as gains, dividends and fees.`] : []),
    ],
  };
}

function cashFlow({ cash, bridge }: Statements): Pick<ToolResult, "totals" | "columns" | "rows" | "notes"> {
  const explained = bridge.filter((b, i) => i === 0 || b.amountMinor !== 0).map((b) => `${b.label} ${money(b.amountMinor)}`);
  return {
    totals: {
      cash_at_start: money(cash.openingMinor), ...Object.fromEntries(cash.sections.map((s) => [`from_${s.label.toLowerCase().replaceAll(" ", "_")}`, money(s.amountMinor)])),
      ...(cash.adjustments.length ? { other_movements: money(cash.adjustments.reduce((sum, a) => sum + a.amountMinor, 0)) } : {}), ...(cash.differenceMinor ? { not_explained: money(cash.differenceMinor) } : {}),
      change_in_cash: money(cash.changeMinor), cash_at_end: money(cash.closingMinor),
    },
    columns: ["section", "line", "amount"],
    rows: [...cash.sections.flatMap((s) => s.rows.map((r): ToolCell[] => [s.label, r.label, money(r.amountMinor)])), ...cash.adjustments.map((r): ToolCell[] => ["Other movements", r.label, money(r.amountMinor)])],
    notes: [
      "Cash is what can be used now in checking, cash, savings and fixed deposit accounts, also outside the budget. Money moved to a locked account counts as investing. Money out has a minus.",
      `From the result of the period to the change in cash: ${explained.join("; ")}. Together ${money(cash.changeMinor)}.`,
      ...(cash.differenceMinor ? [`${money(cash.differenceMinor)} of the change is not explained by the entries. Something may have changed while they were read: ask again.`] : []),
    ],
  };
}

function balanceSheet(sheet: ReturnType<typeof buildBalanceSheet>, asOf: string): Pick<ToolResult, "totals" | "columns" | "rows" | "notes"> {
  let empty = 0;
  const rowsOf = (section: string, groups: readonly BalanceSheetGroup[]): ToolCell[][] => groups.flatMap((g) => {
    const used = g.rows.filter((r) => r.amountMinor !== 0);
    empty += g.rows.length - used.length;
    return [...used.map((r) => [section, g.label, `${r.name}${r.closed ? " (closed)" : ""}`, money(r.amountMinor)]), ...(used.length > 1 ? [[section, g.label, "All of the type", money(g.amountMinor)]] : [])];
  });
  const rows = [...rowsOf("Assets", sheet.assets), ...rowsOf("Liabilities", sheet.liabilities)];
  return {
    totals: { as_of: asOf, total_assets: money(sheet.assetsMinor), total_liabilities: money(sheet.liabilitiesMinor), net_worth: money(sheet.netWorthMinor) }, columns: ["section", "type", "account", "balance"], rows,
    notes: [`Balances at the end of ${formatDay(asOf)}. Liabilities are what is owed; one with a minus is in credit. The types the accounts have now count for earlier dates too.`, ...(empty ? [`${empty} ${empty === 1 ? "account" : "accounts"} with nothing on ${empty === 1 ? "it" : "them"} left out.`] : [])],
  };
}

const NAMES = { income: "Income statement", "cash-flow": "Cash flow statement", "balance-sheet": "Balance sheet" } as const;

export const getStatement: Runner<"get_statement"> = async (source, input): Promise<ToolResult> => {
  const { ledger, notes } = await readLedger(source), period = monthsPeriod(input.period, source.today, ledger.firstMonth);
  const asOf = period.endDate < source.today ? period.endDate : source.today;
  const head = { title: `${NAMES[input.which]}, ${input.which === "balance-sheet" ? formatDay(asOf) : periodLabel(period)}`, period: range(period) };
  if (input.which === "balance-sheet") { const sheet = balanceSheet(buildBalanceSheet(ledger, period.endMonth), asOf); return { ...head, ...sheet, notes: [...sheet.notes!, ...notes] }; }
  if (!source.financeStatements) throw new ToolError("The statements cannot be read here.");
  const model = await source.financeStatements(period), body = input.which === "income" ? income(model) : cashFlow(model);
  return { ...head, ...body, notes: [...body.notes!, ...reviewNotes(model), ...periodNotes(ledger, period), ...notes] };
};
