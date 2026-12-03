import { projectDebt, type DebtProjection, type DebtProjectionInput } from "@/lib/financial-models/loan/projection";
import { mergeOffsetHistories, type OffsetHistorySnapshot } from "@/lib/assets-debt/services/offsetHistoryService";

/**
 * A tracked loan's simulated offsets (not read from Actual) keep their deposits and withdrawals on their own dates, so the
 * engine starts each one at the restart from those. One that funds the scheduled repayments also paid the repayments
 * before the restart, which only the calculation over the whole loan knows: `input` is that calculation, `accounts`
 * those offsets.
 */
export type OffsetSeed = { input: DebtProjectionInput; accounts: string[] };

/** A projection input that may still need its funding offsets' balances at the restart (`projectWithOffsetSeed`). */
export type ProjectionInput = DebtProjectionInput & { offsetSeed?: OffsetSeed };

/**
 * The projection, with each simulated offset that funds the repayments starting the restart at its balance in the
 * calculation over the whole loan (worked out where the projection runs: it is too slow for the main thread). When
 * that calculation is blocked, so is this projection: without it the offset would still hold the repayments it paid.
 */
export function projectWithOffsetSeed(input: ProjectionInput): DebtProjection {
  const { offsetSeed, ...rest } = input;
  const restart = rest.anchor.date;
  if (!offsetSeed || offsetSeed.input.anchor.date >= restart) return projectDebt(rest);
  const run = projectDebt({ ...offsetSeed.input, to: restart });
  if (!run.ok) return run;
  const snapshots: OffsetHistorySnapshot[] = offsetSeed.accounts.flatMap((accountId) => {
    const state = run.offsetStates.filter((s) => s.accountId === accountId && s.date <= restart).at(-1);
    return state ? [{ accountId, asOfDate: restart, transactionCount: 0, points: [{ date: restart, totalBalanceMinor: state.balanceMinor, clearedBalanceMinor: state.clearedBalanceMinor }] }] : [];
  });
  if (!snapshots.length) return projectDebt(rest);
  const merged = mergeOffsetHistories(rest.model, snapshots, { accounts: new Set(snapshots.map((s) => s.accountId)) });
  return projectDebt({ ...rest, model: merged.model, events: [...rest.events, ...merged.events] });
}
