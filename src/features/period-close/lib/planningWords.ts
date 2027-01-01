import { count } from "./checks";
import type { Unit } from "./planning";
import type { PlanningLook } from "./snapshot";

export const planningWords = (n: { in: number; out: number; conflicts: number }) => (n.in + n.out + n.conflicts ? [`${count(n.in, "entry", "entries")} assigned in, ${n.out} assigned out`, n.conflicts ? `${n.conflicts} with more than one month tag` : ""].filter(Boolean).join(" · ") : "No entry is assigned to another month");
export const planningUnits = ({ data }: PlanningLook): Unit[] => (data ? [...data.in, ...data.out, ...data.conflicts] : []);
