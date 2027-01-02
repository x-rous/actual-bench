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
import { readAccountGroups } from "./detailTools";
import { money } from "@/features/financial-insights/format";
import { monthLabel, monthOf } from "@/lib/financial-insights/period";
import { shiftDate } from "@/lib/reconciliation/match/matcher";
import { checkFigures } from "./figureChecks";
import { cut, isLinked, listNames, shorten, type Runner } from "./shared";
import type { ToolSource } from "./source";

/** What needs tidying: the same checks as Rule Diagnostics and Payee Cleanup, with what was dismissed there left out, and how what runs by itself is doing. */

/** The page's checks read the staged shape. Nothing is staged here: this is what Actual has. */
const asSaved = <T extends BaseEntity>(rows: readonly T[]): StagedMap<T> => Object.fromEntries(rows.map((entity) => [entity.id, { entity, original: entity, isNew: false, isUpdated: false, isDeleted: false, validationErrors: {} }]));

const SEVERITY = { error: "broken", warning: "look at it", info: "could be better" } as const;

/** The findings of Rule Diagnostics that were not dismissed there. */
export async function diagnoseRules(source: ToolSource) {
  const list = await source.rules(), payees = await source.payees(), accounts = await source.accounts(), schedules = await source.schedules(), accountGroups = await readAccountGroups(source), { categories, groups, dismissals } = await source.upkeep();
  const maps: EntityMaps = { payees: asSaved(payees), categories: asSaved(categories), accounts: asSaved(accounts), categoryGroups: asSaved(groups), ...(accountGroups ? { accountGroups: asSaved(accountGroups) } : {}), schedules: asSaved(schedules) }, byId = new Map(list.map((r) => [r.id, r]));
  const report = await runDiagnostics(buildWorkingSet(asSaved(list), maps)), { visible, dismissed } = applyDismissals(report.findings, dismissals, byId);
  const words = (id: string) => { const rule = byId.get(id); return rule ? shorten(rulePreview(rule, maps), 220)! : "a rule"; };
  return { list, visible, dismissed, words };
}

async function rules(source: ToolSource): Promise<ToolResult> {
  const { list, visible, dismissed, words } = await diagnoseRules(source), shown = cut(visible, 40);
  return {
    title: "Rules that need attention", totals: { rules: list.length, findings: visible.length, broken: visible.filter((f) => f.severity === "error").length },
    columns: ["how bad", "problem", "why", "rules"], ...shown,
    rows: shown.rows.map((f) => [SEVERITY[f.severity], f.title, shorten([f.message, ...(f.details ?? [])].filter(Boolean).join(" "), 300), [...f.affected, ...(f.counterpart ? [f.counterpart] : [])].slice(0, 5).map((r) => words(r.id)).join(" | ")]),
    notes: ["The same checks as the Rule Diagnostics page.", ...(dismissed.length ? [`${dismissed.length} dismissed there ${dismissed.length === 1 ? "is" : "are"} left out.`] : []), ...(visible.length ? [] : ["Nothing was found."])],
  };
}

/** What Payee Cleanup finds. */
export async function scanPayees(source: ToolSource) {
  const list = await source.payees(), all = await source.rules(), { payeeMetadata, uses, suppressions } = await source.upkeep();
  const scan = scanForCleanup(partitionByEligibility(list.map((p) => ({ ...p, metadata: payeeMetadata.get(p.id) ?? fallbackMetadata(p.id, p.transferAccountId ?? null) }))), { suppressions, rules: all, impactSources: { stagedRules: asSaved(all), transactionCounts: uses, transactionsLoading: false } });
  return { ...scan, uses };
}

async function payees(source: ToolSource): Promise<ToolResult> {
  const scan = await scanPayees(source), { uses } = scan, count = (id: string) => uses.get(id) ?? 0, same = cut(scan.suggestions.filter((s) => s.confidence.band !== "hidden"), 30), unused = cut(scan.orphans, 60);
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

/** A backup made elsewhere can carry another time zone. */
const when = (iso: string | null) => { const at = iso ? Date.parse(iso) : NaN; return Number.isNaN(at) ? iso : `${new Date(at).toISOString().slice(0, 16).replace("T", " ")} UTC`; };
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
      ...(backups.copies ? [`The newest backup ${backups.newestCheck === "passed" ? "was opened and checked" : `has the check result "${backups.newestCheck}"`}.`, ...(backups.recent?.length ? [`The latest copies: ${listNames(backups.recent.map((c) => `${when(c.at)} (${c.check})`), 10)}. They are opened, compared and restored on the Backups page.`] : [])] : [backups.rules ? "There is a backup rule, but no copy of this budget yet." : "This budget is not backed up by Bench: there is no backup rule for it."]),
      ...(reconciliations.length ? [`Bank reconciliations not finished: ${listNames(reconciliations.map((r) => `${r.account ?? "an account"}${r.to ? ` to ${r.to}` : ""} (${r.status})`), 8)}.`] : []),
    ],
  };
}

/** The budget itself: what is left undone in it. */
async function budget(source: ToolSource): Promise<ToolResult> {
  const count = async (filters: object[]) => (await source.query<{ count: number }>({ table: "transactions", options: { splits: "inline" }, filter: { $and: [{ "account.closed": false }, ...filters] }, select: [{ count: { $count: "$id" } }] }))[0]?.count ?? 0;
  const old = shiftDate(source.today, -30), month = monthOf(source.today), months = await source.budgetMonths(), now = months.includes(month) ? await source.budgetMonth(month) : null;
  const uncategorized = await count([{ category: null }, { "account.offbudget": false }, { $or: [{ "payee.transfer_acct": null }, { "payee.transfer_acct.offbudget": true }] }]), waiting = await count([{ cleared: false }, { date: { $lt: old } }]), noPayee = await count([{ payee: null }, { "account.offbudget": false }]), ahead = await count([{ date: { $gt: source.today } }]);
  const envelope = (await source.budgetType()) === "envelope", over = now ? now.categoryGroups.flatMap((g) => (g.is_income || (!envelope && g.hidden) ? [] : g.categories.filter((c) => envelope || !c.hidden))).filter((c) => (c.balance ?? 0) < 0) : [];
  const links = (await source.query<{ name: string; last_sync: string | null; account_sync_source: string | null; account_id: string | null }>({ table: "accounts", filter: { closed: false }, select: ["name", "last_sync", "account_sync_source", "account_id"] })).filter(isLinked), stale = links.filter((a) => !a.last_sync || Number(a.last_sync) < Date.parse(`${shiftDate(source.today, -7)}T00:00:00Z`));
  const { notes } = await source.insights(), rows: [string, string | number, string][] = [
    ["entries with no category", uncategorized, "search_transactions with category Uncategorized lists them"], ["entries not cleared for over 30 days", waiting, "the bank may never have had them"], ["entries with no payee", noPayee, "they cannot be found by name"], ["entries dated ahead", ahead, "balances of today leave them out"],
    [`overspent categories in ${monthLabel(month)}`, over.length, over.length ? listNames(over.map((c) => c.name), 6) : "none"], ...(now && envelope ? [["to budget", money(now.toBudget), now.toBudget < 0 ? "more is budgeted than there is" : "not given to a category yet"] as [string, string, string]] : []),
    ["accounts linked to a bank", links.length, stale.length ? `not synced for over a week: ${listNames(stale.map((a) => a.name), 6)}` : links.length ? "all synced in the last week" : "none is linked"],
  ];
  return { title: "The state of the budget", totals: { budget_type: envelope ? "envelope" : "tracking", first_month: months.at(0) ?? null, last_month: months.at(-1) ?? null }, columns: ["what", "how many", "about it"], rows, notes: ["Closed accounts are left out.", ...notes] };
}

export const checkUpkeep: Runner<"check_upkeep"> = (source, { of }) => (of === "budget" ? budget(source) : of === "figures" ? checkFigures(source) : of === "rules" ? rules(source) : of === "payees" ? payees(source) : automations(source));
