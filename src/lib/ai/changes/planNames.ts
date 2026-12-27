import { money } from "@/features/financial-insights/format";
import { monthLabel } from "@/lib/financial-insights/period";
import { oneMonth } from "@/lib/ai/tools/periods";
import { fold, pick, shorten } from "@/lib/ai/tools/shared";
import { ToolError } from "@/lib/ai/tools/source";
import { isNew, item, plural, titleOf, readAccountGroups, readDirectory, readTags, signed, type ChangeReader } from "./directory";
import { usesOf } from "./planUses";
import type { ChangeInput } from "./tools";
import type { ChangeItem, ChangePlan, EntityKind, Step } from "./types";

type Line = ChangeInput<"names">["items"][number];
const KIND: Record<Exclude<Line["kind"], "month">, EntityKind> = { account: "account", "account-group": "accountGroup", category: "category", "category-group": "categoryGroup", payee: "payee", tag: "tag" };
const CALLED: Record<Line["kind"], string> = { account: "account", "account-group": "account group", category: "category", "category-group": "category group", payee: "payee", tag: "tag", month: "month" };
const MAY: Record<Line["kind"], Line["do"][]> = {
  account: ["create", "rename", "move", "close", "reopen", "on-budget", "off-budget", "delete", "note"], "account-group": ["create", "rename", "delete"], category: ["create", "rename", "move", "hide", "show", "delete", "note"],
  "category-group": ["create", "rename", "hide", "show", "delete", "note"], payee: ["create", "rename", "delete", "merge"], tag: ["create", "rename", "delete", "describe"], month: ["note"],
};

export async function planNames(reader: ChangeReader, input: ChangeInput<"names">): Promise<ChangePlan> {
  const { state, today } = reader, dir = await readDirectory(reader);
  const uses = (kind: Line["kind"]) => input.items.some((l) => l.kind === kind);
  const tags = uses("tag") ? [...(await readTags(reader))] : [];
  const accountGroups = uses("account-group") || input.items.some((l) => l.kind === "account" && (l.do === "move" || l.group)) ? [...(await readAccountGroups(reader))] : [];
  const items: ChangeItem[] = [], warnings = new Set<string>(), going: Parameters<typeof usesOf>[1][number][] = [];
  const merged = new Map<string, Set<string>>();
  const need = (value: string | undefined, line: Line, what: string): string => { if (!value) throw new ToolError(`${line.do} ${CALLED[line.kind]} "${line.name}" needs ${what}.`); return value; };
  const settled = (id: string, name: string) => { if (isNew(id)) throw new ToolError(`"${name}" is made in this same change. Put it right in its own line instead.`); return id; };

  /** The thing a line is about, its place in the lists, and what it is called now. */
  const target = (line: Line): { id: string; name: string; entity: { name: string } } => {
    const e = line.kind === "account" ? dir.account(line.name) : line.kind === "account-group" ? pick(accountGroups, line.name, (g) => g.name, "account group")
      : line.kind === "category" ? dir.categories.find((c) => c.id === dir.category(line.name).id)! : line.kind === "category-group" ? dir.group(line.name)
      : line.kind === "payee" ? dir.exactPayee(line.name) ?? dir.payee(line.name) : pick(tags, line.name.replace(/^#/, ""), (t) => t.name, "tag");
    return { id: settled(e.id, e.name), name: e.name, entity: e };
  };
  const listOf = (kind: Line["kind"]) => (kind === "account" ? dir.accounts : kind === "account-group" ? accountGroups : kind === "category" ? dir.categories : kind === "category-group" ? dir.groups : kind === "payee" ? dir.payees.filter((p) => !p.transferAccountId) : tags) as { id: string; name: string; groupId?: string | null }[];
  const free = (line: Line, name: string, groupId?: string, self?: string) => {
    if (listOf(line.kind).some((e) => e.id !== self && fold(e.name) === fold(name) && (line.kind !== "category" || e.groupId === groupId))) throw new ToolError(`There is already a${/^[aeiou]/.test(CALLED[line.kind]) ? "n" : ""} ${CALLED[line.kind]} called "${name}"${line.kind === "payee" ? ". Use merge to put two payees together" : ""}.`);
  };
  const update = (kind: EntityKind, id: string, before: Record<string, unknown>, after: Record<string, unknown>): Step => ({ do: "update", kind, id, before, after });

  for (const line of input.items) {
    if (!MAY[line.kind].includes(line.do)) throw new ToolError(`${line.do} does not work for a ${CALLED[line.kind]}. It takes ${MAY[line.kind].join(", ")}.`);
    if (line.kind === "month") {
      const month = oneMonth(line.name, today), before = await state.note("month", month), after = line.note ?? "";
      if (before !== after) items.push(item(`Note of ${monthLabel(month)}`, shorten(before, 300) ?? "no note", shorten(after, 300) ?? "no note", { do: "note", on: "month", id: month, before, after }));
      continue;
    }
    const kind = KIND[line.kind], called = CALLED[line.kind];
    if (line.do === "create") {
      const ref = dir.newRef(), name = line.kind === "tag" ? line.name.replace(/^#/, "") : line.name;
      if (line.kind === "category") {
        const group = dir.group(need(line.group ?? line.to, line, "group")); free(line, name, group.id);
        const values = { name, groupId: group.id, isIncome: group.isIncome, hidden: false };
        dir.categories.push({ id: ref, ...values });
        items.push(item(`New ${group.isIncome ? "income " : ""}category ${name}`, null, `in ${group.name}`, { do: "create", kind, ref, values }));
      } else if (line.kind === "category-group") {
        if (line.income) throw new ToolError("Actual has one group for income, and it cannot have another.");
        free(line, name); const values = { name, isIncome: false, hidden: false };
        dir.groups.push({ id: ref, ...values, categoryIds: [] });
        items.push(item(`New category group ${name}`, null, "made", { do: "create", kind, ref, values }));
      } else if (line.kind === "account") {
        free(line, name); const values = { name, offBudget: line.off_budget ?? false, closed: false, ...(line.balance ? { initialBalance: signed(line.balance) / 100 } : {}) };
        const group = line.group ? pick(accountGroups, line.group, (g) => g.name, "account group") : null;
        dir.accounts.push({ id: ref, ...values });
        items.push(item(`New account ${name}`, null, [values.offBudget ? "off budget" : "on budget", line.balance ? `starting with ${money(signed(line.balance))}` : null, group ? `in ${group.name}` : null].filter(Boolean).join(", "), { do: "create", kind, ref, values }, ...(group ? [update("account", ref, {}, { groupId: group.id })] : [])));
        warnings.add("A new account has no type in Bench yet. Set it on the Accounts page, or loans and cards are not told apart.");
      } else if (line.kind === "tag") {
        free(line, name); const values = { name, ...(line.color ? { color: line.color } : {}), ...(line.description ? { description: line.description } : {}) };
        tags.push({ id: ref, ...values });
        items.push(item(`New tag #${name}`, null, [line.color, line.description].filter(Boolean).join(", ") || "made", { do: "create", kind, ref, values }));
      } else {
        free(line, name); const values = { name };
        (line.kind === "payee" ? dir.payees : accountGroups).push({ id: ref, ...values });
        items.push(item(`New ${called} ${name}`, null, "made", { do: "create", kind, ref, values }));
      }
      if (line.note && (line.kind === "category" || line.kind === "account" || line.kind === "category-group")) items.at(-1)!.steps.push({ do: "note", on: line.kind === "account" ? "account" : "category", id: ref, before: "", after: line.note });
      continue;
    }

    const { id, name, entity } = target(line);
    const title = `${called[0].toUpperCase()}${called.slice(1)} ${name}`;
    if (line.do === "rename") {
      const to = need(line.to, line, "to, the new name"); if (to === name) continue;
      free(line, to, (entity as { groupId?: string }).groupId, id);
      items.push(item(title, name, to, update(kind, id, { name }, { name: to }))); entity.name = to;
    } else if (line.do === "move") {
      const to = need(line.to ?? line.group, line, "to, the group");
      if (line.kind === "category") {
        const c = entity as (typeof dir.categories)[number], group = dir.group(to); if (group.id === c.groupId) continue;
        if (group.isIncome !== c.isIncome) throw new ToolError("A category cannot move between income and spending.");
        items.push(item(title, `in ${dir.info(c).groupName}`, `in ${group.name}`, update(kind, id, { groupId: c.groupId }, { groupId: group.id }))); c.groupId = group.id;
      } else {
        const a = entity as (typeof dir.accounts)[number], none = fold(to) === "none", group = none ? null : pick(accountGroups, to, (g) => g.name, "account group");
        if ((a.groupId ?? null) === (group?.id ?? null)) continue;
        items.push(item(title, a.groupId ? `in ${accountGroups.find((g) => g.id === a.groupId)?.name ?? "a group"}` : "in no group", group ? `in ${group.name}` : "in no group", update(kind, id, { groupId: a.groupId ?? null }, { groupId: group?.id ?? null }))); a.groupId = group?.id ?? null;
      }
    } else if (line.do === "hide" || line.do === "show") {
      const e = entity as unknown as { hidden: boolean }, hidden = line.do === "hide"; if (e.hidden === hidden) continue;
      items.push(item(title, e.hidden ? "hidden" : "shown", hidden ? "hidden" : "shown", update(kind, id, { hidden: e.hidden }, { hidden }))); e.hidden = hidden;
    } else if (line.do === "describe") {
      const t = entity as (typeof tags)[number], before: Record<string, unknown> = {}, after: Record<string, unknown> = {};
      if (line.color !== undefined && line.color !== t.color) { before.color = t.color ?? null; after.color = line.color; }
      if (line.description !== undefined && line.description !== (t.description ?? "")) { before.description = t.description ?? null; after.description = line.description || null; }
      if (Object.keys(after).length) items.push(item(title, Object.values(before).map((v) => v ?? "nothing").join(", "), Object.values(after).map((v) => v ?? "nothing").join(", "), update(kind, id, before, after)));
    } else if (line.do === "note") {
      const on = line.kind === "account" ? "account" as const : "category" as const, before = await state.note(on, id), after = line.note ?? "";
      if (before !== after) items.push(item(`Note of ${name}`, shorten(before, 300) ?? "no note", shorten(after, 300) ?? "no note", { do: "note", on, id, before, after }));
    } else if (line.do === "close") {
      const a = entity as (typeof dir.accounts)[number]; if (a.closed) continue;
      const balance = await state.balance(id), to = balance !== 0 ? dir.openAccount(need(line.to, line, `to: it holds ${money(balance)}, so say which account takes that over`)) : null;
      if (to) settled(to.id, to.name);
      if (to?.id === id) throw new ToolError("An account cannot take over its own balance.");
      const crosses = !!to && to.offBudget !== a.offBudget, category = crosses ? dir.category(need(line.category, line, "category: this moves money between on and off budget")) : null;
      items.push(item(title, `open, ${money(balance)}`, to ? `closed, ${money(balance)} moved to ${to.name}${category ? ` as ${category.name}` : ""}` : "closed", { do: "close", id, balance, moveTo: to?.id ?? null, categoryId: category?.id ?? null })); a.closed = true;
      if (to) warnings.add("Closing an account that holds money makes a transfer, and is not undone from here. The account can be opened again.");
    } else if (line.do === "on-budget" || line.do === "off-budget") {
      const a = entity as (typeof dir.accounts)[number], off = line.do === "off-budget"; if (a.offBudget === off) continue;
      items.push(item(title, a.offBudget ? "off budget" : "on budget", off ? "off budget" : "on budget", update(kind, id, { offBudget: a.offBudget }, { offBudget: off }))); a.offBudget = off;
      warnings.add(off ? "Its money and all its transactions leave the budget, in past months too, so To Budget and what was spent change." : "Its money and all its transactions come into the budget, in past months too. Those without a category will need one, and To Budget changes.");
    } else if (line.do === "reopen") {
      const a = entity as (typeof dir.accounts)[number]; if (!a.closed) continue;
      items.push(item(title, "closed", "open", update(kind, id, { closed: true }, { closed: false }))); a.closed = false;
    } else if (line.do === "merge") {
      const into = need(line.to, line, "to, the payee that stays"), stays = dir.exactPayee(into) ?? dir.payee(into);
      settled(stays.id, stays.name); if (stays.id === id) throw new ToolError("A payee cannot be merged into itself.");
      const known = merged.get(stays.id) ?? merged.set(stays.id, new Set()).get(stays.id)!; if (known.has(id)) continue; known.add(id);
      items.push(item(title, plural(await state.uses("payee", id), "transaction"), `merged into ${stays.name}`, { do: "merge", into: stays.id, ids: [id] }));
      dir.payees.splice(dir.payees.findIndex((p) => p.id === id), 1);
      going.push({ id, name, movedOn: true });
      warnings.add("Merging payees cannot be undone.");
    } else {
      items.push(await planDelete(line, id, name, title));
      const list = listOf(line.kind), gone = [dir.accounts, accountGroups, dir.categories, dir.groups, dir.payees, tags].find((l) => (l as { id: string }[]).some((e) => e.id === id)) as { id: string }[] | undefined;
      if (list && gone) gone.splice(gone.findIndex((e) => e.id === id), 1);
    }
  }
  for (const line of await usesOf(reader, going)) warnings.add(line);
  return { title: input.items.length === 1 && items.length === 1 ? titleOf(items[0]) : new Set(input.items.map((l) => l.kind)).size === 1 ? plural(items.length, `${CALLED[input.items[0].kind]} change`) : `${plural(items.length, "change")} to names, groups and notes`, items, warnings: [...warnings] };

  async function planDelete(line: Line, id: string, name: string, title: string): Promise<ChangeItem> {
    const kind = KIND[line.kind as Exclude<Line["kind"], "month">];
    if (kind === "tag" || kind === "accountGroup") {
      const t = kind === "tag" ? tags.find((x) => x.id === id)! : null, inside = kind === "accountGroup" ? dir.accounts.filter((a) => a.groupId === id).length : 0;
      return item(title, inside ? plural(inside, "account") : null, "deleted", { do: "delete", kind, id, before: t ? { name: t.name, color: t.color ?? null, description: t.description ?? null } : { name } });
    }
    const count = await state.uses(kind, id);
    going.push({ id, name, movedOn: !!line.to });
    if (kind === "account") {
      if (count > 0) throw new ToolError(`"${name}" has ${plural(count, "transaction")}. Deleting it would delete them too, so Bench closes accounts instead: use close.`);
      warnings.add("Deleting an account cannot be undone.");
      return item(title, "no transactions", "deleted", { do: "delete", kind, id, before: { name }, uses: 0 });
    }
    if (kind === "payee") {
      if (count > 0) throw new ToolError(`"${name}" has ${plural(count, "transaction")}, which would be left without a payee. Use merge to put them on another payee.`);
      warnings.add("Deleting a payee cannot be undone.");
      return item(title, "no transactions", "deleted", { do: "delete", kind, id, before: { name }, uses: 0 });
    }
    const inside = kind === "categoryGroup" ? dir.categories.filter((c) => c.groupId === id) : [];
    if (kind === "categoryGroup" && dir.groups.find((g) => g.id === id)?.isIncome) throw new ToolError("The income group cannot be deleted.");
    for (const c of inside) if (!isNew(c.id)) going.push({ id: c.id, name: c.name, movedOn: !!line.to });
    let used = count;
    for (const c of inside) used += isNew(c.id) ? 0 : await state.uses("category", c.id);
    const to = line.to ? dir.category(line.to) : null;
    if (used > 0 && !to) throw new ToolError(`"${name}" has ${plural(used, "transaction")}. Say with to which category takes them over.`);
    if (to && (to.id === id || to.groupId === id)) throw new ToolError("The category that takes over is being deleted too.");
    if (to) settled(to.id, to.name);
    warnings.add("Deleting a category or group cannot be undone, and its budgeted amounts go with it.");
    return item(title, [inside.length ? plural(inside.length, "category", "categories") : null, plural(used, "transaction")].filter(Boolean).join(", "), to ? `deleted, its transactions go to ${to.name}` : "deleted", { do: "delete", kind, id, before: { name }, ...(to ? { moveTo: to.id } : kind === "category" ? { uses: 0 } : {}), ...(kind === "categoryGroup" ? { inside: inside.map((c) => c.id) } : {}) });
  }
}
