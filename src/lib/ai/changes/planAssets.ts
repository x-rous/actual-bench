import { money } from "@/features/financial-insights/format";
import { accountClassLabel, classMapsFromRecords, resolveAccountClass } from "@/lib/account-class";
import { ToolError } from "@/lib/ai/tools/source";
import { pick } from "@/lib/ai/tools/shared";
import { ASSET_TYPES, defaultIncomeGenerating, ownershipAt, type Asset } from "@/lib/asset-registry/models";
import { withTypeTag } from "@/lib/asset-registry/tags";
import { generateId } from "@/lib/uuid";
import type { Account } from "@/types/entities";
import { assetValue, type AssetValue } from "./bench";
import { benchOf, item, plural, signed, titleOf, type ChangeReader } from "./directory";
import type { ChangeInput } from "./tools";
import type { ChangeItem, ChangePlan, Step } from "./types";

const share = (bps: number | null) => (bps === null ? "no share yet" : `${bps / 100}% yours`);

/** Things owned: adding them to Assets, their details, and what they are worth now. */
export async function planAssets(reader: ChangeReader, input: ChangeInput<"assets">): Promise<ChangePlan> {
  const store = benchOf(reader), { today, state } = reader, registry = await store.registry(), items: ChangeItem[] = [], warnings = new Set<string>();
  const accounts = (await state.entities("account")) as Account[], records = await store.classes(), maps = classMapsFromRecords(records);
  const taken = new Set(registry.assets.map((a) => a.actualAccountId)), valued = new Set<string>();
  const find = (name: string): Asset => pick(registry.assets, name, (a) => a.name, "asset");
  let made = 0;
  for (const line of input.items) {
    if (line.do === "add") {
      if (!line.account || !line.type) throw new ToolError(`Adding "${line.asset}" needs account and type.`);
      if (line.value !== undefined) throw new ToolError("Add the asset without value: it is worth what its account holds. Give a new value in a change of its own afterwards.");
      const account = pick(accounts, line.account, (a) => a.name, "account"), type = ASSET_TYPES[line.type], now = resolveAccountClass(account.id, account.groupId, maps).accountClass;
      if (account.closed || !account.offBudget) throw new ToolError(`"${account.name}" is ${account.closed ? "closed" : "on budget"}. An asset needs an open off-budget account of its own.`);
      if (taken.has(account.id)) throw new ToolError(`"${account.name}" holds an asset already. Several assets in one account are set up on the Assets page.`);
      if (now && now !== type.accountClass) throw new ToolError(`"${account.name}" has the type ${accountClassLabel(now)}, and ${type.label} needs ${accountClassLabel(type.accountClass)}. Change it first with change_settings.`);
      taken.add(account.id);
      const own = records.find((r) => r.scope === "account" && r.accountId === account.id)?.accountClass ?? null;
      const value: AssetValue = { actualAccountId: account.id, name: line.asset, assetType: line.type, description: line.description || null, status: "active", ownership: [{ effectiveFrom: "1900-01-01", ownershipBps: Math.round((line.owned_percent ?? 100) * 100) }], incomeGenerating: line.earns_income ?? defaultIncomeGenerating(line.type), assetTag: null };
      items.push(item(`New asset ${line.asset}`, null, `${type.label}, in ${account.name}, ${share(value.ownership[0].ownershipBps)}`, ...(now ? [] : [{ do: "bench", kind: "accountType", id: `account:${account.id}`, before: own, after: type.accountClass } satisfies Step]), { do: "bench", kind: "asset", id: generateId(), before: null, after: value }));
      continue;
    }
    const asset = find(line.asset), before = assetValue(asset);
    if (line.do === "value") {
      if (line.value === undefined) throw new ToolError(`What is "${asset.name}" worth? Give value.`);
      if (asset.status !== "active") throw new ToolError(`"${asset.name}" is archived. Restore it on the Assets page first.`);
      if (asset.assetTag || registry.assets.filter((a) => a.actualAccountId === asset.actualAccountId).length > 1) throw new ToolError(`"${asset.name}" shares its account with other assets. Update its value on the Assets page.`);
      if (valued.has(asset.id)) throw new ToolError(`"${asset.name}" is in here twice.`);
      valued.add(asset.id);
      const balance = await state.balance(asset.actualAccountId), worth = signed(line.value), amount = worth - balance, ref = `new:asset${(made += 1)}`;
      if (!amount) continue;
      items.push(item(`Value of ${asset.name}`, money(balance), money(worth),
        { do: "addEntry", ref, accountId: asset.actualAccountId, balance, values: { date: today, amount, payeeId: null, categoryId: null, notes: withTypeTag(line.note || "Value update", "revaluation"), cleared: false } },
        { do: "bench", kind: "assetEntry", id: ref, before: null, after: { accountId: asset.actualAccountId, assetId: asset.id, classification: "revaluation" } }));
      warnings.add("A new value is written as an entry of today for the difference, in the asset's account in Actual.");
      continue;
    }
    const after: AssetValue = { ...before, ...(line.rename ? { name: line.rename } : {}), ...(line.description !== undefined ? { description: line.description || null } : {}), ...(line.earns_income !== undefined ? { incomeGenerating: line.earns_income } : {}), ...(line.do === "archive" ? { status: "archived" } : line.do === "restore" ? { status: "active" } : {}),
      ...(line.owned_percent !== undefined ? { ownership: [...before.ownership.filter((o) => o.effectiveFrom !== today), { effectiveFrom: today, ownershipBps: Math.round(line.owned_percent * 100) }] } : {}) };
    const say = (v: AssetValue) => [line.rename ? v.name : "", line.do !== "change" ? v.status : "", line.description !== undefined ? v.description ?? "no description" : "", line.earns_income !== undefined ? (v.incomeGenerating ? "earns income" : "earns no income") : "", line.owned_percent !== undefined ? share(ownershipAt(v, today)) : ""].filter(Boolean).join(", ");
    if (say(before) === say(after)) continue;
    items.push(item(`Asset ${asset.name}`, say(before), say(after), { do: "bench", kind: "asset", id: asset.id, before, after }));
    // The next line about it goes on from here, but never from a line that changes nothing and so is not carried out.
    Object.assign(asset, after);
  }
  return { title: items.length === 1 ? titleOf(items[0]) : plural(items.length, "asset change"), items, warnings: [...warnings] };
}
