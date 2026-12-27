import { projectDebt } from "@/lib/financial-models/loan/projection";
import { inputFor } from "./useLiveProjection";
import { projectWithOffsetSeed } from "./offsetSeed";
import { DAILY_MONTHLY_CHARGE, offsetOf, project, sim } from "./simulatorTestKit";

/** A loan whose third installment (due 2024-04-01) was paid a week early, on 2024-03-25. */
describe("a tracked loan's projection after an installment paid before its due date", () => {
  const s = sim();
  const contract = project(s);
  if (!contract.ok) throw new Error("the sample loan does not calculate");
  const repayments = (events: readonly { eventType: string; date: string; balanceAfterMinor: number; cashMovementMinor: number }[]) =>
    events.filter((e) => e.eventType === "repayment" || e.eventType === "final-payment");
  const paid = repayments(contract.events);
  const third = paid[2];
  const anchor = { date: "2024-03-25", principalMinor: third.balanceAfterMinor, scheduledPaymentMinor: Math.abs(third.cashMovementMinor) };
  const run = (extra: { restartDate?: string; accruedInterestMinor?: number }) => {
    const input = inputFor(s, undefined, { mode: "projection", at: { startDate: "2024-02-01", anchor: { ...anchor, ...extra } } });
    if (!input) throw new Error("no input");
    const result = projectDebt(input);
    if (!result.ok) throw new Error("blocked");
    return repayments(result.events);
  };

  it("restarts from the covered due date, so the next projected payment is the fourth installment and the loan ends when the contract does", () => {
    const projected = run({ restartDate: "2024-04-01", accruedInterestMinor: 2_500 });
    expect(third.date).toBe("2024-04-01");
    expect(projected[0].date).toBe(paid[3].date);
    expect(projected.at(-1)!.date).toBe(paid.at(-1)!.date);
    expect(projected).toHaveLength(paid.length - 3);
  });

  it("passes the interest still owed and the balance corrections at the restart to the engine", () => {
    const input = inputFor(s, undefined, { mode: "projection", at: { startDate: "2024-02-01", anchor: { ...anchor, restartDate: "2024-04-01", unpaidInterestMinor: 1_25, corrections: [{ date: "2024-04-10", deltaMinor: -5_00 }] } } });
    expect(input?.anchor).toMatchObject({ date: "2024-04-01", unpaidInterestMinor: 1_25, corrections: [{ date: "2024-04-10", deltaMinor: -5_00 }] });
  });

  it("without the restart, the engine would schedule the covered due date again (the bug this guards against)", () => {
    expect(run({})[0].date).toBe("2024-04-01");
  });
});

describe("a tracked loan's projection with an offset tracked from Actual", () => {
  const offset = offsetOf(0);
  const s = sim({ profile: { ...sim().profile, ...DAILY_MONTHLY_CHARGE }, offsets: [{ ...offset.offsets[0], useActualBalance: true }], assumptions: [] });
  const contract = project(s);
  if (!contract.ok) throw new Error("the sample loan does not calculate");
  const third = contract.events.filter((e) => e.eventType === "repayment")[2];
  const account = s.offsets[0].placeholderAccountId;
  // The offset has held the whole debt since the loan began; Actual is read on 2024-04-20, after the 2024-04-01 restart.
  const histories = [{ accountId: account, asOfDate: "2024-04-20", transactionCount: 1, points: [{ date: "2024-01-01", totalBalanceMinor: 50_000_000, clearedBalanceMinor: 50_000_000 }, { date: "2024-04-20", totalBalanceMinor: 50_000_000, clearedBalanceMinor: 50_000_000 }] }];

  it("keeps the offset balance held at the restart, so a fully offset loan projects no interest", () => {
    const input = inputFor(s, histories, { mode: "projection", at: { startDate: "2024-02-01", anchor: { date: third.date, principalMinor: third.balanceAfterMinor, scheduledPaymentMinor: Math.abs(third.cashMovementMinor) } } });
    if (!input) throw new Error("no input");
    const result = projectDebt(input);
    if (!result.ok) throw new Error("blocked");
    expect(result.offsetStates.find((o) => o.date === third.date)).toMatchObject({ totalBalanceMinor: 50_000_000 });
    expect(result.events.filter((e) => e.date <= "2024-12-31").reduce((sum, e) => sum + e.interestMinor, 0)).toBe(0);
  });
});

describe("a tracked loan's projection with a simulated offset", () => {
  const daily = { ...sim().profile, ...DAILY_MONTHLY_CHARGE };
  const interestIn2024After = (events: readonly { date: string; interestMinor: number }[], date: string) => events.filter((e) => e.date > date && e.date <= "2024-12-31").reduce((sum, e) => sum + e.interestMinor, 0);
  const tracked = (s: ReturnType<typeof sim>) => {
    const contract = project(s);
    if (!contract.ok) throw new Error("the sample loan does not calculate");
    const third = contract.events.filter((e) => e.eventType === "repayment")[2];
    const input = inputFor(s, undefined, { mode: "projection", at: { startDate: "2024-02-01", anchor: { date: third.date, principalMinor: third.balanceAfterMinor, scheduledPaymentMinor: Math.abs(third.cashMovementMinor) } } });
    if (!input) throw new Error("no input");
    const result = projectWithOffsetSeed(input);
    if (!result.ok) throw new Error("blocked");
    return { contract, third, result };
  };

  it("keeps the simulated balance at the restart, as the loan not tracked in Actual does", () => {
    const { contract, third, result } = tracked(sim({ profile: daily, ...offsetOf(50_000_000) }));
    expect(interestIn2024After(contract.events, third.date)).toBe(0);
    expect(interestIn2024After(result.events, third.date)).toBe(0);
  });

  it("an offset that funds the repayments starts the restart without the repayments it already paid", () => {
    const offset = offsetOf(1_000_000_00);
    const s = sim({ profile: daily, offsets: [{ ...offset.offsets[0], fundScheduledRepayments: true }], assumptions: offset.assumptions });
    const { contract, third, result } = tracked(s);
    const held = contract.offsetStates.filter((o) => o.date <= third.date).at(-1)!.balanceMinor;
    expect(held).toBeLessThan(1_000_000_00);
    expect(result.offsetStates.find((o) => o.date === third.date)).toMatchObject({ balanceMinor: held });
    // The first repayment after the restart is funded from what is left, as in the loan not tracked in Actual.
    const next = (events: typeof result.events) => events.find((e) => e.eventType === "repayment" && e.date > third.date)!;
    expect(next(result.events).diagnostics).toMatchObject({ offsetFundedMinor: next(contract.events).diagnostics.offsetFundedMinor });
  });

  it("is blocked, not run without that balance, when the calculation over the whole loan is blocked", () => {
    const offset = offsetOf(1_000_000_00);
    const s = sim({ profile: daily, offsets: [{ ...offset.offsets[0], fundScheduledRepayments: true }], assumptions: offset.assumptions });
    const contract = project(s);
    if (!contract.ok) throw new Error("the sample loan does not calculate");
    const third = contract.events.filter((e) => e.eventType === "repayment")[2];
    const input = inputFor(s, undefined, { mode: "projection", at: { startDate: "2024-02-01", anchor: { date: third.date, principalMinor: third.balanceAfterMinor, scheduledPaymentMinor: Math.abs(third.cashMovementMinor) } } });
    if (!input?.offsetSeed) throw new Error("no seed");
    // Two offsets funding the repayments: the engine refuses that.
    const link = input.offsetSeed.input.model.offsets[0];
    const broken = { ...input, offsetSeed: { ...input.offsetSeed, input: { ...input.offsetSeed.input, model: { ...input.offsetSeed.input.model, offsets: [link, { ...link, id: "second", accountId: "second" }] } } } };
    expect(projectWithOffsetSeed(broken).ok).toBe(false);
  });
});
