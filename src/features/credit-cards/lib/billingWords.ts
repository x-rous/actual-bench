import type { Card } from "./models";
import { ordinal } from "../components/primitives/format";

type Rule = Pick<Card, "closingDay" | "dueRule" | "closingDaysBeforeDue">;
/** When statements close, in words; null when that is not set. */
export const closesWords = (rule: Rule) => rule.closingDaysBeforeDue !== null ? `closes ${rule.closingDaysBeforeDue} days before due`
  : rule.closingDay ? `closes on the ${ordinal(rule.closingDay)}` : null;
/** Billing days in words, as under a card's name. */
export const billingWords = (rule: Rule) => [
  closesWords(rule),
  rule.dueRule?.kind === "day-of-month" ? `due on the ${ordinal(rule.dueRule.value)}` : rule.dueRule ? `due ${rule.dueRule.value} days after close` : null,
].filter(Boolean).join(" · ");
