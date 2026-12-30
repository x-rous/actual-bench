import { accountClassLabel, classMapsFromRecords, isAccountClassAllowedForSet, resolveAccountClass } from "@/lib/account-class";
import { ACCESS_LABEL, accessChoosable, accessFlagChanges, accessOf } from "@/lib/account-class/access";
import { accessOverrides, flagMapsFromRecords, type AccountFlag } from "@/lib/account-class/flags";
import { MAX_FACTS } from "@/lib/ai/memory";
import { freeCommand, INPUT_MARK, inputOfSkill, MAX_SKILLS, skillInput, type SkillInput } from "@/lib/ai/skills/skill";
import type { Timing } from "@/lib/ai/status";
import { describeSchedule } from "@/lib/automation/schedule";
import { pick } from "@/lib/ai/tools/shared";
import { ToolError } from "@/lib/ai/tools/source";
import type { BufferSettings } from "@/lib/financial-insights/bufferScenario";
import type { AccountClassRecordLike } from "@/lib/account-class";
import type { Account, AccountGroup } from "@/types/entities";
import { benchOf, item, plural, readAccountGroups, titleOf, type ChangeReader } from "./directory";
import { DAYS, type ChangeInput } from "./tools";
import type { BenchStep, ChangeItem, ChangePlan } from "./types";

const bench = (kind: BenchStep["kind"], id: string, before: unknown, after: unknown): BenchStep => ({ do: "bench", kind, id, before, after });

/** Account types, what Financial Insights leaves out, the cash buffer, saved queries, what to remember and automations. */
export async function planSettings(reader: ChangeReader, input: ChangeInput<"settings">): Promise<ChangePlan> {
  const store = benchOf(reader), items: ChangeItem[] = [], warnings: string[] = [];
  const accounts = (await reader.state.entities("account")) as Account[];
  const needsGroups = [...(input.account_types ?? []), ...(input.leave_out ?? [])].some((l) => l.account_group);
  const groups: AccountGroup[] = needsGroups ? await readAccountGroups(reader) : [];
  const records = await store.classes(), flagRecords = input.leave_out || input.access ? await store.flags() : [];
  /** The types as they will be: a group's wins over its accounts' own, so what an account counts as is only known with all of them. */
  let planned: AccountClassRecordLike[] = [...records];
  const typeOf = (a: Account) => resolveAccountClass(a.id, a.groupId, classMapsFromRecords(planned));
  const flags = flagMapsFromRecords(flagRecords);
  const target = (line: { account?: string; account_group?: string }) => {
    if (!line.account === !line.account_group) throw new ToolError("Give each line account or account_group, not both.");
    if (line.account_group) { const g = pick(groups, line.account_group, (x) => x.name, "account group"); return { scope: "group" as const, id: g.id, name: `account group ${g.name}`, members: accounts.filter((a) => a.groupId === g.id && !a.closed) }; }
    const a = pick(accounts, line.account!, (x) => x.name, "account");
    return { scope: "account" as const, id: a.id, name: a.name, members: [a] };
  };

  for (const line of input.account_types ?? []) {
    const { scope, id, name, members } = target(line), before = records.find((r) => r.scope === scope && r.accountId === id)?.accountClass ?? null, after = line.type === "none" ? null : line.type;
    if (!isAccountClassAllowedForSet(after, { onBudget: members.some((a) => !a.offBudget), offBudget: members.some((a) => a.offBudget) })) throw new ToolError(`${accountClassLabel(after!)} does not fit ${name}: it is for ${after === "credit-card" ? "on" : "off"}-budget accounts.`);
    // Choosing an account's own type also ends the one kept for it from an earlier version, as on the Accounts page.
    planned = planned.filter((r) => !(r.accountId === id && (r.scope === scope || (scope === "account" && r.scope === "refinement"))));
    if (after) planned.push({ scope, accountId: id, accountClass: after });
    if (before !== after) items.push(item(`Type of ${name}`, before ? accountClassLabel(before) : "not set", after ? accountClassLabel(after) : "not set", bench("accountType", `${scope}:${id}`, before, after)));
  }
  for (const line of input.account_types ?? []) {
    if (!line.account || line.type === "none") continue;
    const account = pick(accounts, line.account, (a) => a.name, "account"), { accountClass, source } = typeOf(account);
    if (accountClass !== line.type) throw new ToolError(`"${account.name}" would stay ${accountClassLabel(accountClass!)}: ${source === "group" ? "its account group has that type, and it counts for every account in the group. Change the type of the account_group, or move the account" : "it is in here twice"}.`);
  }
  const groupOut = new Set(flagRecords.flatMap((f) => (f.scope === "group" && f.flag === "excluded" ? [f.targetId] : [])));
  for (const line of input.leave_out ?? []) if (line.account_group) { const { id } = target(line); if (line.out) groupOut.add(id); else groupOut.delete(id); }
  for (const line of input.leave_out ?? []) {
    const { scope, id, name, members } = target(line), before = flagRecords.some((f) => f.scope === scope && f.targetId === id && f.flag === "excluded");
    if (line.out && members.some((a) => !a.offBudget)) throw new ToolError(`${name} is on budget. Only off-budget accounts can be left out of Financial Insights.`);
    if (scope === "account") {
      const [account] = members;
      if (typeOf(account).source === "group") throw new ToolError(`${name} takes its type from its account group, so the group decides whether it is counted. Give the account_group instead.`);
      if (!line.out && account.groupId && groupOut.has(account.groupId)) throw new ToolError(`${name} is left out with its account group. Give the account_group instead.`);
    }
    if (before !== line.out) items.push(item(`${name} in Financial Insights`, before ? "left out" : "counted", line.out ? "left out" : "counted", bench("accountFlag", `${scope}:excluded:${id}`, before, line.out)));
  }
  for (const line of input.access ?? []) {
    const account = pick(accounts, line.account, (a) => a.name, "account");
    const type = typeOf(account).accountClass;
    if (!type || !accessChoosable(type, account.offBudget)) throw new ToolError(`Whether money can be used now is only chosen for off-budget accounts such as savings, deposits and investments. "${account.name}" ${type ? `is ${accountClassLabel(type)}${account.offBudget ? "" : ", on budget"}` : "has no type yet"}.`);
    const before = accessOf(type, account.offBudget, accessOverrides(account.id, type, account.offBudget, flags)), after = line.usable_now ? "available" : "locked", wanted = accessFlagChanges(type, after);
    const has = (flag: AccountFlag) => flagRecords.some((f) => f.scope === "account" && f.targetId === account.id && f.flag === flag);
    const steps = (["accessible", "locked"] as const).filter((f) => has(f) !== wanted[f]).map((f) => bench("accountFlag", `account:${f}:${account.id}`, has(f), wanted[f]));
    if (before !== after && steps.length) items.push(item(`Money in ${account.name}`, before ? ACCESS_LABEL[before] : null, ACCESS_LABEL[after], ...steps));
  }
  if (input.cash_buffer) {
    const { goal_months, typical_month, typical_by, count } = input.cash_buffer, before = await store.buffer();
    const after: BufferSettings = {
      goalMonths: goal_months === undefined ? before.goalMonths : goal_months || null, averageMonths: typical_month ? (Number(typical_month) as 3 | 6 | 12) : before.averageMonths,
      method: typical_by ?? before.method, cashBasis: count === "cash" ? "cash" : count ? "cash-savings" : before.cashBasis,
    };
    const say = (s: BufferSettings) => `${s.goalMonths ? `goal ${plural(s.goalMonths, "month")}` : "no goal"}, typical month by the ${s.method} of ${s.averageMonths} months, ${s.cashBasis === "cash" ? "checking and cash" : "checking, cash and savings"} counted`;
    if (say(before) !== say(after)) items.push(item("Cash buffer", say(before), say(after), bench("buffer", "", before, after)));
  }
  if (input.save_query) {
    const { name, query } = input.save_query;
    try { const parsed: unknown = JSON.parse(query); if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error(); } catch { throw new ToolError("save_query needs the query as JSON text, such as {\"table\":\"transactions\",\"select\":[\"date\",\"amount\"]}."); }
    if ((await store.queries()).some((q) => q.name === name)) throw new ToolError(`There is already a saved query called "${name}".`);
    items.push(item(`Saved query ${name}`, null, "saved under ActualQL Queries", bench("query", "", null, { name, query: JSON.stringify(JSON.parse(query), null, 2) })));
  }
  if (input.remember || input.forget) {
    const known = await store.facts(), left = new Set(known);
    for (const text of input.forget ?? []) { const fact = pick(known, text, (f) => f, "kept fact"); if (left.delete(fact)) items.push(item("What the assistant knows", fact, "forgotten", bench("fact", fact, fact, null))); }
    for (const fact of new Set(input.remember ?? [])) if (!left.has(fact)) { left.add(fact); items.push(item("What the assistant knows", null, fact, bench("fact", fact, null, fact))); }
    if (left.size > MAX_FACTS) throw new ToolError(`Bench keeps up to ${MAX_FACTS} facts for a budget. Forget some first.`);
  }
  if (input.save_skill) {
    const { title, description, text, ask_for, changes, replace } = input.save_skill, all = await store.skills(), own = all.filter((s) => !s.builtIn);
    const wanted = replace?.replace(/^(\/|skill:)/, ""), old = wanted === undefined ? null : own.find((s) => s.name === wanted) ?? pick(own, wanted, (s) => s.title, "own skill");
    const parsed = skillInput.safeParse({ name: old?.name ?? freeCommand(title, all), title, description, text, ...(ask_for ? { input: { label: ask_for, needed: text.includes(INPUT_MARK) } } : {}), changes: changes ?? false, auto: old?.auto ?? true, ...(old?.group ? { group: old.group } : {}) });
    if (!parsed.success) throw new ToolError(parsed.error.issues[0].message);
    if (!old && own.length >= MAX_SKILLS) throw new ToolError(`Bench keeps up to ${MAX_SKILLS} own skills for a budget. Replace one, or let the user delete some under Skills in the AI Assistant.`);
    const skill = parsed.data, say = (s: SkillInput) => `/${s.name}: ${s.description}${s.input ? `\nAsks for: ${s.input.label}` : ""}${s.changes ? "\nMay prepare changes" : ""}\n\n${s.text}`, before = old && inputOfSkill(old);
    if (JSON.stringify(before) !== JSON.stringify(skill)) items.push(item(`Skill ${skill.title}`, before ? say(before) : null, say(skill), bench("skill", skill.name, before, skill)));
  }
  if (input.automations) {
    const list = await store.automations();
    if (!list.length) throw new ToolError("There are no automations about this budget. They are made on the Automations, Backups and Cross Budget Sync pages.");
    const named = new Set<string>();
    for (const { automation, do: what } of input.automations) {
      const a = pick(list, automation, (x) => x.name, "automation"), label = `${a.type}: ${a.name}`, once = `${what === "run"} ${a.id}`;
      if (named.has(once)) throw new ToolError(`"${a.name}" is in here twice. Say once what should happen to it.`);
      named.add(once);
      if (what === "run") {
        if (a.inBrowser) throw new ToolError(`"${a.name}" runs in the browser, so it cannot be started here. Run it on the Cross Budget Sync page.`);
        items.push(item(label, a.lastRunAt ? `last run ${a.lastRunAt.slice(0, 10)}` : "never run", "run now, with the result on the Automations page", bench("automationRun", a.id, null, true)));
      } else if (a.on !== (what === "turn-on")) items.push(item(label, a.on ? "on" : a.status === "paused" ? "paused after failures" : "off", a.on ? "off until it is turned on again" : `on: ${a.schedule}`, bench("automation", a.id, a.on, !a.on)));
    }
  }
  if (input.bank_sync_schedule) {
    const { at, days, every_hours } = input.bank_sync_schedule, { automations: list, enrolled } = await store.status(), known = list.filter((a) => a.timing);
    if (!at === !every_hours || (days?.length && !at)) throw new ToolError("Give at (with days, if not every day), or every_hours.");
    if (known.length > 1) throw new ToolError("This budget has several bank syncs. Change them on the Automations page.");
    const on = [...new Set(days ?? [])].map((d) => DAYS.indexOf(d)).sort(), [hour, minute] = (at ?? "0:0").split(":").map(Number);
    const timing: Timing = { timezone: known[0]?.timing!.timezone ?? (reader.timeZone || Intl.DateTimeFormat().resolvedOptions().timeZone), ...(at ? { scheduleKind: "cron" as const, intervalMinutes: null, cronExpression: `${minute} ${hour} * * ${on.length && on.length < 7 ? on.join(",") : "*"}` } : { scheduleKind: "interval" as const, intervalMinutes: every_hours! * 60, cronExpression: null }) };
    if (known[0]) {
      if (describeSchedule(known[0].timing!) !== describeSchedule(timing)) items.push(item(`${known[0].type}: ${known[0].name}`, known[0].schedule, describeSchedule(timing), bench("automationTiming", known[0].id, known[0].timing, timing)));
      if (!known[0].on) warnings.push("It is turned off, and stays off until it is turned on.");
    } else {
      if (!enrolled) throw new ToolError("Bench has no stored access to this budget, so it cannot fetch anything by itself. The user can allow it with New automation on the Automations page, which also sets the schedule.");
      items.push(item("Automatic bank sync", null, `${describeSchedule(timing)}, all accounts linked to a bank in Actual`, bench("bankSyncRule", "", null, { name: "Bank sync", ...timing })));
    }
  }
  return { title: items.length === 1 ? titleOf(items[0]) : plural(items.length, "settings change"), items, warnings };
}
