import { apiRequest } from "@/lib/api/client";
import type { DebtLedgerEntry, LedgerChange } from "@/lib/app-db/debtTrackingRepository";
import { interestProposal, priorEntryOf, undoInterestProposal, type Proposal } from "@/lib/assets-debt/tracking/proposals";
import type { LoanModelSnapshot } from "@/lib/financial-models/loan/model";
import { planTracking, proposalContext, type TrackingInput } from "@/lib/assets-debt/tracking/plan";
import { createFakeActual } from "@/lib/assets-debt/testing/fakeActual";
import { HARNESS_MODES, transportFor, type HarnessMode } from "@/lib/assets-debt/testing/transportHarness";
import { SIMULATOR_DEFAULT_PROFILE } from "./simulatorModel";
import { applyItems } from "@/lib/ai/changes/apply";
import type { Bench } from "@/lib/ai/changes/bench";
import type { ChangeReader } from "@/lib/ai/changes/directory";
import { planChange } from "@/lib/ai/changes/plan";
import { createState } from "@/lib/ai/changes/state";
import { waitsForPerson } from "@/lib/ai/changes/types";
import { readTracking } from "./trackingReads";
import { applyProposals } from "./trackingWrites";
import { finishWrite, getTrackingBundle, saveLedgerChanges, startWrite } from "./trackingApi";

jest.mock("@/lib/api/client", () => ({ apiRequest: jest.fn() }));
jest.mock("./trackingApi", () => ({ startWrite: jest.fn(), finishWrite: jest.fn(), saveLedgerChanges: jest.fn(), getTrackingBundle: jest.fn() }));
jest.mock("./debugTiming", () => ({ startTiming: () => ({ step: () => undefined, end: () => undefined }) }));
const mockApiRequest = apiRequest as unknown as jest.Mock;
const mockStart = startWrite as jest.Mock;
const mockFinish = finishWrite as jest.Mock;
const mockSave = saveLedgerChanges as jest.Mock;

/** 500,000 at 5.4% over 20 years from 15 Jan 2024, repaid on the 15th. */
const model = {
  debtId: "d1", revision: 1, currency: { code: "USD", minorDigits: 2 }, behaviorClass: "term-loan", lenderPattern: "embedded-interest",
  terms: { openingDate: "2024-01-15", openingPrincipalMinor: 500_000_00, maturityDate: "2044-01-15", contractualTermMonths: 240, amortizationTermMonths: 240, contractualPaymentMinor: null, creditLimitMinor: null, firstPaymentDate: "2024-02-15", firstInterestChargeDate: "2024-02-15" },
  profile: SIMULATOR_DEFAULT_PROFILE, rates: [{ accrualEffectiveFrom: "2024-01-15", annualRateDecimal: "0.054" }],
  phases: [], offsets: [], components: [], paymentRecasts: [], assumptions: [], revolving: null,
} as unknown as LoanModelSnapshot;

const TODAY = "2024-03-20";

function setup(mode: HarnessMode) {
  const fake = createFakeActual({
    accounts: [{ id: "checking", name: "Checking" }, { id: "loan", name: "Mortgage", offbudget: true }],
    categories: [{ id: "cat-loan", name: "Loan payments" }, { id: "cat-interest", name: "Interest" }],
  });
  // The loan received, then two monthly payments made as whole transfers from checking.
  const transfer = (date: string, amount: number) => {
    const bank = fake.seed({ account: "checking", date, amount: -amount, payee: fake.transferPayeeId("loan"), cleared: true });
    const loan = fake.seed({ account: "loan", date, amount, payee: fake.transferPayeeId("checking"), transfer_id: bank, cleared: true });
    fake.row(bank)!.transfer_id = loan;
  };
  transfer("2024-01-15", -500_000_00);
  transfer("2024-02-15", 3_411_26);
  transfer("2024-03-15", 3_411_26);
  const transport = transportFor(mode, fake, mockApiRequest);
  const accounts = [{ id: "checking", name: "Checking", offBudget: false, closed: false }, { id: "loan", name: "Mortgage", offBudget: true, closed: false }];
  const debt: TrackingInput["debt"] = {
    id: "d1", budgetSyncId: "budget-1", liabilityAccountId: "loan", trackingStartDueDate: "2024-02-15", representation: "split",
    loanPaymentCategoryId: "cat-loan", interestCategoryId: "cat-interest", feeCategoryId: null, principalNoteSuffix: "", interestNoteSuffix: "#interest", toleranceMinor: 100, missingGraceDays: 5,
  };
  async function plan(entries: DebtLedgerEntry[] = []) {
    const reads = await readTracking(transport, { loanAccountId: "loan", from: "2024-01-15", today: TODAY, ruleAccountIds: [...new Set(entries.map((e) => e.actualAccountId))] });
    const result = planTracking({ debt, model, today: TODAY, accounts, transferPayeeByAccount: reads.transferPayeeByAccount, loanRows: reads.loanRows, bankRows: reads.bankRows, entries, rules: [] });
    if (!result.ok) throw new Error(result.message);
    return { result, reads };
  }
  const ctx = (transferPayeeByAccount: Record<string, string>) => ({
    connectionId: `conn-${mode}`, debtId: "d1", transport, liabilityAccountId: "loan", transferPayeeByAccount, offBudgetAccountIds: new Set(["loan"]),
  });
  /** The loan's saved decisions, as the ledger route keeps them. */
  const entries: DebtLedgerEntry[] = [];
  mockSave.mockReset().mockImplementation(async (_debt: string, changes: LedgerChange[]) => {
    for (const c of changes) {
      const at = entries.findIndex((e) => e.actualTransactionId === c.actualTransactionId);
      if ((entries[at]?.revision ?? 0) !== c.revision) throw new Error("The entry changed since it was read.");
      if (at >= 0) entries.splice(at, 1);
      if (c.entryType) entries.push({ actualTransactionId: c.actualTransactionId, actualAccountId: c.actualAccountId, entryType: c.entryType, installmentDueDate: c.installmentDueDate ?? null, revision: c.revision + 1, updatedAt: "t" });
    }
    return [...entries];
  });
  (getTrackingBundle as jest.Mock).mockReset().mockImplementation(async () => ({ entries: [...entries] }));
  return { fake, plan, ctx, entries, transport, debt, accounts, proposalContext: () => proposalContext(debt, accounts, {}) };
}

beforeEach(() => {
  let n = 0;
  mockStart.mockReset().mockImplementation(async () => ({ id: `w${++n}` }));
  mockFinish.mockReset().mockResolvedValue(undefined);
});

describe.each(HARNESS_MODES)("applying loan tracking writes (%s)", (mode) => {
  it("splits each Unrecorded payment into principal and interest; the next read shows them Recorded and proposes nothing", async () => {
    const s = setup(mode);
    const before = await s.plan();
    const unrecorded = before.result.installments.filter((i) => i.status === "unrecorded");
    expect(unrecorded.map((i) => i.dueDate)).toEqual(["2024-02-15", "2024-03-15"]);

    const { outcomes, clearingProblem } = await applyProposals(s.ctx(before.reads.transferPayeeByAccount), unrecorded.map((i) => i.proposal!));
    expect(outcomes.map((o) => [o.status, o.message])).toEqual([["applied", null], ["applied", null]]);
    expect(clearingProblem).toBeNull();

    // Each write is journaled before it runs and closed with its outcome.
    expect(mockStart).toHaveBeenCalledTimes(2);
    expect(mockFinish.mock.calls.map((c) => c[2].status)).toEqual(["applied", "applied"]);

    // The paying side is a split: interest to its category, principal still a transfer into the loan.
    const parents = s.fake.rows().filter((r) => r.account === "checking" && r.is_parent);
    expect(parents).toHaveLength(2);
    for (const parent of parents) {
      const lines = s.fake.rows().filter((r) => r.parent_id === parent.id);
      expect(lines.reduce((sum, l) => sum + l.amount, 0)).toBe(parent.amount);
      expect(lines.find((l) => l.category === "cat-interest")).toMatchObject({ notes: "#interest" });
      expect(lines.filter((l) => l.payee === s.fake.transferPayeeId("loan"))).toHaveLength(1);
    }

    const after = await s.plan();
    const installments = after.result.installments.filter((i) => i.dueDate <= TODAY);
    expect(installments.map((i) => i.status)).toEqual(["recorded", "recorded"]);
    expect(installments.map((i) => i.principalMinor)).toEqual(unrecorded.map((i) => i.principalMinor));
    // The loan account holds only the principal: the opening debt less what was repaid.
    const owed = -s.fake.accountRows("loan").reduce((sum, r) => sum + r.amount, 0);
    expect(owed).toBe(500_000_00 - unrecorded[0].principalMinor - unrecorded[1].principalMinor);
  });

  it("stops at the first write that does not apply and leaves the rest unstarted", async () => {
    const s = setup(mode);
    const { result, reads } = await s.plan();
    const proposals = result.installments.filter((i) => i.status === "unrecorded").map((i) => i.proposal!);
    // The first payment changed in Actual after the plan was made: its write is refused before any change.
    const changed = proposals[0].targetIds[0];
    s.fake.editInActual(changed, { amount: -3_500_00 });
    const { outcomes } = await applyProposals(s.ctx(reads.transferPayeeByAccount), proposals);
    expect(outcomes.map((o) => o.status)).toEqual(["failed", "not-started"]);
    expect(outcomes[0].message).toBeTruthy();
    expect(s.fake.rows().filter((r) => r.is_parent)).toHaveLength(0);
    expect(mockStart).toHaveBeenCalledTimes(1);
  });
});

describe.each(HARNESS_MODES)("a payment recorded as interest only (%s)", (mode) => {
  const ready = (p: ReturnType<typeof interestProposal>): Proposal => { if ("ok" in p) throw new Error(p.reason); return p; };
  async function record() {
    const s = setup(mode), { result, reads } = await s.plan(), inst = result.installments[0], ctx = proposalContext(s.debt, s.accounts, reads.transferPayeeByAccount);
    const proposal = ready(interestProposal(ctx, inst.payment!.row, { feesMinor: 0 }, { dueDate: inst.dueDate, loanSide: inst.payment!.loanRows[0] }));
    return { s, inst, ctx, proposal, reads, before: { ...s.fake.row(inst.payment!.id)! } };
  }

  it("becomes an expense that still pays its installment, and Undo makes it the same transfer again", async () => {
    const { s, inst, ctx, proposal, reads, before } = await record();
    const { outcomes } = await applyProposals({ ...s.ctx(reads.transferPayeeByAccount), entries: s.entries }, [proposal]);
    expect(outcomes).toMatchObject([{ status: "applied", message: null }]);
    expect(mockStart.mock.calls[0][1]).toMatchObject({ kind: "interest", installmentDueDate: inst.dueDate });
    expect(s.fake.row(before.id)).toMatchObject({ category: "cat-interest", amount: before.amount });
    expect(s.fake.accountRows("loan").filter((r) => r.date === before.date)).toEqual([]);
    const recorded = (await s.plan(s.entries)).result.installments[0];
    expect(recorded).toMatchObject({ dueDate: inst.dueDate, status: "recorded", principalMinor: 0, payment: { kind: "interest" } });

    const undo = ready(undoInterestProposal(ctx, recorded.payment!.row, { dueDate: inst.dueDate, original: proposal.output }));
    expect((await applyProposals({ ...s.ctx(reads.transferPayeeByAccount), entries: [...s.entries] }, [undo])).outcomes).toMatchObject([{ status: "applied", message: null }]);
    expect(s.entries).toEqual([]);
    const now = s.fake.row(before.id)!;
    expect({ ...now, transfer_id: null }).toEqual({ ...before, transfer_id: null });
    expect(s.fake.row(now.transfer_id as string)).toMatchObject({ account: "loan", amount: -before.amount, cleared: true });
    expect((await s.plan()).result.installments[0]).toMatchObject({ status: inst.status, principalMinor: inst.principalMinor });
  });

  it("takes its own record back when Actual refuses the write, and writes nothing when the record cannot be saved", async () => {
    const { s, proposal, reads, before } = await record();
    s.fake.editInActual(before.id, { amount: -3_500_00 });
    expect((await applyProposals({ ...s.ctx(reads.transferPayeeByAccount), entries: [] }, [proposal])).outcomes).toMatchObject([{ status: "failed" }]);
    expect(s.entries).toEqual([]);
    mockSave.mockRejectedValue(new Error("Bench is not reachable"));
    const rows = JSON.stringify(s.fake.rows());
    expect((await applyProposals({ ...s.ctx(reads.transferPayeeByAccount), entries: [] }, [proposal])).outcomes).toMatchObject([{ status: "failed", message: "Bench is not reachable" }]);
    expect(JSON.stringify(s.fake.rows())).toBe(rows);
    expect(mockFinish.mock.calls.at(-1)![2]).toMatchObject({ status: "failed" });
  });

  it("a save whose answer was lost is taken back, or left for the user to settle when Bench cannot tell", async () => {
    const { s, proposal, reads } = await record(), save = mockSave.getMockImplementation()!;
    mockSave.mockImplementationOnce(async (...args) => { await save(...args); throw new Error("The connection was lost"); });
    expect((await applyProposals({ ...s.ctx(reads.transferPayeeByAccount), entries: [] }, [proposal])).outcomes).toMatchObject([{ status: "failed" }]);
    expect(s.entries).toEqual([]);
    mockSave.mockImplementationOnce(async (...args) => { await save(...args); throw new Error("The connection was lost"); });
    (getTrackingBundle as jest.Mock).mockRejectedValueOnce(new Error("offline"));
    expect((await applyProposals({ ...s.ctx(reads.transferPayeeByAccount), entries: [] }, [proposal])).outcomes).toMatchObject([{ status: "uncertain" }]);
    expect(mockFinish.mock.calls.at(-1)![2]).toMatchObject({ status: "uncertain" });
    expect(mockStart.mock.calls.at(-1)![1].after).toEqual({ kind: "revert-convert", priorEntry: null });
  });

  it("a save refused because another tab decided first leaves that decision in place", async () => {
    const { s, proposal, reads, before } = await record();
    const newer: DebtLedgerEntry = { actualTransactionId: before.id, actualAccountId: "checking", entryType: "not-repayment", installmentDueDate: null, revision: 1, updatedAt: "t" };
    s.entries.push(newer);
    expect((await applyProposals({ ...s.ctx(reads.transferPayeeByAccount), entries: [] }, [proposal])).outcomes).toMatchObject([{ status: "failed", message: expect.stringContaining("changed since") }]);
    expect(s.entries).toEqual([newer]);
    expect(s.fake.row(before.id)).toEqual(before);
  });

  it("Undo brings back the installment that was chosen by hand before", async () => {
    const { s, inst, ctx, proposal, reads, before } = await record(), chosen = { entryType: "principal-repayment" as const, installmentDueDate: inst.dueDate };
    s.entries.push({ actualTransactionId: before.id, actualAccountId: "checking", ...chosen, revision: 1, updatedAt: "t" });
    const write = () => ({ ...s.ctx(reads.transferPayeeByAccount), entries: [...s.entries] });
    expect((await applyProposals(write(), [proposal])).outcomes).toMatchObject([{ status: "applied" }]);
    expect(s.entries).toMatchObject([{ entryType: "interest-payment" }]);
    const prior = priorEntryOf(mockStart.mock.calls[0][1] as Parameters<typeof priorEntryOf>[0]);
    const undo = ready(undoInterestProposal(ctx, (await s.plan(s.entries)).result.installments[0].payment!.row, { dueDate: inst.dueDate, original: proposal.output, prior }));
    expect((await applyProposals(write(), [undo])).outcomes).toMatchObject([{ status: "applied" }]);
    expect(s.entries).toMatchObject([{ actualTransactionId: before.id, ...chosen }]);
    // Kept with the undo too, for when the user has to say whether it reached Actual.
    expect(priorEntryOf(mockStart.mock.calls[1][1] as Parameters<typeof priorEntryOf>[0])).toEqual(chosen);
  });

  it("an undo whose record cannot be removed stays open and says so", async () => {
    const { s, inst, ctx, proposal, reads } = await record();
    await applyProposals({ ...s.ctx(reads.transferPayeeByAccount), entries: [] }, [proposal]);
    const recorded = (await s.plan(s.entries)).result.installments[0], undo = ready(undoInterestProposal(ctx, recorded.payment!.row, { dueDate: inst.dueDate, original: proposal.output }));
    mockFinish.mockClear(); mockSave.mockRejectedValueOnce(new Error("offline"));
    expect((await applyProposals({ ...s.ctx(reads.transferPayeeByAccount), entries: [...s.entries] }, [undo])).outcomes).toMatchObject([{ status: "uncertain", message: expect.stringContaining("own record") }]);
    expect(mockFinish).not.toHaveBeenCalled();
  });
});

describe.each(HARNESS_MODES)("repayments recorded by a change the assistant prepared (%s)", (mode) => {
  const prepare = async () => {
    const s = setup(mode), blocked = jest.fn().mockResolvedValue(null);
    const bench = { loanBlocked: blocked, debts: async () => [{ id: "d1", name: "Mortgage", currentRevision: 3 }], loan: async () => ({ simulation: {}, tracking: {}, value: {} }) } as unknown as Bench;
    const source = { trackedLoan: async () => { const { result, reads } = await s.plan(); return { state: "ready", loan: { debt: s.debt, plan: result, forWrites: { context: proposalContext(s.debt, s.accounts, reads.transferPayeeByAccount), unresolved: false } } }; } };
    const before = await s.plan(), ask = () => planChange({ today: TODAY, source, state: createState(s.transport), bench } as unknown as ChangeReader, "loans", { items: [{ do: "record", loan: "Mortgage" }] });
    const prepared = await ask();
    if (!prepared.ok) throw new Error(prepared.error);
    return { s, bench, blocked, before, ask, items: prepared.plan.items, prepared };
  };

  it("splits what is unrecorded through the same journal, and takes it back", async () => {
    const { s, bench, blocked, before, ask, prepared } = await prepare();
    expect(prepared.plan.items.map((i) => [i.now, i.next])).toEqual(before.result.installments.filter((i) => i.status === "unrecorded").map(() => ["-3,411.26 as one transaction", expect.stringMatching(/^principal 1,\d{3}\.\d\d, interest 2,\d{3}\.\d\d$/)]));
    // Nothing but a person's own Apply may write it: an app has to wait, and without the page's writer nothing happens.
    expect(waitsForPerson(prepared.plan)).toBe(true);
    expect((await applyItems(s.transport, prepared.plan.items, { bench })).items).toEqual([1, 2].map(() => ({ ok: false, reason: "Payments of a loan are only recorded by the user, in Bench." }))); expect(mockStart).not.toHaveBeenCalled();
    const done = await applyItems(s.transport, prepared.plan.items, { bench, loanWriter: applyProposals });
    expect(done.items).toEqual([{ ok: true }, { ok: true }]); expect(mockStart).toHaveBeenCalledTimes(2);
    expect((await s.plan()).result.installments.filter((i) => i.status === "recorded")).toHaveLength(2);
    expect(await ask()).toMatchObject({ ok: false, error: expect.stringContaining("Every repayment of Mortgage so far is recorded") });
    const back = await applyItems(s.transport, done.undo, { bench, loanWriter: applyProposals });
    expect(back.items).toEqual([{ ok: true }, { ok: true }]);
    const after = await s.plan(); expect(after.result.installments.map((i) => [i.dueDate, i.status])).toEqual(before.result.installments.map((i) => [i.dueDate, i.status]));
    // Taking it back is not tied to the terms the split was worked out from, only to the loan's account.
    expect(blocked.mock.calls.slice(-4).map(([, planned]) => planned)).toEqual([3, 3, undefined, undefined].map((revision) => ({ accountId: "loan", revision })));
  });

  it("leaves interest-only repayments to the page, without losing what another loan has to record", async () => {
    const s = setup(mode), { result, reads } = await s.plan(), first = result.installments.find((i) => i.status === "unrecorded")!;
    const only = { ...result, installments: [{ ...first, proposal: { ...first.proposal!, kind: "interest" as const } }] };
    const debts = [{ id: "d1", name: "Mortgage", currentRevision: 3 }, { id: "d2", name: "Bridge", currentRevision: 1 }];
    const bench = { debts: async () => debts, loan: async () => ({ simulation: {}, tracking: {}, value: {} }) } as unknown as Bench;
    const source = { trackedLoan: async (id: string) => ({ state: "ready", loan: { debt: s.debt, plan: id === "d2" ? only : result, forWrites: { context: proposalContext(s.debt, s.accounts, reads.transferPayeeByAccount), unresolved: false } } }) };
    const ask = (...loans: string[]) => planChange({ today: TODAY, source, state: createState(s.transport), bench } as unknown as ChangeReader, "loans", { items: loans.map((loan) => ({ do: "record", loan })) });
    const both = await ask("Mortgage", "Bridge");
    if (!both.ok) throw new Error(both.error);
    expect(both.plan.items).toHaveLength(2); expect(both.plan.warnings.join(" ")).toContain("Bridge is interest only");
    const alone = await ask("Bridge");
    expect(alone).toMatchObject({ ok: false, error: expect.stringContaining("Record it on its Repayments tab") }); expect(JSON.stringify(alone)).not.toContain("like this already");
  });

  it("writes nothing more to a loan after a write that did not work out, or while one is not settled", async () => {
    const { s, bench, blocked, items } = await prepare();
    const writer = jest.fn(async (_: unknown, [proposal]: readonly { kind: string }[]) => ({ outcomes: [{ proposal, status: "uncertain" as const, message: "The read failed." }], clearingProblem: null }));
    const done = await applyItems(s.transport, items, { bench, loanWriter: writer as unknown as typeof applyProposals });
    expect(done.items).toEqual([{ ok: false, reason: expect.stringContaining("asks what became of it") }, { ok: false, reason: expect.stringContaining("Not begun") }]); expect(writer).toHaveBeenCalledTimes(1);
    blocked.mockResolvedValue("An earlier write to this loan is not settled.");
    expect((await applyItems(s.transport, items, { bench, loanWriter: applyProposals })).items).toEqual([1, 2].map(() => ({ ok: false, reason: "An earlier write to this loan is not settled." }))); expect(mockStart).not.toHaveBeenCalled();
  });
});
