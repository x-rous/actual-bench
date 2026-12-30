import { money, signedMoney } from "@/features/financial-insights/format";
import type { ChangeItem } from "@/lib/ai/changes/types";
import { minorOf } from "./visuals";

export type ChangeFigures = {
  /** For each line what it adds or takes away, null where it is not an amount; null when no line is. */
  differences: (string | null)[] | null;
  /** What all lines come to together, only when they are the same kind of amount. */
  total: { label: string; value: string } | null;
};

/** The arithmetic of a prepared change, from the very lines that are shown. Amounts of different kinds are never added up. */
export function changeFigures(items: readonly ChangeItem[]): ChangeFigures {
  const differences = items.map((i) => {
    // A budget line can say more than its amount, such as what is usual: its own step has the figures.
    const [step] = i.steps, now = minorOf(i.now ?? undefined), next = minorOf(i.next ?? undefined);
    if (i.steps.length === 1 && step.do === "budget") return signedMoney(step.after - step.before);
    return now === null || next === null ? null : signedMoney(next - now);
  });
  const budgets = items.flatMap((i) => i.steps.flatMap((s) => (s.do === "budget" ? s.after - s.before : [])));
  const entries = items.flatMap((i) => i.steps.flatMap((s) => (s.do === "addEntry" ? s.values.amount : s.do === "deleteEntry" ? s.before.amount : [])));
  const only = (kind: "budget" | "addEntry" | "deleteEntry", count: number) => items.length > 1 && count === items.length && items.every((i) => i.steps.some((s) => s.do === kind));
  const sum = (all: number[]) => all.reduce((a, b) => a + b, 0);
  return { differences: differences.some((d) => d !== null) ? differences : null, total: only("budget", budgets.length) ? { label: "Total difference", value: signedMoney(sum(budgets)) } : only("addEntry", entries.length) || only("deleteEntry", entries.length) ? { label: "Total", value: money(sum(entries)) } : null };
}
