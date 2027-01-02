import { strategyAdvice } from "@/features/assets-debt/lib/strategyAdvice";
import { createDebt, deleteDebtPermanently, archiveDebt, getDebt, listDebts, updateDebt } from "@/features/assets-debt/lib/debtsApi";
import { getTrackingBundle } from "@/features/assets-debt/lib/trackingApi";
import { detailToStates, statesToSaveInput, type SimulationState, type TrackingState } from "@/features/assets-debt/lib/simulatorModel";
import { httpPersistence, loadedWorkspace } from "@/features/credit-cards/lib/store/persistence";
import type { Workspace } from "@/features/credit-cards/lib/models";
import { deletePlan, listPlans, savePlan } from "@/features/cashflow-planning/api";
import type { AccountClass, AccountClassRecordLike } from "@/lib/account-class";
import type { AccountFlag, AccountFlagScope } from "@/lib/account-class/flags";
import { depreciationSchedule, monthsBetween } from "@/lib/asset-registry/depreciation";
import type { Asset, Registry } from "@/lib/asset-registry/models";
import type { DebtDetail, DebtSaveInput, DebtSummary } from "@/lib/assets-debt/services/debtConfigService";
import type { AccountDirectory } from "@/lib/assets-debt/actual/ledgerPort";
import { countOutside, planEndMonth } from "@/lib/cashflow-planning/document";
import type { PlanDocument, PlanGroup, PlanRecord, PlanRow, Goal } from "@/lib/cashflow-planning/types";
import type { AutomationDefinition } from "@/lib/app-db/types";
import { editableAutomation, type EditableAutomation } from "@/lib/automation/editable";
import { BANK_SYNC_JOB_TYPE } from "@/lib/automation/jobs/bankSyncType";
import { inverseChanges, type ChangeSet } from "@/lib/credit-cards/changes";
import type { BufferSettings } from "@/lib/financial-insights/bufferScenario";
import type { AiMemory, MemoryInput } from "../memory";
import { inputOfSkill, type Skill, type SkillAction, type SkillInput } from "../skills/skill";
import type { BenchStatus, Timing } from "../status";
import { same } from "./state";
import type { BenchStep } from "./types";

/**
 * Bench's own data about a budget, read and written for a change through the routes the pages use, so everything a page would refuse
 * is refused here too. In a worker thread those routes are answered in place (`localApi.ts`).
 *
 * A record is compared as a whole, without the parts the database gives it (revision, dates, ids of lines): what a person was shown.
 */

export type AssetValue = Pick<Asset, "actualAccountId" | "name" | "assetType" | "description" | "status" | "ownership" | "incomeGenerating" | "assetTag">;
export type AssetEntryValue = { accountId: string; assetId: string; classification: string; /** The month of its depreciation schedule this entry posts. */ depreciationPeriod?: string; /** The entry as it is written, which the save of such a month is checked against. */ row?: { date: string; amountMinor: number; notes: string } };
export type QueryValue = { name: string; query: string };
export type BankSyncValue = Timing & { name: string };
const timingOf = ({ scheduleKind, intervalMinutes, cronExpression, timezone }: Timing): Timing => ({ scheduleKind, intervalMinutes, cronExpression, timezone });
/** The parts of a plan a change can be about. `info` holds everything that is not a list. */
export type PlanInfo = Pick<PlanDocument, "name" | "startMonth" | "months" | "minimumCash" | "savingsGrowthPct">;
export type LoanValue = Omit<DebtSaveInput, "changeSummary">;

export const infoOf = ({ name, startMonth, months, minimumCash, savingsGrowthPct }: PlanDocument): PlanInfo => ({ name, startMonth, months, minimumCash, savingsGrowthPct });
export const assetValue = (a: Asset): AssetValue => ({ actualAccountId: a.actualAccountId, name: a.name, assetType: a.assetType, description: a.description, status: a.status, ownership: a.ownership.map(({ effectiveFrom, ownershipBps }) => ({ effectiveFrom, ownershipBps })), incomeGenerating: a.incomeGenerating, assetTag: a.assetTag });

const entryValue = (m: Registry["metadata"][number] | undefined): AssetEntryValue | null => (m?.assetId && m.classification ? { accountId: m.actualAccountId, assetId: m.assetId, classification: m.classification, ...(m.depreciationPeriod ? { depreciationPeriod: m.depreciationPeriod } : {}) } : null);

const LISTS = { group: "groups", row: "rows", goal: "goals" } as const;
type Part = PlanGroup | PlanRow | Goal;
const partOf = (id: string) => { const [kind, ...rest] = id.split(":"); return { kind, key: rest.join(":") }; };

export function readPart(doc: PlanDocument, id: string): unknown {
  const { kind, key } = partOf(id);
  return kind === "info" ? infoOf(doc) : (doc[LISTS[kind as keyof typeof LISTS]] as Part[]).find((p) => p.id === key) ?? null;
}

/** The place of a part in its list; null when it is not in one. */
function placeOf(doc: PlanDocument, id: string): number | null {
  const { kind, key } = partOf(id), at = kind === "info" ? -1 : (doc[LISTS[kind as keyof typeof LISTS]] as Part[]).findIndex((p) => p.id === key);
  return at < 0 ? null : at;
}

/** What a new length would drop: amounts typed in later months, and goals set for them. */
export const pastEnd = (doc: PlanDocument, { startMonth, months }: PlanInfo): number => countOutside(doc, startMonth, months) + doc.goals.filter((g) => g.month < startMonth || g.month > planEndMonth({ startMonth, months })).length;
export const PAST_END = "Typed amounts or goals lie past the new end. Remove them first, or keep the plan as long as it is.";

/** The plan with one part put in, replaced or left out; a new one goes to the end, or to the place it had. */
export function writePart(doc: PlanDocument, id: string, value: unknown, at?: number): PlanDocument {
  const { kind, key } = partOf(id);
  if (kind === "info") return { ...doc, ...(value as PlanInfo) };
  const name = LISTS[kind as keyof typeof LISTS], list = doc[name] as Part[];
  const next = value === null ? list.filter((p) => p.id !== key) : list.some((p) => p.id === key) ? list.map((p) => (p.id === key ? (value as Part) : p)) : list.toSpliced(at ?? list.length, 0, value as Part);
  return { ...doc, [name]: next } as PlanDocument;
}

/** What saving a loan sends, without what differs between two saves of the same loan. */
export function loanValue(sim: SimulationState, tracking: TrackingState, budgetSyncId: string): { ok: true; value: LoanValue; /** The same with the ids its lines have. */ saved: DebtSaveInput } | { ok: false; error: string } {
  const built = statesToSaveInput(sim, tracking, budgetSyncId, strategyAdvice(sim).recommended);
  if (!built.ok) return { ok: false, error: built.issues.map((i) => i.message).join(". ") };
  const { changeSummary: _summary, ...input } = built.input;
  void _summary;
  const bare = <T extends { id?: unknown }>(list: readonly T[]) => list.map((row) => ({ ...row, id: null }));
  return { ok: true, saved: input as DebtSaveInput, value: { ...input, rates: bare(input.rates), offsets: bare(input.offsets), assumptions: bare(input.assumptions) } as LoanValue };
}

/** Rows that stay as they are keep their id: other records can point to them. */
function withIds(value: LoanValue, was: DebtSaveInput | null): DebtSaveInput {
  const keep = <T extends { id?: unknown }>(rows: readonly T[], old: readonly T[]) => { const left = [...old]; return rows.map((row) => { const i = left.findIndex((o) => same({ ...o, id: null }, { ...row, id: null })); return i < 0 ? row : { ...row, id: left.splice(i, 1)[0].id }; }); };
  return (was ? { ...value, rates: keep(value.rates, was.rates), offsets: keep(value.offsets, was.offsets), assumptions: keep(value.assumptions, was.assumptions) } : value) as DebtSaveInput;
}

/** The accounts and categories a save is checked against, read from Actual at that moment. */
export type Directory = { loans: AccountDirectory; accounts: { id: string; name: string; offBudget: boolean; closed: boolean; groupId: string | null }[] };

class BenchError extends Error {}
const CHANGED = "It was changed since this was prepared.";
/** What is read right before it is written again has to be what was compared: its revision is used from here on. */
function unchanged(now: unknown, step: BenchStep): void { if (!same(now, step.before)) throw new BenchError(CHANGED); }

const REVISIONED = ["cards", "statements", "plans"] as const;
/** The records a card change touches, with what hangs on them and without their revisions: what taking it back has to find. */
function rowsOf(w: Workspace, changes: ChangeSet) {
  const ids = new Set(REVISIONED.flatMap((t) => [...changes[t].put, ...changes[t].remove].map((r) => r.id))), sorted = (rows: object[]) => rows.map((r) => JSON.stringify(r)).sort();
  return {
    rows: REVISIONED.flatMap((t) => sorted(w[t].filter((r) => ids.has(r.id)).map((r) => ({ ...r, revision: 0 })))),
    lines: [...sorted(w.limitChanges.filter((l) => ids.has(l.cardId))), ...sorted(w.decisions.filter((d) => ids.has(d.statementId))), ...sorted(w.planEntries.filter((e) => ids.has(e.planId)))],
  };
}
/** Cards kept with a change before these lists were added had none of either. */
const LATER_LISTS = { billingChanges: [], noStatementDates: [] };
const withLaterLists = (kept: unknown) => {
  const { rows = [], ...rest } = (kept ?? {}) as Partial<ReturnType<typeof rowsOf>>;
  return { ...rest, rows: rows.map((text) => { const row = JSON.parse(text) as object; return "bankTimeZone" in row ? { ...LATER_LISTS, ...row } : row; }) };
};
/**
 * Several changes to one card are taken back one by one, and each raises its revision. So the way back looks at what the records hold:
 * the same as right after the change means it may go on from the revision they have now. Anything else is refused.
 */
function rebased(changes: ChangeSet, expected: unknown, w: Workspace): ChangeSet {
  if (!same(withLaterLists(rowsOf(w, changes)), withLaterLists(expected))) throw new BenchError("It was changed since this was applied.");
  const next = <T extends { id: string; revision: number }>({ put, remove }: { put: T[]; remove: { id: string; revision: number }[] }, rows: readonly { id: string; revision: number }[]) => {
    const now = new Map(rows.map((r) => [r.id, r.revision]));
    return { put: put.map((r) => (now.has(r.id) ? { ...r, revision: now.get(r.id)! + 1 } : r)), remove: remove.map((r) => ({ ...r, revision: now.get(r.id) ?? r.revision })) };
  };
  return { ...changes, cards: next(changes.cards, w.cards), statements: next(changes.statements, w.statements), plans: next(changes.plans, w.plans) };
}

export function createBench(budgetSyncId: string) {
  const query = `budgetSyncId=${encodeURIComponent(budgetSyncId)}`;
  async function call<T>(path: string, method = "GET", body?: unknown): Promise<T> {
    const response = await fetch(path, { method, cache: "no-store", ...(body === undefined ? {} : { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }) });
    const answer = (await response.json().catch(() => ({}))) as T & { error?: string };
    if (!response.ok) throw new BenchError(answer.error ?? "Bench could not save this.");
    return answer;
  }
  const classes = async () => (await call<{ accountClasses: AccountClassRecordLike[] }>(`/api/account-classes?${query}`)).accountClasses;
  const flags = async () => (await call<{ accountFlags: { scope: AccountFlagScope; targetId: string; flag: AccountFlag }[] }>(`/api/account-flags?${query}`)).accountFlags;
  const buffer = async () => (await call<{ settings: BufferSettings }>(`/api/cash-buffer-settings?${query}`)).settings;
  const queries = async () => (await call<{ savedQueries: (QueryValue & { id: string })[] }>("/api/saved-queries")).savedQueries;
  const facts = async () => (await call<AiMemory>(`/api/ai/memory?${query}`)).facts;
  const skills = async () => (await call<{ skills: Skill[] }>(`/api/ai/skills?${query}`)).skills;
  const status = () => call<BenchStatus>(`/api/ai/status?${query}`);
  const automations = async () => (await status()).automations;
  /** One automation as it is saved, also when Bench's access to the budget was withdrawn: taking a change back needs none. */
  const automation = async (id: string): Promise<EditableAutomation | null> => {
    const response = await fetch(`/api/automations/${encodeURIComponent(id)}`, { cache: "no-store" });
    if (response.status === 404) return null;
    if (!response.ok) throw new BenchError("The automation could not be read.");
    return editableAutomation(((await response.json()) as { automation: AutomationDefinition }).automation);
  };
  const cards = async (): Promise<Workspace> => loadedWorkspace(await httpPersistence.read(budgetSyncId)).workspace;
  /** With those that cannot be read, by name. */
  const allPlans = () => listPlans(budgetSyncId);
  const plans = async (): Promise<PlanRecord[]> => (await allPlans()).plans;
  const registry = () => call<Registry>(`/api/assets-debt/assets?${query}`);
  const debts = (): Promise<DebtSummary[]> => listDebts(budgetSyncId);
  const loanOf = (detail: DebtDetail) => {
    const states = detailToStates(detail);
    if (!states || detail.debt.status === "archived") return null;
    const built = loanValue(states.simulation, states.tracking, budgetSyncId);
    return built.ok ? { ...states, value: built.value, saved: built.saved, savedAt: detail.debt.updatedAt } : null;
  };
  const loan = async (id: string) => loanOf(await getDebt(id));
  const paymentRules = async (id: string) => (await getTrackingBundle(id)).rules;
  /** Why a repayment of a loan cannot be written or taken back now; null when it can. */
  async function loanBlocked(id: string, planned?: { accountId: string; revision?: number }): Promise<string | null> {
    const [{ debt }, { writes }] = await Promise.all([getDebt(id), getTrackingBundle(id)]);
    if (planned && (debt.liabilityAccountId !== planned.accountId || (planned.revision !== undefined && debt.currentRevision !== planned.revision))) return "The loan was changed since this was prepared.";
    return writes.some((w) => w.status === "applying" || w.status === "uncertain") ? "An earlier write to this loan is not settled. Its Repayments tab asks what became of it." : null;
  }
  /** Why a month of depreciation cannot be posted now, asked before its entry is made; null when it can. `worth`: what the account holds. */
  async function monthBlocked({ assetId, depreciationPeriod: period, row }: AssetEntryValue, worth: number): Promise<string | null> {
    if (!period || !row) return null;
    const { assets, metadata, depreciation } = await registry(), settings = depreciation?.find((s) => s.assetId === assetId);
    if (metadata.some((m) => m.assetId === assetId && m.depreciationPeriod === period)) return "This month was posted since this was prepared.";
    const planned = settings && depreciationSchedule(settings, monthsBetween(settings.startDate.slice(0, 7), period) + 1).at(-1);
    if (assets.find((a) => a.id === assetId)?.status !== "active" || planned?.period !== period || planned.amountMinor !== -row.amountMinor) return CHANGED;
    return worth + row.amountMinor < settings!.residualMinor ? "It would take the asset below its residual value." : null;
  }
  /** A loan or an asset is archived before it is deleted. One that got no further still is what this step is to delete. */
  const goingAway = (step: BenchStep) => (step.after === null ? (step.before as { status?: string } | null)?.status : undefined);
  const planOf = async (id: string) => (await plans()).find((p) => p.id === id) ?? null;

  /** What is there now, in the shape of a step's `before` and `after`. */
  async function current(step: BenchStep): Promise<unknown> {
    const { kind, id } = step;
    switch (kind) {
      case "accountType": { const [scope, ...rest] = id.split(":"), key = rest.join(":"); return (await classes()).find((c) => c.scope === scope && c.accountId === key)?.accountClass ?? null; }
      case "accountFlag": { const [scope, flag, ...rest] = id.split(":"), key = rest.join(":"); return (await flags()).some((f) => f.scope === scope && f.flag === flag && f.targetId === key); }
      case "buffer": return buffer();
      case "query": { const found = id ? (await queries()).find((q) => q.id === id) : null; return found ? { name: found.name, query: found.query } : null; }
      case "skill": { const own = (await skills()).find((s) => !s.builtIn && s.name === id); return own ? inputOfSkill(own) : null; }
      case "fact": return (await facts()).includes(id) ? id : null;
      case "automation": case "automationRun": { const found = (await automations()).find((a) => a.id === id); if (!found) throw new BenchError("The automation is not there any more."); return kind === "automation" ? found.on : null; }
      case "automationTiming": { const found = await automation(id); return found && timingOf(found); }
      case "bankSyncRule": {
        if (id) return automation(id);
        // A new one: another may have been set up since.
        const found = (await automations()).find((a) => a.timing);
        return found?.timing ? { name: found.name, ...found.timing } : null;
      }
      // Its own rows carry revisions, and the route compares them.
      case "cards": return step.before;
      case "plan": return (await planOf(id))?.document ?? null;
      case "planPart": { const plan = await planOf(step.of!); if (!plan) throw new BenchError("The plan is not there any more."); return readPart(plan.document, id); }
      case "asset": { const asset = (await registry()).assets.find((a) => a.id === id), was = goingAway(step); return asset ? { ...assetValue(asset), ...(was && asset.status === "archived" ? { status: was } : {}) } : null; }
      case "assetEntry": { return entryValue((await registry()).metadata.find((m) => m.actualTransactionId === id)); }
      case "loan": {
        if (!id) return null;
        const detail = await getDebt(id), was = goingAway(step);
        return loanOf(was && detail.debt.status === "archived" ? { ...detail, debt: { ...detail.debt, status: was as typeof detail.debt.status } } : detail)?.value ?? null;
      }
    }
  }

  /** Writes a step that was checked, and returns the way back; null when there is none. */
  async function write(step: BenchStep, directory: () => Promise<Directory>): Promise<BenchStep | null> {
    const { kind, id, after } = step, back = (now: unknown = after, newId = id): BenchStep => ({ ...step, id: newId, before: now, after: step.before });
    switch (kind) {
      case "accountType": { const [scope, ...rest] = id.split(":"); await call("/api/account-classes", "PUT", { budgetSyncId, changes: [{ scope, id: rest.join(":"), accountClass: after as AccountClass | null }] }); return back(); }
      case "accountFlag": { const [scope, flag, ...rest] = id.split(":"); await call("/api/account-flags", "PUT", { budgetSyncId, changes: [{ scope, id: rest.join(":"), flag, on: after }] }); return back(); }
      case "buffer": await call("/api/cash-buffer-settings", "PUT", { budgetSyncId, settings: after }); return back();
      case "fact": await call(`/api/ai/memory?${query}`, "PATCH", { do: after === null ? "remove" : "add", list: "facts", text: id } satisfies MemoryInput); return back();
      case "skill": {
        const expected = step.before === null ? {} : { expected: step.before as SkillInput };
        const action: SkillAction = after === null ? { do: "remove", name: id, ...expected } : { do: "save", skill: after as SkillInput, ...(step.before === null ? {} : { was: id }), ...expected };
        await call(`/api/ai/skills?${query}`, "PATCH", action); return back();
      }
      // Turning it on again also forgets that it was paused after failures, as the page does.
      case "automation": await call(`/api/automations/${encodeURIComponent(id)}`, "PATCH", after ? { resume: true } : { enabled: false }); return back();
      case "automationRun": await call(`/api/automations/${encodeURIComponent(id)}/run`, "POST"); return null;
      case "automationTiming": await call(`/api/automations/${encodeURIComponent(id)}`, "PATCH", { ...(after as Timing), expected: step.before }); return back();
      case "bankSyncRule": {
        if (after === null) { await call(`/api/automations/${encodeURIComponent(id)}`, "DELETE", { expected: step.before }); return back(null, ""); }
        const connectionFingerprint = (await status()).enrolled;
        if (!connectionFingerprint) throw new BenchError("Bench has no stored access to this budget any more.");
        // As the page makes it: no list of accounts means every one that is linked to a bank, also one linked later.
        const { automation: made } = await call<{ automation: AutomationDefinition }>("/api/automations", "POST", { onlyFirst: true, type: BANK_SYNC_JOB_TYPE, executionMode: "server", ...(after as BankSyncValue), credentialRef: connectionFingerprint, targetRef: { version: 1, data: { connectionFingerprint } }, config: { version: 1, data: { connectionFingerprint, accountIds: [] } } });
        return back(editableAutomation(made), made.id);
      }
      case "query":
        if (after === null) { await call(`/api/saved-queries/${encodeURIComponent(id)}`, "DELETE"); return back(null, ""); }
        return back(after, (await call<{ savedQuery: { id: string } }>("/api/saved-queries", "POST", after)).savedQuery.id);
      case "cards": {
        const was = await cards(), now = await httpPersistence.commit(budgetSyncId, step.before === null ? (after as ChangeSet) : rebased(after as ChangeSet, step.before, was));
        const inverse = inverseChanges(was, now);
        return { ...step, before: rowsOf(now, inverse), after: inverse };
      }
      case "plan":
        if (after === null) { await deletePlan(budgetSyncId, id); return back(null); }
        return back((await savePlan({ budgetSyncId, id, document: after as PlanDocument })).document);
      case "planPart": {
        const plan = await planOf(step.of!);
        if (!plan) throw new BenchError("The plan is not there any more.");
        unchanged(readPart(plan.document, id), step);
        // An amount typed in a later month since is no part of what was compared, and would be dropped.
        if (id.startsWith("info") && pastEnd(plan.document, after as PlanInfo)) throw new BenchError(PAST_END);
        const saved = await savePlan({ budgetSyncId, id: plan.id, baseRevision: plan.revision, document: writePart(plan.document, id, after, step.at) }), at = after === null ? placeOf(plan.document, id) : null, { at: _used, ...rest } = back(readPart(saved.document, id));
        void _used;
        return at === null ? rest : { ...rest, at };
      }
      case "asset": {
        const was = (await registry()).assets.find((a) => a.id === id), { accounts } = await directory();
        const save = (value: AssetValue, revision: number) => call<Registry>("/api/assets-debt/assets", "POST", { budgetSyncId, asset: { id, ...value, revision }, accountDirectory: accounts });
        if (after !== null) {
          unchanged(was ? assetValue(was) : null, step);
          const saved = (await save(after as AssetValue, was?.revision ?? 0)).assets.find((a) => a.id === id);
          return back(saved ? assetValue(saved) : after);
        }
        // Only a change's own new asset gets here, on the way back: it is archived first, as the page asks for.
        if (was) {
          const archived = was.status === "archived", status = archived ? (goingAway(step) as AssetValue["status"] | undefined) ?? was.status : was.status;
          unchanged({ ...assetValue(was), status }, step);
          const revision = archived ? was.revision : (await save({ ...assetValue(was), status: "archived" }, was.revision)).assets.find((a) => a.id === id)?.revision;
          await call("/api/assets-debt/assets", "DELETE", { budgetSyncId, assetId: id, revision });
        }
        return back(null);
      }
      case "assetEntry": {
        const was = (await registry()).metadata.find((m) => m.actualTransactionId === id), value = (after ?? step.before) as AssetEntryValue;
        unchanged(entryValue(was), step);
        if (value.depreciationPeriod) {
          const { row, ...rest } = value, change = { role: "book", actualTransactionId: id, actualAccountId: value.accountId, assetId: value.assetId, classification: value.classification, revision: was?.revision ?? 0 };
          await call("/api/assets-debt/assets", "PUT", { budgetSyncId, changes: [after === null ? { ...change, remove: true } : { ...change, depreciationPeriod: value.depreciationPeriod }], sources: row ? [{ id, accountId: value.accountId, ...row, parentId: null, transferId: null, categoryId: null }] : [] });
          return back(after === null ? null : rest);
        }
        await call("/api/assets-debt/assets", "PATCH", { budgetSyncId, changes: [{ actualTransactionId: id, actualAccountId: value.accountId, assetId: value.assetId, classification: value.classification, revision: was?.revision ?? 0, ...(after === null ? { remove: true } : {}) }] });
        return back();
      }
      case "loan": {
        if (after === null) {
          // A draft is gone with the first call; any other loan is archived by it.
          const { status } = (await getDebt(id)).debt;
          if (status !== "archived") await archiveDebt(id);
          if (status !== "draft") await deleteDebtPermanently(id);
          return back(null);
        }
        const { loans } = await directory(), was = id ? await loan(id) : null, input = withIds(after as LoanValue, was?.saved ?? null);
        if (id) unchanged(was?.value ?? null, step);
        const saved = id ? await updateDebt(id, input, loans, was!.savedAt) : await createDebt(input, loans);
        return back(loanOf(saved)?.value ?? after, saved.debt.id);
      }
    }
  }

  return { budgetSyncId, classes, flags, buffer, queries, facts, skills, status, automations, cards, plans, allPlans, registry, debts, loan, loanBlocked, monthBlocked, paymentRules, current, write };
}
export type Bench = ReturnType<typeof createBench>;
