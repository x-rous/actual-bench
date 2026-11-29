import type { ConfirmState } from "@/components/ui/confirm-dialog";
import { offsetEvents, removeOffset, type SimulationState } from "../../lib/simulatorModel";

/**
 * Remove one offset from Terms & Schedule or Link to Actual. An offset with deposits, withdrawals or balance changes
 * asks first (they go with it); otherwise it is removed straight away. Returns the confirmation to show, or null.
 */
export function requestOffsetRemoval(sim: SimulationState, key: string, name: string, apply: (next: SimulationState) => void): ConfirmState | null {
  const offset = sim.offsets.find((o) => o.key === key);
  if (!offset) return null;
  const events = offsetEvents(sim, offset).length;
  if (!events) {
    apply(removeOffset(sim, key));
    return null;
  }
  return {
    title: `Remove ${name}?`,
    message: `${name} has ${events} ${events === 1 ? "event" : "events"} (deposits, withdrawals or balance changes), which ${events === 1 ? "is" : "are"} removed with it. To keep the interest it has already saved, set an offset end date in Terms & Schedule instead.`,
    destructiveLabel: "Remove offset",
    onConfirm: () => apply(removeOffset(sim, key)),
  };
}
