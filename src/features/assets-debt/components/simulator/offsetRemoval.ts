import type { ConfirmState } from "@/components/ui/confirm-dialog";
import { offsetEvents, removeOffset, type SimulationState } from "../../lib/simulatorModel";

/** An offset the user asked to remove; its confirmation is rebuilt from the simulation on screen. */
export type PendingOffsetRemoval = { key: string; name: string };

/**
 * The confirmation for removing one offset from Terms & Schedule or Link to Actual, or null when none is needed: the
 * offset has no deposits, withdrawals or balance changes (or is gone). Built from the given simulation, so a pending
 * removal always confirms against the simulation currently on screen, never one captured when it was asked.
 */
export function offsetRemovalPrompt(sim: SimulationState, pending: PendingOffsetRemoval, apply: (next: SimulationState) => void): ConfirmState | null {
  const offset = sim.offsets.find((o) => o.key === pending.key);
  if (!offset) return null;
  const events = offsetEvents(sim, offset).length;
  if (!events) return null;
  const { name } = pending;
  return {
    title: `Remove ${name}?`,
    message: `${name} has ${events} ${events === 1 ? "event" : "events"} (deposits, withdrawals or balance changes), which ${events === 1 ? "is" : "are"} removed with it. To keep the interest it has already saved, set an offset end date in Terms & Schedule instead.`,
    destructiveLabel: "Remove offset",
    onConfirm: () => apply(removeOffset(sim, pending.key)),
  };
}

/** Remove straight away when nothing would be lost; otherwise return the removal to confirm. */
export function requestOffsetRemoval(sim: SimulationState, pending: PendingOffsetRemoval, apply: (next: SimulationState) => void): PendingOffsetRemoval | null {
  if (offsetRemovalPrompt(sim, pending, apply)) return pending;
  if (sim.offsets.some((o) => o.key === pending.key)) apply(removeOffset(sim, pending.key));
  return null;
}
