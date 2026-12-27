import { detectionSummary, triageBadges } from "@/features/payee-cleanup/lib/triage";
import { partitionByEligibility } from "@/features/payee-cleanup/lib/eligibility";
import { fallbackMetadata } from "@/features/payee-cleanup/lib/payeeMetadata";
import { scanForCleanup } from "@/features/payee-cleanup/lib/scan";
import { applyDismissals } from "@/features/rule-diagnostics/lib/dismissals";
import { runDiagnostics } from "@/features/rule-diagnostics/lib/runDiagnostics";
import { buildWorkingSet } from "@/features/rule-diagnostics/lib/workingSet";
import "@/features/rule-diagnostics/lib/checks/register";
import { rulePreview, type EntityMaps } from "@/features/rules/utils/rulePreview";
import type { BaseEntity } from "@/types/entities";
import type { StagedMap } from "@/types/staged";
import type { ToolResult } from "./definitions";
import { cut, listNames, shorten, type Runner } from "./shared";
import type { ToolSource } from "./source";

/** What needs tidying: the same checks as Rule Diagnostics and Payee Cleanup, with what was dismissed there left out, and how what runs by itself is doing. */

/** The page's checks read the staged shape. Nothing is staged here: this is what Actual has. */
const asSaved = <T extends BaseEntity>(rows: readonly T[]): StagedMap<T> => Object.fromEntries(rows.map((entity) => [entity.id, { entity, original: entity, isNew: false, isUpdated: false, isDeleted: false, validationErrors: {} }]));

const SEVERITY = { error: "broken", warning: "look at it", info: "could be better" } as const;

async function rules(source: ToolSource): Promise<ToolResult> {
  const list = await source.rules(), payees = await source.payees(), accounts = await source.accounts(), schedules = await source.schedules(), { categories, groups, dismissals } = await source.upkeep();
  const maps: EntityMaps = { payees: asSaved(payees), categories: asSaved(categories), accounts: asSaved(accounts), categoryGroups: asSaved(groups), schedules: asSaved(schedules) }, byId = new Map(list.map((r) => [r.id, r]));
  const report = await runDiagnostics(buildWorkingSet(asSaved(list), maps)), { visible, dismissed } = applyDismissals(report.findings, dismissals, byId), shown = cut(visible, 40);
  const words = (id: string) => { const rule = byId.get(id); return rule ? shorten(rulePreview(rule, maps), 220)! : "a rule"; };
  return {
    title: "Rules that need attention", totals: { rules: list.length, findings: visible.length, broken: visible.filter((f) => f.severity === "error").length },
    columns: ["how bad", "problem", "why", "rules"], ...shown,
    rows: shown.rows.map((f) => [SEVERITY[f.severity], f.title, shorten([f.message, ...(f.details ?? [])].filter(Boolean).join(" "), 300), [...f.affected, ...(f.counterpart ? [f.counterpart] : [])].slice(0, 5).map((r) => words(r.id)).join(" | ")]),
    notes: ["The same checks as the Rule Diagnostics page.", ...(dismissed.length ? [`${dismissed.length} dismissed there ${dismissed.length === 1 ? "is" : "are"} left out.`] : []), ...(visible.length ? [] : ["Nothing was found."])],
  };
}

async function payees(source: ToolSource): Promise<ToolResult> {
  const list = await source.payees(), all = await source.rules(), { payeeMetadata, uses, suppressions } = await source.upkeep();
  const scan = scanForCleanup(partitionByEligibility(list.map((p) => ({ ...p, metadata: payeeMetadata.get(p.id) ?? fallbackMetadata(p.id, p.transferAccountId ?? null) }))), { suppressions, rules: all, impactSources: { stagedRules: asSaved(all), transactionCounts: uses, transactionsLoading: false } });
  const count = (id: string) => uses.get(id) ?? 0, same = cut(scan.suggestions.filter((s) => s.confidence.band !== "hidden"), 30), unused = cut(scan.orphans, 60);
  return {
    title: "Payees that need tidying", totals: { payees_checked: scan.analyzedCount, groups_that_look_the_same: same.listed?.of ?? same.rows.length, not_used_at_all: scan.orphans.length },
    columns: ["keep", "suggested name", "merge into it", "sure", "why", "entries that move"], ...(same.listed ? { listed: same.listed } : {}),
    rows: same.rows.map((s) => {
      const keep = s.cluster.members.find((m) => m.id === s.target.targetId), badges = triageBadges(s).map((b) => b.label);
      return [keep?.name ?? null, s.canonicalName === keep?.name ? null : s.canonicalName, s.membersToMerge.slice(0, 12).map((m) => m.name).join(" | ") + (s.membersToMerge.length > 12 ? ` and ${s.membersToMerge.length - 12} more` : ""), s.confidence.band, [detectionSummary(s), ...badges].join(". "), s.membersToMerge.reduce((n, m) => n + count(m.id), 0)];
    }),
    notes: [
      "The same checks as the Payee Cleanup page.",
      ...(scan.orphans.length ? [`In no transaction and no rule: ${unused.rows.map((o) => o.payee.name).join(" | ")}${unused.listed ? ` and ${unused.listed.of - unused.listed.shown} more` : ""}.`] : ["Every payee is used."]),
    ],
    hints: ["Only offer to merge payees that are plainly the same shop or person, and say which. A merge cannot be undone."],
  };
}

const when = (iso: string | null) => (iso ? `${iso.slice(0, 16).replace("T", " ")} UTC` : null);
const STATE = { ok: "fine", warning: "look at it", failing: "failing", paused: "paused after failures", idle: "idle" } as const;

async function automations(source: ToolSource): Promise<ToolResult> {
  const { automations: list, backups, reconciliations, credentialsLocked, waiting } = await source.status();
  return {
    title: "Automations, backups and syncs", totals: { automations: list.length, need_a_look: list.filter((a) => a.status === "failing" || a.status === "warning" || a.status === "paused").length, backup_copies: backups.copies, newest_backup: when(backups.newestAt), synced_entries_waiting_for_you: waiting },
    columns: ["name", "kind", "state", "what happened", "schedule", "last run", "last success", "next run", "entries waiting for you"],
    rows: list.map((a) => [a.name, a.type, a.on ? STATE[a.status] : a.status === "paused" ? STATE.paused : "turned off", shorten(a.summary, 300), a.inBrowser ? `${a.schedule}, only while Bench is open in a browser` : a.schedule, when(a.lastRunAt), when(a.lastSuccessAt), when(a.nextRunAt), a.waiting || null]),
    notes: [
      "Only those about this budget. Synced entries that wait are counted once for each sync, also where no automation runs it; they are on the Cross Budget Sync page.",
      ...(credentialsLocked ? ["Bench's stored credentials are locked, so nothing can run on the server. App Health says how to fix it."] : []),
      ...(backups.copies ? [`The newest backup ${backups.newestCheck === "verified" ? "was opened and checked" : `has the check result "${backups.newestCheck}"`}.`] : [backups.rules ? "There is a backup rule, but no copy of this budget yet." : "This budget is not backed up by Bench: there is no backup rule for it."]),
      ...(reconciliations.length ? [`Bank reconciliations not finished: ${listNames(reconciliations.map((r) => `${r.account ?? "an account"}${r.to ? ` to ${r.to}` : ""} (${r.status})`), 8)}.`] : []),
    ],
  };
}

export const checkUpkeep: Runner<"check_upkeep"> = (source, { of }) => (of === "rules" ? rules(source) : of === "payees" ? payees(source) : automations(source));
