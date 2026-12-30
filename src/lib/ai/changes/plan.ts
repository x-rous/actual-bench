import { failureOf, logFailure } from "../failure";
import type { ToolResult } from "@/lib/ai/tools/definitions";
import type { ChangeReader } from "./directory";
import { addedCounts } from "./entries";
import { planAssets } from "./planAssets";
import { planBudget } from "./planBudget";
import { planCards } from "./planCards";
import { planDashboards } from "./planDashboards";
import { planLoans } from "./planLoans";
import { planNames } from "./planNames";
import { planPlans } from "./planPlans";
import { planRules } from "./planRules";
import { planSchedules } from "./planSchedules";
import { planSettings } from "./planSettings";
import { planTidy } from "./planTidy";
import { planTransactions } from "./planTransactions";
import { CHANGE_TOOLS, type ChangeInput } from "./tools";
import { MAX_ITEMS, SHOWN_TO_APPS, type ChangePlan, type ChangeSubject } from "./types";

const PLANNERS: { [S in ChangeSubject]: (reader: ChangeReader, input: ChangeInput<S>) => Promise<ChangePlan> } = { budget: planBudget, transactions: planTransactions, names: planNames, schedules: planSchedules, rules: planRules, settings: planSettings, tidy: planTidy, cards: planCards, plans: planPlans, assets: planAssets, loans: planLoans, dashboards: planDashboards };

/** What was sent as null or as nothing was not meant. */
function tidy(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(tidy);
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(Object.entries(value).filter(([key, v]) => v !== null && (v !== "" || key === "note" || key === "notes" || key === "description") && !(Array.isArray(v) && !v.length)).map(([k, v]) => [k, tidy(v)]));
}

export type Prepared = { ok: true; plan: ChangePlan } | { ok: false; error: string };

/** What was sent for a change, repaired and checked, or why it cannot be used. */
export function readChange(subject: ChangeSubject, input: unknown): { ok: true; data: unknown } | { ok: false; error: string } {
  const given = tidy(input ?? {}) as Record<string, unknown>;
  // "fill": "draft" says all there is to say.
  const parsed = CHANGE_TOOLS[subject].input.safeParse(subject === "budget" && typeof given.fill === "string" ? { ...given, fill: { from: given.fill } } : given);
  if (!parsed.success) return { ok: false, error: `Invalid input. ${parsed.error.issues.slice(0, 4).map((i) => `${i.path.join(".") || "input"}: ${i.message}`).join("; ")}. ${CHANGE_TOOLS[subject].guidance}` };
  return { ok: true, data: parsed.data };
}

/** Prepares a change, without writing. Never throws: a problem comes back in words the model can act on. */
export async function planChange(reader: ChangeReader, subject: ChangeSubject, input: unknown): Promise<Prepared> {
  const given = readChange(subject, input);
  if (!given.ok) return given;
  try {
    const plan = await (PLANNERS[subject] as (r: ChangeReader, i: unknown) => Promise<ChangePlan>)(reader, given.data);
    if (!plan.items.length) return { ok: false, error: `Nothing would change: it is like this already.${plan.warnings.length ? ` ${plan.warnings.join(" ")}` : ""}` };
    if (plan.items.length > MAX_ITEMS) return { ok: false, error: `That is ${plan.items.length} changes. Up to ${MAX_ITEMS} go in one, so prepare it in parts.` };
    return { ok: true, plan };
  } catch (error) {
    const failure = failureOf(error);
    logFailure(`preparing ${subject}`, error, failure);
    if (failure.kind === "asked") return { ok: false, error: failure.text! };
    return { ok: false, error: `${failure.text ?? "The budget could not be read."} Nothing was prepared. Tell the user; do not guess.` };
  }
}

/** A prepared change as the model reads it back. */
/** For a model whose user still has to press Apply. */
export const NOT_DONE = "Nothing is changed yet. Say that it is prepared and takes effect when the user applies it, never that it is done.";

export function planResult(plan: ChangePlan, state: string): ToolResult {
  return {
    title: plan.title, totals: { changes: plan.items.length, ...addedCounts(plan.items), state }, columns: ["what", "now", "will be"], rows: plan.items.slice(0, SHOWN_TO_APPS).map((i) => [i.what, i.now, i.next]),
    ...(plan.items.length > SHOWN_TO_APPS ? { listed: { shown: SHOWN_TO_APPS, of: plan.items.length } } : {}), ...(plan.warnings.length ? { notes: plan.warnings } : {}),
  };
}
