import { resetAppDbForTests } from "@/lib/app-db/connection";
import { createDebtConfiguration, getDebtDetail, updateDebtConfiguration, validateDebtSave } from "@/lib/assets-debt/services/debtConfigService";
import { directory, saveInput, tempDebtDb } from "@/lib/assets-debt/testing/debtFixtures";
import { parseDebtConfig } from "@/lib/financial-models/loan/configSchema";
import { validateProfile } from "@/lib/financial-models/loan/profile";
import { chartSeries, deltas, headline } from "./results";
import {
  dailyEngineReason,
  derivedFirstPaymentDate,
  extraTransactions,
  isOffsetAssumptionKind,
  firstEligibleFundingRepaymentDate,
  detailToStates,
  minorDigitsFor,
  missingInputs,
  newSimulation,
  newTracking,
  projectionWindow,
  simulationToModel,
  statesToSaveInput,
  summarizeProfile,
  switchToDayByDay,
  withoutExtraTransactions,
  preserveActualExtraPayments,
  SIMULATOR_DEFAULT_PROFILE,
  type SimulationState,
  addOffset,
  linkedOffsetAccountNames,
  offsetEvents,
  offsetNames,
  offsetOpeningBalance,
  removeOffset,
  setOffsetOpeningBalance,
  updateOffset,
} from "./simulatorModel";
import { DAILY_MONTHLY_CHARGE, offsetOf, project, sim } from "./simulatorTestKit";

it("keeps Actual-owned extras intact when editing or resetting, while allowing removal of manual extras", () => {
  const recorded = { key: "actual", id: "event", kind: "extra-repayment" as const, effectiveFrom: "2024-02-01", recurrence: null,
    amountMinor: 100000, feeTreatment: null, offsetAccountId: null, note: "Extra payment recorded from Actual", actualLinked: true };
  const current = sim({ assumptions: [recorded, { ...recorded, key: "manual", id: null, actualLinked: false }] });
  const reset = preserveActualExtraPayments(current, { ...current, assumptions: [] });
  expect(reset.assumptions).toEqual([recorded]);
  const edited = preserveActualExtraPayments(current, { ...current, assumptions: [{ ...recorded, amountMinor: 1, actualLinked: false }] });
  expect(edited.assumptions).toEqual([recorded]);
});

describe("the simulator defaults", () => {
  it("starts with a complete, currency-agnostic sample loan", () => {
    const fresh = newSimulation({ currency: "AUD", today: "2026-09-29" });
    expect(fresh.shape).toBe("term-loan");
    expect(fresh.principalMinor).toBe(50_000_000);
    expect(fresh.termMonths).toBe(240);
    expect(fresh.rates[0].annualRateDecimal).toBe("0.054");
    expect(fresh.startDate).toBe("2026-09-29");
    expect(fresh.profile.repaymentFrequency).toBe("monthly");
    expect(fresh.interestOnly).toBe(false);
    expect(fresh.offsets).toEqual([]);
    expect(fresh.components).toEqual([]);
    expect(fresh.assumptions).toEqual([]);
    expect(missingInputs(fresh)).toEqual([]);
  });

  it("the five inputs alone build a valid config v1 model and a complete projection", () => {
    const s = sim();
    const built = simulationToModel(s);
    expect(built.ok).toBe(true);
    if (!built.ok) return;
    expect(built.model.terms.firstPaymentDate).toBe("2024-02-01");
    expect(built.model.lenderPattern).toBeNull();
    expect(validateProfile(built.model.profile).ok).toBe(true);
    const config = { format: "rd084.debt-config", version: 1, terms: built.model.terms, profile: built.model.profile, phases: built.model.phases, components: [], paymentRecasts: [], revolving: null };
    expect(parseDebtConfig(config).ok).toBe(true);
    const p = project(s);
    if (!p.ok) throw new Error("blocked");
    const h = headline(p.events);
    // The standard figure for 400,000 at 6% over 30 years, monthly: 2,398.20.
    expect(h.regularRepaymentMinor).toBe(239_820);
    expect(h.payoffDate).toBe("2054-01-01");
    expect(h.totalInterestMinor).toBeGreaterThan(0);
    expect(h.totalRepaidMinor).toBe(40_000_000 + h.totalInterestMinor);
  });

  it("the default profile is explicit, uses conventional payment derivation with daily interest, and names no lender", () => {
    expect(SIMULATOR_DEFAULT_PROFILE).toMatchObject({
      amortization: "level-payment",
      rateQuote: "nominal-simple-periodic",
      accrual: "daily-simple",
      dayCount: "actual-365-fixed",
      chargeFrequency: "at-repayment",
      chargeDay: null,
      capitalization: "at-charge",
      repaymentDerivation: "annuity-at-payment-frequency",
      recast: "on-rate-change",
      rateEffectiveTiming: "on-accrual-effective-date",
      repaymentEffectiveTiming: "transaction-date",
      eventOrder: { timing: "end-of-day" },
      finalPayment: "true-up-to-zero",
      negativeAmortizationAllowed: false,
      presetId: null,
    });
    expect(summarizeProfile(SIMULATOR_DEFAULT_PROFILE)).toBe("Actual/365 Fixed · daily interest · charged with each repayment · level payment");
    expect(summarizeProfile({ ...SIMULATOR_DEFAULT_PROFILE, ...DAILY_MONTHLY_CHARGE })).toBe("Actual/365 Fixed · daily interest · charged monthly on day 1 · level payment");
  });

  it("derives the first repayment one period after the start, and currency precision from the currency", () => {
    expect(derivedFirstPaymentDate(sim({ profile: { ...sim().profile, repaymentFrequency: "fortnightly" } }))).toBe("2024-01-15");
    expect(derivedFirstPaymentDate(sim({ startDate: "2024-01-31" }))).toBe("2024-02-29");
    expect(minorDigitsFor("JPY")).toBe(0);
    expect(minorDigitsFor("KWD")).toBe(3);
    expect(minorDigitsFor("AUD")).toBe(2);
  });

  it("features switched off contribute nothing to the model", () => {
    const off = simulationToModel(sim({ interestOnly: false, phases: [{ kind: "interest-only", from: "2024-01-01", to: "2025-01-01", recastAtEnd: "on-rate-change" }], paymentRecasts: [{ date: "2027-01-01", note: null }] }));
    expect(off.ok && off.model.phases).toEqual([]);
    expect(off.ok && off.model.paymentRecasts).toEqual([]);
    expect(off.ok && off.model.terms.contractualPaymentMinor).toBeNull();
  });

  it("builds an impact baseline by removing transactions while retaining the opening offset balance and contractual rates", () => {
    const offset = offsetOf(5_000_000);
    const base = sim(offset);
    const extra = { key: "extra", kind: "extra-repayment" as const, effectiveFrom: "2024-03-01", recurrence: null, amountMinor: 100_000, feeTreatment: null, offsetAccountId: null, note: null };
    const rates = [
      ...base.rates,
      { ...base.rates[0], key: "later-rate", accrualEffectiveFrom: "2025-01-01", annualRateDecimal: "0.07" },
    ];
    const input = sim({ ...offset, assumptions: [...offset.assumptions, extra], rates });
    const baseline = withoutExtraTransactions(input);
    expect(baseline.assumptions).toEqual(offset.assumptions);
    expect(baseline.offsets).toEqual(offset.offsets);
    expect(baseline.rates).toEqual(rates);
    expect(input.assumptions).toContain(extra);
  });

  it("keeps absolute offset snapshots out of ordinary Events and derives funding-date guidance from the repayment calendar", () => {
    const offset = offsetOf(5_000_000);
    const laterSnapshot = { ...offset.assumptions[0], key: "observed", effectiveFrom: "2024-04-10", amountMinor: 4_000_000 };
    const input = sim({ ...offset, assumptions: [...offset.assumptions, laterSnapshot] });
    expect(extraTransactions(input)).toEqual([]);

    const funded = { ...input.offsets[0], fundScheduledRepayments: true, fundScheduledRepaymentsFrom: "2024-02-15" };
    expect(firstEligibleFundingRepaymentDate(input, funded)).toBe("2024-03-01");
    expect(firstEligibleFundingRepaymentDate(input, { ...funded, effectiveTo: "2024-03-01" })).toBeNull();
  });

  it("maps offset deposits and withdrawals to account-scoped engine assumptions", () => {
    const offset = offsetOf(500_000);
    const input = sim({
      ...offset,
      assumptions: [
        ...offset.assumptions,
        { key: "deposit", kind: "offset-deposit", effectiveFrom: "2024-03-01", recurrence: { frequency: "monthly", until: "2024-05-01" }, amountMinor: 25_000, feeTreatment: null, offsetAccountId: offset.offsets[0].placeholderAccountId, note: "Salary" },
        { key: "withdrawal", kind: "offset-withdrawal", effectiveFrom: "2024-04-15", recurrence: null, amountMinor: 10_000, feeTreatment: null, offsetAccountId: offset.offsets[0].placeholderAccountId, note: "Expense" },
      ],
    });
    const built = simulationToModel(input);
    expect(built.ok && built.model.assumptions.slice(-2)).toEqual([
      { kind: "offset-deposit", date: "2024-03-01", accountId: offset.offsets[0].placeholderAccountId, amountMinor: 25_000, recurrence: { frequency: "monthly", until: "2024-05-01" } },
      { kind: "offset-withdrawal", date: "2024-04-15", accountId: offset.offsets[0].placeholderAccountId, amountMinor: 10_000 },
    ]);
  });

  it("keeps lender-stated repayment and maturity explicit instead of relabelling them derived", () => {
    const input = sim({
      startDate: "2023-10-25",
      termMonths: 48,
      firstPaymentDate: "2023-12-01",
      maturityDate: "2027-11-01",
      contractualPaymentMinor: 837_957,
      profile: { ...sim().profile, repaymentDerivation: "contractual-fixed" },
    }, "0.0699");
    const built = simulationToModel(input);
    expect(built.ok).toBe(true);
    if (!built.ok) return;
    expect(built.model.terms).toMatchObject({ maturityDate: "2027-11-01", contractualPaymentMinor: 837_957, firstPaymentDate: "2023-12-01" });
    expect(built.model.profile.repaymentDerivation).toBe("contractual-fixed");
    expect(projectionWindow(input)).toEqual({ from: "2023-10-25", to: "2027-12-01" });
  });

  it("projects 48 irregular-first-period repayments through the anchored final date", () => {
    const base = sim();
    const input = sim({
      principalMinor: 35_000_000,
      startDate: "2023-10-25",
      termMonths: 48,
      firstPaymentDate: "2023-12-01",
      maturityDate: null,
      contractualPaymentMinor: 837_957,
      profile: {
        ...base.profile,
        dayCount: "actual-365-fixed",
        accrual: "daily-simple",
        capitalization: "at-charge",
        repaymentDerivation: "contractual-fixed",
        eventOrder: { scheduledRepayments: "after-accrual", otherPayments: "before-accrual", offsets: "before-accrual" },
      },
    }, "0.06990005");
    const result = project(input);
    if (!result.ok) throw new Error(result.blocked[0].message);
    const repayments = result.events.filter((e) => e.eventType === "repayment" || e.eventType === "final-payment");
    expect(repayments).toHaveLength(48);
    expect(repayments.at(-1)).toMatchObject({ date: "2027-11-01", cashMovementMinor: -902_257, balanceAfterMinor: 0 });
  });
});

describe("O1: features that need day-by-day interest", () => {
  const base = sim();
  const periodic = sim({ profile: { ...base.profile, accrual: "per-period" } });

  it("an offset under a period-by-period profile asks to switch", () => {
    expect(dailyEngineReason({ ...periodic, ...offsetOf(5_000_000) })).toMatch(/offset/i);
  });

  it("a draw between repayment dates asks; one on a repayment date does not", () => {
    const mid: SimulationState = { ...periodic, assumptions: [{ key: "x", kind: "draw", effectiveFrom: "2024-03-10", recurrence: null, amountMinor: 100_000, feeTreatment: null, offsetAccountId: null, note: null }] };
    expect(dailyEngineReason(mid)).toMatch(/between repayment dates/);
    const onDate = { ...mid, assumptions: [{ ...mid.assumptions[0], effectiveFrom: "2024-03-01" }] };
    expect(dailyEngineReason(onDate)).toBeNull();
  });

  it("an extra repayment between repayment dates never asks: per-period interest counts it from the next period", () => {
    const mid: SimulationState = { ...periodic, assumptions: [{ key: "x", kind: "extra-repayment", effectiveFrom: "2024-03-10", recurrence: null, amountMinor: 100_000, feeTreatment: null, offsetAccountId: null, note: null }] };
    expect(dailyEngineReason(mid)).toBeNull();
  });

  it("a rate change inside a payment period asks; one at a period boundary does not", () => {
    const mid = { ...periodic, rates: [periodic.rates[0], { ...periodic.rates[0], key: "r2", accrualEffectiveFrom: "2025-03-15", annualRateDecimal: "0.07" }] };
    expect(dailyEngineReason(mid)).toMatch(/part-way through/);
    const boundary = { ...mid, rates: [mid.rates[0], { ...mid.rates[1], accrualEffectiveFrom: "2025-03-01" }] };
    expect(dailyEngineReason(boundary)).toBeNull();
  });

  it("compatible periodic features never ask", () => {
    expect(dailyEngineReason(periodic)).toBeNull();
    expect(dailyEngineReason({ ...periodic, interestOnly: true, phases: [{ kind: "interest-only", from: "2024-01-01", to: "2026-01-01", recastAtEnd: "on-rate-change" }] })).toBeNull();
    expect(dailyEngineReason({ ...periodic, components: [{ key: "c", economicKind: "fee", amountRule: "fixed", fixedAmountMinor: 1_000, treatment: "cash-paid" }] })).toBeNull();
  });

  it("switching changes only the accrual and yields a valid daily model that calculates", () => {
    const candidate = { ...periodic, ...offsetOf(5_000_000) };
    const switched = switchToDayByDay(candidate);
    const changed = Object.entries(switched.profile).filter(([k, v]) => JSON.stringify(v) !== JSON.stringify((candidate.profile as Record<string, unknown>)[k])).map(([k]) => k);
    expect(changed).toEqual(["accrual"]);
    expect(validateProfile(switched.profile).ok).toBe(true);
    expect(dailyEngineReason(switched)).toBeNull();
    expect(project(switched).ok).toBe(true);
    // Every other input is kept.
    expect({ ...switched, profile: null }).toEqual({ ...candidate, profile: null });
  });
});

describe("state boundary and saving", () => {
  afterEach(() => resetAppDbForTests());

  it("SimulationState carries nothing Actual-specific", () => {
    const keys = Object.keys(sim());
    for (const forbidden of ["liabilityAccountId", "paymentAccountId", "categoryId", "loanPaymentCategoryId", "lenderPattern", "executionStrategy", "driftToleranceMinor", "name"]) expect(keys).not.toContain(forbidden);
  });

  it("an active save needs offsets mapped and a name; interest is split from each repayment unless changed; a draft only needs the name and mapping", () => {
    const s = { ...sim({ profile: { ...sim().profile, ...DAILY_MONTHLY_CHARGE } }), ...offsetOf(5_000_000) };
    const t = newTracking(s);
    expect(t.lenderPattern).toBe("embedded-interest");
    const first = statesToSaveInput(s, t, "budget-1", "bench-daily");
    expect(first.ok ? [] : first.issues.map((i) => i.field)).toEqual(expect.arrayContaining(["name", `offset:${s.offsets[0].key}`]));
    expect(first.ok ? [] : first.issues.map((i) => i.field)).not.toContain("lenderPattern");
    const draft = statesToSaveInput(s, { ...t, name: "Home loan", status: "draft", offsetAccountMap: { [s.offsets[0].placeholderAccountId]: "acc-offset" } }, "budget-1", "bench-daily");
    expect(draft.ok).toBe(true);
  });

  it("the saved configuration is exactly the simulated calculation, and round-trips", () => {
    const db = tempDebtDb();
    const s = { ...sim({ profile: { ...sim().profile, ...DAILY_MONTHLY_CHARGE }, components: [{ key: "fee-1", economicKind: "fee", amountRule: "fixed", fixedAmountMinor: 1_000, treatment: "cash-paid" }] }), ...offsetOf(5_000_000) };
    const t = { ...newTracking(s), name: "Home loan", lenderPattern: "separate-interest" as const, liabilityAccountId: "acc-mortgage", paymentAccountId: "acc-checking", loanPaymentCategoryId: "cat-loan", offsetAccountMap: { [s.offsets[0].placeholderAccountId]: "acc-offset" } };
    const built = statesToSaveInput(s, t, "budget-1", "bench-daily");
    if (!built.ok) throw new Error(JSON.stringify(built.issues));
    expect(validateDebtSave(db, built.input, directory()).ok).toBe(true);
    const saved = createDebtConfiguration(db, built.input, directory());
    const states = detailToStates(getDebtDetail(db, saved.debt.id)!)!;
    // The reloaded simulation projects identically to the one that was saved.
    const a = project(s);
    const b = project(states.simulation);
    expect(a.ok && b.ok && headline(b.events)).toEqual(a.ok && headline(a.events));
    expect(states.tracking).toMatchObject({ name: "Home loan", lenderPattern: "separate-interest", offsetAccountMap: { [states.simulation.offsets[0].placeholderAccountId]: "acc-offset" } });
    const again = statesToSaveInput(states.simulation, states.tracking, "budget-1", "bench-daily");
    expect(again.ok && again.input.config).toEqual(JSON.parse(saved.debt.currentConfigJson));
    // The existing fixture still validates as before.
    expect(validateDebtSave(db, saveInput({ name: "Other", liabilityAccountId: "acc-car" }), directory()).ok).toBe(true);
  });

  it("writes config v3 only when business days or the statement allocation are used, and round-trips them", () => {
    const db = tempDebtDb();
    const daily = sim({ profile: { ...sim().profile, ...DAILY_MONTHLY_CHARGE } });
    const t = { ...newTracking(daily), name: "Home loan", lenderPattern: "embedded-interest" as const, liabilityAccountId: "acc-mortgage", paymentAccountId: "acc-checking", loanPaymentCategoryId: "cat-loan" };
    const plain = statesToSaveInput({ ...daily, businessDays: { adjustment: "none", nonBusinessWeekdays: [6, 7], holidays: [] }, lenderStatement: { interestAllocation: "as-calculated" } }, t, "budget-1", "bench-daily");
    expect(plain.ok && plain.input.config).toMatchObject({ version: 1 });
    expect(plain.ok && "businessDays" in (plain.input.config as object)).toBe(false);

    const businessDays = { adjustment: "following" as const, nonBusinessWeekdays: [7 as const], holidays: ["2024-03-01", "2024-04-01"] };
    const s = { ...daily, businessDays, lenderStatement: { interestAllocation: "accrued-to-due-date" as const } };
    const built = statesToSaveInput(s, t, "budget-1", "bench-daily");
    if (!built.ok) throw new Error(JSON.stringify(built.issues));
    expect(built.input.config).toMatchObject({ version: 3, businessDays, lenderStatement: { interestAllocation: "accrued-to-due-date" } });
    const saved = createDebtConfiguration(db, built.input, directory());
    const states = detailToStates(getDebtDetail(db, saved.debt.id)!)!;
    expect(states.simulation).toMatchObject({ businessDays, lenderStatement: { interestAllocation: "accrued-to-due-date" } });
    const again = statesToSaveInput(states.simulation, states.tracking, "budget-1", "bench-daily");
    expect(again.ok && again.input.config).toEqual(JSON.parse(saved.debt.currentConfigJson));
    // A periodic-accrual loan cannot move due dates; the convention is not saved.
    const periodic = statesToSaveInput({ ...sim({ profile: { ...sim().profile, accrual: "per-period" } }), businessDays }, t, "budget-1", "bench-periodic");
    expect(periodic.ok && "businessDays" in (periodic.input.config as object)).toBe(false);
  });

  it("writes config v2 only for the dated cash-flow repayment identifier", () => {
    const base = sim();
    const dated = {
      ...base,
      profile: {
        ...base.profile,
        accrual: "daily-simple" as const,
        dayCount: "actual-360" as const,
        chargeFrequency: "at-repayment" as const,
        chargeDay: null,
        capitalization: "at-charge" as const,
        repaymentDerivation: "dated-cashflow-annuity" as const,
        eventOrder: { timing: "end-of-day" as const },
      },
    };
    const tracking = { ...newTracking(dated), name: "Dated loan", status: "draft" as const };
    const saved = statesToSaveInput(dated, tracking, "budget-1", "bench-daily");
    expect(saved.ok && (saved.input.config as { version: number }).version).toBe(2);
    const conventional = statesToSaveInput(base, { ...newTracking(base), name: "Conventional", status: "draft" }, "budget-1", "bench-periodic");
    expect(conventional.ok && (conventional.input.config as { version: number }).version).toBe(1);
  });

  it("saves contractual repayment and ordinary maturity in config v1", () => {
    const base = sim();
    const s = sim({
      termMonths: 48,
      startDate: "2023-10-25",
      firstPaymentDate: "2023-12-01",
      maturityDate: "2027-11-01",
      contractualPaymentMinor: 837_957,
      profile: { ...base.profile, repaymentDerivation: "contractual-fixed" },
    });
    const saved = statesToSaveInput(s, { ...newTracking(s), name: "HSBC loan", status: "draft" }, "budget-1", "bench-periodic");
    expect(saved.ok).toBe(true);
    if (!saved.ok) return;
    expect(saved.input.config).toMatchObject({
      version: 1,
      terms: { maturityDate: "2027-11-01", contractualPaymentMinor: 837_957, firstPaymentDate: "2023-12-01" },
      profile: { repaymentDerivation: "contractual-fixed" },
    });
    expect(parseDebtConfig(saved.input.config).ok).toBe(true);
  });
});

describe("headline, deltas and chart series", () => {
  it("deltas describe savings in words-ready numbers", () => {
    const base = project(sim({ profile: { ...sim().profile, ...DAILY_MONTHLY_CHARGE } }));
    const extra = project(sim({ profile: { ...sim().profile, ...DAILY_MONTHLY_CHARGE }, assumptions: [{ key: "x", kind: "extra-repayment", effectiveFrom: "2024-03-10", recurrence: { frequency: "monthly", until: "2035-12-10" }, amountMinor: 100_000, feeTreatment: null, offsetAccountId: null, note: null }] }));
    if (!base.ok || !extra.ok) throw new Error("blocked");
    const d = deltas(headline(extra.events), headline(base.events));
    expect(d.interestMinor).toBeLessThan(0);
    expect(d.payoffDays).toBeLessThan(0);
    expect(d.repaymentMinor).toBe(0);
  });

  it("chart series include only what the loan has", () => {
    const plain = sim();
    const p = project(plain);
    const plainData = chartSeries(p, plain, { view: "year" });
    expect(plainData.series).toEqual(["balance", "cumulativeInterest"]);
    expect(plainData.rateChanges).toEqual([]);
    expect(plainData.payoff).toEqual({ period: "2054", date: "2054-01-01", recorded: false });
    const withOffset = { ...sim({ profile: { ...sim().profile, ...DAILY_MONTHLY_CHARGE } }), ...offsetOf(5_000_000) };
    const po = project(withOffset);
    const data = chartSeries(po, withOffset, { view: "month", comparison: p });
    expect(data.series).toEqual(["balance", "comparison", "offsetBalance", "interestBearing", "cumulativeInterest"]);
    const jan = data.points[0];
    expect(jan.offsetBalance).toBe(5_000_000);
  });

  it("keeps exact rate-change dates while grouping their chart markers by period", () => {
    const base = sim();
    const changing = sim({
      rates: [
        base.rates[0],
        { ...base.rates[0], key: "r2", accrualEffectiveFrom: "2025-03-01", annualRateDecimal: "0.07" },
      ],
    });
    const projection = project(changing);
    const data = chartSeries(projection, changing, { view: "month" });
    expect(data.rateChanges).toEqual([{ period: "2025-03", changes: [{ date: "2025-03-01", annualRateDecimal: "0.07" }] }]);
  });

  it("plots authoritative projection offset states on deposit and withdrawal dates without replaying UI assumptions", () => {
    const offset = offsetOf(100_000);
    const input = sim({
      ...offset,
      assumptions: [
        ...offset.assumptions,
        { key: "deposit", kind: "offset-deposit", effectiveFrom: "2024-02-10", recurrence: null, amountMinor: 50_000, feeTreatment: null, offsetAccountId: offset.offsets[0].placeholderAccountId, note: null },
        { key: "withdrawal", kind: "offset-withdrawal", effectiveFrom: "2024-03-10", recurrence: null, amountMinor: 25_000, feeTreatment: null, offsetAccountId: offset.offsets[0].placeholderAccountId, note: null },
      ],
    });
    const projection = project(input, "2024-03-31");
    const staleUiState = { ...input, assumptions: input.assumptions.filter((assumption) => assumption.kind === "offset-balance") };
    const points = chartSeries(projection, staleUiState, { view: "month" }).points;
    expect(points.find((point) => point.period === "2024-02")?.offsetBalance).toBe(150_000);
    expect(points.find((point) => point.period === "2024-03")?.offsetBalance).toBe(125_000);
  });

  it("plots the engine-owned offset draw on a funded repayment date", () => {
    const offset = offsetOf(5_000_000);
    offset.offsets[0].fundScheduledRepayments = true;
    const input = sim({ ...offset, profile: { ...sim().profile, ...DAILY_MONTHLY_CHARGE } });
    const projection = project(input, "2024-02-29");
    if (!projection.ok) throw new Error(projection.blocked[0].message);
    const payment = projection.events.find((event) => event.eventType === "repayment");
    const funded = Number(payment?.diagnostics.offsetFundedMinor ?? 0);
    expect(funded).toBeGreaterThan(0);
    const points = chartSeries(projection, { ...input, offsets: input.offsets.map((item) => ({ ...item, fundScheduledRepayments: false })) }, { view: "month" }).points;
    expect(points.find((point) => point.period === payment?.date.slice(0, 7))?.offsetBalance).toBe(5_000_000 - funded);
  });
});

describe("several offset accounts", () => {
  const daily = () => sim({ profile: { ...sim().profile, ...DAILY_MONTHLY_CHARGE } });
  /** Two offsets: 100,000 in the first; 50,000 at 80% with a cap in the second, which also has a monthly deposit. */
  const twoOffsets = () => {
    const first = addOffset(daily());
    const second = addOffset(first.sim);
    let s = updateOffset(second.sim, second.offset.key, { percentageBps: 8_000, capMinor: 3_000_000, effectiveTo: "2030-01-01" });
    s = { ...s, assumptions: s.assumptions.map((a) => a.offsetAccountId === first.offset.placeholderAccountId ? { ...a, amountMinor: 10_000_000 } : a.offsetAccountId === second.offset.placeholderAccountId ? { ...a, amountMinor: 5_000_000 } : a) };
    s = { ...s, assumptions: [...s.assumptions, { key: "deposit", kind: "offset-deposit", effectiveFrom: "2024-02-01", recurrence: { frequency: "monthly", until: "2025-01-01" }, amountMinor: 50_000, feeTreatment: null, offsetAccountId: second.offset.placeholderAccountId, note: null }] };
    return { s, first: first.offset, second: second.offset };
  };

  it("adds offsets with the defaults, each with its own opening balance, and names them by account or position", () => {
    const { s, first, second } = twoOffsets();
    expect(first.key).not.toBe(second.key);
    expect(updateOffset(addOffset(daily()).sim, "x", {}).offsets[0]).toMatchObject({ effectiveFrom: daily().startDate, percentageBps: 10_000, basis: "total", capMinor: null, effectiveTo: null, fundScheduledRepayments: false, useActualBalance: false });
    expect(offsetOpeningBalance(s, second)?.amountMinor).toBe(5_000_000);
    expect(offsetEvents(s, second).map((a) => a.key)).toEqual(["deposit"]);
    expect(offsetEvents(s, first)).toEqual([]);
    expect([...offsetNames(s).values()]).toEqual(["Offset account 1", "Offset account 2"]);
    const linked = linkedOffsetAccountNames(s, { offsetAccountMap: { [second.placeholderAccountId]: "acc-offset" } }, directory().accounts);
    expect([...offsetNames(s, linked).values()]).toEqual(["Offset account 1", "Offset"]);
    expect([...offsetNames(removeOffset(s, second.key)).values()]).toEqual(["Offset account"]);
  });

  it("removes only the chosen offset with its events and funding, leaving no orphans in the save", () => {
    const { s, first, second } = twoOffsets();
    const funded = updateOffset(s, second.key, { fundScheduledRepayments: true });
    const removed = removeOffset(funded, second.key);
    expect(removed.offsets.map((o) => o.key)).toEqual([first.key]);
    expect(removed.offsets.some((o) => o.fundScheduledRepayments)).toBe(false);
    expect(removed.assumptions.filter((a) => a.offsetAccountId === second.placeholderAccountId)).toEqual([]);
    expect(offsetOpeningBalance(removed, first)?.amountMinor).toBe(10_000_000);
    // The removed offset's mapping is left in tracking, and the save ignores it.
    const map = { [first.placeholderAccountId]: "acc-offset", [second.placeholderAccountId]: "acc-checking" };
    const tracking = { ...newTracking(removed), name: "Home loan", offsetAccountMap: map };
    const built = statesToSaveInput(removed, tracking, "budget-1", "bench-daily");
    if (!built.ok) throw new Error(JSON.stringify(built.issues));
    expect(built.input.offsets.map((o) => o.actualAccountId)).toEqual(["acc-offset"]);
    expect(built.input.assumptions.flatMap((a) => (a.offsetAccountId ? [a.offsetAccountId] : []))).toEqual(["acc-offset"]);
  });

  it("gives a saved offset with no opening balance one when its starting balance is set", () => {
    const { s, second } = twoOffsets();
    const bare = { ...s, assumptions: s.assumptions.filter((a) => !(a.kind === "offset-balance" && a.offsetAccountId === second.placeholderAccountId)) };
    expect(offsetOpeningBalance(bare, second)).toBeUndefined();
    const set = setOffsetOpeningBalance(bare, second, 7_500);
    expect(offsetOpeningBalance(set, second)).toMatchObject({ amountMinor: 7_500, effectiveFrom: second.effectiveFrom });
    expect(offsetOpeningBalance(setOffsetOpeningBalance(set, second, 9_000), second)?.amountMinor).toBe(9_000);
    expect(set.assumptions.filter((a) => a.kind === "offset-balance" && a.offsetAccountId === second.placeholderAccountId)).toHaveLength(1);
  });

  it("asks for an Actual account for every offset of a live loan, but not for a draft", () => {
    const { s, first, second } = twoOffsets();
    const draft = statesToSaveInput(s, { ...newTracking(s), name: "Home loan", status: "draft", offsetAccountMap: { [first.placeholderAccountId]: "acc-offset" } }, "budget-1", "bench-daily");
    expect(draft.ok).toBe(true);
    const live = statesToSaveInput(s, { ...newTracking(s), name: "Home loan", status: "active", offsetAccountMap: { [first.placeholderAccountId]: "acc-offset" } }, "budget-1", "bench-daily");
    expect(live.ok ? [] : live.issues.map((i) => i.field)).toEqual([`offset:${second.key}`]);
  });

  it("saves and reloads every offset with its own terms, account and events, and projects identically", () => {
    const db = tempDebtDb();
    const { s, first, second } = twoOffsets();
    const tracking = { ...newTracking(s), name: "Home loan", liabilityAccountId: "acc-mortgage", offsetAccountMap: { [first.placeholderAccountId]: "acc-offset", [second.placeholderAccountId]: "acc-checking" } };
    const built = statesToSaveInput(s, tracking, "budget-1", "bench-daily");
    if (!built.ok) throw new Error(JSON.stringify(built.issues));
    expect(validateDebtSave(db, built.input, directory()).ok).toBe(true);
    const saved = createDebtConfiguration(db, built.input, directory());
    const states = detailToStates(getDebtDetail(db, saved.debt.id)!)!;
    // Reloaded in the stored order (start date, then account), so each is found by its account.
    const byAccount = (id: string) => states.simulation.offsets.find((o) => states.tracking.offsetAccountMap[o.placeholderAccountId] === id)!;
    expect(states.simulation.offsets).toHaveLength(2);
    expect(byAccount("acc-checking")).toMatchObject({ percentageBps: 8_000, capMinor: 3_000_000, effectiveTo: "2030-01-01" });
    expect(offsetEvents(states.simulation, byAccount("acc-checking")).map((a) => a.kind)).toEqual(["offset-deposit"]);
    expect(offsetOpeningBalance(states.simulation, byAccount("acc-checking"))?.amountMinor).toBe(5_000_000);
    expect(offsetOpeningBalance(states.simulation, byAccount("acc-offset"))?.amountMinor).toBe(10_000_000);
    expect(offsetEvents(states.simulation, byAccount("acc-offset"))).toEqual([]);
    const a = project(s);
    const b = project(states.simulation);
    if (!a.ok || !b.ok) throw new Error("Both projections must succeed");
    expect(headline(b.events)).toEqual(headline(a.events));
    // Saving again keeps every offset's stored id.
    const again = statesToSaveInput(states.simulation, states.tracking, "budget-1", "bench-daily");
    expect(again.ok && again.input.offsets.map((o) => o.id)).toEqual(getDebtDetail(db, saved.debt.id)!.offsets.map((o) => o.id));
  });

  it("keeps each event with its own link when one account has links with separate dates, so removing one keeps the other's", () => {
    const db = tempDebtDb();
    const { s: base, first, second } = twoOffsets();
    // The same account offsets until 1 June, then again from 1 July, with a deposit in each interval.
    let s = updateOffset(updateOffset(base, first.key, { effectiveTo: "2024-06-01" }), second.key, { effectiveFrom: "2024-07-01", effectiveTo: null });
    s = {
      ...s,
      assumptions: [
        ...s.assumptions.filter((a) => a.key !== "deposit").map((a) => (a.offsetAccountId === second.placeholderAccountId && a.kind === "offset-balance" ? { ...a, effectiveFrom: "2024-07-01" } : a)),
        { key: "feb", kind: "offset-deposit", effectiveFrom: "2024-02-01", recurrence: null, amountMinor: 10_000, feeTreatment: null, offsetAccountId: first.placeholderAccountId, note: null },
        { key: "aug", kind: "offset-deposit", effectiveFrom: "2024-08-01", recurrence: null, amountMinor: 20_000, feeTreatment: null, offsetAccountId: second.placeholderAccountId, note: null },
      ],
    };
    const tracking = { ...newTracking(s), name: "Home loan", liabilityAccountId: "acc-mortgage", offsetAccountMap: { [first.placeholderAccountId]: "acc-offset", [second.placeholderAccountId]: "acc-offset" } };
    const built = statesToSaveInput(s, tracking, "budget-1", "bench-daily");
    if (!built.ok) throw new Error(JSON.stringify(built.issues));
    const check = validateDebtSave(db, built.input, directory());
    expect(check.ok ? [] : check.issues).toEqual([]);
    const saved = createDebtConfiguration(db, built.input, directory());
    const loaded = detailToStates(getDebtDetail(db, saved.debt.id)!)!.simulation;
    const [early, late] = [...loaded.offsets].sort((a, b) => a.effectiveFrom.localeCompare(b.effectiveFrom));
    expect(offsetEvents(loaded, early).map((a) => a.amountMinor)).toEqual([10_000]);
    expect(offsetEvents(loaded, late).map((a) => a.amountMinor)).toEqual([20_000]);
    expect(offsetOpeningBalance(loaded, late)?.effectiveFrom).toBe("2024-07-01");
    // Removing the later link keeps the February deposit and the earlier opening balance.
    const removed = removeOffset(loaded, late.key);
    expect(removed.assumptions.filter((a) => a.kind === "offset-deposit").map((a) => a.amountMinor)).toEqual([10_000]);
    expect(offsetOpeningBalance(removed, early)?.amountMinor).toBe(10_000_000);
  });

  it("refuses the same Actual account in two overlapping offsets on the server", () => {
    const db = tempDebtDb();
    const { s, first, second } = twoOffsets();
    const tracking = { ...newTracking(s), name: "Home loan", offsetAccountMap: { [first.placeholderAccountId]: "acc-offset", [second.placeholderAccountId]: "acc-offset" } };
    const built = statesToSaveInput(s, tracking, "budget-1", "bench-daily");
    if (!built.ok) throw new Error(JSON.stringify(built.issues));
    const result = validateDebtSave(db, built.input, directory());
    expect(result.ok ? [] : result.issues.map((i) => i.field)).toContain("offsets.1.effectiveFrom");
  });
});

describe("a draft scenario with an offset that is not linked to Actual", () => {
  const scenario = () => {
    const base = sim();
    const withOffset = addOffset(base).sim;
    return { ...withOffset, assumptions: [...withOffset.assumptions, { key: "extra-1", kind: "extra-repayment" as const, effectiveFrom: "2024-06-01", recurrence: null, amountMinor: 100_000, feeTreatment: null, offsetAccountId: null, note: null }] };
  };

  it("saves as a draft without any account, reloads with the offset unlinked, and needs a real account to go live", () => {
    const db = tempDebtDb();
    try {
      const s = scenario();
      const t = { ...newTracking(s), name: "What if" };
      const built = statesToSaveInput(s, { ...t, status: "draft" }, "budget-1", "bench-daily");
      if (!built.ok) throw new Error(JSON.stringify(built.issues));
      expect(built.input.liabilityAccountId).toBeNull();
      const detail = createDebtConfiguration(db, { ...built.input, budgetSyncId: directory().budgetSyncId }, directory());
      expect(detail.debt.status).toBe("draft");
      const states = detailToStates(detail)!;
      expect(states.simulation.offsets).toHaveLength(1);
      expect(states.tracking.offsetAccountMap).toEqual({});
      expect(states.simulation.assumptions.some((a) => a.kind === "extra-repayment")).toBe(true);
      // Switching the offset off in Terms & Schedule and saving the draft drops the offset and its events.
      const off = { ...states.simulation, offsets: [], assumptions: states.simulation.assumptions.filter((a) => !isOffsetAssumptionKind(a.kind)) };
      const savedOff = statesToSaveInput(off, { ...states.tracking, status: "draft" }, "budget-1", "bench-daily");
      if (!savedOff.ok) throw new Error(JSON.stringify(savedOff.issues));
      const without = updateDebtConfiguration(db, detail.debt.id, { ...savedOff.input, budgetSyncId: directory().budgetSyncId }, directory());
      expect(without.offsets).toEqual([]);
      expect(without.assumptions.some((a) => a.offsetAccountId)).toBe(false);
      // Switching it back on restores the same offset and events, still unlinked.
      const back = statesToSaveInput(states.simulation, { ...states.tracking, status: "draft" }, "budget-1", "bench-daily");
      if (!back.ok) throw new Error(JSON.stringify(back.issues));
      const restored = updateDebtConfiguration(db, detail.debt.id, { ...back.input, budgetSyncId: directory().budgetSyncId }, directory());
      expect(restored.offsets).toHaveLength(1);
      expect(restored.assumptions.filter((a) => a.offsetAccountId === restored.offsets[0].actualAccountId)).toHaveLength(1);
      // Going live without linking the offset is refused by the form and by the server.
      expect(statesToSaveInput(s, { ...t, status: "active" }, "budget-1", "bench-daily")).toMatchObject({ ok: false });
    } finally {
      resetAppDbForTests();
    }
  });
});
