import type { Account, AccountCloseTransfer, Category, CategoryGroup, Payee, Rule, Tag } from "@/types/entities";
import { syncTransportAfterChanges, type ActualBenchTransport, type SyncSourceSplitLine } from "@/lib/actual/transport";
import type { WriteContext, WriteOutcome } from "@/features/assets-debt/lib/trackingWrites";
import { toRowState } from "@/lib/assets-debt/services/snapshot";
import { undoSplitProposal, type Proposal, type ProposalContext } from "@/lib/assets-debt/tracking/proposals";
import type { Dashboard, DashboardCard } from "@/lib/ai/dashboard";
import { generateId } from "@/lib/uuid";
import type { AssetEntryValue, Bench, Directory } from "./bench";
import { bankMarker, createState, entryOf, holdsValues, linesToKeep, rowStateOf, same, splitStateOf, type BudgetState } from "./state";
import { REMADE } from "./types";
import type { BenchStep, ChangeItem, ChangeOutcome, ChangeProgress, EntryValues, ItemOutcome, RuleValues, ScheduleValues, SplitLine, Step, Values } from "./types";

/**
 * Carries a change out: each step is compared with the budget as it is now, written, and read back before the next. A value that is not
 * what was shown any more is left alone and reported, never overwritten. Steps run one after another, in both connection modes.
 */

class Refused extends Error {}
const ONLY_A_PERSON = "Payments of a loan are only recorded by the user, in Bench.", CHANGED = "It was changed since this was prepared.", GONE = "It is not in the budget any more.";

type Ids = Map<string, string>;
/** Every value that stands for something made earlier in the same change, replaced by its id. */
function resolved<T>(ids: Ids, value: T): T {
  if (typeof value === "string") return (ids.get(value) ?? value) as T;
  if (Array.isArray(value)) return value.map((v) => resolved(ids, v)) as T;
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, resolved(ids, v)])) as T;
  return value;
}

/** A step as it is written, with the ids of what was made earlier in the same change. One that still names such a thing has nothing to work on: making that failed. */
function readied(ids: Ids, step: Step): Step {
  const own = "ref" in step ? { ...step, ref: "" } : step, isRef = /"new:[^"\s]+"/, refuse = () => { throw new Refused("What it belongs to could not be made."); };
  // Titles and texts of a dashboard can say anything, also what looks like such a name. Only the page a card stands on is one.
  if ("kind" in own && (own.kind === "dashboard" || own.kind === "dashboardCard")) {
    if (own.do !== "create" || own.kind === "dashboard") return own;
    const dashboardId = resolved(ids, own.values.dashboardId);
    return isRef.test(JSON.stringify(dashboardId)) ? refuse() : { ...own, values: { ...own.values, dashboardId } };
  }
  const ready = resolved(ids, own) as Step;
  return isRef.test(JSON.stringify(ready)) ? refuse() : ready;
}

/** Refuses an entry of a statement when another one of its amount turned up around its day since the two were compared. */
async function notArrived(state: BudgetState, step: Step, made: ReadonlySet<string>): Promise<void> {
  if (step.do !== "addEntry" || !step.bank) return;
  const known = new Set([...step.bank.seen, ...made]), alike = await state.alike(step.accountId, step.values.amount, step.bank);
  // The bank gives each payment its own number, so also the file itself cannot bring one twice.
  if (alike.some((t) => t.sameNumber)) throw new Refused("An entry with the bank's own number of this one is in the account already. If they are two payments, add this one in Bank Reconciliation.");
  if (alike.some((t) => !known.has(t.id))) throw new Refused("Another entry of this amount was added around this day since this was prepared, and may be this one. Compare the statement again.");
}

/** Refuses a month of depreciation that cannot be posted any more, before its entry is made. */
async function postable(state: BudgetState, bench: Bench | null, step: Step): Promise<void> {
  if (step.do !== "bench" || step.kind !== "assetEntry" || !step.after || !bench) return;
  const value = step.after as AssetEntryValue, reason = value.depreciationPeriod ? await bench.monthBlocked(value, await state.balance(value.accountId)) : null;
  if (reason) throw new Refused(reason);
}

/** Refuses a step whose starting point is not there any more. */
async function check(state: BudgetState, bench: Bench | null, step: Step, /** What this change added from a statement so far. */ made: ReadonlySet<string> = new Set()): Promise<void> {
  const cellOf = async (month: string, id: string) => { const cell = await state.cell(month, id); if (!cell) throw new Refused("The category is not in that month of the budget."); return cell; };
  switch (step.do) {
    case "budget": if (((await cellOf(step.month, step.categoryId)).budgeted ?? 0) !== step.before) throw new Refused(CHANGED); return;
    case "carryover": if (!!(await cellOf(step.month, step.categoryId)).carryover !== step.before || !same(await state.turnsAfter(step.month, step.categoryId), step.later.before)) throw new Refused(CHANGED); return;
    case "move": {
      const from = await cellOf(step.month, step.from), to = await cellOf(step.month, step.to);
      if ((from.budgeted ?? 0) !== step.before[0] || (to.budgeted ?? 0) !== step.before[1]) throw new Refused(CHANGED);
      return;
    }
    case "hold": if ((await state.month(step.month)).forNextMonth !== step.before) throw new Refused(CHANGED); return;
    case "create": {
      const name = typeof step.values.name === "string" ? step.values.name.trim().toLowerCase() : "";
      if (name && (await state.entities(step.kind)).some((e) => String((e as unknown as Values).name ?? "").trim().toLowerCase() === name && (step.kind !== "category" || same((e as unknown as Values).groupId, step.values.groupId)))) throw new Refused("There is one with this name by now.");
      return;
    }
    case "update": { const now = await state.entity(step.kind, step.id); if (!now) throw new Refused(GONE); if (!holdsValues(now, step.before)) throw new Refused(CHANGED); return; }
    case "delete": {
      const now = await state.entity(step.kind, step.id);
      if (!now) throw new Refused(GONE);
      if (!holdsValues(now, step.before)) throw new Refused(CHANGED);
      if (step.uses !== undefined && (await state.uses(step.kind, step.id)) > step.uses) throw new Refused("It has transactions by now.");
      if (step.noRule && ((await state.entities("rule")) as Rule[]).some((r) => JSON.stringify([r.conditions, r.actions]).includes(`"${step.id}"`))) throw new Refused("A rule uses it by now.");
      if (step.inside) {
        const inside = ((await state.entities("category")) as Category[]).filter((c) => c.groupId === step.id).map((c) => c.id);
        if (!same(inside.sort(), [...step.inside].sort())) throw new Refused("Other categories are in it than when this was prepared.");
        if (!step.moveTo) for (const id of inside) if (await state.uses("category", id)) throw new Refused("It has transactions by now.");
      }
      return;
    }
    case "merge": for (const id of [step.into, ...step.ids]) if (!(await state.entity("payee", id))) throw new Refused(GONE); return;
    case "close": {
      const now = await state.entity("account", step.id);
      if (!now || now.closed) throw new Refused(now ? "It is closed already." : GONE);
      if ((await state.balance(step.id)) !== step.balance) throw new Refused("Its balance changed since this was prepared.");
      return;
    }
    case "note": if (!same(await state.note(step.on, step.id), step.before)) throw new Refused(CHANGED); return;
    case "editEntry": case "deleteEntry": { const now = await state.entry(step.id); if (!now) throw new Refused(GONE); if (!same(entryOf(now), step.before) || (step.do === "deleteEntry" && !same(linesToKeep(now.row), step.lines))) throw new Refused(CHANGED); return; }
    case "addEntry": { const account = await state.entity("account", step.accountId); if (!account) throw new Refused("The account is not in the budget any more."); if (account.closed) throw new Refused("The account is closed."); if (step.balance !== undefined && (await state.balance(step.accountId)) !== step.balance) throw new Refused("The account's balance changed since this was prepared."); if (step.cleared && (await state.clearedUpTo(step.accountId, step.cleared.to, step.cleared.late)) !== step.cleared.total) throw new Refused("The cleared balance is not the one this rest was worked out from: a line before it was not applied, or the account changed. Settle the statement again."); await notArrived(state, step, made); return; }
    case "split": { const now = await state.entry(step.id); if (!now) throw new Refused(GONE); if (now.row.reconciled || !same(rowStateOf(now.row), step.before)) throw new Refused(CHANGED); return; }
    case "unsplit": { const now = await state.entry(step.id); if (!now) throw new Refused(GONE); if (!same(splitStateOf(now.row), step.before)) throw new Refused(CHANGED); return; }
    case "toTransfer": { const now = await state.entry(step.id); if (!now) throw new Refused(GONE); if (now.row.reconciled || !same(rowStateOf(now.row), step.before)) throw new Refused(CHANGED); return; }
    case "fromTransfer": if (step.debtId && bench) { const reason = await bench.loanBlocked(step.debtId); if (reason) throw new Refused(reason); } for (const was of [step.before, step.other]) { const now = await state.entry(was.id); if (!now) throw new Refused(GONE); if (!same(rowStateOf(now.row), was)) throw new Refused(CHANGED); } return;
    case "mergeEntries": {
      const now = await Promise.all(step.ids.map((id) => state.entry(id)));
      if (now.some((e) => !e)) throw new Refused(GONE);
      await asShown(state, step);
      if (now[0]!.row.accountId !== now[1]!.row.accountId || now[0]!.row.amount !== now[1]!.row.amount) throw new Refused(CHANGED);
      return;
    }
    case "bankSync": return;
    // Its own writer compares the rows with what was planned right before it writes.
    case "loanRepayment": { const now = await state.entry(step.proposal.targetIds[0]); if (!now) throw new Refused(GONE); if (now.row.isParent !== (step.proposal.kind === "undo-split")) throw new Refused(CHANGED); const reason = await bench?.loanBlocked(step.debtId, { accountId: step.loanAccountId, revision: step.revision }); if (reason) throw new Refused(reason); return; }
    case "bench": if (!bench) throw new Refused("Bench's own data cannot be changed here."); if (!same(await bench.current(step), step.before)) throw new Refused(CHANGED); return;
  }
}

/** Whether the entries a merge was prepared with are still as they were shown. */
async function asShown(state: BudgetState, step: Step): Promise<void> {
  if (step.do !== "mergeEntries") return;
  for (const was of step.before) if (was) { const now = await state.entry(was.id); if (!now) throw new Refused(GONE); if (!same(rowStateOf(now.row), was)) throw new Refused(CHANGED); }
}

const dashboardsOf = (t: ActualBenchTransport) => { if (!t.dashboards) throw new Refused("This connection cannot change dashboards."); return t.dashboards; };
const withoutId = <T extends { id: string }>(value: T): Omit<T, "id"> => { const rest: Partial<T> = { ...value }; delete rest.id; return rest as Omit<T, "id">; };

async function create(t: ActualBenchTransport, step: Extract<Step, { do: "create" }>): Promise<string> {
  const v = step.values;
  switch (step.kind) {
    case "account": return (await t.createAccount(v as unknown as Omit<Account, "id">)).id;
    case "accountGroup": if (!t.createAccountGroup) throw new Refused("This server has no account groups."); return (await t.createAccountGroup({ name: String(v.name) })).id;
    case "payee": return (await t.createPayee({ name: String(v.name) })).id;
    case "category": return t.createCategory(v as unknown as Omit<Category, "id">);
    case "categoryGroup": return t.createCategoryGroup(v as unknown as Pick<CategoryGroup, "name" | "isIncome" | "hidden">);
    case "tag": return (await t.createTag(v as unknown as Pick<Tag, "name">)).id;
    case "rule": return (await t.createRule(v as unknown as RuleValues)).id;
    case "schedule": return (await t.createSchedule(v as unknown as ScheduleValues)).id;
    case "dashboard": {
      // One that is made again brings its cards.
      const { name, cards = [] } = v as unknown as Partial<Dashboard> & { name: string }, id = await dashboardsOf(t).createPage(name);
      try { for (const card of cards) await dashboardsOf(t).addCard({ ...withoutId(card), dashboardId: id }); } catch (error) {
        // A part of it would stand in the way of another try, because the name is taken then.
        await dashboardsOf(t).deletePage(id).catch(() => { throw new Error(`Only a part of the dashboard "${name}" could be made again. Delete it in Actual, then try again.`); });
        throw error;
      }
      return id;
    }
    case "dashboardCard": return dashboardsOf(t).addCard(v as unknown as Omit<DashboardCard, "id">);
  }
}

async function update(t: ActualBenchTransport, step: Extract<Step, { do: "update" }>): Promise<void> {
  const { id, after } = step;
  switch (step.kind) {
    case "account": return t.updateAccount(id, after as Partial<Account>);
    case "accountGroup": return t.updateAccountGroup!(id, { name: String(after.name) });
    case "payee": return t.updatePayee(id, after as Partial<Payee>);
    case "category": return t.updateCategory(id, after as Partial<Category>);
    case "categoryGroup": return t.updateCategoryGroup(id, after as Partial<CategoryGroup>);
    case "tag": return t.updateTag(id, after as Partial<Tag>);
    case "rule": return t.updateRule(id, after as Partial<RuleValues>);
    case "schedule": return t.updateSchedule(id, after as unknown as ScheduleValues);
    case "dashboard": return dashboardsOf(t).renamePage(id, String(after.name));
    case "dashboardCard": return dashboardsOf(t).updateCard(id, after as Partial<DashboardCard>);
  }
}

async function remove(t: ActualBenchTransport, { kind, id, moveTo }: Extract<Step, { do: "delete" }>): Promise<void> {
  switch (kind) {
    case "account": return t.deleteAccount(id);
    case "accountGroup": return t.deleteAccountGroup!(id);
    case "payee": return t.deletePayee(id);
    case "category": return t.deleteCategory(id, moveTo);
    case "categoryGroup": return t.deleteCategoryGroup(id, moveTo);
    case "tag": return t.deleteTag(id);
    case "rule": return t.deleteRule(id);
    case "schedule": return t.deleteSchedule(id);
    case "dashboard": return dashboardsOf(t).deletePage(id);
    case "dashboardCard": return dashboardsOf(t).removeCard(id);
  }
}

/** Writes one step. For something new it returns its id. */
async function write(t: ActualBenchTransport, state: BudgetState, step: Exclude<Step, BenchStep>, notes: string[], loanWriter: ApplyOptions["loanWriter"]): Promise<string | null> {
  switch (step.do) {
    case "budget": await t.setBudgetAmount(step.month, step.categoryId, step.after); return null;
    case "move": await t.transferBudget(step.month, { fromCategoryId: step.from, toCategoryId: step.to, amount: step.amount }); return null;
    case "carryover": for (const [month, on] of [[step.month, step.after] as const, ...step.later.after]) await t.setBudgetCarryover(month, step.categoryId, on); return null;
    case "hold":
      // Actual adds to what is held, so more is the difference and less starts again from nothing.
      if (step.after > step.before) await t.holdBudgetForNextMonth(step.month, step.after - step.before);
      else { await t.resetBudgetHold(step.month); if (step.after > 0) await t.holdBudgetForNextMonth(step.month, step.after); }
      return null;
    case "create": return create(t, step);
    case "update": await update(t, step); return null;
    case "delete": await remove(t, step); return null;
    case "merge": await t.mergePayees(step.into, step.ids); return null;
    case "close": if (step.moveTo) await t.closeAccount(step.id, { transferAccountId: step.moveTo, transferCategoryId: step.categoryId } satisfies AccountCloseTransfer); else await t.updateAccount(step.id, { closed: true }); return null;
    case "note":
      if (step.on === "account") await (step.after ? t.setAccountNote(step.id, step.after) : t.deleteAccountNote(step.id));
      else if (step.on === "category") await (step.after ? t.setCategoryNote(step.id, step.after) : t.deleteCategoryNote(step.id));
      else await (step.after ? t.setBudgetMonthNote(step.id, step.after) : t.deleteBudgetMonthNote(step.id));
      return null;
    case "addEntry": {
      const v = step.values;
      const { created } = await t.createTransactionsForSync([{
        accountId: step.accountId, date: v.date, amount: v.amount, payeeId: v.payeeId, payeeName: null, categoryId: v.categoryId, notes: v.notes, cleared: v.cleared, importedId: step.bank?.id ? bankMarker(step.bank.id) : `actual-bench:${generateId()}`, ...(step.bank?.text ? { importedPayee: step.bank.text } : {}),
        ...(step.split ? { subtransactions: step.split.map((s) => ({ ...s, payeeId: s.payeeId === undefined ? v.payeeId : s.payeeId, payeeName: null })) } : {}),
      }]);
      const made = created[0];
      if (!made?.transactionId) throw new Error("Actual did not confirm the new transaction. Look in the account before adding it again.");
      if (!step.split && made.applied && v.categoryId !== made.applied.categoryId) notes.push("A rule in Actual gave a new transaction another category than the one shown.");
      return made.transactionId;
    }
    case "editEntry": {
      const changed = step.after, full = { ...step.before, ...changed };
      // Actual writes a line of a split anew, and what is not sent with it is lost.
      const after: Partial<EntryValues> = (await state.entry(step.id))?.parent ? full : changed;
      await t.updateTransactionForSync({
        transactionId: step.id, accountId: step.accountId, date: full.date, amount: full.amount, returnApplied: false,
        ...(after.payeeId !== undefined ? { payeeId: after.payeeId } : {}), ...(after.categoryId !== undefined ? { categoryId: after.categoryId } : {}), ...(after.notes !== undefined ? { notes: after.notes } : {}), ...(after.cleared !== undefined ? { cleared: after.cleared } : {}),
      });
      return null;
    }
    case "deleteEntry": await t.deleteTransactionForSync({ transactionId: step.id }); return null;
    case "split": {
      if (!t.restructureTransactionAsSplit) throw new Refused("This connection cannot split a transaction.");
      await t.restructureTransactionAsSplit({ accountId: step.accountId, transactionId: step.id, expected: step.before, children: step.lines.map((l) => ({ ...l, payeeId: l.payeeId === undefined ? step.before.payeeId : l.payeeId })) });
      const cleared = step.lines.filter((l) => l.cleared);
      if (cleared.length) {
        // Actual makes the other sides anew, and not cleared.
        state.forget(step);
        // Every line finds its own first, so that two of one amount are not taken for each other.
        const free = [...((await state.entry(step.id))?.row.splitLines ?? [])], own = new Map<SplitLine, SyncSourceSplitLine>();
        for (const exact of [true, false]) for (const line of step.lines) {
          if (own.has(line)) continue;
          const at = free.findIndex((l) => l.amount === line.amount && (l.payeeId ?? null) === (line.payeeId === undefined ? step.before.payeeId : line.payeeId) && (!exact || ((l.notes || null) === (line.notes || null) && (l.categoryId ?? null) === line.categoryId)));
          if (at >= 0) own.set(line, free.splice(at, 1)[0]);
        }
        for (const line of cleared) {
          const made = own.get(line), side = made?.transferId ? await state.entry(made.transferId) : null;
          if (!side) { notes.push("The other side of a transfer in this split could not be marked as cleared again."); continue; }
          await t.updateTransactionForSync({ transactionId: side.row.id, accountId: side.row.accountId, date: side.row.date, amount: side.row.amount, returnApplied: false, cleared: true });
        }
      }
      return null;
    }
    case "unsplit": {
      if (!t.restoreSplit) throw new Refused("This connection cannot put a split together again.");
      const { differences, leftovers } = await t.restoreSplit({ ...step.before, restoreTo: step.restoreTo, counterpartAccountIds: step.counterparts ?? [] });
      if (differences.length || leftovers.length) throw new Error("The transaction is not split any more, but it is not quite as it was. Check it in Actual.");
      return null;
    }
    case "toTransfer": {
      if (!t.convertToTransfer) throw new Refused("This connection cannot turn a transaction into a transfer.");
      return (await t.convertToTransfer({ expected: step.before, transferPayeeId: step.payeeId, counterpartAccountId: step.to })).transferId;
    }
    case "fromTransfer": {
      if (!t.revertTransferConversion) throw new Refused("This connection cannot take a transfer apart.");
      const { differences, counterpartRemains } = await t.revertTransferConversion({ converted: step.before, counterpart: step.other, restoreTo: step.restoreTo });
      if (differences.length || counterpartRemains) throw new Error("It is not a transfer any more, but not quite as it was. Check both accounts in Actual.");
      return null;
    }
    case "mergeEntries": {
      if (!t.mergeTransactions) throw new Refused("This connection cannot merge transactions.");
      await t.mergeTransactions(step.ids); return null;
    }
    case "loanRepayment": {
      if (!loanWriter) throw new Refused(ONLY_A_PERSON);
      const { outcomes: [{ status, message }], clearingProblem } = await loanWriter({ connectionId: step.debtId, debtId: step.debtId, transport: t, liabilityAccountId: step.loanAccountId, transferPayeeByAccount: step.payees, offBudgetAccountIds: new Set(step.offBudget) }, [step.proposal]);
      if (status !== "applied") throw new Error(`${message ?? "It was not written."}${status === "uncertain" ? " Look at the loan's Repayments tab, which asks what became of it." : ""}`);
      if (clearingProblem) notes.push(clearingProblem);
      return null;
    }
    case "bankSync": {
      if (!t.runBankSync) throw new Refused("This connection cannot run a bank sync.");
      const outcome = await t.runBankSync(step.accountId ? { accountId: step.accountId } : undefined);
      const failed = outcome.results.filter((r) => r.status === "failed");
      if (outcome.status === "failed" || outcome.status === "unsupported" || failed.length) throw new Error(outcome.message ?? failed[0]?.message ?? "The bank sync did not work for every account.");
      notes.push(outcome.countsObserved ? `${outcome.results.reduce((n, r) => n + (r.observedNewTransactions ?? 0), 0)} new transactions were seen after the bank sync.` : "The bank sync was started. New transactions appear when Actual is done.");
      return null;
    }
  }
}

/** What Bench checks a loan or an asset against. */
async function directoryOf(state: BudgetState, budgetSyncId: string): Promise<Directory> {
  const accounts = ((await state.entities("account")) as Account[]).map(({ id, name, offBudget, closed, groupId }) => ({ id, name, offBudget, closed, groupId: groupId ?? null }));
  const groups = new Map((await state.entities("categoryGroup")).map((g) => [g.id, (g as CategoryGroup).name]));
  const categories = ((await state.entities("category")) as Category[]).map((c) => ({ id: c.id, name: c.name, groupName: groups.get(c.groupId) ?? "", isIncome: c.isIncome, hidden: c.hidden }));
  return { accounts, loans: { budgetSyncId, accounts: accounts.map(({ id, name, offBudget, closed }) => ({ id, name, offBudget, closed })), categories } };
}

/** What Actual or Bench changes in an entity without anybody editing it. */
const BY_ITSELF: ReadonlySet<string> = new Set(["id", "sortOrder", "nextDate", "completed", "ruleId", "rulesCount", "duplicateFlag"]);
/** Where a card stands: Actual moves the cards around it itself when one is dragged, which is no reason to keep it. */
const PLACED: ReadonlySet<string> = new Set(["x", "y", "width", "height"]);
/** What an entity may have or not: missing in a new one, and a change when it is there later. */
const MAY_HAVE: Partial<Record<Extract<Step, { do: "create" }>["kind"], string[]>> = { account: ["groupId"], payee: ["categoryId", "transferAccountId"], tag: ["color", "description"], schedule: ["name", "payeeId", "accountId", "amount", "date"] };
/** All of an entity that somebody can edit, with what it does not have as null. */
const editable = (kind: Extract<Step, { do: "create" }>["kind"], now: Values): Values => Object.fromEntries([...new Set([...Object.keys(now), ...(MAY_HAVE[kind] ?? [])])].filter((k) => !BY_ITSELF.has(k) && !(kind === "dashboardCard" && PLACED.has(k))).map((k) => [k, now[k] ?? null]));

/** The accounts on the other side of the lines that are transfers. */
export async function otherAccounts(state: BudgetState, lines: readonly { transferId: string | null; payeeId: string | null }[]): Promise<string[]> {
  const found = await Promise.all(lines.filter((l) => l.transferId && l.payeeId).map(async (l) => ((await state.entity("payee", l.payeeId!)) as Payee | null)?.transferAccountId));
  return [...new Set(found.filter((id) => typeof id === "string"))];
}

/** Whether a step's result is there, and how to take it back. `undo` null: it cannot be. */
async function landed(state: BudgetState, step: Exclude<Step, BenchStep>, id: string | null): Promise<{ ok: boolean; reason?: string; undo: Step | null }> {
  const yes = (ok: boolean, undo: Step | null, reason?: string) => ({ ok, undo, reason });
  switch (step.do) {
    case "budget": return yes((await state.cell(step.month, step.categoryId))?.budgeted === step.after, { ...step, before: step.after, after: step.before });
    case "move": {
      const now: [number, number] = [step.before[0] - step.amount, step.before[1] + step.amount];
      const from = await state.cell(step.month, step.from), to = await state.cell(step.month, step.to);
      return yes(from?.budgeted === now[0] && to?.budgeted === now[1], { ...step, from: step.to, to: step.from, before: [now[1], now[0]] });
    }
    case "carryover": {
      const on = !!(await state.cell(step.month, step.categoryId))?.carryover, turns = await state.turnsAfter(step.month, step.categoryId);
      return yes(on === step.after && same(turns, step.later.after), { ...step, before: on, after: step.before, later: { before: turns, after: step.later.before } });
    }
    case "hold": {
      const held = (await state.month(step.month)).forNextMonth;
      return yes(held === step.after, { ...step, before: held, after: step.before }, "Actual held less: a hold cannot be more than what is left to budget.");
    }
    case "create": {
      const now = await state.entity(step.kind, id!);
      // As Actual keeps it: what was changed in it afterwards is not deleted with it.
      return yes(!!now, now && { do: "delete", kind: step.kind, id: id!, before: editable(step.kind, now), ...(step.kind === "account" || step.kind === "category" || step.kind === "payee" ? { /* The starting balance is a transaction too. */ uses: step.values.initialBalance ? 1 : 0 } : {}) });
    }
    case "update": {
      // Actual may write a value in its own way, so what is there now is what an undo has to find.
      const now = await state.entity(step.kind, step.id), keys = Object.keys(step.after);
      return yes(!!now && (step.kind === "rule" || step.kind === "schedule" || holdsValues(now, step.after)), now && { ...step, before: Object.fromEntries(keys.map((k) => [k, now[k] ?? null])), after: Object.fromEntries(keys.map((k) => [k, step.before[k] ?? null])) });
    }
    case "delete": return yes(!(await state.entity(step.kind, step.id)), recreated(step));
    case "merge": { const left = await Promise.all(step.ids.map((p) => state.entity("payee", p))); return yes(left.every((p) => !p), null); }
    case "close": return yes((await state.entity("account", step.id))?.closed === true, step.moveTo ? null : { do: "update", kind: "account", id: step.id, before: { closed: true }, after: { closed: false } });
    case "note": return yes(same(await state.note(step.on, step.id), step.after), { ...step, before: step.after, after: step.before });
    case "addEntry": { const now = await state.entry(id!); return yes(!!now, now && { do: "deleteEntry", id: id!, accountId: step.accountId, before: entryOf(now), lines: linesToKeep(now.row), again: true }); }
    case "editEntry": {
      const now = await state.entry(step.id);
      return yes(!!now && holdsValues(entryOf(now) as unknown as Values, step.after as Values), now && { do: "editEntry", id: step.id, accountId: step.accountId, before: entryOf(now), after: pickFrom(step.before, Object.keys(step.after)) });
    }
    case "deleteEntry": return yes(!(await state.entry(step.id)), recreated(step));
    case "split": {
      const now = await state.entry(step.id), lines = now ? splitStateOf(now.row).children : [], counterparts = await otherAccounts(state, lines);
      return yes(lines.length === step.lines.length && step.lines.every((l) => lines.some((n) => n.amount === l.amount && same(n.categoryId, l.categoryId))), lines.length ? { do: "unsplit", id: step.id, accountId: step.accountId, before: splitStateOf(now!.row), restoreTo: step.before, ...(counterparts.length ? { counterparts } : {}) } : null);
    }
    case "unsplit": {
      const now = await state.entry(step.id), lines = step.before.children.map(({ id: line, amount, categoryId, notes, payeeId }) => ({ amount, categoryId, notes, payeeId, ...(step.cleared?.includes(line) ? { cleared: true as const } : {}) }));
      return yes(now?.row.isParent === false, step.again && now ? { do: "split", id: step.id, accountId: step.accountId, before: rowStateOf(now.row), lines } : null);
    }
    case "toTransfer": {
      const now = await state.entry(step.id), other = now?.row.transferId ? await state.entry(now.row.transferId) : null;
      return yes(!!other && other.row.accountId === step.to, other && { do: "fromTransfer", id: step.id, accountId: step.accountId, before: rowStateOf(now!.row), other: rowStateOf(other.row), restoreTo: step.before });
    }
    case "fromTransfer": { const now = await state.entry(step.id); return yes(!!now && !now.row.transferId && !(await state.entry(step.other.id)), null); }
    case "mergeEntries": { const left = await Promise.all(step.ids.map((e) => state.entry(e))); return yes(left.filter(Boolean).length === 1, null); }
    case "bankSync": return yes(true, null);
    case "loanRepayment": {
      const { proposal } = step, now = await state.entry(proposal.targetIds[0]);
      if (proposal.kind === "undo-split") return yes(now?.row.isParent === false, null);
      if (proposal.output.kind === "restructure" && now?.row.isParent) {
        const back = undoSplitProposal({ liabilityAccountId: step.loanAccountId } as ProposalContext, now.row, { dueDate: proposal.dueDate, original: { before: proposal.output.before, replacesCounterpart: proposal.output.replacesCounterpart ?? null } });
        return yes(true, "output" in back ? { ...step, revision: undefined, proposal: back } : null);
      }
      const other = proposal.output.kind === "convert" && now?.row.transferId ? await state.entry(now.row.transferId) : null;
      return yes(!!other, other && proposal.output.kind === "convert" ? { do: "fromTransfer", id: now!.row.id, accountId: now!.row.accountId, before: rowStateOf(now!.row), other: rowStateOf(other.row), restoreTo: toRowState(proposal.output.before), debtId: step.debtId } : null);
    }
  }
}
const pickFrom = (values: EntryValues, keys: string[]): Partial<EntryValues> => Object.fromEntries(Object.entries(values).filter(([k]) => keys.includes(k)));

/** What went wrong, for the person who asked. A server's own words can hold addresses, so they are cut to one short line. */
const reasonOf = (error: unknown): string => (error instanceof Error && error.message ? error.message.replace(/https?:\/\/\S+/g, "the server").replace(/\s+/g, " ").slice(0, 200) : "Actual refused it.");

/**
 * The way back from a step that did not work out, when it left something behind all the same: more than one thing is written for some,
 * and a write can arrive although its answer did not. `unchanged` only when the budget was read again and is as it was before the step.
 */
async function leftBehind(state: BudgetState, step: Exclude<Step, BenchStep>, id: string | null): Promise<{ undo: Step | null; unchanged?: true }> {
  // What becomes of a loan's write is kept by the loan itself, and settled on its page.
  if (step.do === "loanRepayment" || ((step.do === "create" || step.do === "addEntry") && !id)) return { undo: null };
  try { await patiently(() => check(state, null, step)); return { undo: null, unchanged: true }; } catch (error) { if (!(error instanceof Refused)) return { undo: unread(step, false) }; }
  return patiently(() => landed(state, step, id)).then((r) => ({ undo: r.undo }), () => ({ undo: unread(step, false) }));
}

/** Reads again after a moment when the budget cannot be read. A refusal is an answer. */
async function patiently<T>(read: () => Promise<T>): Promise<T> {
  for (let left = TRIES; ; left--) {
    try { return await read(); } catch (error) { if (left <= 1 || error instanceof Refused) throw error; await new Promise((resolve) => setTimeout(resolve, BETWEEN_TRIES_MS)); }
  }
}

/**
 * The way back when the budget could not be read after a write, taken from what was planned. It is compared with the budget before it is
 * used, like any other. What was deleted is only made again when it is `sure` that the delete went through.
 */
function unread(step: Step, sure: boolean): Step | null {
  switch (step.do) {
    case "budget": case "hold": case "note": return { ...step, before: step.after, after: step.before } as Step;
    case "move": return { ...step, from: step.to, to: step.from, before: [step.before[1] + step.amount, step.before[0] - step.amount] };
    case "update": return { ...step, before: step.after, after: Object.fromEntries(Object.keys(step.after).map((k) => [k, step.before[k] ?? null])) };
    case "editEntry": return { ...step, before: { ...step.before, ...step.after }, after: pickFrom(step.before, Object.keys(step.after)) };
    case "delete": case "deleteEntry": return sure ? recreated(step) : null;
    default: return null;
  }
}
/** Makes again what a step deletes; null for what cannot be. */
function recreated(step: Extract<Step, { do: "delete" | "deleteEntry" }>): Step | null {
  if (step.do === "deleteEntry") return step.again ? { do: "addEntry", ref: `new:${step.id}`, accountId: step.accountId, values: step.before, ...(step.lines ? { split: step.lines } : {}) } : null;
  const again = REMADE.has(step.kind) || step.kind === "accountGroup";
  return again && Object.keys(step.before).length ? { do: "create", kind: step.kind, ref: `new:${step.id}`, values: step.before } : null;
}

const TRIES = 3, BETWEEN_TRIES_MS = 2_000;
const UNSENT = "It was written in Bench's copy of the budget, but the Actual server did not confirm it, so it may not have arrived. Check it in Actual.";
/** Sends what was written to the server. In a tab the copy stays, and a later sync sends it. */
async function sent(transport: ActualBenchTransport, tries: number): Promise<boolean> {
  for (let left = tries; left > 0; left--) {
    try { await syncTransportAfterChanges(transport, true); return true; } catch { if (left > 1) await new Promise((resolve) => setTimeout(resolve, BETWEEN_TRIES_MS)); }
  }
  return false;
}

export type LoanWriter = (context: WriteContext, proposals: readonly Proposal[]) => Promise<{ outcomes: WriteOutcome[]; clearingProblem: string | null }>;
export type ApplyOptions = {
  /** For changes to what Bench itself keeps. */
  bench?: Bench | null;
  /** After every item, and once before the first; the next one waits for it. Kept somewhere, it is enough to take back what was done when nothing comes after it. */
  onProgress?: (progress: ChangeProgress) => void | Promise<void>;
  /** Asked right before a line is written. Throws when it must not be: the app was disconnected, or somebody gave up on this run. True when it took a while to find out. */
  mayWrite?: () => boolean | void | Promise<boolean | void>;
  /** The Loans page's own writer. Only handed over where a person pressed Apply, so nothing on the server can write a loan's payments. */
  loanWriter?: LoanWriter;
  /** The copy of the budget is thrown away afterwards, so nothing counts as done until the server has it. */
  mustArrive?: boolean;
};

/** Nothing was begun, so the same can be tried again. */
export class NotBegun extends Error {}
/** What was changed on another device meanwhile has to be here before anything is compared. */
async function latest(transport: ActualBenchTransport): Promise<void> {
  for (let left = TRIES; left > 0; left--) {
    try { await transport.sync(); return; } catch { if (left > 1) await new Promise((resolve) => setTimeout(resolve, BETWEEN_TRIES_MS)); }
  }
  throw new NotBegun("The latest state of the budget could not be fetched from the Actual server, so nothing was written. Try again when it can be reached.");
}

/** Applies a change, or undoes one: the way back is a change like any other. */
export async function applyItems(transport: ActualBenchTransport, items: readonly ChangeItem[], { bench = null, onProgress, mayWrite, mustArrive = false, loanWriter }: ApplyOptions = {}): Promise<ChangeOutcome> {
  let state = createState(transport);
  const ids: Ids = new Map(), fromStatement = new Set<string>(), notes: string[] = [], undo: ChangeItem[] = [];
  let outcomes: ItemOutcome[] = [], wrote = false, wroteActual = false, unkept = false, stopped: string | null = null;
  if (items.some((i) => i.steps.some((s) => s.do !== "bench"))) await latest(transport);
  // What cannot be kept is not gone on with: the lines so far still reach the caller with their way back.
  const progress = async () => { try { await onProgress?.({ items: [...outcomes], undo: [...undo], ...(mustArrive && wroteActual ? { unsent: true } : {}) }); } catch { unkept = true; } };
  await progress();
  /** Loans with a write that did not work out: nothing more is written to them, as on the Loans page. */
  const halted = new Set<string>();
  const entries = items.flatMap((i) => i.steps.flatMap((s) => entryIds(s)));
  if (entries.length > 1) await state.preload(entries);
  for (const item of items) {
    if (unkept || stopped) { outcomes.push({ ok: false, reason: stopped ?? "Not begun: Bench could not keep a record of the lines before it." }); continue; }
    const keep = (step: Step | null) => { if (step) undo.unshift({ what: item.what, now: item.next, next: item.now, steps: [step] }); };
    let outcome: ItemOutcome = { ok: true };
    const undoBefore = undo.length;
    // Entries changed earlier are on the payee that stays by now, and their way back has to find them there.
    const follow = ({ ids: gone, into }: Extract<Step, { do: "merge" }>) => undo.forEach((u, i) => { undo[i] = { ...u, steps: u.steps.map((s) => ("kind" in s && s.kind === "payee" ? s : (JSON.parse(gone.reduce((text, p) => text.replaceAll(JSON.stringify(p), JSON.stringify(into)), JSON.stringify(s))) as Step))) }; });
    for (const step of item.steps) {
      let started: Exclude<Step, BenchStep> | null = null, id: string | null = null;
      try {
        // Before its payee is made, so that a line that is refused leaves nothing behind.
        if (step === item.steps[0]) for (const later of item.steps.slice(1)) { await notArrived(state, later, fromStatement); await asShown(state, later); await postable(state, bench, later); }
        const ready = readied(ids, step);
        if (ready.do === "loanRepayment" && halted.has(ready.debtId)) throw new Refused("Not begun: a repayment of this loan before it did not work out.");
        // Two lines that were left out can cancel each other out, so the right balance alone does not say that all of them were done.
        if (ready.do === "addEntry" && ready.cleared && outcomes.some((o, i) => !o.ok && items[i].steps.some((s) => "accountId" in s && s.accountId === ready.accountId))) throw new Refused("A line of the statement before this one was not done, so the rest is not known.");
        await check(state, bench, ready, fromStatement);
        // A line that was begun is finished.
        if (step === item.steps[0]) try {
          // The budget may have changed while it waited for the answer, so it is fetched and compared again. That takes a while too, and
          // somebody can have given up on this run meanwhile, so it is asked again until the answer comes at once.
          for (let left = TRIES; await mayWrite?.(); left--) { if (!left) throw new Error("Bench took too long to answer. Try again."); if (ready.do !== "bench") await latest(transport); state = createState(transport); await check(state, bench, ready, fromStatement); for (const later of item.steps.slice(1)) { await asShown(state, later); await postable(state, bench, later); } }
        } catch (error) { if (error instanceof Refused) throw error; stopped = `Not begun: ${reasonOf(error)}`; throw new Error(stopped); }
        wrote = true;
        // Its route answers with what it saved, so the way back is known already.
        if (ready.do === "bench") {
          const back = await bench!.write(ready, () => directoryOf(state, bench!.budgetSyncId));
          // What Bench keeps about an entry goes only after the entry itself: one that cannot be deleted keeps its place.
          if (back?.do === "bench" && back.kind === "assetEntry" && undo.length > undoBefore && undo[0].steps[0].do === "deleteEntry") undo[0] = { ...undo[0], steps: [...undo[0].steps, back] }; else keep(back);
          continue;
        }
        started = ready; wroteActual = true;
        try { id = await write(transport, state, ready, notes, loanWriter); } finally { state.forget(ready); }
        if (id && "ref" in step) ids.set(step.ref, id);
        // Only these are known to be other rows of the file: one added by hand in the same change may be the same payment.
        if (id && step.do === "addEntry" && step.bank) fromStatement.add(id);
        // Read back from Actual, not from what was sent, and before a later step goes on from it.
        const result = await patiently(() => landed(state, ready, id)).catch(() => null);
        if (!result) { started = null; if (step.do === "mergeEntries") undo.splice(0, undo.length - undoBefore); keep(unread(ready, true)); throw new Error("It was written, but could not be read back. Check it in Actual."); }
        if (!result.ok) throw new Error(result.reason ?? "It was sent, but the budget does not show it. Check it in Actual.");
        // What was put together cannot be taken apart, so what led to it is not undone either.
        if (step.do === "mergeEntries") undo.splice(0, undo.length - undoBefore);
        if (ready.do === "merge") follow(ready);
        keep(result.undo);
      } catch (error) {
        let unchanged = false;
        if (started?.do === "loanRepayment" && !(error instanceof Refused)) halted.add(started.debtId);
        // A merge can have gone through although its answer did not arrive.
        if (started?.do === "mergeEntries") { state.forget(started); if (await patiently(() => landed(state, started!, id)).then((r) => r.ok, () => false)) undo.splice(0, undo.length - undoBefore); }
        else if (started?.do === "merge") { state.forget(started); if (await patiently(() => landed(state, started!, id)).then((r) => r.ok, () => false)) follow(started); }
        else if (started) { const left = await leftBehind(state, started, id); keep(left.undo); unchanged = !!left.unchanged && step === item.steps[0]; }
        outcome = { ok: false, reason: reasonOf(error), ...(unchanged ? { unchanged } : {}) };
        break;
      }
    }
    outcomes.push(outcome);
    await progress();
  }
  const unsent = wroteActual && !(await sent(transport, mustArrive ? TRIES : 1));
  if (unsent) {
    if (mustArrive) outcomes = outcomes.map((o, i) => (o.ok && items[i].steps.some((s) => s.do !== "bench") ? { ok: false, reason: items[i].steps.some((s) => s.do === "bench") ? `${UNSENT} What Bench itself keeps about it is saved, and Undo covers both.` : UNSENT } : o));
    else notes.push("The change is in this copy of the budget, but could not be sent to the server yet. It goes with the next sync.");
  }
  return { ...(unsent ? { unsent } : {}), items: outcomes, undo, wrote, notes: [...new Set(notes)].slice(0, 20).map((n) => n.slice(0, 1000)) };
}

const entryIds = (step: Step): string[] => (step.do === "loanRepayment" ? step.proposal.targetIds : step.do === "editEntry" || step.do === "deleteEntry" || step.do === "split" || step.do === "unsplit" || step.do === "toTransfer" ? [step.id] : step.do === "fromTransfer" ? [step.id, step.other.id] : step.do === "mergeEntries" ? step.before.flatMap((was) => (was ? [was.id] : [])) : []);
