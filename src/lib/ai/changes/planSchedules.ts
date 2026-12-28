import { money } from "@/features/financial-insights/format";
import { recurSummary } from "@/features/schedules/lib/recurSummary";
import { fold, pick } from "@/lib/ai/tools/shared";
import { ToolError } from "@/lib/ai/tools/source";
import type { RecurConfig, Schedule } from "@/types/entities";
import { item, payeeOrNew, plural, titleOf, readDirectory, signed, type ChangeReader, type Directory } from "./directory";
import type { ChangeInput } from "./tools";
import type { ChangeItem, ChangePlan, ScheduleValues, Step, Values } from "./types";

type Line = ChangeInput<"schedules">["items"][number];
const DAYS: Record<string, string> = { sunday: "SU", monday: "MO", tuesday: "TU", wednesday: "WE", thursday: "TH", friday: "FR", saturday: "SA" };
const UNITS = { day: "daily", week: "weekly", month: "monthly", year: "yearly" } as const;

/** "15", "last day", "2nd friday" or "last monday", as Actual writes it. */
function patternOf(on: string): { value: number; type: string } {
  const text = fold(on).replace(/^(the|on|on the) /, "").replace(/^day /, "");
  if (/^last( day)?$/.test(text)) return { value: -1, type: "day" };
  let m = /^(\d{1,2})(st|nd|rd|th)?( day)?$/.exec(text);
  if (m && Number(m[1]) >= 1 && Number(m[1]) <= 31) return { value: Number(m[1]), type: "day" };
  m = /^(?:([1-5])(?:st|nd|rd|th)?|(first|second|third|fourth|fifth|last)) ([a-z]+)$/.exec(text);
  const day = m && DAYS[m[3]];
  if (m && day) return { value: m[1] ? Number(m[1]) : m[2] === "last" ? -1 : ["first", "second", "third", "fourth", "fifth"].indexOf(m[2]) + 1, type: day };
  throw new ToolError(`"${on}" could not be read. Use a day such as 15, last day, 2nd friday or last monday.`);
}

function dateOf(line: Line, now: string | RecurConfig | undefined): string | RecurConfig {
  const was = typeof now === "object" ? now : null, start = line.date ?? was?.start ?? (typeof now === "string" ? now : undefined);
  if (!start) throw new ToolError(`"${line.schedule}" needs a date.`);
  if (line.unit === "once" || (!line.unit && !was)) {
    if (line.every || line.on || line.until || line.times) throw new ToolError(`"${line.schedule}" needs a unit (day, week, month or year) to repeat.`);
    return start;
  }
  if (line.until && line.times) throw new ToolError("Give until or times, not both.");
  const frequency = line.unit ? UNITS[line.unit as keyof typeof UNITS] : was!.frequency;
  if (line.on && frequency !== "monthly") throw new ToolError("on works for monthly schedules only. For others the first date decides the day.");
  const keep = was && was.frequency === frequency ? was : null;
  const weekend = line.weekend ?? (keep?.skipWeekend ? keep.weekendSolveMode ?? "after" : "as-is");
  return {
    frequency, start, interval: line.every ?? keep?.interval ?? 1, patterns: line.on ? [patternOf(line.on)] : keep && !line.date ? keep.patterns ?? [] : [],
    skipWeekend: weekend !== "as-is", weekendSolveMode: weekend === "before" ? "before" : "after",
    ...(line.until ? { endMode: "on_date" as const, endDate: line.until } : line.times ? { endMode: "after_n_occurrences" as const, endOccurrences: line.times } : { endMode: keep?.endMode ?? "never" as const, ...(keep?.endOccurrences ? { endOccurrences: keep.endOccurrences } : {}), ...(keep?.endDate ? { endDate: keep.endDate } : {}) }),
  };
}

const amountText = (s: ScheduleValues): string => (typeof s.amount === "object" ? `${money(s.amount.num1)} to ${money(s.amount.num2)}` : s.amount === undefined ? "no amount" : `${s.amountOp === "isapprox" ? "about " : ""}${money(s.amount)}`);
const valuesOf = (s: Schedule): ScheduleValues => ({ name: s.name, postsTransaction: s.postsTransaction, payeeId: s.payeeId ?? null, accountId: s.accountId ?? null, amount: s.amount, amountOp: s.amountOp, date: s.date });

export async function planSchedules(reader: ChangeReader, input: ChangeInput<"schedules">): Promise<ChangePlan> {
  const dir = await readDirectory(reader), all = [...((await reader.state.entities("schedule")) as Schedule[])], items: ChangeItem[] = [], warnings = new Set<string>();
  const about = (s: ScheduleValues, d: Directory) => [amountText(s), recurSummary(s.date), typeof s.date === "object" ? `from ${s.date.start}` : null, s.payeeId ? d.payeeName(s.payeeId) : null, s.accountId ? `in ${d.accountName(s.accountId)}` : null, s.postsTransaction ? "added automatically" : null].filter(Boolean).join(", ");
  const label = (s: Schedule) => s.name || dir.payeeName(s.payeeId);
  for (const line of input.items) {
    const old = line.do === "create" ? null : pick(all, line.schedule, label, "schedule");
    if (old && line.do === "delete") { items.push(item(`Schedule ${label(old)}`, about(valuesOf(old), dir), "deleted", { do: "delete", kind: "schedule", id: old.id, before: valuesOf(old) as unknown as Values })); all.splice(all.indexOf(old), 1); continue; }
    if (old?.completed) warnings.add(`${label(old)} is completed.`);
    const name = line.do === "create" ? line.rename ?? line.schedule : line.rename ?? old!.name;
    if (name && all.some((s) => s !== old && fold(s.name ?? "") === fold(name))) throw new ToolError(`There is already a schedule called "${name}".`);
    if (!old && line.amount === undefined) throw new ToolError(`"${line.schedule}" needs an amount. Money out is negative.`);
    if (line.amount === undefined && (line.amount_to !== undefined)) throw new ToolError("amount_to goes with amount.");
    if (line.about && line.amount_to !== undefined) throw new ToolError("Give about or amount_to, not both.");
    const steps: Step[] = [], before = old ? valuesOf(old) : { postsTransaction: false, payeeId: null, accountId: null };
    const payee = line.payee ? payeeOrNew(dir, line.payee) : null; if (payee) steps.push(...payee.steps);
    const [from, to] = [line.amount, line.amount_to].map((a) => (a === undefined ? undefined : signed(a)));
    const after: ScheduleValues = {
      ...before, ...(name ? { name } : {}), ...(payee ? { payeeId: payee.id } : {}), ...(line.account ? { accountId: dir.openAccount(line.account).id } : {}),
      ...(from === undefined ? (line.about !== undefined && typeof before.amount === "number" ? { amountOp: line.about ? "isapprox" as const : "is" as const } : {}) : to === undefined ? { amount: from, amountOp: line.about ? "isapprox" as const : "is" as const } : { amount: { num1: Math.min(from, to), num2: Math.max(from, to) }, amountOp: "isbetween" as const }),
      ...(!old || line.date || line.unit || line.every || line.on || line.until || line.times || line.weekend ? { date: dateOf(line, before.date) } : {}), ...(line.post_automatically !== undefined ? { postsTransaction: line.post_automatically } : {}),
    };
    if (old) {
      if (JSON.stringify(before) === JSON.stringify(after)) continue;
      items.push(item(`Schedule ${label(old)}${line.rename ? `, renamed ${line.rename}` : ""}`, about(before, dir), about(after, dir), ...steps, { do: "update", kind: "schedule", id: old.id, before: before as unknown as Values, after: after as unknown as Values })); Object.assign(old, after);
    } else {
      const ref = dir.newRef(); items.push(item(`New schedule ${name}`, null, about(after, dir), ...steps, { do: "create", kind: "schedule", ref, values: after as unknown as Values })); all.push({ id: ref, completed: false, ...after });
    }
    if (typeof after.date === "string" && after.date < reader.today) warnings.add(`${name ?? "A schedule"} has a date in the past.`);
    if (!after.accountId && after.postsTransaction) throw new ToolError(`"${name}" needs an account to be added automatically.`);
  }
  return { title: items.length === 1 ? titleOf(items[0]) : plural(items.length, "schedule change"), items, warnings: [...warnings] };
}
