import type { ComboboxOption } from "@/components/ui/combobox";
import type { AiModel, AiProvider } from "@/lib/ai/providers";

/** A model of a provider as one text, for a picker. */
export const modelKey = (providerId: string, model: string) => `${providerId} ${model}`;
export function readModelKey(key: string): { providerId: string; model: string } | null {
  const at = key.indexOf(" ");
  return at > 0 && at < key.length - 1 ? { providerId: key.slice(0, at), model: key.slice(at + 1) } : null;
}

/** What the next question goes to: the model picked, or the default one while none was picked. Never a provider that is switched off, and never another one in the place of one that was picked. */
export function choiceOf(providers: AiProvider[], providerId: string, model: string): { provider: AiProvider | undefined; model: string } {
  if (providerId && model) { const picked = providers.find((p) => p.id === providerId && p.enabled); return { provider: picked, model: picked ? model : "" }; }
  const provider = providers.find((p) => p.isDefault && p.enabled);
  return { provider, model: provider?.model ?? "" };
}

/**
 * Every model that can be picked: favourites first, then each provider that is on, in the order they were added. A model is listed once.
 * One in use is there even when its provider's list is missing or no longer has it.
 */
export function modelOptions(providers: AiProvider[], lists: (AiModel[] | undefined)[], inUse: string): ComboboxOption[] {
  const nameOf = (i: number, id: string) => lists[i]?.find((m) => m.id === id)?.name ?? id;
  const favourites = providers.flatMap((p, i) => p.favourites.map((id) => ({ id: modelKey(p.id, id), name: nameOf(i, id), ...(providers.length > 1 ? { trailing: p.label } : {}) })));
  const listed = new Set(favourites.map((f) => f.id));
  const groups = providers.map((p, i) => {
    const known = lists[i] ?? [];
    const own = [p.model, readModelKey(inUse)?.providerId === p.id ? readModelKey(inUse)!.model : ""].filter((id) => id && !known.some((m) => m.id === id));
    return { p, models: [...[...new Set(own)].map((id) => ({ id, name: id })), ...known].filter((m) => !listed.has(modelKey(p.id, m.id))) };
  });
  const headings = favourites.length > 0 || providers.length > 1;
  return [
    ...(favourites.length ? [{ id: "favourites", name: "Favourites", isGroupHeader: true as const }, ...favourites] : []),
    ...groups.flatMap(({ p, models }) => (models.length ? [...(headings ? [{ id: `provider ${p.id}`, name: p.label, isGroupHeader: true as const }] : []), ...models.map((m) => ({ id: modelKey(p.id, m.id), name: m.name }))] : [])),
  ];
}
