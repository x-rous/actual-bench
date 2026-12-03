import { projectDebt, type DebtProjectionInput } from "@/lib/financial-models/loan/projection";
import { mergeOffsetHistories, type OffsetHistorySnapshot } from "@/lib/assets-debt/services/offsetHistoryService";

/**
 * A tracked loan's simulated offsets (not read from Actual) start its projection with the balance they hold at the
 * restart in the calculation over the whole loan: their starting balance, deposits and withdrawals, and the scheduled
 * repayments they funded before it. `input` is that calculation; `accounts` the simulated offsets.
 */
export type OffsetSeed = { input: DebtProjectionInput; accounts: string[] };

/** A projection input that may still need its simulated offsets' balances at the restart (`withOffsetSeed`). */
export type ProjectionInput = DebtProjectionInput & { offsetSeed?: OffsetSeed };

/**
 * The input with its simulated offsets' balances at the restart in place, worked out where the projection runs (the
 * whole-loan calculation is too slow for the main thread). Should that calculation not run, the projection keeps the
 * offsets' own deposits and withdrawals up to the restart, without the repayments they funded.
 */
export function withOffsetSeed(input: ProjectionInput): DebtProjectionInput {
  const { offsetSeed, ...rest } = input;
  const restart = rest.anchor.date;
  if (!offsetSeed || offsetSeed.input.anchor.date >= restart) return rest;
  const run = projectDebt({ ...offsetSeed.input, to: restart });
  if (!run.ok) return rest;
  const snapshots: OffsetHistorySnapshot[] = offsetSeed.accounts.flatMap((accountId) => {
    const state = run.offsetStates.filter((s) => s.accountId === accountId && s.date <= restart).at(-1);
    return state ? [{ accountId, asOfDate: restart, transactionCount: 0, points: [{ date: restart, totalBalanceMinor: state.balanceMinor, clearedBalanceMinor: state.clearedBalanceMinor }] }] : [];
  });
  if (!snapshots.length) return rest;
  const merged = mergeOffsetHistories(rest.model, snapshots, { accounts: new Set(snapshots.map((s) => s.accountId)) });
  return { ...rest, model: merged.model, events: [...rest.events, ...merged.events] };
}
