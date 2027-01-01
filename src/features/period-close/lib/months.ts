import { addMonths } from "@/lib/financial-insights/period";
import { monthSchema } from "@/lib/period-close/model";

const NAMES = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
export const monthName = (month: string) => `${NAMES[Number(month.slice(5, 7)) - 1]} ${month.slice(0, 4)}`;
/** The month in the address, or the last one that is over. A month that has not begun has nothing to look at. */
export function monthFrom(asked: string | null | undefined, today: string): string {
  const running = today.slice(0, 7);
  return asked && monthSchema.safeParse(asked).success && asked <= running ? asked : addMonths(running, -1);
}
/** A moment, in the user's own time. */
export const moment = (iso: string | number) => new Date(iso).toLocaleString("en-GB", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });
/** A date with its weekday. It is a day and no moment, so no time zone moves it. */
export const dayInFull = (iso: string) => new Date(`${iso}T00:00:00Z`).toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
