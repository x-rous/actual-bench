import { money, signedMoney } from "@/features/financial-insights/format";
import type { ChangeItem } from "@/lib/ai/changes/types";
import { minorOf } from "./visuals";

export type ChangeFigures = {
  /** For each line what it adds or takes away; null when the lines are not all amounts. */
  differences: (string | null)[] | null;
  /** What all lines come to together, only when they are the same kind of amount. */
  total: { label: string; value: string } | null;
};

/** The arithmetic of a prepared change, from the very lines that are shown. Amounts of different kinds are never added up. */
export function changeFigures(items: readonly ChangeItem[]): ChangeFigures {
  const lines = items.map((i) => ({ now: minorOf(i.now ?? undefined), next: minorOf(i.next ?? undefined), item: i }));
  const amounts = lines.every((l) => l.next !== null && (l.now !== null || l.item.now === null)) && lines.some((l) => l.now !== null);
  // A budget line can say more than its amount, such as what is usual: its own step has the figures.
  const oneBudget = items.length > 0 && items.every((i) => i.steps.length === 1 && i.steps[0].do === "budget");
  const differences = oneBudget ? items.map((i) => { const s = i.steps[0]; return s.do === "budget" ? signedMoney(s.after - s.before) : null; }) : amounts ? lines.map((l) => (l.now === null ? null : signedMoney(l.next! - l.now))) : null;
  const budgets = items.flatMap((i) => i.steps.flatMap((s) => (s.do === "budget" ? s.after - s.before : [])));
  const entries = items.flatMap((i) => i.steps.flatMap((s) => (s.do === "addEntry" ? s.values.amount : [])));
  const only = (kind: "budget" | "addEntry", count: number) => items.length > 1 && count === items.length && items.every((i) => i.steps.some((s) => s.do === kind));
  const sum = (all: number[]) => all.reduce((a, b) => a + b, 0);
  return { differences, total: only("budget", budgets.length) ? { label: "Total difference", value: signedMoney(sum(budgets)) } : only("addEntry", entries.length) ? { label: "Total", value: money(sum(entries)) } : null };
}
