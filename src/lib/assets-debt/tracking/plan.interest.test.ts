import type { SyncSourceTransaction } from "@/lib/actual/transport";
import type { LoanModelSnapshot } from "@/lib/financial-models/loan/model";
import { SIMULATOR_DEFAULT_PROFILE } from "@/features/assets-debt/lib/simulatorModel";
import { planTracking, proposalContext, type TrackingInput } from "./plan";
import { interestProposal, splitProposal, undoInterestProposal, undoSplitProposal } from "./proposals";

/** Payments with no principal, and one bank payment split over several loans. 500,000 at 5.4%: one month is 2,250.00. */
const model = (phase = true): LoanModelSnapshot => ({
  debtId: "d1", revision: 1, currency: { code: "USD", minorDigits: 2 }, behaviorClass: "term-loan", lenderPattern: "embedded-interest",
  terms: { openingDate: "2024-01-15", openingPrincipalMinor: 500_000_00, maturityDate: "2044-01-15", contractualTermMonths: 240, amortizationTermMonths: 240, contractualPaymentMinor: null, creditLimitMinor: null, firstPaymentDate: "2024-02-15", firstInterestChargeDate: "2024-02-15" },
  profile: { ...SIMULATOR_DEFAULT_PROFILE, accrual: "per-period", recast: "never" }, rates: [{ accrualEffectiveFrom: "2024-01-15", annualRateDecimal: "0.054" }],
  phases: phase ? [{ kind: "interest-only", from: "2024-01-15", to: "2024-12-15", recastAtEnd: "never" }] : [], offsets: [], components: [], paymentRecasts: [], assumptions: [], revolving: null,
}) as unknown as LoanModelSnapshot;

let seq = 0;
const tx = (t: Partial<SyncSourceTransaction> & Pick<SyncSourceTransaction, "accountId" | "date" | "amount">): SyncSourceTransaction => ({
  id: `t${++seq}`, payeeId: null, payeeName: null, categoryId: null, categoryName: null, notes: null, cleared: true, reconciled: false, importedId: null, importedPayee: null, transferId: null, isParent: false, isChild: false, parentId: null, splitLines: [], ...t,
});
function transfer(date: string, amount: number) {
  const bank = tx({ accountId: "checking", date, amount: -amount, payeeId: "p-loan", notes: "DD 123" });
  const loan = tx({ accountId: "loan", date, amount, payeeId: "p-checking", transferId: bank.id, notes: "DD 123" });
  bank.transferId = loan.id;
  return { bank, loan };
}
/** One payment split into transfers to the given accounts (and expense lines for null). Only `loan`'s own rows are read. */
function shared(date: string, legs: [account: string | null, amount: number][]) {
  const id = `s${++seq}`, loan: SyncSourceTransaction[] = [];
  const splitLines = legs.map(([account, amount], i) => {
    const side = account ? `${id}-side${i}` : null;
    if (account === "loan") loan.push(tx({ id: side!, accountId: "loan", date, amount, payeeId: "p-checking", transferId: `${id}-${i}` }));
    return { id: `${id}-${i}`, amount: -amount, transferId: side, payeeId: account ? `p-${account}` : null, payeeName: null, categoryId: account ? null : "cat-interest", categoryName: null, notes: null };
  });
  return { bank: tx({ id, accountId: "checking", date, amount: -legs.reduce((s, [, a]) => s + a, 0), isParent: true, splitLines }), loan };
}

const accounts = [{ id: "loan", name: "Loan", offBudget: true, closed: false }, { id: "loan2", name: "Loan 2", offBudget: true, closed: false }, { id: "escrow", name: "Escrow", offBudget: true, closed: false }, { id: "checking", name: "Checking", offBudget: false, closed: false }];
const payees = { loan: "p-loan", loan2: "p-loan2", escrow: "p-escrow", checking: "p-checking" };
const debt: TrackingInput["debt"] = { id: "d1", budgetSyncId: "b1", liabilityAccountId: "loan", trackingStartDueDate: "2024-02-15", representation: "split", loanPaymentCategoryId: "cat-loan", interestCategoryId: "cat-interest", feeCategoryId: "cat-fee", principalNoteSuffix: "", interestNoteSuffix: "#interest", toleranceMinor: 100, missingGraceDays: 5 };
const received = transfer("2024-01-15", -500_000_00);

function plan(rows: { bank: SyncSourceTransaction; loan: SyncSourceTransaction | SyncSourceTransaction[] | null }[], over: Partial<Omit<TrackingInput, "debt">> & { debt?: Partial<TrackingInput["debt"]> } = {}) {
  const result = planTracking({
    model: model(), today: "2024-02-20", accounts, transferPayeeByAccount: payees, entries: [], rules: [],
    loanRows: [received.loan, ...rows.flatMap((r) => r.loan ?? [])], bankRows: [received.bank, ...rows.map((r) => r.bank)], ...over, debt: { ...debt, ...over.debt },
  });
  if (!result.ok) throw new Error(result.message);
  return result;
}
const entry = (row: SyncSourceTransaction, due = "2024-02-15") => ({ actualTransactionId: row.id, actualAccountId: row.accountId, entryType: "interest-payment" as const, installmentDueDate: due, revision: 1, updatedAt: "t" });

describe("a payment that is all interest", () => {
  it("in an interest-only phase becomes one expense, not a split with an empty principal line", () => {
    const pay = transfer("2024-02-15", 2_250_40);
    const [inst] = plan([pay]).installments;
    expect(inst).toMatchObject({ status: "unrecorded", principalMinor: 0, interestMinor: 2_250_40, calculatedInterestMinor: 2_250_00, balanceAfterMinor: 500_000_00, proposal: { kind: "interest", targetIds: [pay.bank.id, pay.loan.id], interestEntry: { transactionId: pay.bank.id, accountId: "checking", action: "set" } } });
    expect(inst.proposal!.output).toMatchObject({ kind: "revert-convert", restoreTo: { payeeId: null, categoryId: "cat-interest", notes: "DD 123 #interest", transferId: null } });
  });

  it("is never assumed: a payment above the interest by more than the tolerance asks, and outside such a phase a normal payment is still split", () => {
    expect(plan([transfer("2024-02-15", 2_500_00)]).installments[0]).toMatchObject({ status: "check", checkKind: "interest-only" });
    expect(plan([transfer("2024-02-15", 3_411_26)], { model: model(false) }).installments[0]).toMatchObject({ status: "unrecorded", proposal: { kind: "split" } });
  });

  it("chosen by the user, a payment short of the interest pays no principal and the rest is carried", () => {
    const pay = transfer("2024-02-15", 1_900_00);
    const [inst] = plan([pay], { model: model(false), entries: [entry(pay.bank)] }).installments;
    expect(inst).toMatchObject({ status: "unrecorded", principalMinor: 0, interestMinor: 1_900_00, note: expect.stringContaining("350.00 of the interest owed was not paid"), balanceAfterMinor: 500_000_00, proposal: { kind: "interest" } });
  });

  it("once recorded is found by Bench's record alone, for the installment it was saved for", () => {
    const expense = tx({ accountId: "checking", date: "2024-02-18", amount: -2_250_00, categoryId: "cat-interest" });
    const [inst] = plan([{ bank: expense, loan: null }], { entries: [entry(expense)] }).installments;
    expect(inst).toMatchObject({ dueDate: "2024-02-15", status: "recorded", principalMinor: 0, interestMinor: 2_250_00, balanceAfterMinor: 500_000_00, payment: { kind: "interest", id: expense.id } });
    // Without the record nothing in the loan account leads to it.
    expect(plan([{ bank: expense, loan: null }]).installments[0].payment).toBeNull();
    // It is not money that reached the loan account.
    expect(plan([{ bank: expense, loan: null }], { entries: [entry(expense)] }).figures.differenceMinor).toBe(0);
  });

  it("keeps a reconciled payment and an edited loan-side row as they are", () => {
    const locked = transfer("2024-02-15", 2_250_00); locked.bank.reconciled = true;
    expect(plan([locked]).installments[0]).toMatchObject({ status: "check", checkKind: "reconciled" });
    const edited = transfer("2024-02-15", 2_250_00); edited.loan.notes = "mine";
    expect(plan([edited]).installments[0]).toMatchObject({ status: "check", checkKind: "loan-side-changed" });
  });

  it("an excluded payment that keeps its installment is no payment, and a rule never finds one dated ahead", () => {
    const expense = tx({ accountId: "checking", date: "2024-02-18", amount: -2_250_00, categoryId: "cat-interest" });
    expect(plan([{ bank: expense, loan: null }], { entries: [{ ...entry(expense), entryType: "not-repayment" }] }).installments[0].payment).toBeNull();
    const rules: TrackingInput["rules"] = [{ match: "all", conditions: [{ field: "account", operator: "equals", value: "checking" }] }] as unknown as TrackingInput["rules"];
    const ahead = { ...expense, date: "2024-03-01" };
    expect(plan([{ bank: ahead, loan: null }], { rules }).installments[0].payment).toBeNull();
    // Saved as interest, it stays with its installment before its date comes.
    expect(plan([{ bank: ahead, loan: null }], { entries: [entry(ahead)] }).installments[0]).toMatchObject({ status: "recorded", payment: { id: ahead.id } });
  });

  it("knows the fee line of a recorded payment by the loan's own fee, where an off-budget account has no categories", () => {
    const withFee = { ...model(), components: [{ economicKind: "fee", label: "Fee", destination: "category", categoryId: "cat-fee", amountRule: "fixed", fixedAmountMinor: 10_00, treatment: "cash", order: 0 }] } as unknown as LoanModelSnapshot;
    const line = (id: string, amount: number) => ({ id, amount, transferId: null, payeeId: null, payeeName: null, categoryId: null, categoryName: null, notes: null });
    const parent = tx({ accountId: "savings", date: "2024-02-15", amount: -2_260_00, isParent: true, splitLines: [line("f0", -2_250_00), line("f1", -10_00)] });
    const result = plan([{ bank: parent, loan: null }], { model: withFee, accounts: [...accounts, { id: "savings", name: "Savings", offBudget: true, closed: false }], entries: [entry(parent)] });
    expect(result.installments[0]).toMatchObject({ status: "recorded", interestMinor: 2_250_00, feesMinor: 10_00 });
  });

  it("with a fee becomes interest and fee; Undo takes each form back to what it was", () => {
    const ctx = proposalContext(debt, accounts, payees), at = { dueDate: "2024-02-15" };
    const pay = transfer("2024-02-15", 2_260_00);
    const fee = interestProposal(ctx, pay.bank, { feesMinor: 10_00 }, { ...at, loanSide: pay.loan });
    expect(fee).toMatchObject({ output: { kind: "restructure", operations: [{ economicKind: "interest", amountMinor: -2_250_00, payeeId: null, transferAccountId: null }, { economicKind: "fee", amountMinor: -10_00, categoryId: "cat-fee" }], replacesCounterpart: { id: pay.loan.id } } });
    const whole = interestProposal(ctx, pay.bank, { feesMinor: 0 }, { ...at, loanSide: pay.loan });
    if ("ok" in whole) throw new Error(whole.reason);
    const now = { ...pay.bank, payeeId: null, transferId: null, categoryId: "cat-interest", notes: "DD 123 #interest" };
    expect(undoInterestProposal(ctx, now, { ...at, original: whole.output })).toMatchObject({ kind: "undo-interest", interestEntry: { action: "remove" }, output: { kind: "convert", transferPayeeId: "p-loan", restore: { categoryId: null, notes: "DD 123", counterpartCleared: true } } });
    const expense = tx({ accountId: "checking", date: "2024-02-15", amount: -2_250_00, categoryId: "cat-other", notes: "bank" });
    const plain = interestProposal(ctx, expense, { feesMinor: 0 }, { ...at, loanSide: null });
    if ("ok" in plain) throw new Error(plain.reason);
    expect(plain.output).toMatchObject({ kind: "categorize", categoryId: "cat-interest" });
    expect(undoInterestProposal(ctx, { ...expense, categoryId: "cat-interest", notes: "bank #interest" }, { ...at, original: plain.output })).toMatchObject({ output: { kind: "categorize", categoryId: "cat-other", notes: "bank" } });
    expect(undoInterestProposal(ctx, now, { ...at, original: null })).toMatchObject({ ok: false });
  });
});

describe("one payment split over several loans", () => {
  const legs: [string, number][] = [["loan", 2_250_00], ["loan2", 40_00]];
  it("counts for this loan with its own part only, and is Recorded where the lender charges interest into the account", () => {
    const pay = shared("2024-02-15", legs);
    const [inst] = plan([pay], { debt: { representation: "lender-charged" } }).installments;
    expect(inst).toMatchObject({ status: "recorded", proposal: null, payment: { id: pay.loan[0].id, amountMinor: 2_250_00, combined: { expenseMinor: 0 } } });
  });

  it("two lines to this loan are one payment", () => {
    const pay = shared("2024-02-15", [["loan", 2_000_00], ["loan2", 40_00], ["loan", 250_00]]);
    expect(plan([pay], { debt: { representation: "lender-charged" } }).installments[0].payment).toMatchObject({ amountMinor: 2_250_00, loanRows: [{ amount: 2_000_00 }, { amount: 250_00 }] });
  });

  it("asks where the interest is part of the payment, and never offers to rewrite the split", () => {
    expect(plan([shared("2024-02-15", [["loan", 3_411_26], ["loan2", 40_00]])]).installments[0]).toMatchObject({ status: "check", checkKind: "shared-split", proposal: null, note: expect.stringContaining("Lender charges interest") });
    expect(plan([shared("2024-02-15", [["loan", 1_161_26], ["loan2", 40_00], [null, 2_250_00]])], { model: model(false), accountKinds: { loan2: "loan" } }).installments[0]).toMatchObject({ checkKind: "shared-split", principalMinor: 1_161_26, balanceAfterMinor: 498_838_74, note: expect.stringContaining("can't tell which loan") });
  });

  it("leaves an ordinary split that also pays escrow as this loan's own payment", () => {
    const pay = shared("2024-02-15", [["loan", 1_161_26], ["escrow", 200_00], [null, 2_250_00]]);
    const [inst] = plan([pay], { model: model(false), accountKinds: { escrow: "other" } }).installments;
    expect(inst.payment).toMatchObject({ id: pay.bank.id, kind: "split" });
    expect(inst.payment!.combined).toBeUndefined();
  });

  it("refuses to write to or undo such a split", () => {
    const ctx = proposalContext(debt, accounts, payees), { bank } = shared("2024-02-15", legs), at = { dueDate: "2024-02-15", loanSide: null };
    const line = { ...bank, isParent: false, isChild: true };
    expect(splitProposal(ctx, line, { interestMinor: 10_00, feesMinor: 0 }, at)).toMatchObject({ ok: false });
    expect(interestProposal(ctx, line, { feesMinor: 0 }, at)).toMatchObject({ ok: false });
    expect(undoSplitProposal(ctx, bank, { dueDate: "2024-02-15" })).toMatchObject({ ok: false, reason: expect.stringContaining("other accounts") });
  });

  it("never pays a second installment with the split's other expenses", () => {
    const pay = shared("2024-03-15", [["loan", 2_250_00], ["loan2", 1_000_00], [null, 2_250_00]]);
    const result = plan([pay], { today: "2024-03-25", accountKinds: { loan2: "loan" } });
    expect(result.installments.map((i) => [i.dueDate, i.status]).slice(0, 2)).toEqual([["2024-02-15", "missing"], ["2024-03-15", "check"]]);
    expect(result.installments[1].checkKind).toBe("shared-split");
    expect(result.figures.overdue).toMatchObject({ count: 1 });
  });

  it("where the lender charges interest, expense lines are not this loan's principal", () => {
    const pay = shared("2024-02-15", [["loan", 3_411_26], ["loan2", 40_00], [null, 50_00]]);
    const charge = tx({ accountId: "loan", date: "2024-02-15", amount: -2_250_00, notes: "Interest charged" });
    const result = plan([{ bank: pay.bank, loan: [...pay.loan, charge] }], { model: model(false), accountKinds: { loan2: "loan" }, debt: { representation: "lender-charged" }, entries: [{ actualTransactionId: charge.id, actualAccountId: "loan", entryType: "interest-charged", installmentDueDate: null, revision: 1, updatedAt: "t" }] });
    expect(result.installments[0]).toMatchObject({ status: "recorded", principalMinor: 1_161_26, interestMinor: 2_250_00 });
  });

  it("asks when its own lines are classified differently", () => {
    const pay = shared("2024-02-15", [["loan", 2_000_00], ["loan2", 40_00], ["loan", 250_00]]);
    const result = plan([pay], { debt: { representation: "lender-charged" }, entries: [{ actualTransactionId: pay.loan[1].id, actualAccountId: "loan", entryType: "adjustment", installmentDueDate: null, revision: 1, updatedAt: "t" }] });
    expect(result.installments[0]).toMatchObject({ status: "check", checkKind: "mixed-split" });
  });
});
