import type { AccountClass } from "@/lib/account-class";

/**
 * What a transfer is for, said only from its direction and the classes the user gave the two accounts. Nothing is guessed: without the
 * class that decides it, it is a transfer and no more. It is for reading only, and is not kept anywhere.
 */
type Side = "card" | "loan" | "debt" | "savings" | "invested" | "owned" | "cash" | "bank";
const SIDE: Record<AccountClass, Side> = { bank: "bank", cash: "cash", savings: "savings", "fixed-deposit": "savings", "credit-card": "card", investment: "invested", retirement: "invested", property: "owned", vehicle: "owned", "fixed-asset": "owned", "other-asset": "owned", loan: "loan", "other-liability": "debt" };
/** What decides, first to last: money that goes to a loan repays it, wherever it came from. */
const TO: [Side, string][] = [["loan", "Loan repayment"], ["card", "Card payment"], ["debt", "Debt repayment"]];
const FROM: [Side, string][] = [["loan", "Loan received"], ["card", "From a card"], ["debt", "Borrowed"]];
const INTO: Partial<Record<Side, string>> = { savings: "To savings", invested: "To investments", owned: "To an asset" }, OUT_OF: Partial<Record<Side, string>> = { savings: "From savings", invested: "From investments", owned: "From an asset" };

/** What is said when the accounts are of one kind, or their classes do not decide it. */
const SAME: Partial<Record<Side, string>> = { bank: "Bank transfer", card: "Between cards", loan: "Between loans", savings: "Between savings", invested: "Between investments" }, PLAIN = "Transfer";

/** `minor`: the amount in the own account, below zero when the money leaves it. */
export function transferKind(minor: number, own: AccountClass | null | undefined, other: AccountClass | null | undefined): string {
  if (!minor) return PLAIN;
  const a = own ? SIDE[own] : null, b = other ? SIDE[other] : null, [from, to] = minor < 0 ? [a, b] : [b, a];
  if (from && from === to) return SAME[from] ?? PLAIN;
  for (const [side, label] of TO) if (to === side) return label;
  if (from === "card" && to === "cash") return "Cash advance";
  for (const [side, label] of FROM) if (from === side) return label;
  if (to && INTO[to]) return INTO[to];
  if (from && OUT_OF[from]) return OUT_OF[from];
  return from && to ? (to === "cash" ? "Cash withdrawal" : "Cash deposit") : PLAIN;
}
